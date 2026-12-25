import { createEffect, createSignal, onCleanup, onMount } from 'solid-js';
import { useQuery } from '@tanstack/solid-query';
import { api, videoStreamUrl } from '@/lib/api';
import { audio, playerStore } from '@/store/player';
import type { Track } from '@/lib/types';

/**
 * Official Music Video background layer.
 * Resolves the track's official YouTube music video and streams it through `/api/video/:id`
 * with smooth playbackRate micro-sync and automatic error recovery.
 */
export function OfficialMvPlayer(props: {
  track: Track;
  videoIdOverride?: string | null;
  class?: string;
  onReady?: (ready: boolean) => void;
  onVideo?: (el: HTMLVideoElement) => void;
  onBarScale?: (scale: number) => void;
}) {
  let videoEl!: HTMLVideoElement;
  let lastLoadedId: string | null = null;
  let lastSeekAt = 0;
  let recoveredIds = new Set<string>();
  let lockedBarVideoId: string | null = null;
  let barChecks = 0;
  const [barScale, setBarScale] = createSignal(1);
  let barCanvas: HTMLCanvasElement | null = null;

  const detectLetterboxBars = () => {
    const id = videoId();
    if (!id || lockedBarVideoId === id) return;
    const el = videoEl;
    if (!el || el.readyState < 2 || !el.videoWidth || !el.videoHeight) return;
    try {
      barCanvas ??= document.createElement('canvas');
      const w = 32;
      const h = 36;
      barCanvas.width = w;
      barCanvas.height = h;
      const ctx = barCanvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return;
      ctx.drawImage(el, 0, 0, w, h);
      const data = ctx.getImageData(0, 0, w, h).data;
      const rowMax = (y: number) => {
        let peak = 0;
        for (let x = 2; x < w - 2; x += 2) {
          const i = (y * w + x) * 4;
          const lum = Math.max(data[i]!, data[i + 1]!, data[i + 2]!);
          if (lum > peak) peak = lum;
        }
        return peak;
      };
      // Ensure frame itself isn't a pure black fade-in before measuring bars
      if (rowMax(Math.floor(h / 2)) < 24) return;
      barChecks++;
      let topBars = 0;
      while (topBars < 13 && rowMax(topBars) < 22) topBars++;
      let bottomBars = 0;
      while (bottomBars < 13 && rowMax(h - 1 - bottomBars) < 22) bottomBars++;
      const sym = Math.min(topBars, bottomBars);
      if (sym >= 1) {
        const activeFraction = Math.max(0.55, (h - 2 * sym) / h);
        const zoom = Math.min(1.55, Math.max(1, 1.03 / activeFraction));
        setBarScale(zoom);
        props.onBarScale?.(zoom);
        lockedBarVideoId = id;
        clearTimeout(barTimer1);
        clearTimeout(barTimer2);
        clearTimeout(barTimer3);
        clearTimeout(barTimer4);
      } else if (barChecks >= 4) {
        lockedBarVideoId = id;
      }
    } catch {}
  };

  const mvQuery = useQuery(() => ({
    queryKey: ['mv-resolve-v12', props.track.id, props.track.title, props.track.album || '', (props.track.artists || []).join('|')],
    queryFn: ({ signal }) => api.resolveMv(props.track, signal),
    enabled: !props.videoIdOverride,
    staleTime: 0,
    gcTime: 2 * 60_000,
    retry: false,
  }));

  const videoId = () => props.videoIdOverride || mvQuery.data?.videoId || null;

  const syncToAudio = (forceSeek = false) => {
    const el = videoEl;
    if (!el || !el.src) return;

    const rawTarget = audio.currentTime || 0;
    const target = el.duration > 0 && Number.isFinite(el.duration) ? rawTarget % el.duration : rawTarget;
    const cur = el.currentTime || 0;
    const diff = target - cur;
    const drift = Math.abs(diff);
    const now = performance.now();

    if (el.readyState >= 1) {
      if (forceSeek || (drift > 1.2 && now - lastSeekAt > 2500)) {
        lastSeekAt = now;
        try {
          el.playbackRate = 1;
          el.currentTime = target;
        } catch {}
      } else if (drift > 0.2) {
        // Gentle playbackRate nudge avoids re-buffering seek loops on 2MB chunks
        el.playbackRate = diff > 0 ? 1.03 : 0.97;
      } else if (el.playbackRate !== 1) {
        el.playbackRate = 1;
      }
    }

    if (!audio.paused && playerStore.playing) {
      if (el.paused) void el.play().catch(() => {});
    } else if (!el.paused) {
      el.pause();
    }
  };

  createEffect(() => {
    const id = videoId();
    if (!id) {
      if (lastLoadedId !== null) {
        lastLoadedId = null;
        props.onReady?.(false);
        if (videoEl) {
          videoEl.removeAttribute('src');
          videoEl.load();
        }
      }
      return;
    }

    if (id === lastLoadedId) return;
    if (videoEl && lastLoadedId !== null) {
      videoEl.pause();
      videoEl.removeAttribute('src');
      videoEl.load();
    }
    lastLoadedId = id;
    recoveredIds.delete(id);
    lockedBarVideoId = null;
    barChecks = 0;
    setBarScale(1);
    props.onBarScale?.(1);
    props.onReady?.(false);

    if (videoEl) {
      videoEl.playbackRate = 1;
      videoEl.src = videoStreamUrl(id);
      videoEl.load();
      if (!audio.paused && playerStore.playing) {
        void videoEl.play().catch(() => {});
      }
    }
  });

  createEffect(() => {
    const playing = playerStore.playing;
    const el = videoEl;
    if (!el || !el.src) return;
    if (playing && !audio.paused) {
      if (el.paused) void el.play().catch(() => {});
    } else if (!el.paused) {
      el.pause();
    }
  });

  onMount(() => {
    const onPlay = () => syncToAudio(true);
    const onPause = () => videoEl?.pause();
    const onSeeked = () => syncToAudio(true);
    const onTimeUpdate = () => syncToAudio(false);
    const onVisibility = () => {
      if (document.hidden) videoEl?.pause();
      else if (!audio.paused && playerStore.playing) syncToAudio(true);
    };

    audio.addEventListener('play', onPlay);
    audio.addEventListener('pause', onPause);
    audio.addEventListener('seeked', onSeeked);
    audio.addEventListener('timeupdate', onTimeUpdate);
    document.addEventListener('visibilitychange', onVisibility);

    onCleanup(() => {
      audio.removeEventListener('play', onPlay);
      audio.removeEventListener('pause', onPause);
      audio.removeEventListener('seeked', onSeeked);
      audio.removeEventListener('timeupdate', onTimeUpdate);
      document.removeEventListener('visibilitychange', onVisibility);
      if (videoEl) {
        videoEl.pause();
        videoEl.removeAttribute('src');
        videoEl.load();
      }
    });
  });

  let barTimer1 = 0;
  let barTimer2 = 0;
  let barTimer3 = 0;
  let barTimer4 = 0;
  const markReady = () => {
    props.onReady?.(true);
    syncToAudio(false);
    const id = videoId();
    if (!id || lockedBarVideoId === id) return;
    clearTimeout(barTimer1);
    clearTimeout(barTimer2);
    clearTimeout(barTimer3);
    clearTimeout(barTimer4);
    barTimer1 = window.setTimeout(detectLetterboxBars, 450);
    barTimer2 = window.setTimeout(detectLetterboxBars, 1600);
    barTimer3 = window.setTimeout(detectLetterboxBars, 3200);
    barTimer4 = window.setTimeout(detectLetterboxBars, 5500);
  };
  onCleanup(() => {
    clearTimeout(barTimer1);
    clearTimeout(barTimer2);
    clearTimeout(barTimer3);
    clearTimeout(barTimer4);
  });

  const handleError = () => {
    const id = videoId();
    if (id && videoEl && !recoveredIds.has(id)) {
      recoveredIds.add(id);
      const resumeAt = audio.currentTime || videoEl.currentTime || 0;
      videoEl.src = `${videoStreamUrl(id)}?refresh=1&t=${Date.now()}`;
      videoEl.load();
      if (resumeAt > 0.3) {
        videoEl.addEventListener(
          'loadedmetadata',
          () => {
            try {
              videoEl.currentTime = audio.currentTime || resumeAt;
            } catch {}
          },
          { once: true }
        );
      }
      if (!audio.paused && playerStore.playing) {
        void videoEl.play().catch(() => {});
      }
      return;
    }
    props.onReady?.(false);
  };

  return (
    <video
      ref={(el) => {
        videoEl = el;
        props.onVideo?.(el);
      }}
      muted
      autoplay
      loop
      playsinline
      preload="auto"
      onEnded={() => {
        if (!videoEl) return;
        videoEl.currentTime = 0;
        if (!audio.paused && playerStore.playing) void videoEl.play().catch(() => {});
      }}
      class={`size-full object-cover transition-transform duration-500 ease-out ${props.class ?? ''}`}
      style={{ transform: barScale() > 1 ? `scale(${barScale().toFixed(3)})` : undefined }}
      onLoadedMetadata={() => {
        const target = audio.currentTime || 0;
        if (target > 0.3) {
          lastSeekAt = performance.now();
          try {
            videoEl.currentTime = target;
          } catch {}
        }
      }}
      onLoadedData={markReady}
      onCanPlay={markReady}
      onPlaying={markReady}
      onError={handleError}
    />
  );
}

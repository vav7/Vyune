import { createEffect, onCleanup, onMount } from 'solid-js';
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
  class?: string;
  onReady?: (ready: boolean) => void;
  onVideo?: (el: HTMLVideoElement) => void;
}) {
  let videoEl!: HTMLVideoElement;
  let lastLoadedId: string | null = null;
  let lastSeekAt = 0;
  let recoveredIds = new Set<string>();

  const mvQuery = useQuery(() => ({
    queryKey: ['mv-resolve-v9', props.track.id, props.track.title, (props.track.artists || []).join('|')],
    queryFn: ({ signal }) => api.resolveMv(props.track, signal),
    staleTime: (query) => (query.state.data?.videoId ? 24 * 60 * 60_000 : 30_000),
    retry: false,
  }));

  const videoId = () => mvQuery.data?.videoId ?? null;

  const syncToAudio = (forceSeek = false) => {
    const el = videoEl;
    if (!el || !el.src) return;

    const target = audio.currentTime || 0;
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
    lastLoadedId = id;
    recoveredIds.delete(id);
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

    audio.addEventListener('play', onPlay);
    audio.addEventListener('pause', onPause);
    audio.addEventListener('seeked', onSeeked);
    audio.addEventListener('timeupdate', onTimeUpdate);

    onCleanup(() => {
      audio.removeEventListener('play', onPlay);
      audio.removeEventListener('pause', onPause);
      audio.removeEventListener('seeked', onSeeked);
      audio.removeEventListener('timeupdate', onTimeUpdate);
      if (videoEl) {
        videoEl.pause();
        videoEl.removeAttribute('src');
        videoEl.load();
      }
    });
  });

  const markReady = () => {
    props.onReady?.(true);
    syncToAudio(false);
  };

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
      playsinline
      preload="auto"
      class={`size-full object-cover ${props.class ?? ''}`}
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

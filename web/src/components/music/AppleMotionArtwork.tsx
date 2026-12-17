import { createEffect, createSignal, onCleanup, Show } from 'solid-js';
import { useQuery } from '@tanstack/solid-query';
import type { Track } from '@/lib/types';
import { api } from '@/lib/api';
import { attachHlsClip, type ClipHandle } from '@/lib/hlsClip';
import { playerStore } from '@/store/player';
import { useTier } from '@/lib/perf';

interface AppleMotionArtworkProps {
  track?: Track;
  srcOverride?: string | null;
  mode?: string;
  banner?: boolean;
  alwaysPlay?: boolean;
  onVideo?: (video: HTMLVideoElement | null) => void;
  onAspect?: (aspect: number) => void;
  onReady?: (ready: boolean) => void;
  appleOnly?: boolean;
  class?: string;
}

/**
 * Lightweight, premium Apple Motion Artwork player.
 * Plays official animated album art seamlessly stretched to the poster/banner/card container.
 * Zero CPU canvas readbacks, zero 60fps drift overhead, pure hardware-accelerated playback.
 */
export function AppleMotionArtwork(props: AppleMotionArtworkProps) {
  const [wrapEl, setWrapEl] = createSignal<HTMLDivElement | null>(null);
  const [videoEl, setVideoEl] = createSignal<HTMLVideoElement | null>(null);
  const [loaded, setLoaded] = createSignal(false);
  const [inView, setInView] = createSignal(true);
  const [tabVisible, setTabVisible] = createSignal(
    typeof document !== 'undefined' ? document.visibilityState === 'visible' : true,
  );
  const tier = useTier();

  createEffect(() => {
    const onVisibility = () => setTabVisible(document.visibilityState === 'visible');
    document.addEventListener('visibilitychange', onVisibility);
    onCleanup(() => document.removeEventListener('visibilitychange', onVisibility));
  });

  createEffect(() => {
    const container = wrapEl();
    if (!container || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (entry) setInView(entry.isIntersecting);
      },
      { threshold: 0.01 },
    );
    observer.observe(container);
    onCleanup(() => observer.disconnect());
  });

  const motionQuery = useQuery(() => ({
    queryKey: [
      'apple-motion-v2',
      props.track?.id,
      props.track?.title,
      (props.track?.artists || []).join('|'),
      props.track?.album,
    ],
    queryFn: ({ signal }: { signal: AbortSignal }) => api.appleMotion(props.track!, signal),
    staleTime: 24 * 60 * 60_000,
    gcTime: 48 * 60 * 60_000,
    retry: 1,
    enabled: !props.srcOverride && !!props.track?.title,
  }));

  const motionUrl = () => {
    if (props.srcOverride) return props.srcOverride;
    const data = motionQuery.data;
    if (!data) return null;
    return data.url || data.mv?.url || data.mvs?.[0]?.url || null;
  };

  const shouldPlay = () => tabVisible() && inView() && (props.alwaysPlay || playerStore.playing);

  const aspect = () => {
    const data = motionQuery.data;
    if (data?.aspect) return data.aspect;
    return props.banner ? 16 / 9 : 1;
  };

  createEffect(() => {
    const a = aspect();
    if (props.onAspect && a) {
      props.onAspect(a);
    }
  });

  // Attach and control HLS video
  createEffect(() => {
    const el = videoEl();
    const url = motionUrl();
    setLoaded(false);
    props.onReady?.(false);

    if (!el || !url || !tier.motion) {
      props.onVideo?.(null);
      return;
    }

    let handle: ClipHandle | null = null;
    let cancelled = false;

    void attachHlsClip(el, url, { maxBufferLength: 8 }).then((h) => {
      if (cancelled) {
        h?.destroy();
        return;
      }
      handle = h;
      props.onVideo?.(el);
      if (shouldPlay()) {
        el.play().catch(() => {});
      }
    });

    onCleanup(() => {
      cancelled = true;
      handle?.destroy();
      handle = null;
      props.onVideo?.(null);
      props.onReady?.(false);
      el.pause();
    });
  });

  // Sync playback with active audio player or ambient alwaysPlay mode
  createEffect(() => {
    const el = videoEl();
    if (!el) return;
    if (shouldPlay()) {
      el.play().catch(() => {});
    } else {
      el.pause();
    }
  });

  return (
    <Show when={motionUrl() && tier.motion}>
      <div
        ref={setWrapEl}
        class={`relative size-full overflow-hidden ${props.class || ''}`}
        style={props.banner ? { width: '100%', height: '100%' } : undefined}
      >
        <video
          ref={setVideoEl}
          muted
          loop
          playsinline
          preload="auto"
          onLoadedData={() => {
            setLoaded(true);
            props.onReady?.(true);
          }}
          class={`size-full object-cover transition-opacity duration-500 ease-out ${
            loaded() ? 'opacity-100' : 'opacity-0'
          }`}
        />
      </div>
    </Show>
  );
}

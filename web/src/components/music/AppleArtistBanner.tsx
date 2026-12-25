/* AppleArtistBanner.tsx — Detoxed, landscape-only artist hero with cinema transitions.
 *
 * Strict priority (zero square cutouts, zero pixelated avatars):
 *   1. Apple Music wide 16:9 Motion Video (preloads behind its 16:9 preview frame)
 *   2. Apple Music wide editorial banner (aspect >= 1.35, 2048px WebP)
 *   3. YouTube Music landscape header banner (aspect >= 1.5, 2048px)
 *   4. Official YouTube channel banner (uncropped 2048×1152)
 *   5. Atmospheric color wash (ArtworkBackdrop) derived from avatar/square art
 *
 * Transitions are cool, mature, and GPU-composited:
 *   • Decoded double-buffered still crossfade with gentle scale(1.03 → 1) settle
 *   • Smooth 780ms motion video reveal once frames are actively playing
 *   • Never flashes a 1:1 avatar or low-res (<640px) image inside the widescreen hero
 */

import { createEffect, createMemo, createSignal, onCleanup, Show, type JSX } from 'solid-js';
import { Portal } from 'solid-js/web';
import { useQuery } from '@tanstack/solid-query';
import { api, proxiedImg } from '@/lib/api';
import { ArtworkBackdrop } from '@/shell/ArtworkBackdrop';
import { attachHlsClip, type ClipHandle } from '@/lib/hlsClip';
import { useTier } from '@/lib/perf';
import type { AppleArtistArt } from '@/lib/types';

const MIN_BANNER_ASPECT = 1.35;
const MIN_BANNER_WIDTH = 640;
const ART_KEY = 'mc_apple_art_v2:';

const reducedMotion = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null;

function useReducedMotion() {
  const [reduced, setReduced] = createSignal(reducedMotion?.matches ?? false);
  const listener = () => setReduced(reducedMotion?.matches ?? false);
  reducedMotion?.addEventListener('change', listener);
  onCleanup(() => reducedMotion?.removeEventListener('change', listener));
  return reduced;
}

function useTabVisible() {
  const [visible, setVisible] = createSignal(document.visibilityState === 'visible');
  const listener = () => setVisible(document.visibilityState === 'visible');
  document.addEventListener('visibilitychange', listener);
  onCleanup(() => document.removeEventListener('visibilitychange', listener));
  return visible;
}

/** Reject obvious square / tiny avatar URLs (e.g. search-hint thumbnails) before requesting them. */
function isLikelyLandscapeUrl(url?: string | null): boolean {
  if (!url) return false;
  const wh = url.match(/=w(\d+)-h(\d+)/i);
  if (wh) {
    const w = Number(wh[1]);
    const h = Number(wh[2]);
    if (w < MIN_BANNER_WIDTH || h <= 0 || w / h < MIN_BANNER_ASPECT) return false;
    return true;
  }
  const sq = url.match(/=s(\d+)/i);
  if (sq) return false;
  return true;
}

function useMotionClip(source: () => string | null | undefined, active: () => boolean) {
  let handle: ClipHandle | null = null;
  const [element, setElement] = createSignal<HTMLVideoElement | null>(null);

  createEffect(() => {
    const src = source();
    const el = element();
    if (!el || !src) return;
    let cancelled = false;
    void attachHlsClip(el, src, { maxBufferLength: 12 }).then((attached) => {
      if (cancelled) attached?.destroy();
      else handle = attached;
    });
    onCleanup(() => {
      cancelled = true;
      handle?.destroy();
      handle = null;
    });
  });

  createEffect(() => {
    const src = source();
    const el = element();
    if (!el || !src) return;
    if (!active()) {
      el.pause();
      return;
    }
    const play = () => {
      const attempt = el.play();
      if (attempt) attempt.catch(() => undefined);
    };
    play();
    el.addEventListener('loadeddata', play);
    onCleanup(() => el.removeEventListener('loadeddata', play));
  });

  return { element, setElement };
}

interface BannerProps {
  name: string;
  /** YouTube Music landscape header banner (never assumed landscape without checking). */
  thumb?: string | null;
  /** Uncropped 16:9 official YouTube channel banner backup. */
  channelBanner?: string | null;
  /** Square profile avatar used solely for background color mood when no wide banner exists. */
  avatar?: string | null;
  subtitle?: string | null;
  actions?: JSX.Element;
  onMotionVideo?: (video: HTMLVideoElement | null) => void;
  onPalette?: (palette: { artwork: string | null }) => void;
}

function readStoredArt(name: string): { art: AppleArtistArt; at: number } | null {
  try {
    const raw = localStorage.getItem(ART_KEY + name.toLowerCase());
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { art: AppleArtistArt; at: number };
    return Date.now() - parsed.at < 24 * 3600_000 && parsed.art && !parsed.art.transient ? parsed : null;
  } catch {
    return null;
  }
}

function writeStoredArt(name: string, art: AppleArtistArt) {
  try {
    if (art && !art.transient) localStorage.setItem(ART_KEY + name.toLowerCase(), JSON.stringify({ art, at: Date.now() }));
  } catch {
    /* storage full or unavailable */
  }
}

export function AppleArtistBanner(props: BannerProps) {
  const name = () => props.name;
  const reduced = useReducedMotion();
  const tier = useTier();
  const still = () => reduced() || !tier.motion;
  const tabVisible = useTabVisible();

  const stored = createMemo(() => readStoredArt(name()));
  const query = useQuery(() => ({
    queryKey: ['apple-art-v2', name()],
    queryFn: async () => {
      const fresh = await api.appleArtist(name());
      writeStoredArt(name(), fresh);
      return fresh;
    },
    initialData: () => stored()?.art,
    initialDataUpdatedAt: () => stored()?.at,
    staleTime: (q) => (q.state.data?.transient ? 0 : 24 * 3600_000),
    refetchInterval: (q) => (q.state.data?.transient ? 5_000 : false),
    refetchIntervalInBackground: false,
    retry: false,
    enabled: !!name(),
  }));

  const art = () => query.data;
  const motionSource = () => art()?.wideMotion ?? null;
  const clip = useMotionClip(() => (still() ? null : motionSource()), () => tabVisible() && !still());
  const video = clip.element;

  const [motionReady, setMotionReady] = createSignal(false);
  const [stillsGone, setStillsGone] = createSignal(false);
  const [rejectedUrls, setRejectedUrls] = createSignal<string[]>([]);
  const [loadedUrl, setLoadedUrl] = createSignal<string | null>(null);

  const rejectUrl = (url: string) => {
    setRejectedUrls((prev) => (prev.includes(url) ? prev : [...prev, url]));
  };

  createEffect(() => {
    name();
    setRejectedUrls([]);
    setLoadedUrl(null);
  });

  createEffect(() => {
    motionSource();
    still();
    setMotionReady(false);
    setStillsGone(false);
  });

  // Once the 16:9 motion clip is smoothly playing and crossfaded in, retire the still layer.
  createEffect(() => {
    if (!motionReady()) return;
    const timer = window.setTimeout(() => setStillsGone(true), 950);
    onCleanup(() => window.clearTimeout(timer));
  });

  createEffect(() => {
    props.onMotionVideo?.(motionReady() && video() ? video() : null);
    onCleanup(() => props.onMotionVideo?.(null));
  });

  // Strictly ordered, landscape-only banner candidate list.
  const candidates = createMemo(() => {
    const a = art();
    const list: string[] = [];
    const push = (url?: string | null, aspect?: number | null) => {
      if (!url) return;
      if (aspect != null && aspect > 0 && aspect < MIN_BANNER_ASPECT) return;
      if (!isLikelyLandscapeUrl(url)) return;
      if (!list.includes(url)) list.push(url);
    };

    // 1. Apple Music 16:9 preview frame when motion clip exists (guarantees pixel-matched fade into video)
    if (motionSource() && !still()) {
      push(a?.widePreview, 16 / 9);
    }
    // 2. Apple Music wide editorial banner
    push(a?.wide, a?.wideAspect ?? null);
    push(a?.banner, a?.bannerAspect ?? null);
    push(a?.widePreview, 16 / 9);
    // 3. YouTube Music landscape header banner
    push(props.thumb, null);
    // 4. Official YouTube channel uncropped 16:9 banner
    push(props.channelBanner, 16 / 9);

    const rejected = new Set(rejectedUrls());
    return list.filter((u) => !rejected.has(u));
  });

  const activeBanner = () => candidates()[0] ?? null;
  const bannerImg = () => (activeBanner() ? proxiedImg(activeBanner()!) : null);
  const bannerIsLoaded = () => !!bannerImg() && loadedUrl() === bannerImg();

  // Colour mood source for page background (square/avatar is great for colour sampling, never for hero rendering).
  const paletteSource = () =>
    activeBanner() || art()?.square || props.thumb || props.avatar || null;

  createEffect(() => {
    props.onPalette?.({ artwork: paletteSource() });
  });

  const poster = () => (art()?.widePreview ? proxiedImg(art()!.widePreview!) : bannerImg());
  const logo = () => (art()?.logo ? proxiedImg(art()!.logo!) : null);
  const displayName = () => art()?.name || name();
  const background = () => art()?.background ?? null;

  const isMotion = () => !!(motionSource() && !still() && motionReady());
  const planeEl = () => (typeof document !== 'undefined' ? document.getElementById('artist-plane') : null);

  return (
    <header
      class="artist-banner relative transition-[height] duration-[700ms] ease-[cubic-bezier(0.22,1,0.36,1)]"
      data-apple-banner={art() ? true : undefined}
      data-motion={isMotion() ? 'true' : undefined}
      style={{
        height: isMotion() ? '100dvh' : 'clamp(500px, 74vh, 780px)',
      }}
    >
      <Show when={planeEl()}>
        {(mount) => (
          <Portal mount={mount()}>
            <div class="absolute inset-0 overflow-hidden bg-[#08080a]">
              {/* Always-soft atmospheric wash derived from palette art: zero blank flash while HD loads,
                  and a mature editorial hero when an artist has no landscape banner at all. */}
              <Show when={!stillsGone() && paletteSource()}>
                {(colorArt) => (
                  <div
                    class={`absolute inset-0 transition-opacity duration-[850ms] ease-[cubic-bezier(0.22,1,0.36,1)] ${
                      bannerIsLoaded() ? 'opacity-0' : 'opacity-100'
                    }`}
                  >
                    <ArtworkBackdrop artworkUrl={colorArt()} variant="inline" />
                  </div>
                )}
              </Show>

              {/* Strictly landscape, high-res banner with smooth cinematic crossfade & subtle settle */}
              <Show when={!stillsGone() && activeBanner() && bannerImg()}>
                {(src) => (
                  <img
                    src={src()}
                    alt=""
                    referrerPolicy="no-referrer"
                    decoding="async"
                    fetchpriority="high"
                    class={`absolute inset-0 z-[1] size-full object-cover object-[center_28%] will-change-[transform,opacity] transition-[opacity,transform] duration-[720ms] ease-[cubic-bezier(0.22,1,0.36,1)] ${
                      bannerIsLoaded() ? 'opacity-100 scale-100' : 'opacity-0 scale-[1.035]'
                    }`}
                    onLoad={(e) => {
                      const img = e.currentTarget;
                      const raw = activeBanner();
                      if (
                        raw &&
                        (img.naturalWidth < MIN_BANNER_WIDTH ||
                          img.naturalHeight <= 0 ||
                          img.naturalWidth / img.naturalHeight < MIN_BANNER_ASPECT)
                      ) {
                        rejectUrl(raw);
                        return;
                      }
                      setLoadedUrl(src());
                    }}
                    onError={() => {
                      const raw = activeBanner();
                      if (raw) rejectUrl(raw);
                    }}
                  />
                )}
              </Show>

              {/* Apple Music 16:9 motion video: glides in smoothly over its pixel-matched preview frame */}
              <Show when={motionSource() && !still()}>
                <video
                  ref={clip.setElement}
                  poster={poster() ?? undefined}
                  muted
                  loop
                  playsinline
                  autoplay
                  preload="auto"
                  aria-hidden="true"
                  class={`absolute inset-0 z-[3] size-full object-cover object-[center_28%] will-change-[transform,opacity] transition-[opacity,transform] duration-[780ms] ease-[cubic-bezier(0.22,1,0.36,1)] ${
                    motionReady() ? 'opacity-100 scale-100' : 'opacity-0 scale-[1.025]'
                  }`}
                  onPlaying={() => setMotionReady(true)}
                  onCanPlay={(e) => {
                    if (tabVisible() && !still()) e.currentTarget.play().catch(() => undefined);
                  }}
                  onError={() => setMotionReady(false)}
                />
              </Show>
            </div>
          </Portal>
        )}
      </Show>

      {/* Artist signature logo / title + action buttons */}
      <div
        class={`absolute inset-x-0 z-[4] flex flex-wrap items-center justify-between gap-4 px-(--body-gutter) max-sm:flex-col max-sm:items-start hero-name transition-[bottom] duration-[700ms] ease-[cubic-bezier(0.22,1,0.36,1)] ${
          isMotion() ? 'bottom-[max(15%,104px)]' : 'bottom-[8%]'
        }`}
      >
        <div class="artist-credit min-w-0">
          <Show when={logo()}>
            {(logoSrc) => (
              <img
                src={logoSrc()}
                alt={displayName()}
                referrerPolicy="no-referrer"
                decoding="async"
                class="max-h-[clamp(58px,9vw,138px)] max-w-[min(72vw,680px)] object-contain object-left [filter:drop-shadow(0_4px_22px_rgba(0,0,0,0.6))]"
                style={art()?.logoAspect ? { 'aspect-ratio': String(art()!.logoAspect!) } : undefined}
              />
            )}
          </Show>
          <Show when={!logo()}>
            <h1 class="text-[clamp(36px,4.8vw,72px)] leading-[1.03] font-bold tracking-[-0.045em] text-white [text-shadow:0_2px_22px_rgba(0,0,0,0.45)]">
              {displayName()}
            </h1>
          </Show>
          <Show when={props.subtitle}>
            <small class="mt-2 block text-[14px] text-white/90 [text-shadow:0_1px_6px_rgba(0,0,0,0.55)]">
              {props.subtitle}
            </small>
          </Show>
        </div>
        <Show when={props.actions}>
          <div class="artist-actions flex flex-none items-center gap-2.5">
            {props.actions}
          </div>
        </Show>
      </div>

      <Show when={background()}>
        <style>{`[data-apple-banner]{--apple-art-bg:${background()}}`}</style>
      </Show>
    </header>
  );
}

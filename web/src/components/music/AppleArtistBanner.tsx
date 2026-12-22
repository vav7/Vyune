/* AppleArtistBanner.tsx — Apple's own artist banner, made big.
 *
 * What an Apple Music artist page wears: a wide hero that fills the top of the
 * page, the artist's title logo typeset over it, and for many artists a
 * looping 16:9 motion clip that stands in for the still.
 *
 * The motion is shown whole: the band keeps the clip's own 16:9 shape (capped
 * to the screen's height), the name or logo stays pinned at the bottom-left
 * above the video, and the bottom edge dissolves into the page. When the clip
 * is playing it is also handed to the page (`onMotionVideo`), which frosts a
 * blurred copy of it behind everything — the old stills and their colour
 * washes are dropped the moment it is on screen.
 *
 * Fallback order when Apple has less: wide still → the clip's preview frame →
 * the YouTube Music artist picture.
 */

import { createEffect, createMemo, createSignal, onCleanup, Show, type JSX } from 'solid-js';
import { Portal } from 'solid-js/web';
import { useQuery } from '@tanstack/solid-query';
import { api, proxiedImg } from '@/lib/api';
import { ArtworkBackdrop } from '@/shell/ArtworkBackdrop';
import { attachHlsClip, type ClipHandle } from '@/lib/hlsClip';
import { useTier } from '@/lib/perf';
import type { AppleArtistArt } from '@/lib/types';

const reducedMotion = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null;

function useReducedMotion() {
  const [reduced, setReduced] = createSignal(reducedMotion?.matches ?? false);
  const listener = () => setReduced(reducedMotion?.matches ?? false);
  reducedMotion?.addEventListener('change', listener);
  onCleanup(() => reducedMotion?.removeEventListener('change', listener));
  return reduced;
}

/** The tab being in front is all the clip needs: it also feeds the page's frosted background. */
function useTabVisible() {
  const [visible, setVisible] = createSignal(document.visibilityState === 'visible');
  const listener = () => setVisible(document.visibilityState === 'visible');
  document.addEventListener('visibilitychange', listener);
  onCleanup(() => document.removeEventListener('visibilitychange', listener));
  return visible;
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
  /** The YouTube Music artist picture: the fallback banner. */
  thumb?: string | null;
  /** Optional subtitle (e.g. monthly listeners / subscribers). */
  subtitle?: string | null;
  /** Optional action buttons rendered on the hero bar (Info, Play, Favorite). */
  actions?: JSX.Element;
  /** Called with the playing clip once it is on screen, and null when it goes. */
  onMotionVideo?: (video: HTMLVideoElement | null) => void;
  /** The artwork the page's colour should follow while no motion is playing. */
  onPalette?: (palette: { artwork: string | null }) => void;
}

const ART_KEY = 'mc_apple_art_v1:';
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
    /* storage can be full or unavailable */
  }
}

export function AppleArtistBanner(props: BannerProps) {
  const name = () => props.name;
  const thumb = () => props.thumb;
  const reduced = useReducedMotion();
  const tier = useTier();
  const still = () => reduced() || !tier.motion;
  const tabVisible = useTabVisible();
  // A repeat visit starts from what the last one found (kept on this device for a day),
  // so the banner and its clip are asked for at once instead of after a round trip.
  const stored = createMemo(() => readStoredArt(name()));
  const query = useQuery(() => ({
    queryKey: ['apple-art', name()],
    queryFn: async () => {
      const fresh = await api.appleArtist(name());
      writeStoredArt(name(), fresh);
      return fresh;
    },
    initialData: () => stored()?.art,
    initialDataUpdatedAt: () => stored()?.at,
    staleTime: (query) => (query.state.data?.transient ? 0 : 24 * 3600_000),
    refetchInterval: (query) => (query.state.data?.transient ? 5_000 : false),
    refetchIntervalInBackground: false,
    retry: false,
    enabled: !!name(),
  }));

  const art = () => query.data;
  const wideClip = () => !!art()?.wideMotion;
  const motionSource = () => art()?.wideMotion ?? art()?.motion ?? null;
  const clip = useMotionClip(() => still() ? null : motionSource(), () => tabVisible() && !still());
  const video = clip.element;
  const [motionReady, setMotionReady] = createSignal(false);
  const [stillsGone, setStillsGone] = createSignal(false);

  createEffect(() => {
    motionSource();
    still();
    setMotionReady(false);
    setStillsGone(false);
  });

  // Once the clip is truly playing, the stills have done their job: let the
  // crossfade finish, then stop drawing them at all.
  createEffect(() => {
    if (!motionReady()) return;
    const timer = window.setTimeout(() => setStillsGone(true), 1600);
    onCleanup(() => window.clearTimeout(timer));
  });

  createEffect(() => {
    props.onMotionVideo?.(motionReady() && video() ? video() : null);
    onCleanup(() => props.onMotionVideo?.(null));
  });

  // Fast, single HD WebP/high-res banner — no slow multi-image blurry slideshow.
  const wideSource = () => {
    const value = art();
    const banner = value?.banner || value?.wide || null;
    const aspect = value?.bannerAspect || value?.wideAspect || 0;
    if (banner && aspect >= 1.35) return banner;
    if (value?.widePreview) return value.widePreview;
    return null;
  };
  const ytLandscape = () => {
    const raw = thumb();
    if (!raw) return null;
    // YouTube banner URLs with wide dimensions (=w1920-h800...) stay landscape HD
    if (/=w\d+-h\d+/i.test(raw)) {
      const m = raw.match(/=w(\d+)-h(\d+)/i);
      if (m && Number(m[1]) / Math.max(1, Number(m[2])) >= 1.35) return raw;
    }
    return null;
  };
  const primaryBanner = () => wideSource() || ytLandscape() || art()?.banner || thumb() || art()?.square || art()?.hero || null;
  const hasWide = () => !!(wideSource() || ytLandscape());
  const bannerImg = () => (primaryBanner() ? proxiedImg(primaryBanner()!) : null);

  const background = () => art()?.background ?? null;
  const paletteSource = () => primaryBanner() || null;
  createEffect(() => {
    props.onPalette?.({ artwork: paletteSource() });
  });

  const posterSource = () => art()?.widePreview || art()?.preview || primaryBanner();
  const poster = () => (posterSource() ? proxiedImg(posterSource()!) : null);
  const logo = () => (art()?.logo ? proxiedImg(art()!.logo!) : null);
  const displayName = () => art()?.name || name();

  const isMotion = () => !!(motionSource() && !still() && motionReady());
  const planeEl = () => (typeof document !== 'undefined' ? document.getElementById('artist-plane') : null);

  return (
    <header
      class="artist-banner relative"
      data-apple-banner={art() ? true : undefined}
      data-motion={isMotion() ? 'true' : undefined}
      style={{
        height: isMotion() ? '100dvh' : 'clamp(500px, 74vh, 780px)',
      }}
    >
      {/* Portal hero image & motion video into #artist-plane so it spans edge-to-edge under the sidebar */}
      <Show when={planeEl()}>
        {(mount) => (
          <Portal mount={mount()}>
            <div class="absolute inset-0 hero-settle">
              <Show when={!stillsGone() && bannerImg()}>
                {(src) => (
                  <>
                    <Show when={!hasWide()}>
                      <ArtworkBackdrop artworkUrl={primaryBanner()!} variant="inline" />
                    </Show>
                    <img
                      src={src()}
                      alt=""
                      referrerPolicy="no-referrer"
                      decoding="async"
                      fetchpriority="high"
                      class={`absolute inset-0 z-[1] size-full transition-opacity duration-500 ${
                        hasWide() ? 'object-cover object-[center_32%]' : 'object-contain object-center'
                      }`}
                    />
                  </>
                )}
              </Show>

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
                  class={`absolute inset-0 z-[3] size-full ${wideClip() ? 'object-cover object-[center_32%]' : 'object-contain object-center'} transition-opacity duration-[450ms] ease-out ${motionReady() ? 'opacity-100' : 'opacity-0'}`}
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

      {/* Centered artist signature logo / name + exact 3 circular action buttons */}
      <div
        class={`absolute inset-x-0 z-[4] flex flex-wrap items-center justify-between gap-4 px-(--body-gutter) max-sm:flex-col max-sm:items-start hero-name ${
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

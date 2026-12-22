import { Maximize, Maximize2, Minimize, Minimize2 } from 'lucide-solid';
import { Icon } from '@/components/icons/Icon';
import { useQuery } from '@tanstack/solid-query';
import { createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show } from 'solid-js';
import { useLocation } from '@solidjs/router';
import {
  BackwardIcon,
  ForwardIcon,
  LyricsActiveIcon,
  LyricsIcon,
  RepeatIcon,
  RepeatOneIcon,
  ShuffleIcon,
} from '@/components/icons/Transport';
import { PlayPause } from '@/components/icons/PlayPause';
import { Artwork } from '@/components/music/Artwork';
import { Marquee } from '@/components/music/Marquee';
import { SongTitle } from '@/components/music/SongTitle';
import { ExplicitBadge } from '@/components/music/ExplicitBadge';
import { FavoriteButton } from '@/components/music/FavoriteButton';
import { albumHref, artistLink } from '@/components/music/links';
import { AppleMotionArtwork } from '@/components/music/AppleMotionArtwork';
import { OfficialMvPlayer } from '@/components/music/OfficialMvPlayer';
import { artModeStore } from '@/store/artMode';
import { ArtVolume } from './ArtControls';
import { PlayerMenu } from './PlayerMenu';
import { PrefetchLink } from '@/components/PrefetchLink';
import { api } from '@/lib/api';
import { isVideoThumbnail } from '@/lib/artwork';
import { cleanArtistDisplay } from '@/lib/artistCredits';
import { posterCandidates, thumbCandidates, getTrackDirection, playerStore } from '@/store/player';
import { LyricsPanel, LyricPreview, LyricsProviderButton } from './LyricsPanel';
import { ArtworkBackdrop } from './ArtworkBackdrop';
import { UpNext } from './UpNext';
import { useScrubber } from './useScrubber';
import { useSongTint } from '@/lib/useSongTint';
import { takePosterFlipRect } from '@/lib/posterMorph';

/** Mirrors the already-playing background MV <video> into the 16:9 Lyrics-mode mini-player with zero extra network or decode cost. */
function MvMirrorCanvas(props: { video: HTMLVideoElement | null; barScale?: number }) {
  let canvas!: HTMLCanvasElement;
  createEffect(() => {
    const vid = props.video;
    if (!vid || !canvas) return;
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) return;

    let stopped = false;
    let rafId = 0;
    let vfcId = 0;
    const hasVfc = typeof (vid as HTMLVideoElement & { requestVideoFrameCallback?: unknown }).requestVideoFrameCallback === 'function';

    const drawFrame = () => {
      if (stopped) return;
      const vw = vid.videoWidth;
      const vh = vid.videoHeight;
      if (vid.readyState >= 2 && vw > 0 && vh > 0) {
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const cw = Math.max(1, Math.round(canvas.clientWidth * dpr));
        const ch = Math.max(1, Math.round(canvas.clientHeight * dpr));
        if (canvas.width !== cw || canvas.height !== ch) {
          canvas.width = cw;
          canvas.height = ch;
        }
        const zoom = Math.max(1, props.barScale ?? 1);
        const scale = Math.max(cw / vw, ch / vh) * zoom;
        const sw = cw / scale;
        const sh = ch / scale;
        const sx = (vw - sw) * 0.5;
        const sy = (vh - sh) * 0.5;
        ctx.drawImage(vid, sx, sy, sw, sh, 0, 0, cw, ch);
      }
    };

    const draw = () => {
      drawFrame();
      schedule();
    };

    const schedule = () => {
      if (stopped) return;
      if (hasVfc && !vid.paused) {
        vfcId = (vid as HTMLVideoElement & { requestVideoFrameCallback: (cb: () => void) => number }).requestVideoFrameCallback(draw);
      } else if (!vid.paused) {
        rafId = requestAnimationFrame(draw);
      }
    };

    const onWake = () => {
      if (!rafId && !vfcId) draw();
    };

    const ro = new ResizeObserver(drawFrame);
    ro.observe(canvas);
    vid.addEventListener('play', onWake);
    vid.addEventListener('seeked', drawFrame);
    vid.addEventListener('loadeddata', drawFrame);
    draw();

    onCleanup(() => {
      stopped = true;
      ro.disconnect();
      if (rafId) cancelAnimationFrame(rafId);
      if (vfcId && typeof (vid as HTMLVideoElement & { cancelVideoFrameCallback?: (id: number) => void }).cancelVideoFrameCallback === 'function') {
        (vid as HTMLVideoElement & { cancelVideoFrameCallback: (id: number) => void }).cancelVideoFrameCallback(vfcId);
      }
      vid.removeEventListener('play', onWake);
      vid.removeEventListener('seeked', drawFrame);
      vid.removeEventListener('loadeddata', drawFrame);
    });
  });

  return <canvas ref={canvas} class="size-full block" aria-hidden="true" />;
}

/** Whether the browser is in its own full-screen mode. */
function useBrowserFullScreen() {
  const [full, setFull] = createSignal(document.fullscreenElement !== null);
  const listener = () => setFull(document.fullscreenElement !== null);
  document.addEventListener('fullscreenchange', listener);
  onCleanup(() => document.removeEventListener('fullscreenchange', listener));
  return full;
}

/** The seek line under the track's names: thicker on hover, with the times beneath its ends. */
function Scrubber(props: { cinema?: boolean }) {
  const { setBarRef, setElapsedRef, setRemainingRef, dragging, handlers } = useScrubber();
  return (
    <div class="group/scrub" data-dragging={dragging() || undefined}>
      {/* A taller hit area than the line it carries; --progress sits here so both track & thumb read it. */}
      <div
        ref={setBarRef}
        class={`group/hit relative flex ${props.cinema ? 'h-6' : 'h-5'} cursor-pointer touch-none items-center [--progress:0]`}
        {...handlers}
      >
        <div
          class={`vy-scrub-track relative ${props.cinema ? 'h-3 bg-white/22' : 'h-2.5 bg-white/15'} flex-1 overflow-hidden rounded-[999px] backdrop-blur-md shadow-[inset_0_1px_1px_rgba(0,0,0,0.4)]`}
          aria-hidden="true"
        >
          <div class="size-full origin-left scale-x-(--progress) bg-gradient-to-r from-white/90 via-white to-white shadow-[0_0_16px_rgba(255,255,255,0.75)]" />
        </div>
        <span class="vy-scrub-thumb" aria-hidden="true" />
      </div>
      <div class={`mt-1 flex justify-between type-[600_12px/15px] tabular-nums ${props.cinema ? 'text-white/80' : 'text-tertiary'}`}>
        <span ref={setElapsedRef} />
        <span ref={setRemainingRef} />
      </div>
    </div>
  );
}

// The transport's three kinds of control; the glass itself lives in styles/glass.css.
const toggleBtn = 'fs-key';
const skip = 'fs-skip';

/** Shuffle, previous, play/pause, next, repeat. No volume: the pill keeps that. */
function Transport() {
  const hasTrack = () => playerStore.current !== null;
  const playing = () => playerStore.playing || playerStore.loading;
  const hasNext = () => playerStore.index + 1 < playerStore.queue.length || playerStore.repeat !== 0 || playerStore.index >= 0;

  return (
    <div class="mx-auto mt-[clamp(8px,1.6vh,16px)] mb-0 flex h-13 w-[min(100%,315px)] items-center justify-between">
      <button class={toggleBtn} aria-label="Shuffle" aria-pressed={playerStore.shuffle} onClick={() => playerStore.toggleShuffle()}>
        <ShuffleIcon size={30} />
      </button>
      <button class={skip} disabled={!hasTrack()} aria-label="Previous" onClick={() => playerStore.prev(false)}>
        <BackwardIcon size={40} />
      </button>
      <button
        class="fs-puck glance"
        data-glint
        disabled={!hasTrack()}
        aria-label={playing() ? 'Pause' : 'Play'}
        onClick={() => playerStore.toggle()}
      >
        <PlayPause playing={playing()} size={42} />
      </button>
      <button class={skip} disabled={!hasTrack() || !hasNext()} aria-label="Next" onClick={() => playerStore.next(false)}>
        <ForwardIcon size={40} />
      </button>
      <button
        class={toggleBtn}
        aria-label={playerStore.repeat === 2 ? 'Repeat one' : playerStore.repeat === 1 ? 'Repeat all' : 'Repeat'}
        aria-pressed={playerStore.repeat !== 0}
        onClick={() => playerStore.cycleRepeat()}
      >
        <Show when={playerStore.repeat === 2} fallback={<RepeatIcon size={30} />}>
          <RepeatOneIcon size={30} class="vy-repeat-one" />
        </Show>
      </button>
    </div>
  );
}

// Browser full screen and the column toggles, in the corners: small glass chips above stage/MV layers.
const chrome = 'fs-chip absolute z-[25]';

/** The artists, each name its own link where the catalogue linked one. */
function Credits() {
  const current = () => playerStore.current;
  const rawArtists = () => {
    const c = current();
    if (!c) return [];
    const fromArtists = (c.artists || []).map(cleanArtistDisplay).filter(Boolean);
    if (fromArtists.length === 1 && (c.artistIds?.length ?? 0) <= 1 && /[,&]|\b(?:feat|ft)\.?\b/i.test(fromArtists[0]!)) {
      const split = fromArtists[0]!
        .split(/\s*(?:,|&|\b(?:feat|ft|featuring)\.?\b)\s*/i)
        .map(cleanArtistDisplay)
        .filter(Boolean);
      if (split.length > 1) return split;
    }
    if (fromArtists.length > 0) return fromArtists;
    const cleanChan = cleanArtistDisplay(c.channel || '');
    if (cleanChan) return [cleanChan];
    return ['Artist unavailable'];
  };
  const artistIds = () => playerStore.current?.artistIds || [];

  return (
    <For each={rawArtists()}>
      {(artist, i) => {
        const id = artistIds()[i()];
        const href = () => artistLink(id, artist);
        const total = rawArtists().length;
        const isLast = () => i() === total - 1;
        const isSecondToLast = () => i() === total - 2;
        return (
          <span>
            <Show when={href()} fallback={<span>{artist}</span>}>
              <PrefetchLink class="hover:underline" to={href()!} hint={{ title: artist }}>
                {artist}
              </PrefetchLink>
            </Show>
            <Show when={!isLast()}>
              <span>{total === 2 || isSecondToLast() ? ' & ' : ', '}</span>
            </Show>
          </span>
        );
      }}
    </For>
  );
}

/** The sheet's own motion. Decelerating on the way in, the iOS sheet curve on the way out. */
const EASE_IN = 'cubic-bezier(0.16, 1, 0.3, 1)';
const EASE_OUT = 'cubic-bezier(0.32, 0.72, 0, 1)';
const ENTER_MS = 520;
const EXIT_MS = 400;
const reducedMotion = () => matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

/**
 * The full-screen player (report §7): the artwork on the left with the
 * track's names, the seek line and the transport under it; the lyrics, the
 * same lyrics panel as the side panel's, on the right; all over a mesh
 * gradient of the artwork's colours. Without lyrics, the artwork column sits
 * in the middle on its own, as Apple's does.
 *
 * Lifecycle: the Layout keeps this mounted while `playerStore.fullscreen` is
 * true *and* for the length of the exit animation, then calls `onExited`.
 * Every way out (Escape, the handle, a pull, a link, an empty queue) simply
 * clears `fullscreen`; the exit below is the only place that animates it.
 * Only `transform` and `opacity` are animated, so the sheet stays on the
 * compositor, and the page behind it is never touched.
 */
export function FullScreenPlayer(props: { onExited: () => void }) {
  const location = useLocation();
  const openedAt = location.pathname;
  const [panel, setPanel] = createSignal<'lyrics' | 'queue' | null>(null);
  const showLyricsState = () => panel() === 'lyrics';
  const browserFullScreen = useBrowserFullScreen();
  const [idle, setIdle] = createSignal(false);
  // True once the sheet has finished arriving: the heavy extras (the motion
  // clip, its frosted copy) wait for it so the slide itself never competes.
  const [settled, setSettled] = createSignal(false);
  // The playing song's motion artwork, once it is on screen: the backdrop frosts a copy of it.
  const [motionVideo, setMotionVideo] = createSignal<HTMLVideoElement | null>(null);
  const [mvReady, setMvReady] = createSignal(false);
  const [mvBarScale, setMvBarScale] = createSignal(1);
  const [cinemaLyrics, setCinemaLyrics] = createSignal(true);
  const [stageRect, setStageRect] = createSignal<{ top: number; left: number; width: number; height: number } | null>(null);
  const [lyricsMorph, setLyricsMorph] = createSignal<'expanding' | 'collapsing' | null>(null);
  const [morphFrom, setMorphFrom] = createSignal<{ top: number; left: number; width: number; height: number; radius: string } | null>(null);
  const [morphTo, setMorphTo] = createSignal<{ top: number; left: number; width: number; height: number; radius: string } | null>(null);
  const [morphActive, setMorphActive] = createSignal(false);
  let morphTimer = 0;
  let morphRaf = 0;
  const tint = useSongTint();

  let close!: HTMLButtonElement;
  let rootRef!: HTMLDivElement;
  let posterRef: HTMLDivElement | undefined;
  let holoRaf = 0;
  let holoTx = 0;
  let holoTy = 0;
  let holoTa = 0;
  let holoCx = 0;
  let holoCy = 0;
  let holoCa = 0;
  let motion: Animation | null = null;
  let dragStartY: number | null = null;
  let dragged = false;
  let pull = 0;
  let velocity = 0;
  let lastY = 0;
  let lastT = 0;
  // Whether this player put the page in the browser's full screen, so closing it leaves it again.
  let enteredBrowserFullScreen = false;
  let disposed = false;

  const catalogArtwork = useQuery(() => ({
    queryKey: ['catalog-artwork', playerStore.current?.id],
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      playerStore.current ? api.artwork(playerStore.current, signal) : Promise.resolve({ thumb: null }),
    enabled:
      !!playerStore.current &&
      playerStore.current.source === 'yt' &&
      (!playerStore.current.thumb || isVideoThumbnail(playerStore.current.thumb) || !!playerStore.current.isUpload),
    staleTime: 24 * 60 * 60 * 1000,
    retry: false,
  }));

  /** What the sheet looks like right now, mid-animation or mid-drag. */
  const snapshot = (): Keyframe => {
    const style = getComputedStyle(rootRef);
    return { transform: style.transform === 'none' ? 'translate3d(0,0,0)' : style.transform, opacity: style.opacity };
  };

  /** The sheet has arrived: drop the animation so it rests in its natural style, with no transform left on it. */
  const rest = (animation: Animation) => {
    animation.cancel();
    if (motion === animation) motion = null;
    rootRef.style.transform = '';
    rootRef.style.opacity = '';
  };

  const run = (frames: Keyframe[], duration: number, easing: string) => {
    motion?.cancel();
    rootRef.style.transform = '';
    motion = rootRef.animate(frames, { duration: reducedMotion() ? 1 : duration, easing, fill: 'both' });
    return motion;
  };

  const enter = () => {
    if (!rootRef?.isConnected) return;
    const from: Keyframe = motion ? snapshot() : { transform: 'translate3d(0, 5%, 0) scale(0.972)', opacity: 0 };
    rootRef.style.pointerEvents = '';
    const animation = run([from, { transform: 'translate3d(0,0,0) scale(1)', opacity: 1 }], ENTER_MS, EASE_IN);

    const flipFrom = takePosterFlipRect();
    if (flipFrom && posterRef?.isConnected && !reducedMotion()) {
      const dest = posterRef.getBoundingClientRect();
      if (dest.width > 0 && dest.height > 0) {
        const dx = flipFrom.left + flipFrom.width / 2 - (dest.left + dest.width / 2);
        const dy = flipFrom.top + flipFrom.height / 2 - (dest.top + dest.height / 2);
        const scale = flipFrom.width / dest.width;
        posterRef.animate(
          [
            { transform: `translate3d(${dx}px, ${dy}px, 0) scale(${scale})` },
            { transform: 'translate3d(0, 0, 0) scale(1)' },
          ],
          { duration: 420, easing: 'cubic-bezier(0.32, 0.72, 0, 1)', fill: 'both' },
        );
      }
    }

    setSettled(false);
    animation.finished.then(
      () => {
        if (disposed || !playerStore.fullscreen) return;
        // Let the arrival paint before the extras mount.
        requestAnimationFrame(() => setSettled(true));
        rest(animation);
      },
      () => undefined,
    );
  };

  const exit = () => {
    // Nothing on screen to slide away (the queue ended and the sheet is already gone).
    if (!rootRef?.isConnected) return props.onExited();
    const from = snapshot();
    rootRef.style.pointerEvents = 'none';
    const animation = run(
      [
        { ...from, offset: 0 },
        { opacity: from.opacity, offset: 0.45 },
        { transform: 'translate3d(0, 100%, 0) scale(0.95)', opacity: 0, offset: 1 },
      ],
      EXIT_MS,
      EASE_OUT,
    );
    animation.finished.then(
      () => {
        if (!disposed && !playerStore.fullscreen) props.onExited();
      },
      () => undefined,
    );
  };

  /** A pull that was not far enough: the sheet springs back from wherever it was let go. */
  const settleBack = () => {
    const from = snapshot();
    run([from, { transform: 'translate3d(0,0,0) scale(1)', opacity: 1 }], 360, EASE_IN)
      .finished.then(
        () => {
          if (disposed || !playerStore.fullscreen) return;
          if (motion) rest(motion);
        },
        () => undefined,
      );
  };

  const dismiss = () => playerStore.setFullscreen(false);

  onMount(() => {
    enter();
    onCleanup(() => {
      disposed = true;
      motion?.cancel();
    });
  });
  // Closing plays the exit; a reopen during it slides the sheet back in from wherever it is.
  createEffect(
    on(
      () => playerStore.fullscreen,
      (open) => (open ? enter() : exit()),
      { defer: true },
    ),
  );

  onMount(() => {
    const page = document.getElementById('scrollable-page');
    const previousOverflow = page?.style.overflowY ?? '';
    if (page) page.style.overflowY = 'hidden';
    onCleanup(() => {
      if (page) page.style.overflowY = previousOverflow;
    });
  });

  onMount(() => {
    let timer = 0;
    const wake = () => {
      if (idle()) setIdle(false);
      clearTimeout(timer);
      timer = window.setTimeout(() => setIdle(true), 2600);
    };
    wake();
    const events: (keyof WindowEventMap)[] = ['pointermove', 'pointerdown', 'keydown', 'wheel', 'touchstart'];
    for (const name of events) window.addEventListener(name, wake, { passive: true });
    onCleanup(() => {
      clearTimeout(timer);
      for (const name of events) window.removeEventListener(name, wake);
    });
  });

  onMount(() => {
    const opener = document.activeElement as HTMLElement | null;
    close?.focus({ preventScroll: true });
    onCleanup(() => {
      if (enteredBrowserFullScreen && document.fullscreenElement) void document.exitFullscreen();
      opener?.focus({ preventScroll: true });
    });
  });

  onMount(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      // Let a menu or the command palette consume its own Escape first.
      if (document.querySelector('[role="menu"], .command-palette')) return;
      event.preventDefault();
      if (artModeStore.cinema) {
        exitCinema();
        return;
      }
      dismiss();
    };
    window.addEventListener('keydown', onKeyDown);
    onCleanup(() => window.removeEventListener('keydown', onKeyDown));
  });

  // A title, artist or album link went somewhere: get out of the way so the page shows.
  createEffect(() => {
    if (location.pathname !== openedAt) playerStore.setFullscreen(false);
  });

  // Nothing left to show once the queue ends.
  createEffect(() => {
    if (!playerStore.current) playerStore.setFullscreen(false);
  });

  createEffect(
    on([() => playerStore.current?.id, () => playerStore.current?.originalVideoSound, () => artModeStore.mode], ([trackId, originalVideoSound, mode]) => {
      setMvReady(false);
      if (artModeStore.cinemaVideoForTrack && artModeStore.cinemaVideoForTrack.trackId !== trackId) {
        artModeStore.setCinemaVideo('', null);
      }
      const directVideo = Boolean(originalVideoSound || (trackId && artModeStore.cinemaVideoForTrack?.trackId === trackId));
      if (directVideo && mode !== 'mv') {
        artModeStore.setMode('mv');
        return;
      }
      if (mode !== 'mv' && artModeStore.cinema) {
        artModeStore.setCinema(false);
      }
    }),
  );

  // Directional track slide on skip next / prev
  createEffect(
    on(
      () => playerStore.current?.id,
      () => {
        const dir = getTrackDirection();
        if (!dir || !posterRef?.isConnected || reducedMotion()) return;
        const s = getComputedStyle(document.documentElement).getPropertyValue('--spring-soft').trim();
        const springSoft = s.startsWith('linear(') ? s : 'cubic-bezier(0.22, 1, 0.36, 1)';
        posterRef.animate(
          [
            { opacity: 0.35, transform: `translate3d(${28 * dir}px, 0, 0) scale(0.97)` },
            { opacity: 1, transform: 'none' },
          ],
          { duration: 340, easing: springSoft, fill: 'both' },
        );
      },
      { defer: true },
    ),
  );

  const finePointer = () => matchMedia?.('(hover: hover) and (pointer: fine)').matches ?? false;
  const resetTilt = () => {
    holoTx = 0;
    holoTy = 0;
    holoTa = 0;
    holoCx = 0;
    holoCy = 0;
    holoCa = 0;
    if (holoRaf) {
      cancelAnimationFrame(holoRaf);
      holoRaf = 0;
    }
    if (posterRef) {
      posterRef.style.transform = '';
      posterRef.style.boxShadow = '';
      posterRef.style.transitionProperty = '';
    }
  };
  const stepHolo = () => {
    holoRaf = 0;
    const el = posterRef;
    if (!el) return;
    const k = holoTa > 0 ? 0.14 : 0.09;
    holoCx += (holoTx - holoCx) * k;
    holoCy += (holoTy - holoCy) * k;
    holoCa += (holoTa - holoCa) * k;
    const done =
      holoTa === 0 &&
      Math.abs(holoCx) < 0.002 &&
      Math.abs(holoCy) < 0.002 &&
      Math.abs(holoCa) < 0.004;
    if (done) {
      holoCx = 0;
      holoCy = 0;
      holoCa = 0;
      el.style.transform = '';
      el.style.boxShadow = '';
      el.style.transitionProperty = '';
      return;
    }
    el.style.transformOrigin = 'center center';
    el.style.transitionProperty = 'width, height, opacity';
    const rx = (-holoCy * 5.5).toFixed(2);
    const ry = (holoCx * 5.5).toFixed(2);
    const sc = (1 + 0.015 * holoCa).toFixed(4);
    el.style.transform = `perspective(1100px) rotateX(${rx}deg) rotateY(${ry}deg) scale(${sc})`;
    el.style.boxShadow = `${(-holoCx * 12).toFixed(1)}px ${(24 - holoCy * 10).toFixed(1)}px 60px rgba(0, 0, 0, 0.72), 0 0 0 0.5px rgba(255, 255, 255, ${(0.12 + 0.10 * holoCa).toFixed(3)})`;
    holoRaf = requestAnimationFrame(stepHolo);
  };
  const onPosterPointerMove = (e: PointerEvent & { currentTarget: HTMLDivElement }) => {
    if (!finePointer() || reducedMotion() || artModeStore.cinema || (artModeStore.mode === 'mv' && mvReady())) {
      if (holoTa !== 0) resetTilt();
      return;
    }
    const r = e.currentTarget.getBoundingClientRect();
    if (!r.width || !r.height) return;
    holoTx = Math.max(-1, Math.min(1, ((e.clientX - r.left) / r.width - 0.5) * 2));
    holoTy = Math.max(-1, Math.min(1, ((e.clientY - r.top) / r.height - 0.5) * 2));
    holoTa = 1;
    if (!holoRaf) holoRaf = requestAnimationFrame(stepHolo);
  };
  const onPosterPointerLeave = () => {
    holoTx = 0;
    holoTy = 0;
    holoTa = 0;
    if (!holoRaf) holoRaf = requestAnimationFrame(stepHolo);
  };
  createEffect(() => {
    if (showLyricsState() && artModeStore.mode === 'mv') resetTilt();
  });
  onCleanup(() => {
    if (holoRaf) cancelAnimationFrame(holoRaf);
    if (morphRaf) cancelAnimationFrame(morphRaf);
    window.clearTimeout(morphTimer);
  });

  const toggleBrowserFullScreen = () => {
    if (document.fullscreenElement) {
      enteredBrowserFullScreen = false;
      void document.exitFullscreen();
    } else {
      // The whole page, not this overlay: menus portal to <body> and must stay visible.
      void document.documentElement.requestFullscreen().then(
        () => (enteredBrowserFullScreen = true),
        () => undefined,
      );
    }
  };

  const enterCinema = () => {
    resetTilt();
    if (showLyricsState() && artModeStore.mode === 'mv' && mvReady() && posterRef?.isConnected && !reducedMotion()) {
      const r = posterRef.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        window.clearTimeout(morphTimer);
        if (morphRaf) cancelAnimationFrame(morphRaf);
        setMorphFrom({ top: r.top, left: r.left, width: r.width, height: r.height, radius: '12px' });
        setMorphTo({ top: 0, left: 0, width: window.innerWidth, height: window.innerHeight, radius: '0px' });
        setMorphActive(false);
        setLyricsMorph('expanding');
        artModeStore.setCinema(true);
        morphRaf = requestAnimationFrame(() => {
          morphRaf = requestAnimationFrame(() => {
            morphRaf = 0;
            setMorphActive(true);
          });
        });
        morphTimer = window.setTimeout(() => {
          setLyricsMorph(null);
          setMorphActive(false);
        }, 540);
        return;
      }
    }
    artModeStore.setCinema(true);
  };

  const exitCinema = () => {
    if (showLyricsState() && artModeStore.mode === 'mv' && mvReady() && !reducedMotion()) {
      const dest = stageRect() ?? (posterRef?.isConnected ? posterRef.getBoundingClientRect() : null);
      if (dest && dest.width > 0 && dest.height > 0) {
        window.clearTimeout(morphTimer);
        if (morphRaf) cancelAnimationFrame(morphRaf);
        setMorphFrom({ top: 0, left: 0, width: window.innerWidth, height: window.innerHeight, radius: '0px' });
        setMorphTo({ top: dest.top, left: dest.left, width: dest.width, height: dest.height, radius: '12px' });
        setMorphActive(false);
        setLyricsMorph('collapsing');
        artModeStore.setCinema(false);
        morphRaf = requestAnimationFrame(() => {
          const fresh = posterRef?.isConnected ? posterRef.getBoundingClientRect() : null;
          if (fresh && fresh.width > 0 && fresh.height > 0) {
            setMorphTo({ top: fresh.top, left: fresh.left, width: fresh.width, height: fresh.height, radius: '12px' });
          }
          morphRaf = requestAnimationFrame(() => {
            morphRaf = 0;
            setMorphActive(true);
          });
        });
        morphTimer = window.setTimeout(() => {
          setLyricsMorph(null);
          setMorphActive(false);
        }, 540);
        return;
      }
    }
    artModeStore.setCinema(false);
  };

  /* Pull the handle to put the sheet away. It follows the pointer one to one
     (transform only), and on release it either carries on down at the speed it
     was let go, or springs back. */
  const onHandlePointerDown = (event: PointerEvent & { currentTarget: HTMLButtonElement }) => {
    motion?.cancel();
    motion = null;
    dragStartY = event.clientY;
    lastT = performance.now();
    lastY = event.clientY;
    velocity = 0;
    dragged = false;
    pull = 0;
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const onHandlePointerMove = (event: PointerEvent & { currentTarget: HTMLButtonElement }) => {
    if (dragStartY == null) return;
    const now = performance.now();
    const distance = Math.max(0, event.clientY - dragStartY);
    if (distance > 6) dragged = true;
    if (now > lastT) velocity = (event.clientY - lastY) / (now - lastT);
    lastY = event.clientY;
    lastT = now;
    // A touch of resistance past the first screen-third keeps it feeling attached to the hand.
    const limit = window.innerHeight;
    pull = distance < limit * 0.33 ? distance : limit * 0.33 + (distance - limit * 0.33) * 0.72;
    const scale = Math.max(0.94, 1 - pull / (limit * 18));
    rootRef.style.transform = `translate3d(0, ${pull}px, 0) scale(${scale})`;
  };
  const onHandlePointerUp = () => {
    if (dragStartY == null) return;
    const flicked = velocity > 0.55 && pull > 24;
    const farEnough = pull > Math.min(120, window.innerHeight * 0.16);
    dragStartY = null;
    if (flicked || farEnough) dismiss();
    else if (dragged) settleBack();
  };

  const togglePanel = (p: 'lyrics' | 'queue') => setPanel((on) => (on === p ? null : p));
  // The chrome that steps aside when the mouse rests.
  const fades = 'transition-opacity duration-500 ease-out group-data-[idle=true]:opacity-0 group-data-[idle=true]:pointer-events-none';

  return (
    <Show when={playerStore.current}>
      {(current) => {
        const alternateThumb = () => catalogArtwork.data?.thumb;
        const originalIsVideoThumbnail = () => /(?:^|\/\/)(?:i\d*\.)?ytimg\.com\//i.test(current().thumb || '');
        const isValidArt = (url?: string | null) => !!url && !/(?:^|\/\/)(?:i\d*\.)?ytimg\.com\//i.test(url);
        const artworkTrack = () =>
          !current().originalVideoSound && originalIsVideoThumbnail() && isValidArt(alternateThumb())
            ? { ...current(), thumb: alternateThumb()! }
            : current();
        const poster = () => posterCandidates(artworkTrack());
        const showLyrics = () => panel() === 'lyrics';
        const showQueue = () => panel() === 'queue';
        const directVideoId = () =>
          artModeStore.cinemaVideoForTrack?.trackId === current().id
            ? artModeStore.cinemaVideoForTrack.videoId
            : current().originalVideoSound
              ? current().id
              : null;
        const isDirectVideo = () => Boolean(directVideoId() || current().originalVideoSound);
        const cinema = () => artModeStore.cinema && artModeStore.mode === 'mv';
        const column = () => showLyrics() || showQueue();
        const isMvActive = createMemo(() => artModeStore.mode === 'mv' && mvReady());

        // Extended balanced sizing: yields comfortable space when Lyrics/Queue column is open so letters never shrink.
        const stageWidth = createMemo(() =>
          isMvActive()
            ? column()
              ? 'min(44vw, calc((100dvh - 180px) * 16 / 9), 740px)'
              : 'min(54vw, calc((100dvh - 150px) * 16 / 9), 920px)'
            : column()
              ? 'min(40vw, calc(100dvh - 150px), 660px)'
              : 'min(46vw, calc(100dvh - 130px), 780px)',
        );
        const stageHeight = createMemo(() =>
          isMvActive()
            ? column()
              ? 'calc(min(44vw, calc((100dvh - 180px) * 16 / 9), 740px) * 9 / 16)'
              : 'calc(min(54vw, calc((100dvh - 150px) * 16 / 9), 920px) * 9 / 16)'
            : stageWidth(),
        );

        const [lyricsEverOpened, setLyricsEverOpened] = createSignal(false);
        createEffect(() => {
          if (showLyrics()) setLyricsEverOpened(true);
        });

        const measureStage = () => {
          if (!posterRef?.isConnected) return;
          const r = posterRef.getBoundingClientRect();
          if (r.width > 0 && r.height > 0) {
            setStageRect({ top: r.top, left: r.left, width: r.width, height: r.height });
          }
        };

        // Keep the persistent MV layer pinned cleanly to the poster stage rect whenever layout changes.
        createEffect(() => {
          cinema();
          isMvActive();
          column();
          showQueue();
          showLyrics();
          stageWidth();
          stageHeight();
          requestAnimationFrame(measureStage);
          const t1 = window.setTimeout(measureStage, 120);
          const t2 = window.setTimeout(measureStage, 520);
          onCleanup(() => {
            window.clearTimeout(t1);
            window.clearTimeout(t2);
          });
        });

        onMount(() => {
          const onResize = () => measureStage();
          window.addEventListener('resize', onResize, { passive: true });
          const ro = posterRef ? new ResizeObserver(measureStage) : null;
          if (posterRef && ro) ro.observe(posterRef);
          onCleanup(() => {
            window.removeEventListener('resize', onResize);
            ro?.disconnect();
          });
        });

        const playingContext = () => playerStore.sourceContext;
        const playingFromHeader = createMemo(() => {
          const ctx = playingContext();
          if (ctx?.type === 'search') return 'PLAYING FROM SEARCH';
          if (ctx?.type === 'album') return 'PLAYING FROM ALBUM';
          if (ctx?.type === 'playlist') return 'PLAYING FROM PLAYLIST';
          if (ctx?.type === 'artist') return 'PLAYING FROM ARTIST';
          if (current().album) return 'PLAYING FROM ALBUM';
          if (current().artists?.length) return 'PLAYING FROM ARTIST';
          return 'PLAYING FROM VYUNE';
        });
        const playingFromTitle = createMemo(() => {
          const ctx = playingContext();
          if (ctx?.title) return ctx.title;
          if (current().album) return current().album;
          if (current().artists?.length) return current().artists.join(', ');
          return 'Music';
        });
        return (
          <div
            // Over everything but menus and dialogs, which portal above it. The on-dark colours come from tokens.css.
            // --art, the artwork's side: Apple's 461px at 1440px wide, and never taller than the screen leaves room for.
            class={`fullscreen group fixed inset-0 z-[calc(var(--z-contextual-menus)-2)] isolate overflow-hidden bg-[#050505] text-primary will-change-transform [--art:min(43vw,calc(100dvh-140px),880px)] max-md:[--art:min(54vw,calc(100dvh-420px),340px)]`}
            role="dialog"
            aria-modal="true"
            aria-label="Now Playing"
            data-full-screen
            data-paused={!(playerStore.playing || playerStore.loading) || undefined}
            data-idle={idle() || undefined}
            ref={rootRef}
            style={tint()}
          >
            <ArtworkBackdrop
              artworkUrl={poster()[0] ?? thumbCandidates(artworkTrack())[0] ?? current().thumb ?? null}
              fallbackUrl={current().thumb}
              motionVideo={settled() ? motionVideo() : null}
              mode={artModeStore.mode}
            />

            {/* The pull handle spans the top edge so it is easy to catch with a thumb. */}
            <button
              ref={close}
              class={`player-shutter-handle ${fades}`}
              aria-label="Minimize player"
              title="Pull down to minimize"
              onPointerDown={onHandlePointerDown}
              onPointerMove={onHandlePointerMove}
              onPointerUp={onHandlePointerUp}
              onPointerCancel={onHandlePointerUp}
              onClick={() => {
                if (dragged) {
                  dragged = false;
                  return;
                }
                dismiss();
              }}
            >
              <span />
            </button>
            <Show when={document.fullscreenEnabled && !cinema()}>
              <button
                class={`${chrome} ${fades} top-4 right-5`}
                data-glint
                aria-label={browserFullScreen() ? 'Exit full screen' : 'Enter full screen'}
                onClick={toggleBrowserFullScreen}
              >
                <Show when={browserFullScreen()} fallback={<Icon of={Maximize} size={18} />}>
                  <Icon of={Minimize} size={18} />
                </Show>
              </button>
            </Show>

            {/* One persistent OfficialMvPlayer layer: smoothly expands/collapses between stage rect, translucent Lyrics-mode MV backdrop, and full cinema mode */}
            <Show when={artModeStore.mode === 'mv' && settled() && !playerStore.loading}>
              <div
                class={`fixed overflow-hidden bg-transparent transition-[top,left,width,height,border-radius,opacity,box-shadow] duration-[520ms] ease-[cubic-bezier(0.22,1,0.36,1)] will-change-[top,left,width,height,border-radius] ${
                  cinema() && lyricsMorph() !== 'expanding'
                    ? 'z-20 cursor-pointer shadow-none'
                    : showLyrics() && isMvActive()
                      ? 'z-0 opacity-100 pointer-events-none shadow-none'
                      : isMvActive()
                        ? 'z-20 rounded-[12px] shadow-[0_28px_70px_rgba(0,0,0,0.65)] cursor-pointer opacity-100 pointer-events-auto group/mv'
                        : 'z-20 rounded-[12px] opacity-0 pointer-events-none'
                }`}
                style={
                  cinema() || (showLyrics() && isMvActive())
                    ? { top: '0px', left: '0px', width: '100vw', height: '100dvh', 'border-radius': '0px' }
                    : stageRect()
                      ? {
                          top: `${stageRect()!.top}px`,
                          left: `${stageRect()!.left}px`,
                          width: `${stageRect()!.width}px`,
                          height: `${stageRect()!.height}px`,
                          'border-radius': '12px',
                        }
                      : { top: '50%', left: '50%', width: '0px', height: '0px', 'border-radius': '12px' }
                }
                onClick={() => {
                  if (cinema()) {
                    exitCinema();
                    return;
                  }
                  if (showLyrics()) return;
                  if (isDirectVideo()) {
                    if (mvReady()) enterCinema();
                    return;
                  }
                  artModeStore.cycle();
                }}
              >
                <OfficialMvPlayer
                  track={current()}
                  videoIdOverride={directVideoId()}
                  onReady={setMvReady}
                  onVideo={setMotionVideo}
                  onBarScale={setMvBarScale}
                  class="relative z-[1] size-full"
                />
                {/* Clean, bright Apple liquid-glass frosted veil in Lyrics mode — smoothly fades for Cinema morph */}
                <Show when={showLyrics() && isMvActive()}>
                  <div
                    class={`pointer-events-none absolute inset-0 z-[2] bg-black/28 backdrop-blur-[18px] backdrop-saturate-[1.5] transition-opacity duration-[520ms] ease-[cubic-bezier(0.22,1,0.36,1)] ${
                      cinema() ? 'opacity-0' : 'opacity-100'
                    }`}
                  />
                </Show>
                <Show when={!cinema() && !showLyrics() && isMvActive()}>
                  <button
                    type="button"
                    class="fs-chip absolute right-3 bottom-3 z-20 opacity-0 scale-90 transition-all duration-200 group-hover/mv:opacity-100 group-hover/mv:scale-100 focus-visible:opacity-100 focus-visible:scale-100 active:scale-90"
                    data-glint
                    aria-label="Expand video"
                    title="Expand video"
                    onClick={(e) => {
                      e.stopPropagation();
                      enterCinema();
                    }}
                  >
                    <Icon of={Maximize2} size={18} />
                  </button>
                </Show>
              </div>
            </Show>

            {/* Lyrics-mode mini MV ↔ Cinema morph layer (mirrors the already-playing background MV with zero extra decode) */}
            <Show when={lyricsMorph() && morphFrom() && morphTo() && isMvActive()}>
              {(() => {
                const frame = () => (morphActive() ? morphTo()! : morphFrom()!);
                return (
                  <div
                    class="pointer-events-none fixed z-20 overflow-hidden bg-black/30 shadow-[0_28px_70px_rgba(0,0,0,0.65)] transition-[top,left,width,height,border-radius,box-shadow] duration-[520ms] ease-[cubic-bezier(0.22,1,0.36,1)] will-change-[top,left,width,height,border-radius]"
                    style={{
                      top: `${frame().top}px`,
                      left: `${frame().left}px`,
                      width: `${frame().width}px`,
                      height: `${frame().height}px`,
                      'border-radius': frame().radius,
                    }}
                    aria-hidden="true"
                  >
                    <MvMirrorCanvas video={motionVideo()} barScale={mvBarScale()} />
                  </div>
                );
              })()}
            </Show>

            <Show when={cinema()}>
              <div class="pointer-events-none fixed inset-0 z-30 overflow-hidden animate-fade-in">
                {/* Top Cinema corner: translucent icon-only exit button */}
                <button
                  type="button"
                  class={`fs-chip pointer-events-auto absolute top-5 right-5 z-20 ${fades}`}
                  data-glint
                  aria-label="Exit Cinema"
                  title="Exit Cinema"
                  onClick={(e) => {
                    e.stopPropagation();
                    exitCinema();
                  }}
                >
                  <Icon of={Minimize2} size={18} />
                </button>

                {/* Bottom Cinema overlay: dominant lyrics sitting directly above the full-width seekbar + auto-hiding HUD */}
                <div class="pointer-events-none absolute inset-x-0 bottom-0 z-20 flex flex-col gap-2.5 px-6 sm:px-10 pb-6">
                  {/* Gradient scrim stays subtle when idle lyrics show, richer when full HUD is active */}
                  <div
                    class={`pointer-events-none absolute inset-x-0 bottom-0 -z-1 h-72 bg-gradient-to-t from-black/92 via-black/62 to-transparent transition-opacity duration-500 ${
                      idle() ? (cinemaLyrics() ? 'opacity-65' : 'opacity-0') : 'opacity-100'
                    }`}
                  />

                  {/* Fading HUD header: Title, Favorite & Lyrics toggle */}
                  <div
                    class={`pointer-events-auto flex w-full items-end justify-between gap-4 ${fades}`}
                    onClick={(e) => e.stopPropagation()}
                  >
                    <div class="min-w-0 flex-1">
                      <h2 class="flex min-w-0 items-center text-[clamp(20px,2.2vw,30px)] leading-[1.15] font-bold tracking-[-0.03em] [font-family:var(--font-family)]">
                        <SongTitle
                          title={current().title}
                          href={current().albumId ? albumHref(current().albumId) : (current().album ? `/search?q=${encodeURIComponent(current().album)}&filter=albums` : undefined)}
                          onClick={() => {
                            exitCinema();
                            playerStore.setFullscreen(false);
                          }}
                          class="min-w-0"
                        />
                        <Show when={current().explicit}>
                          <ExplicitBadge size={14} />
                        </Show>
                      </h2>
                      <Marquee
                        class="mt-0.5 text-[14px] font-medium text-white/80 [font-family:var(--font-family)]"
                        render={() => <Credits />}
                      />
                    </div>
                    <div class="flex items-center gap-2">
                      <FavoriteButton track={current()} class="fs-chip flex-none !size-9" size={18} />
                      <button
                        type="button"
                        class="fs-chip flex-none !size-9 aria-pressed:text-white"
                        data-glint
                        aria-label={cinemaLyrics() ? 'Hide lyrics' : 'Show lyrics'}
                        aria-pressed={cinemaLyrics()}
                        title={cinemaLyrics() ? 'Hide lyrics' : 'Show lyrics'}
                        onClick={() => setCinemaLyrics((v) => !v)}
                      >
                        <Show when={cinemaLyrics()} fallback={<LyricsIcon size={18} />}>
                          <LyricsActiveIcon size={18} class="vy-lyrics-active" />
                        </Show>
                      </button>
                    </div>
                  </div>

                  {/* Dominant one-line synced lyrics: sits directly above the seekbar and anchors cleanly near bottom when HUD fades */}
                  <Show when={cinemaLyrics()}>
                    <div
                      class="w-full flex justify-center text-center transition-transform duration-500 ease-[cubic-bezier(0.22,1,0.36,1)]"
                      classList={{ 'translate-y-[76px]': idle(), 'translate-y-0': !idle() }}
                    >
                      <div class="w-full max-w-[1120px]">
                        <LyricPreview cinema />
                      </div>
                    </div>
                  </Show>

                  {/* Fading HUD footer: Full-width seekbar & Transport */}
                  <div
                    class={`pointer-events-auto flex w-full flex-col gap-3 ${fades}`}
                    onClick={(e) => e.stopPropagation()}
                  >
                    <Scrubber cinema />
                    <div class="flex items-center justify-between gap-4">
                      <div class="w-40 max-sm:hidden">
                        <ArtVolume />
                      </div>
                      <div class="flex-1">
                        <Transport />
                      </div>
                      <div class="w-40 max-sm:hidden" />
                    </div>
                  </div>
                </div>
              </div>
            </Show>

            {/* Master stage layout: stays mounted during Cinema so the persistent MV layer squishes back cleanly without remounting */}
            <div
              class={`fs-lyrics relative z-10 grid h-full w-full items-center py-12 max-md:px-6 max-md:pb-18 gap-x-[clamp(36px,4.5vw,84px)] px-[clamp(32px,5vw,92px)] transition-opacity duration-300 ${
                cinema() ? 'opacity-0 pointer-events-none' : 'opacity-100'
              } ${
                showLyrics()
                  ? 'max-md:grid-cols-[minmax(0,1fr)] max-md:grid-rows-[minmax(0,1fr)_auto] max-md:items-stretch max-md:gap-y-4'
                  : 'max-md:grid-cols-[minmax(0,1fr)] max-md:grid-rows-[auto_minmax(0,1fr)] max-md:items-stretch max-md:gap-y-4'
              }`}
              style={{
                'grid-template-columns': `${stageWidth()} minmax(0, 1fr)`,
              }}
              data-lyrics={column() || undefined}
            >
              <section
                class={`poster-col flex min-w-0 flex-col transition-[width] duration-500 ease-[cubic-bezier(0.16,1,0.3,1)]${showQueue() ? ' max-md:order-2 max-md:w-full' : ''}`}
                style={{
                  width: stageWidth(),
                  'max-width': '100%',
                }}
                aria-label="Player"
              >
                {/* Apple-grade squarish card with subtle curve, morphing smoothly into 16:9 only once MV is playing & ready */}
                <div
                  ref={posterRef}
                  class={`fs-poster group/poster relative rounded-[12px] overflow-hidden bg-black/50 shadow-[0_28px_70px_rgba(0,0,0,0.85)] border border-white/14 transition-[width,height,transform,opacity] duration-500 ease-[cubic-bezier(0.16,1,0.3,1)] cursor-pointer select-none group-data-[idle=true]:scale-[0.98]${playerStore.playing || playerStore.loading ? '' : ' scale-[0.94]'}`}
                  style={{
                    width: stageWidth(),
                    height: stageHeight(),
                    'max-width': '100%',
                  }}
                  onPointerMove={onPosterPointerMove}
                  onPointerLeave={onPosterPointerLeave}
                  onClick={() => {
                    if (isDirectVideo()) {
                      if (mvReady()) enterCinema();
                      return;
                    }
                    artModeStore.cycle();
                  }}
                >
                  <div class="absolute inset-0 size-full">
                    {/* Base Layer: High-Res Album Artwork */}
                    <div
                      class="absolute inset-0 size-full transition-opacity duration-500 ease-out"
                      classList={{ 'opacity-100': !isMvActive(), 'opacity-0': isMvActive() }}
                    >
                      <Show when={poster()[0]}>
                        <Artwork
                          candidates={poster()}
                          track={artworkTrack()}
                          displayWidth={900}
                          radius="12px"
                          eager
                          class="size-full rounded-[12px] object-cover"
                        />
                      </Show>
                    </div>

                    {/* Layer 2: Apple Motion Visualizer */}
                    <Show when={artModeStore.mode === 'motion' && settled()}>
                      <div class="absolute inset-0 size-full overflow-hidden rounded-[12px] transition-opacity duration-500 ease-out">
                        <AppleMotionArtwork track={current()} onVideo={setMotionVideo} />
                      </div>
                    </Show>

                    {/* Layer 3: Crisp 16:9 Live MV Mirror in Lyrics Mode (reuses background MV frame-for-frame, crops black bars) */}
                    <Show when={showLyrics() && isMvActive() && !cinema()}>
                      <div
                        class={`absolute inset-0 z-10 size-full overflow-hidden rounded-[12px] bg-transparent ${
                          lyricsMorph() ? 'opacity-0' : 'opacity-100'
                        }`}
                      >
                        <MvMirrorCanvas video={motionVideo()} barScale={mvBarScale()} />
                        <button
                          type="button"
                          class="fs-chip absolute right-3 bottom-3 z-20 opacity-0 scale-90 transition-all duration-200 group-hover/poster:opacity-100 group-hover/poster:scale-100 focus-visible:opacity-100 focus-visible:scale-100 active:scale-90"
                          data-glint
                          aria-label="Expand video"
                          title="Expand video"
                          onClick={(e) => {
                            e.stopPropagation();
                            enterCinema();
                          }}
                        >
                          <Icon of={Maximize2} size={18} />
                        </button>
                      </div>
                    </Show>
                  </div>
                </div>

                {/* With Up Next open the controls sit under the poster in the same style as the main view. */}
                <Show when={showQueue()}>
                  <div class={`${fades} mt-[clamp(24px,4vh,44px)] max-md:mt-0 flex flex-col gap-2`}>
                    <SongTitle
                      title={current().title}
                      href={current().albumId ? albumHref(current().albumId) : (current().album ? `/search?q=${encodeURIComponent(current().album)}&filter=albums` : undefined)}
                      onClick={() => playerStore.setFullscreen(false)}
                      class="text-[clamp(18px,1.6vw,22px)] leading-[1.15] font-bold tracking-[-0.03em] [font-family:var(--font-family)]"
                    />
                    <Marquee class="mt-0.5 text-[15px] leading-[1.3] font-medium tracking-[-0.014em] text-secondary [font-family:var(--font-family)]" render={() => <Credits />} />
                    <div class="mt-3 flex flex-col gap-2">
                      <Scrubber />
                      <Transport />
                    </div>
                  </div>
                </Show>
              </section>

              {/* Not in lyrics or Up Next: the track's names, the line being sung, the seek bar and the transport, beside the artwork. */}
              <Show when={!column()}>
                <section
                  class="flex min-h-0 min-w-0 animate-fade-in flex-col justify-between self-center py-2 transition-[height] duration-700 ease-[cubic-bezier(0.22,1,0.36,1)]"
                  style={{
                    height: 'var(--art)',
                    'max-height': '100%',
                  }}
                  aria-label="Now playing controls"
                >
                  {/* Apple Music: Playing from search/album at top parallel to artwork on same line */}
                  <div class="flex items-center gap-2 select-none min-w-0 max-w-full">
                    <span class="text-[13px] font-bold tracking-[0.08em] uppercase text-white/55 [font-family:var(--font-display)] shrink-0">
                      {playingFromHeader()}
                    </span>
                    <Show when={playingFromTitle()}>
                      <span class="text-[14px] font-bold text-white/50 select-none mx-0.5">•</span>
                      <span class="truncate text-[13px] font-bold tracking-[0.08em] uppercase text-white/55 [font-family:var(--font-display)]">
                        {playingFromTitle()}
                      </span>
                    </Show>
                  </div>

                  <div class="flex min-h-0 flex-col justify-center my-auto py-2">
                    {/* Song Title & Artist: slightly more gap than before (mb-9 = 36px) */}
                    <div class="mb-9 flex items-start justify-between gap-5">
                      <div class="min-w-0 flex-1">
                        <h1 class="flex min-w-0 items-center text-[clamp(28px,3vw,40px)] leading-[1.15] font-bold tracking-[-0.038em] [font-family:var(--font-family)]">
                          <SongTitle
                            title={current().title}
                            href={current().albumId ? albumHref(current().albumId) : (current().album ? `/search?q=${encodeURIComponent(current().album)}&filter=albums` : undefined)}
                            onClick={() => playerStore.setFullscreen(false)}
                            class="min-w-0"
                          />
                          <Show when={current().explicit}>
                            <ExplicitBadge size={15} />
                          </Show>
                        </h1>
                        <Marquee
                          class="mt-2 text-[clamp(16px,1.4vw,19px)] leading-[1.35] font-medium tracking-[-0.016em] text-secondary [font-family:var(--font-family)]"
                          render={() => <Credits />}
                        />
                      </div>
                      <FavoriteButton track={current()} class="fs-chip flex-none !size-10" size={20} />
                    </div>

                    {/* The one-line lyric: sits close, standing just above the seek bar */}
                    <div class="mb-0 flex items-end">
                      <LyricPreview />
                    </div>
                    <div>
                      <Scrubber />
                    </div>
                    <div class="mt-4">
                      <Transport />
                    </div>
                    <div class="mt-6 flex justify-center">
                      <ArtVolume />
                    </div>
                  </div>
                </section>
              </Show>

              <Show when={lyricsEverOpened() || showLyrics()}>
                <section
                  class="-my-12 flex min-h-0 min-w-0 self-stretch max-md:my-0 transition-opacity duration-300"
                  classList={{
                    'animate-fade-in': showLyrics(),
                    hidden: !showLyrics(),
                  }}
                  aria-label="Lyrics"
                >
                  <LyricsPanel variant="full" />
                </section>
              </Show>
              <Show when={showQueue()}>
                <section class="flex min-h-0 animate-fade-in flex-col self-stretch" aria-label="Up Next">
                  <UpNext embedded />
                </section>
              </Show>
            </div>

            <button
              class={`${chrome} ${fades} bottom-5 left-5 aria-pressed:text-primary ${cinema() ? 'opacity-0 pointer-events-none' : ''}`}
              data-glint
              aria-label="Lyrics"
              aria-pressed={showLyrics()}
              onClick={() => togglePanel('lyrics')}
            >
              <Show when={showLyrics()} fallback={<LyricsIcon size={18} />}>
                <LyricsActiveIcon size={18} class="vy-lyrics-active" />
              </Show>
            </button>

            <div class={`absolute right-5 bottom-5 z-[25] flex items-center gap-2.5 ${fades} ${cinema() ? 'opacity-0 pointer-events-none' : ''}`}>
              <Show when={showLyrics()}>
                <LyricsProviderButton class="fs-chip fs-chip--pill text-[13px] font-semibold text-white/95 hover:text-white" />
              </Show>
              <PlayerMenu
                class={`${chrome.replace('absolute z-[25]', '')}`}
                showVolume={false}
                upNext={{ active: () => showQueue(), toggle: () => togglePanel('queue') }}
              />
            </div>
          </div>
        );
      }}
    </Show>
  );
}

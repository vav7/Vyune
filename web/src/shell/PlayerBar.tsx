import { GripVertical, Maximize2 } from 'lucide-solid';
import { Icon } from '@/components/icons/Icon';
import { useLocation } from '@solidjs/router';
import { SongTitle } from '@/components/music/SongTitle';
import { albumHref, artistLink } from '@/components/music/links';
import { PrefetchLink } from '@/components/PrefetchLink';
import { createSignal, For, onCleanup, Show } from 'solid-js';
import {
  BackwardIcon,
  ForwardIcon,
  LyricsActiveIcon,
  LyricsIcon,
  RepeatIcon,
  RepeatOneIcon,
  ShuffleIcon,
  UpNextIcon,
  VolumeIcon,
} from '@/components/icons/Transport';
import { PlayPause } from '@/components/icons/PlayPause';
import { LogoMark } from '@/components/LogoMark';
import { openPlayerWithMorph } from '@/lib/posterMorph';
import { cleanArtistDisplay } from '@/lib/artistCredits';
import { thumbCandidates, playerStore } from '@/store/player';
import { sizedArtwork } from '@/lib/artwork';
import type { Track } from '@/lib/types';
import { uiStore } from '@/store/ui';
import { startDockDrag } from './dock';
import { useScrubber } from './useScrubber';

const glyph = 'amp-glyph';
const fadingGlyph = 'amp-glyph amp-fade';

/**
 * Apple's volume control: the speaker mutes, and hovering it slides the level
 * in where the other actions were (they fade out while it's open).
 */
function VolumeControl(props: { open: boolean; onOpen: () => void }) {
  const muted = () => playerStore.muted;
  const level = () => (muted() ? 0 : playerStore.volume);
  const percent = () => Math.round(level() * 100);

  return (
    <div class="amp-volume relative flex items-center">
      <input
        type="range"
        min={0}
        max={1}
        step={0.01}
        value={level()}
        aria-label="Volume"
        tabIndex={props.open ? 0 : -1}
        class={`absolute top-1/2 right-full -translate-y-1/2 block h-4 w-20 cursor-pointer appearance-none bg-transparent transition-[transform,opacity] duration-200 z-20 ${
          props.open
            ? 'pointer-events-auto translate-x-0 opacity-100'
            : 'pointer-events-none translate-x-2 opacity-0'
        } [&::-webkit-slider-runnable-track]:h-1.5 [&::-webkit-slider-runnable-track]:rounded-full [&::-webkit-slider-thumb]:-mt-1 [&::-webkit-slider-thumb]:size-3.5 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-white [&::-webkit-slider-thumb]:shadow-[0_1px_4px_rgba(0,0,0,0.6)] [&::-webkit-slider-thumb]:transition-transform hover:[&::-webkit-slider-thumb]:scale-110 [&::-moz-range-track]:h-1.5 [&::-moz-range-track]:rounded-full [&::-moz-range-thumb]:size-3.5 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-0 [&::-moz-range-thumb]:bg-white [&::-moz-range-thumb]:shadow-[0_1px_4px_rgba(0,0,0,0.6)]`}
        style={{
          '--level': `${percent()}%`,
        }}
        onInput={(e) => playerStore.setVolume(Number(e.currentTarget.value))}
      />
      <button
        class={glyph}
        aria-label={muted() ? 'Unmute' : 'Mute'}
        aria-pressed={muted()}
        onClick={() => playerStore.toggleMute()}
        onPointerEnter={props.onOpen}
        onFocus={props.onOpen}
      >
        <VolumeIcon level={level()} size={19} />
      </button>
    </div>
  );
}

/** The floating glass player pill (report §1). */
export function PlayerBar() {
  const [volumeOpen, setVolumeOpen] = createSignal(false);
  let body!: HTMLDivElement;
  let artwork: HTMLButtonElement | undefined;
  let volumeTimer = 0;
  onCleanup(() => window.clearTimeout(volumeTimer));
  const revealVolume = () => {
    window.clearTimeout(volumeTimer);
    setVolumeOpen(true);
  };
  const location = useLocation();
  const isSearch = () => location.pathname.startsWith('/search');
  const shouldShow = () => !isSearch() || !!playerStore.current;
  const shown = () => uiStore.playerDock !== 'sidebar' && shouldShow();

  return (
    <Show when={shown()}>
      <footer
        class="amp-footer pointer-events-none absolute flex justify-center max-sm:hidden"
        data-player-pill
      >
        <div
          ref={body}
          data-dock-body
          data-has-track={playerStore.current ? 'true' : undefined}
          class="glass-pill amp-player pointer-events-auto"
          role="region"
          aria-label="Player"
        >
          <span class="amp-sheen" aria-hidden="true" />
          <span
            role="separator"
            aria-label="Drag into the sidebar to dock the player"
            title="Drag into the sidebar to dock the player"
            class="amp-grip"
            onPointerDown={(event) => startDockDrag(event, body, (over) => over && uiStore.setPlayerDock('sidebar'))}
          >
            <Icon of={GripVertical} size={14} />
          </span>

          <div class="amp-cluster amp-cluster--lead">
            <button class={glyph} aria-label="Shuffle" aria-pressed={playerStore.shuffle} onClick={() => playerStore.toggleShuffle()}>
              <ShuffleIcon size={19} />
            </button>
            <button class={glyph} disabled={!playerStore.current} aria-label="Previous" onClick={() => playerStore.prev(false)}>
              <BackwardIcon size={24} />
            </button>
            <button
              class="amp-glyph amp-play"
              disabled={!playerStore.current}
              aria-label={playerStore.playing || playerStore.loading ? 'Pause' : 'Play'}
              onClick={() => playerStore.toggle()}
            >
              <PlayPause playing={playerStore.playing || playerStore.loading} size={28} />
            </button>
            <button
              class={glyph}
              disabled={!playerStore.current || !(playerStore.index + 1 < playerStore.queue.length || playerStore.repeat !== 0 || playerStore.index >= 0)}
              aria-label="Next"
              onClick={() => playerStore.next(false)}
            >
              <ForwardIcon size={24} />
            </button>
            <button
              class={glyph}
              aria-label={playerStore.repeat === 2 ? 'Repeat one' : playerStore.repeat === 1 ? 'Repeat all' : 'Repeat'}
              aria-pressed={playerStore.repeat !== 0}
              onClick={() => playerStore.cycleRepeat()}
            >
              <Show when={playerStore.repeat === 2} fallback={<RepeatIcon size={19} />}>
                <RepeatOneIcon size={19} class="vy-repeat-one" />
              </Show>
            </button>
          </div>

          <Show
            when={playerStore.current}
            keyed
            fallback={
              <button
                type="button"
                class="amp-mark amp-mark--idle"
                aria-label="VYUNE"
              >
                <LogoMark size={28} />
              </button>
            }
          >
            {(current) => {
              const art = () => {
                const raw = thumbCandidates(current)[0] ?? null;
                return raw ? sizedArtwork(raw, 96) : null;
              };
              const albumUrl = () =>
                current.albumId
                  ? albumHref(current.albumId)
                  : current.album
                    ? `/search?q=${encodeURIComponent(current.album)}&filter=albums`
                    : undefined;
              const artistLine = () =>
                (current.artists || []).map(cleanArtistDisplay).filter(Boolean).join(', ') ||
                cleanArtistDisplay(current.channel || '');
              return (
                <div class="amp-track-slot">
                  <div
                    class="amp-mark amp-mark--active"
                    onClick={(e) => {
                      if ((e.target as HTMLElement).closest('a, button')) return;
                      openPlayerWithMorph(artwork ?? null);
                    }}
                  >
                    <button
                      type="button"
                      ref={artwork}
                      class="amp-mark-art"
                      aria-label={`Open full screen player for ${current.title}`}
                      onClick={() => openPlayerWithMorph(artwork ?? null)}
                    >
                      <Show when={art()}>
                        {(src) => <img src={src()} alt="" referrerPolicy="no-referrer" decoding="async" />}
                      </Show>
                      <span class="amp-mark-expand" aria-hidden="true">
                        <Icon of={Maximize2} size={14} />
                      </span>
                    </button>
                    <div class="amp-mark-copy">
                      <span class="amp-mark-title">
                        <SongTitle
                          title={current.title}
                          href={albumUrl()}
                          onClick={(e) => e.stopPropagation()}
                        />
                      </span>
                      <Show when={artistLine()}>
                        <span class="amp-mark-sub" onClick={(e) => e.stopPropagation()}>
                          <For each={(current.artists || []).map(cleanArtistDisplay).filter(Boolean)}>
                            {(name, i) => {
                              const href = () => artistLink(current.artistIds?.[i()], name);
                              return (
                                <>
                                  <Show when={i() > 0}><span class="whitespace-pre">, </span></Show>
                                  <Show when={href()} fallback={<span>{name}</span>}>
                                    <PrefetchLink to={href()!} hint={{ title: name }}>
                                      {name}
                                    </PrefetchLink>
                                  </Show>
                                </>
                              );
                            }}
                          </For>
                        </span>
                      </Show>
                    </div>
                  </div>
                  <PillScrub />
                </div>
              );
            }}
          </Show>

          <div
            class="amp-cluster amp-cluster--trail"
            data-volume-open={volumeOpen() || undefined}
            onPointerEnter={() => window.clearTimeout(volumeTimer)}
            onPointerLeave={() => {
              volumeTimer = window.setTimeout(() => setVolumeOpen(false), 120);
            }}
            onBlur={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setVolumeOpen(false);
            }}
          >
            <button
              class={fadingGlyph}
              aria-label="Lyrics"
              aria-pressed={uiStore.sidePanel === 'lyrics'}
              onClick={() => uiStore.toggleSidePanel('lyrics')}
            >
              <Show when={uiStore.sidePanel === 'lyrics'} fallback={<LyricsIcon size={19} />}>
                <LyricsActiveIcon size={19} />
              </Show>
            </button>
            <button
              class={fadingGlyph}
              aria-label="Up next"
              aria-pressed={uiStore.sidePanel === 'up-next'}
              onClick={() => uiStore.toggleSidePanel('up-next')}
            >
              <UpNextIcon size={19} />
            </button>
            <VolumeControl open={volumeOpen()} onOpen={revealVolume} />
          </div>
        </div>
      </footer>
    </Show>
  );
}

/** BitChord-proportioned thin progress bar inside the center track slot; expands with hover timestamps. */
function PillScrub() {
  const { setBarRef, setFillRef, setElapsedRef, setRemainingRef, dragging, handlers } = useScrubber();
  return (
    <div ref={setBarRef} class="amp-scrub" data-dragging={dragging() || undefined} {...handlers}>
      <div class="amp-times" aria-hidden="true">
        <span ref={setElapsedRef} class="amp-time amp-time--start">0:00</span>
        <span ref={setRemainingRef} class="amp-time amp-time--end">-0:00</span>
      </div>
      <div class="amp-scrub-line" aria-hidden="true">
        <div ref={setFillRef} class="amp-scrub-fill" style={{ transform: 'scaleX(0)' }} />
      </div>
    </div>
  );
}

/**
 * The phone's player: a 52px glass band along the bottom (the pill is desktop
 * only, as Apple's web player is). The artwork opens the full-screen player;
 * play/pause rides along.
 */
export function MiniPlayer() {
  let miniArtRef: HTMLSpanElement | undefined;
  return (
    <Show when={playerStore.current} keyed>
      {(current) => (
        <div class="pointer-events-none absolute inset-x-0 bottom-0 z-[calc(var(--z-web-chrome)-1)] sm:hidden">
          <div class="glass-pill pointer-events-auto relative grid h-(--mini-player-height) grid-cols-[1fr_auto] items-center gap-2 rounded-none px-3">
            <button
              class="flex min-w-0 items-center gap-2.5 text-start"
              aria-label="Open full screen player"
              onClick={() => openPlayerWithMorph(miniArtRef ?? null)}
            >
              <LcdArtwork track={current} ref={(el) => (miniArtRef = el)} />
              <span class="flex min-w-0 flex-col pb-1">
                <span class="type-body-emphasized">
                  <SongTitle
                    title={current.title}
                    href={current.albumId ? albumHref(current.albumId) : (current.album ? `/search?q=${encodeURIComponent(current.album)}&filter=albums` : undefined)}
                    onClick={(e) => e.stopPropagation()}
                  />
                </span>
                <span class="truncate type-callout text-secondary">{(current.artists || []).map(cleanArtistDisplay).filter(Boolean).join(', ') || cleanArtistDisplay(current.channel || '')}</span>
              </span>
            </button>
            <button
              class="grid size-9 place-items-center rounded-full text-primary disabled:opacity-40"
              aria-label={playerStore.playing || playerStore.loading ? 'Pause' : 'Play'}
              onClick={() => playerStore.toggle()}
            >
              <PlayPause playing={playerStore.playing || playerStore.loading} size={26} />
            </button>
            <MiniProgress />
          </div>
        </div>
      )}
    </Show>
  );
}

function LcdArtwork(props: { track: Track; ref?: (el: HTMLSpanElement) => void }) {
  const thumb = () => {
    const raw = thumbCandidates(props.track)[0] ?? null;
    return raw ? sizedArtwork(raw, 38) : null;
  };
  return (
    <span ref={props.ref} class="relative block size-[38px] flex-none overflow-hidden rounded-[6px] bg-joe artwork-stroke">
      <Show when={thumb()}>
        {(src) => (
          <img
            src={src()}
            alt=""
            referrerPolicy="no-referrer"
            decoding="async"
            class="size-full object-cover"
          />
        )}
      </Show>
    </span>
  );
}

function MiniProgress() {
  const { setBarRef, setFillRef, dragging, handlers } = useScrubber();
  return (
    <div ref={setBarRef} class="absolute inset-x-0 bottom-0 h-3 cursor-pointer touch-none" data-dragging={dragging() || undefined} {...handlers}>
      <div class="absolute inset-x-0 bottom-0 h-0.5 overflow-hidden bg-quaternary">
        <div ref={setFillRef} class="size-full origin-left bg-primary will-change-transform" style={{ transform: 'scaleX(0)' }} />
      </div>
    </div>
  );
}

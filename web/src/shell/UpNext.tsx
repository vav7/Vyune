import { createSelector, For, Show, createSignal, onCleanup } from 'solid-js';
import { Infinity as InfinityIcon, MoreHorizontal, X } from 'lucide-solid';
import { Icon } from '@/components/icons/Icon';
import { Menu, MenuHeader, MenuItem, MenuSeparator } from '@/components/Menu';
import { Artwork } from '@/components/music/Artwork';
import { formatDuration } from '@/components/music/links';
import type { Track } from '@/lib/types';
import { playerStore } from '@/store/player';

const ROW_STRIDE = 58; // 56px row + 2px gap-0.5

const square =
  'grid size-7 place-items-center rounded-[8px] text-secondary hover:text-primary hover:bg-white/[0.12] transition-[transform,opacity,background-color,color] duration-150 active:scale-[0.94] aria-pressed:text-key';
const list = 'flex flex-col gap-0.5';

interface DragState {
  section: string;
  fromIdx: number;
  toIdx: number;
  fromAt: number;
  dy: number;
  items: { track: Track; at: number }[];
}

/** Apple Music two-line equal (=) drag handle icon. */
function EqualGripIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M2.25 5.75H13.75M2.25 10.25H13.75"
        stroke="currentColor"
        stroke-width="1.65"
        stroke-linecap="round"
      />
    </svg>
  );
}

function Row(props: {
  track: Track;
  at: number;
  isCurrent: boolean;
  canReorder: boolean;
  dragging: boolean;
  transformY: number;
  onHandlePointerDown?: (e: PointerEvent) => void;
}) {
  const [anchor, setAnchor] = createSignal<HTMLElement | null>(null);
  const close = () => setAnchor(null);
  const isCurrent = () => props.isCurrent;

  const rowStyle = () => {
    if (props.dragging) {
      return {
        transform: `translate3d(0, ${props.transformY}px, 0) scale(1.025)`,
        'z-index': '30',
        transition: 'none',
      };
    }
    if (props.transformY !== 0) {
      return {
        transform: `translate3d(0, ${props.transformY}px, 0)`,
        transition: 'transform 220ms cubic-bezier(0.22, 1, 0.36, 1)',
      };
    }
    return {
      transform: 'translate3d(0, 0, 0)',
      transition: 'transform 220ms cubic-bezier(0.22, 1, 0.36, 1)',
    };
  };

  return (
    <li
      style={rowStyle()}
      class={`track-row group/row relative grid h-[56px] grid-cols-[40px_minmax(0,1fr)_auto] items-center gap-x-3 rounded-[12px] px-2.5 transition-[background-color,border-color,opacity,box-shadow] duration-150 select-none ${
        props.dragging
          ? '!bg-white/[0.16] !border-white/30 shadow-[inset_0_1px_0_rgba(255,255,255,0.42),0_16px_38px_rgba(0,0,0,0.55)] cursor-grabbing'
          : isCurrent()
            ? '!bg-white/[0.14] !border-white/30 shadow-[inset_0_1px_0_rgba(255,255,255,0.4),0_6px_20px_rgba(0,0,0,0.45)] cursor-pointer'
            : 'hover:bg-white/[0.06] cursor-pointer'
      }`}
      data-current={isCurrent() || undefined}
      data-dragging={props.dragging || undefined}
      onClick={(e) => {
        if (props.dragging) return;
        if ((e.target as HTMLElement).closest('button, [role="menu"], [data-drag-handle]')) return;
        playerStore.jump(props.at);
      }}
    >
      <div class="relative size-10">
        <Artwork src={props.track.thumb} track={props.track} displayWidth={40} radius="var(--radius-artwork-small)" />
        <button
          class="absolute -top-1.5 -left-1.5 hidden size-[22px] place-items-center rounded-full bg-black/80 border border-white/20 text-primary shadow-[0_2px_6px_#0006] group-hover/row:grid"
          aria-label={`Remove ${props.track.title}`}
          onClick={() => playerStore.removeFromQueue(props.at)}
        >
          <Icon of={X} size={14} class="scale-75" />
        </button>
      </div>
      <button
        class="flex min-w-0 flex-col text-start"
        onClick={() => {
          if (!props.dragging) playerStore.jump(props.at);
        }}
        aria-label={`Play ${props.track.title}`}
      >
        <span class={`truncate type-body ${isCurrent() ? 'text-primary font-semibold' : 'text-primary'}`}>{props.track.title}</span>
        <span class="truncate type-caption-1 text-secondary">{(props.track.artists || []).join(', ')}</span>
      </button>
      <div class="relative flex items-center justify-end gap-1.5">
        <Show
          when={props.canReorder}
          fallback={
            <span class="min-w-[34px] text-right type-caption-1 tabular-nums text-secondary group-hover/row:hidden group-has-[[data-open]]/row:hidden">
              {formatDuration(props.track.duration)}
            </span>
          }
        >
          <button
            class="hidden size-7 place-items-center rounded-full text-key group-hover/row:grid data-open:grid"
            aria-label={`More options for ${props.track.title}`}
            aria-haspopup="menu"
            data-open={anchor() !== null || undefined}
            onClick={(e) => setAnchor(anchor() ? null : e.currentTarget)}
          >
            <Icon of={MoreHorizontal} size={16} />
          </button>
          <button
            type="button"
            data-drag-handle
            class={`grid size-8 place-items-center rounded-full touch-none transition-colors duration-150 ${
              props.dragging
                ? 'text-primary cursor-grabbing bg-white/[0.12]'
                : 'text-white/45 hover:text-white/90 cursor-grab active:cursor-grabbing'
            }`}
            aria-label={`Hold and drag to reorder ${props.track.title}`}
            title="Hold and drag to reorder"
            onPointerDown={(e) => props.onHandlePointerDown?.(e)}
          >
            <EqualGripIcon />
          </button>
        </Show>
        <Show when={!props.canReorder}>
          <button
            class="hidden size-7 place-items-center rounded-full text-key group-hover/row:grid data-open:grid"
            aria-label={`More options for ${props.track.title}`}
            aria-haspopup="menu"
            data-open={anchor() !== null || undefined}
            onClick={(e) => setAnchor(anchor() ? null : e.currentTarget)}
          >
            <Icon of={MoreHorizontal} size={16} />
          </button>
        </Show>
      </div>
      <Show when={anchor()}>
        <Menu anchor={anchor()!} onClose={close} label={props.track.title}>
          <MenuItem onSelect={() => playerStore.jump(props.at)}>Play Now</MenuItem>
          <MenuItem
            onSelect={() => {
              playerStore.removeFromQueue(props.at);
              playerStore.enqueueNext(props.track);
            }}
          >
            Play Next
          </MenuItem>
          <MenuSeparator />
          <MenuItem destructive onSelect={() => playerStore.removeFromQueue(props.at)}>
            Remove from Up Next
          </MenuItem>
        </Menu>
      </Show>
    </li>
  );
}

const SLEEP_CHOICES = [15, 30, 60] as const;

/** Apple Music-style Up Next queue: Now Playing, Next in Queue, and Autoplay with hold-and-drag (=) reordering. */
export function UpNext(props: { embedded?: boolean }) {
  const [anchor, setAnchor] = createSignal<HTMLElement | null>(null);
  const [drag, setDrag] = createSignal<DragState | null>(null);
  const isCurrentTrack = createSelector(() => playerStore.current?.id ?? null);
  const close = () => setAnchor(null);

  let cleanupDrag: (() => void) | null = null;
  onCleanup(() => cleanupDrag?.());

  const startHandleDrag = (
    e: PointerEvent,
    section: string,
    fromIdx: number,
    items: { track: Track; at: number }[],
  ) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    e.preventDefault();
    e.stopPropagation();

    cleanupDrag?.();
    const startY = e.clientY;
    const pointerId = e.pointerId;
    const target = e.currentTarget as HTMLElement;
    const fromAt = items[fromIdx]?.at;
    if (fromAt === undefined) return;

    try {
      target.setPointerCapture(pointerId);
    } catch {
      // ignore if capture unsupported
    }

    setDrag({ section, fromIdx, toIdx: fromIdx, fromAt, dy: 0, items });

    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      const dy = ev.clientY - startY;
      const maxIdx = items.length - 1;
      const rawTo = fromIdx + Math.round(dy / ROW_STRIDE);
      const toIdx = Math.max(0, Math.min(maxIdx, rawTo));
      setDrag({ section, fromIdx, toIdx, fromAt, dy, items });
    };

    const finish = (commit: boolean) => {
      const current = drag();
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      try {
        if (target.hasPointerCapture(pointerId)) target.releasePointerCapture(pointerId);
      } catch {
        // ignore
      }
      setDrag(null);
      cleanupDrag = null;
      if (commit && current && current.toIdx !== current.fromIdx) {
        const destAt = current.items[current.toIdx]?.at;
        if (destAt !== undefined && destAt !== current.fromAt) {
          playerStore.moveInQueue(current.fromAt, destAt);
        }
      }
    };

    const onUp = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      finish(true);
    };
    const onCancel = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      finish(false);
    };

    window.addEventListener('pointermove', onMove, { passive: true });
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    cleanupDrag = () => finish(false);
  };

  const canClear = () => playerStore.index >= 0 && playerStore.index + 1 < playerStore.queue.length;
  const upcoming = () =>
    playerStore.queue
      .map((track, at) => ({ track, at }))
      .filter(({ at }) => at > playerStore.index);
  const split = () => (playerStore.autoStart != null ? playerStore.autoStart : playerStore.queue.length);
  const beforeAutoplay = () => upcoming().filter(({ at }) => at < split());
  const afterAutoplay = () => upcoming().filter(({ at }) => at >= split());
  const sleepMinutes = () =>
    playerStore.sleepUntil ? Math.max(1, Math.round((playerStore.sleepUntil - Date.now()) / 60_000)) : null;

  const rowOffset = (section: string, idx: number): number => {
    const d = drag();
    if (!d || d.section !== section) return 0;
    if (idx === d.fromIdx) return d.dy;
    if (d.fromIdx < d.toIdx && idx > d.fromIdx && idx <= d.toIdx) return -ROW_STRIDE;
    if (d.fromIdx > d.toIdx && idx < d.fromIdx && idx >= d.toIdx) return ROW_STRIDE;
    return 0;
  };

  const rows = (section: string, items: { track: Track; at: number }[]) => (
    <For each={items}>
      {({ track, at }, idx) => (
        <Row
          track={track}
          at={at}
          isCurrent={isCurrentTrack(track.id)}
          canReorder={!isCurrentTrack(track.id) && items.length > 1}
          dragging={drag()?.section === section && drag()?.fromIdx === idx()}
          transformY={rowOffset(section, idx())}
          onHandlePointerDown={(e) => startHandleDrag(e, section, idx(), items)}
        />
      )}
    </For>
  );

  return (
    <>
      <div class={props.embedded ? 'flex items-center gap-1.5 pb-3' : 'flex items-center gap-1.5 px-5 pt-[23px] pb-3'}>
        <h3 class="flex-1 type-title-2-emphasized">Up Next</h3>
        <Show when={canClear()}>
          <button class="mr-1 rounded-full px-2.5 py-1 type-caption-1-emphasized text-key hover:bg-white/[0.08] transition-colors" onClick={() => playerStore.clearQueue()}>
            Clear
          </button>
        </Show>
        <button
          class={square}
          aria-label="AutoPlay"
          title="AutoPlay: keep playing similar music when the queue ends"
          aria-pressed={playerStore.autoDj}
          onClick={() => playerStore.setAutoDj(!playerStore.autoDj)}
        >
          <Icon of={InfinityIcon} size={16} />
        </button>
        <button class={square} aria-label="Playback options" aria-haspopup="menu" onClick={(e) => setAnchor(e.currentTarget)}>
          <Icon of={MoreHorizontal} size={16} />
        </button>
        <Show when={anchor()}>
          <Menu anchor={anchor()!} onClose={close} label="Playback options">
            <MenuHeader>Sleep Timer</MenuHeader>
            <For each={SLEEP_CHOICES}>
              {(minutes) => (
                <MenuItem
                  checked={sleepMinutes() != null && Math.abs(sleepMinutes()! - minutes) <= 1}
                  onSelect={() => playerStore.setSleepTimer(minutes)}
                >
                  {minutes} minutes
                </MenuItem>
              )}
            </For>
            <MenuItem checked={playerStore.sleepUntil === null} onSelect={() => playerStore.setSleepTimer(null)}>
              Off
            </MenuItem>
          </Menu>
        </Show>
      </div>

      <Show
        when={upcoming().length > 0 || playerStore.current}
        fallback={
          <div class="flex flex-1 flex-col items-center justify-center gap-3 px-6 pb-20 text-center type-callout text-secondary">
            <p class="type-callout-emphasized">Nothing in Up Next</p>
            <p>
              {playerStore.autoDj && playerStore.repeat === 0 && playerStore.index >= 0
                ? 'AutoPlay is finding similar music.'
                : 'Songs you play next appear here.'}
            </p>
          </div>
        }
      >
        <div
          class={`min-h-0 flex-1 overflow-y-auto px-2 [scrollbar-width:thin] [mask-image:linear-gradient(to_bottom,transparent_0%,black_3%,black_94%,transparent_100%)] ${
            props.embedded ? 'pb-10' : 'pb-[120px]'
          }`}
        >
          <Show when={playerStore.current}>
            {(cur) => (
              <div class="mb-3">
                <h4 class="mx-2.5 mb-1 type-caption-1-emphasized uppercase tracking-wider text-secondary/75">
                  Now Playing
                </h4>
                <ol class={list}>
                  <Row
                    track={cur()}
                    at={playerStore.index}
                    isCurrent={true}
                    canReorder={false}
                    dragging={false}
                    transformY={0}
                  />
                </ol>
              </div>
            )}
          </Show>

          <Show when={beforeAutoplay().length > 0}>
            <h4 class="mx-2.5 mb-1 type-caption-1-emphasized uppercase tracking-wider text-secondary/75">
              Next in Queue
            </h4>
            <ol class={list}>{rows('queue', beforeAutoplay())}</ol>
          </Show>

          <Show when={afterAutoplay().length > 0}>
            <div class="mt-4 rounded-[14px] border border-white/[0.08] bg-white/[0.03] px-1 pt-2.5 pb-1.5">
              <div class="mx-2.5 mb-2 flex items-center justify-between gap-2">
                <div class="min-w-0">
                  <h4 class="flex items-center gap-1.5 type-callout-emphasized text-primary">
                    <Icon of={InfinityIcon} size={14} class="text-key" /> Autoplay
                  </h4>
                  <p class="truncate type-caption-1 text-secondary">Similar music from YouTube Music radio.</p>
                </div>
                <button
                  class={`rounded-full px-2.5 py-1 type-caption-1-emphasized transition-[transform,background-color,color] duration-150 active:scale-[0.94] ${
                    playerStore.autoDj
                      ? 'bg-white/[0.16] text-primary shadow-[inset_0_1px_0_rgba(255,255,255,0.28)]'
                      : 'bg-white/[0.06] text-secondary hover:text-primary'
                  }`}
                  onClick={() => playerStore.setAutoDj(!playerStore.autoDj)}
                >
                  {playerStore.autoDj ? 'On' : 'Off'}
                </button>
              </div>
              <ol class={list}>{rows('auto', afterAutoplay())}</ol>
            </div>
          </Show>
        </div>
      </Show>
    </>
  );
}

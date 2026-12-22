import { For, Show, createSignal } from 'solid-js';
import { ChevronDown, ChevronUp, Infinity as InfinityIcon, MoreHorizontal, X } from 'lucide-solid';
import { Icon } from '@/components/icons/Icon';
import { Menu, MenuHeader, MenuItem, MenuSeparator } from '@/components/Menu';
import { Artwork } from '@/components/music/Artwork';
import { formatDuration } from '@/components/music/links';
import type { Track } from '@/lib/types';
import { playerStore } from '@/store/player';

const square =
  'grid size-7 place-items-center rounded-[8px] text-secondary hover:text-primary hover:bg-white/[0.12] hover:shadow-[inset_0_1px_0_rgba(255,255,255,0.25)] transition-all duration-150 active:scale-90 aria-pressed:text-key';
const reorderBtn =
  'grid size-6 place-items-center rounded-full text-secondary/80 hover:text-primary hover:bg-white/[0.14] transition-all duration-150 active:scale-90 disabled:opacity-25 disabled:pointer-events-none';
const list = 'flex flex-col gap-0.5';

function Row(props: {
  track: Track;
  at: number;
  canMoveUp: boolean;
  canMoveDown: boolean;
  onDragStart: (at: number) => void;
  onDropAt: (at: number) => void;
  dragging: boolean;
}) {
  const [anchor, setAnchor] = createSignal<HTMLElement | null>(null);
  const [over, setOver] = createSignal(false);
  const close = () => setAnchor(null);
  const isCurrent = () => playerStore.current?.id === props.track.id;

  return (
    <li
      class={`track-row group/row relative grid h-[56px] grid-cols-[40px_minmax(0,1fr)_auto] items-center gap-x-3 rounded-[12px] px-2.5 transition-all duration-150 data-dragging:opacity-40 data-over:before:absolute data-over:before:inset-x-2.5 data-over:before:-top-px data-over:before:border-t-2 data-over:before:border-t-key cursor-pointer ${
        isCurrent()
          ? '!bg-white/[0.14] !border-white/30 shadow-[inset_0_1px_0_rgba(255,255,255,0.4),0_6px_20px_rgba(0,0,0,0.45)]'
          : 'hover:bg-white/[0.06]'
      }`}
      data-current={isCurrent() || undefined}
      data-over={over() || undefined}
      data-dragging={props.dragging || undefined}
      draggable
      onDragStart={(e) => {
        e.dataTransfer!.effectAllowed = 'move';
        props.onDragStart(props.at);
      }}
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        props.onDropAt(props.at);
      }}
      onClick={(e) => {
        if ((e.target as HTMLElement).closest('button, [role="menu"]')) return;
        playerStore.jump(props.at);
      }}
    >
      <div class="relative size-10">
        <Artwork src={props.track.thumb} track={props.track} displayWidth={40} radius="var(--radius-artwork-small)" />
        <button
          class="absolute -top-1.5 -left-1.5 hidden size-[22px] place-items-center rounded-full bg-thick-material text-primary shadow-[0_1px_3px_#0004] [backdrop-filter:blur(10px)] group-hover/row:grid"
          aria-label={`Remove ${props.track.title}`}
          onClick={() => playerStore.removeFromQueue(props.at)}
        >
          <Icon of={X} size={14} class="scale-75" />
        </button>
      </div>
      <button
        class="flex min-w-0 flex-col text-start"
        onClick={() => playerStore.jump(props.at)}
        aria-label={`Play ${props.track.title}`}
      >
        <span class={`truncate type-body ${isCurrent() ? 'text-primary font-semibold' : 'text-primary'}`}>{props.track.title}</span>
        <span class="truncate type-caption-1 text-secondary">{(props.track.artists || []).join(', ')}</span>
      </button>
      <div class="relative flex items-center justify-end gap-0.5">
        <Show when={!isCurrent()}>
          <div class="hidden items-center gap-0.5 group-hover/row:flex group-has-[[data-open]]/row:flex">
            <button
              class={reorderBtn}
              disabled={!props.canMoveUp}
              aria-label={`Move ${props.track.title} up`}
              title="Move up"
              onClick={() => playerStore.moveInQueue(props.at, props.at - 1)}
            >
              <Icon of={ChevronUp} size={14} />
            </button>
            <button
              class={reorderBtn}
              disabled={!props.canMoveDown}
              aria-label={`Move ${props.track.title} down`}
              title="Move down"
              onClick={() => playerStore.moveInQueue(props.at, props.at + 1)}
            >
              <Icon of={ChevronDown} size={14} />
            </button>
          </div>
        </Show>
        <span class="min-w-[34px] text-right type-caption-1 tabular-nums text-secondary group-hover/row:hidden group-has-[[data-open]]/row:hidden">
          {formatDuration(props.track.duration)}
        </span>
        <button
          class="hidden size-7 place-items-center rounded-full text-key group-hover/row:grid data-open:grid"
          aria-label={`More options for ${props.track.title}`}
          aria-haspopup="menu"
          data-open={anchor() !== null || undefined}
          onClick={(e) => setAnchor(anchor() ? null : e.currentTarget)}
        >
          <Icon of={MoreHorizontal} size={16} />
        </button>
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

/** BitChord-inspired Up Next queue: Now Playing, Next in Queue with up/down reordering, and Autoplay. */
export function UpNext(props: { embedded?: boolean }) {
  const [anchor, setAnchor] = createSignal<HTMLElement | null>(null);
  const [dragFrom, setDragFrom] = createSignal<number | null>(null);
  const close = () => setAnchor(null);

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

  const rows = (items: { track: Track; at: number }[]) => (
    <For each={items}>
      {({ track, at }, idx) => (
        <Row
          track={track}
          at={at}
          canMoveUp={idx() > 0}
          canMoveDown={idx() < items.length - 1}
          dragging={dragFrom() === at}
          onDragStart={setDragFrom}
          onDropAt={(to) => {
            const from = dragFrom();
            if (from !== null) playerStore.moveInQueue(from, to);
            setDragFrom(null);
          }}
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
                    canMoveUp={false}
                    canMoveDown={false}
                    dragging={false}
                    onDragStart={() => {}}
                    onDropAt={() => {}}
                  />
                </ol>
              </div>
            )}
          </Show>

          <Show when={beforeAutoplay().length > 0}>
            <h4 class="mx-2.5 mb-1 type-caption-1-emphasized uppercase tracking-wider text-secondary/75">
              Next in Queue
            </h4>
            <ol class={list}>{rows(beforeAutoplay())}</ol>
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
                  class={`rounded-full px-2.5 py-1 type-caption-1-emphasized transition-all ${
                    playerStore.autoDj
                      ? 'bg-white/[0.16] text-primary shadow-[inset_0_1px_0_rgba(255,255,255,0.28)]'
                      : 'bg-white/[0.06] text-secondary hover:text-primary'
                  }`}
                  onClick={() => playerStore.setAutoDj(!playerStore.autoDj)}
                >
                  {playerStore.autoDj ? 'On' : 'Off'}
                </button>
              </div>
              <ol class={list}>{rows(afterAutoplay())}</ol>
            </div>
          </Show>
        </div>
      </Show>
    </>
  );
}

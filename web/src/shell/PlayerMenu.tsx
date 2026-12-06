import { For, Show, createEffect, createMemo, createSignal, onCleanup } from 'solid-js';
import { useQuery } from '@tanstack/solid-query';
import { Check, MoreHorizontal } from 'lucide-solid';
import { ART_MODES, artModeStore } from '@/store/artMode';
import { playerStore } from '@/store/player';
import { uiStore } from '@/store/ui';
import { api } from '@/lib/api';
import { isVideoThumbnail, sizedArtwork } from '@/lib/artwork';
import { ArtVolume } from './ArtControls';

const LABEL: Record<string, string> = {
  art: 'Static Artwork (Clean & Crisp)',
  motion: 'Apple Visualizer (Motion Art)',
  mv: 'Music Video (YouTube 1080p)',
};

/** The player's three dots: what the glass behind the art is made of, the Up Next list, and volume. */
export function PlayerMenu(props: {
  class?: string;
  up?: boolean;
  /** Overrides the side-panel Up Next toggle (the full-screen player has its own column). */
  upNext?: { active: () => boolean; toggle: () => void };
  showVolume?: boolean;
}) {
  const [open, setOpen] = createSignal(false);
  let root!: HTMLDivElement;

  createEffect(() => {
    if (!open()) return;
    const away = (event: PointerEvent) => {
      if (!root?.contains(event.target as Node)) setOpen(false);
    };
    const esc = (event: KeyboardEvent) => event.key === 'Escape' && setOpen(false);
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', esc);
    onCleanup(() => {
      document.removeEventListener('pointerdown', away);
      document.removeEventListener('keydown', esc);
    });
  });

  const upNextActive = () => (props.upNext ? props.upNext.active() : uiStore.sidePanel === 'up-next');
  const currentTrack = () => playerStore.current;

  const artworkQuery = useQuery(() => ({
    queryKey: ['artwork-options', currentTrack()?.id],
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      currentTrack() ? api.artwork(currentTrack()!, signal) : Promise.resolve({ thumb: null, candidates: [] }),
    enabled: open() && !!currentTrack(),
    staleTime: 24 * 60 * 60 * 1000,
    retry: false,
  }));

  const coverOptions = createMemo(() => {
    const t = currentTrack();
    if (!t) return [];
    const list: { source: string; thumb: string; album?: string | null }[] = [];
    const seen = new Set<string>();
    const add = (item: { source: string; thumb: string; album?: string | null }) => {
      const base = item.thumb.split(/[=?]/)[0];
      if (!item.thumb || seen.has(base)) return;
      seen.add(base);
      list.push(item);
    };
    if (t.thumb && !isVideoThumbnail(t.thumb)) {
      add({ source: t.source === 'saavn' ? 'JioSaavn' : 'Original', thumb: t.thumb, album: t.album || null });
    }
    for (const c of artworkQuery.data?.candidates || []) {
      add(c);
    }
    return list;
  });

  const activeThumbBase = () => (currentTrack()?.thumb || '').split(/[=?]/)[0];

  return (
    <div ref={root} class="relative">
      <button class={props.class ?? ''} aria-label="More options" aria-haspopup="menu" aria-expanded={open()} onClick={() => setOpen((v) => !v)}>
        <MoreHorizontal size={18} />
      </button>
      <Show when={open()}>
        <div
          role="menu"
          class={`absolute right-0 z-[80] w-64 rounded-[16px] border border-white/18 bg-black/50 p-1.5 shadow-[0_36px_90px_rgba(0,0,0,0.9),inset_0_1px_0_rgba(255,255,255,0.55),inset_0_0_0_1px_rgba(255,255,255,0.1)] backdrop-blur-[32px] backdrop-saturate-[2] animate-[fade-in_140ms_ease-out_both] ${(props.up ?? true) ? 'bottom-full mb-3' : 'top-full mt-2'}`}
        >
          <p class="px-3 pt-1.5 pb-1 type-[700_10px/14px] tracking-[0.16em] text-tertiary uppercase">Background</p>
          <For each={ART_MODES}>
            {(item) => (
              <button
                role="menuitemradio"
                aria-checked={artModeStore.mode === item}
                class="flex h-9 w-full items-center justify-between rounded-[9px] px-3 text-left type-[500_13px/18px] text-white hover:bg-white/10"
                onClick={() => artModeStore.setMode(item)}
              >
                {LABEL[item]}
                <Show when={artModeStore.mode === item}>
                  <Check size={15} aria-hidden="true" />
                </Show>
              </button>
            )}
          </For>
          <div class="my-1.5 h-px bg-white/10" />
          <button
            role="menuitemcheckbox"
            aria-checked={upNextActive()}
            class="flex h-9 w-full items-center justify-between rounded-[9px] px-3 text-left type-[500_13px/18px] text-white hover:bg-white/10"
            onClick={() => {
              if (props.upNext) props.upNext.toggle();
              else uiStore.toggleSidePanel('up-next');
              setOpen(false);
            }}
          >
            Up Next / Autoplay list
            <Show when={upNextActive()}>
              <Check size={15} aria-hidden="true" />
            </Show>
          </button>
          <Show when={currentTrack() && (coverOptions().length > 0 || artworkQuery.isFetching)}>
            <div class="my-1.5 h-px bg-white/10" />
            <p class="px-3 pt-1 pb-1 type-[700_10px/14px] tracking-[0.16em] text-tertiary uppercase">Cover Art</p>
            <Show when={coverOptions().length > 0} fallback={<p class="px-3 py-1.5 type-[400_12px/16px] text-white/55">Loading covers…</p>}>
              <div class="max-h-40 overflow-y-auto space-y-0.5">
                <For each={coverOptions()}>
                  {(opt) => {
                    const isSelected = () => activeThumbBase() === opt.thumb.split(/[=?]/)[0];
                    return (
                      <button
                        role="menuitemradio"
                        aria-checked={isSelected()}
                        class="flex h-10 w-full items-center gap-2.5 rounded-[9px] px-2.5 text-left text-white hover:bg-white/10"
                        onClick={() => {
                          playerStore.setTrackThumb(opt.thumb);
                          setOpen(false);
                        }}
                      >
                        <img
                          src={sizedArtwork(opt.thumb, 28)}
                          alt=""
                          referrerPolicy="no-referrer"
                          class="size-7 shrink-0 rounded-[5px] object-cover bg-white/10"
                        />
                        <div class="min-w-0 flex-1">
                          <div class="truncate type-[500_12px/15px]">{opt.source}</div>
                          <Show when={opt.album}>
                            <div class="truncate type-[400_10px/13px] text-white/55">{opt.album}</div>
                          </Show>
                        </div>
                        <Show when={isSelected()}>
                          <Check size={14} class="shrink-0" aria-hidden="true" />
                        </Show>
                      </button>
                    );
                  }}
                </For>
              </div>
            </Show>
          </Show>
          <Show when={props.showVolume ?? true}>
            <div class="px-3 pt-2 pb-1.5">
              <ArtVolume />
            </div>
          </Show>
        </div>
      </Show>
    </div>
  );
}

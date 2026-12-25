import { createEffect, createMemo, createSignal, For, onCleanup, Show } from 'solid-js';
import { useQuery } from '@tanstack/solid-query';
import { Check, Clapperboard, Disc3, MoreHorizontal, Sparkles } from 'lucide-solid';
import { StarFilledIcon, StarIcon } from '@/components/icons/Transport';
import { Menu, MenuHeader, MenuItem, MenuSeparator } from '@/components/Menu';
import { Icon } from '@/components/icons/Icon';
import { ART_MODE_LABEL, ART_MODES, artModeStore, type ArtMode } from '@/store/artMode';
import { playerStore } from '@/store/player';
import { uiStore } from '@/store/ui';
import { api } from '@/lib/api';
import { isVideoThumbnail, sizedArtwork } from '@/lib/artwork';
import { ArtVolume } from './ArtControls';

const modeIcon = (mode: ArtMode) => {
  if (mode === 'motion') return <Icon of={Sparkles} size={16} class="text-white/85" />;
  if (mode === 'mv') return <Icon of={Clapperboard} size={16} class="text-white/85" />;
  return <Icon of={Disc3} size={16} class="text-white/85" />;
};

/** The player's three dots: what the glass behind the art is made of, the Up Next list, and volume. */
export function PlayerMenu(props: {
  class?: string;
  up?: boolean;
  /** Overrides the side-panel Up Next toggle (the full-screen player has its own column). */
  upNext?: { active: () => boolean; toggle: () => void };
  showVolume?: boolean;
}) {
  const [anchor, setAnchor] = createSignal<HTMLElement | null>(null);
  const [fetchArtwork, setFetchArtwork] = createSignal(false);
  const open = () => anchor() !== null;
  const close = () => {
    setFetchArtwork(false);
    setAnchor(null);
  };

  createEffect(() => {
    if (!open()) {
      setFetchArtwork(false);
      return;
    }
    const id = requestAnimationFrame(() => setFetchArtwork(true));
    onCleanup(() => cancelAnimationFrame(id));
  });

  const upNextActive = () => (props.upNext ? props.upNext.active() : uiStore.sidePanel === 'up-next');
  const currentTrack = () => playerStore.current;
  const isDirectVideo = () =>
    Boolean(
      currentTrack()?.originalVideoSound ||
        (currentTrack() && artModeStore.cinemaVideoForTrack?.trackId === currentTrack()!.id),
    );

  const artworkQuery = useQuery(() => ({
    queryKey: ['artwork-options', currentTrack()?.id],
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      currentTrack() ? api.artwork(currentTrack()!, signal) : Promise.resolve({ thumb: null, candidates: [] }),
    enabled: fetchArtwork() && !!currentTrack(),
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
    <div class="relative">
      <button
        class={`vy-more ${props.class ?? ''}`}
        aria-label="More options"
        aria-haspopup="menu"
        aria-expanded={open()}
        onClick={(e) => setAnchor(open() ? null : e.currentTarget)}
      >
        <Icon of={MoreHorizontal} size={18} />
      </button>
      <Show when={anchor()}>
        {(btn) => (
          <Menu
            anchor={btn()}
            placement={(props.up ?? true) ? 'above-end' : 'below-end'}
            onClose={close}
            label="Player options"
          >
            <Show when={currentTrack()}>
              {(track) => {
                const liked = () => playerStore.favorites.some((f) => f.id === track().id);
                return (
                  <MenuItem
                    icon={liked() ? <StarFilledIcon size={16} /> : <StarIcon size={16} />}
                    onSelect={() => {
                      const added = playerStore.toggleFavorite(track());
                      playerStore.showToast(added ? `♥ ${track().title}` : `Removed ${track().title}`);
                    }}
                  >
                    {liked() ? 'Unfavorite' : 'Favorite'}
                  </MenuItem>
                );
              }}
            </Show>
            <MenuSeparator />
            <Show when={!isDirectVideo()}>
              <MenuHeader>Display Mode</MenuHeader>
              <For each={ART_MODES}>
                {(item) => (
                  <MenuItem
                    checked={artModeStore.mode === item}
                    icon={modeIcon(item)}
                    keepOpen
                    onSelect={() => artModeStore.setMode(item)}
                  >
                    {ART_MODE_LABEL[item]}
                  </MenuItem>
                )}
              </For>
              <MenuSeparator />
            </Show>
            <MenuItem
              checked={upNextActive()}
              onSelect={() => {
                if (props.upNext) props.upNext.toggle();
                else uiStore.toggleSidePanel('up-next');
              }}
            >
              Up Next / Autoplay list
            </MenuItem>
            <Show when={currentTrack() && (coverOptions().length > 0 || artworkQuery.isFetching)}>
              <MenuSeparator />
              <MenuHeader>Cover Art</MenuHeader>
              <Show when={coverOptions().length > 0} fallback={<p class="px-3 py-1.5 type-[400_12px/16px] text-white/55">Loading…</p>}>
                <div class="grid grid-cols-4 gap-1.5 px-2 py-1">
                  <For each={coverOptions()}>
                    {(opt) => {
                      const isSelected = () => activeThumbBase() === opt.thumb.split(/[=?]/)[0];
                      return (
                        <button
                          type="button"
                          role="menuitemradio"
                          aria-checked={isSelected()}
                          aria-label={`${opt.source}${opt.album ? ` — ${opt.album}` : ''}`}
                          title={`${opt.source}${opt.album ? ` • ${opt.album}` : ''}`}
                          class={`relative aspect-square w-full overflow-hidden rounded-[8px] bg-white/10 transition-transform hover:scale-[1.04] active:scale-95 ${
                            isSelected() ? 'ring-2 ring-white' : 'ring-1 ring-white/15 opacity-80 hover:opacity-100'
                          }`}
                          onClick={() => playerStore.setTrackThumb(opt.thumb)}
                        >
                          <img
                            src={sizedArtwork(opt.thumb, 64)}
                            alt=""
                            referrerPolicy="no-referrer"
                            class="size-full object-cover"
                          />
                          <Show when={isSelected()}>
                            <span class="absolute right-1 bottom-1 grid size-4 place-items-center rounded-full bg-black/75 text-white">
                              <Icon of={Check} size={14} class="scale-75" />
                            </span>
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
          </Menu>
        )}
      </Show>
    </div>
  );
}

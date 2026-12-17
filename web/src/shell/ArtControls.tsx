import { For, Show, createSignal } from 'solid-js';
import { MoreHorizontal } from 'lucide-solid';
import { Menu, MenuItem } from '@/components/Menu';
import { Icon } from '@/components/icons/Icon';
import { VolumeIcon } from '@/components/icons/Transport';
import { ART_MODES, ART_MODE_LABEL, artModeStore } from '@/store/artMode';
import { playerStore } from '@/store/player';

/** The poster's corner menu: static artwork, motion artwork or the music video. */
export function ArtModeMenu() {
  const [anchor, setAnchor] = createSignal<HTMLElement | null>(null);
  const close = () => setAnchor(null);
  const isDirectVideo = () =>
    Boolean(
      playerStore.current?.originalVideoSound ||
        (playerStore.current && artModeStore.cinemaVideoForTrack?.trackId === playerStore.current.id),
    );

  return (
    <Show when={!isDirectVideo()}>
      <div class="absolute top-2 right-2 z-20" onClick={(event) => event.stopPropagation()}>
      <button
        type="button"
        aria-label="Artwork options"
        aria-haspopup="menu"
        aria-expanded={anchor() !== null}
        class="vy-more grid size-9 place-items-center rounded-full bg-black/35 text-white opacity-0 [backdrop-filter:blur(14px)] transition-[opacity,background-color] duration-200 group-hover/poster:opacity-100 hover:bg-black/55 focus-visible:opacity-100 max-md:opacity-100 aria-expanded:opacity-100"
        onClick={(event) => setAnchor(anchor() ? null : event.currentTarget)}
      >
        <Icon of={MoreHorizontal} size={18} />
      </button>
      <Show when={anchor()}>
        {(btn) => (
          <Menu anchor={btn()} placement="below-end" onClose={close} label="Artwork options" class="w-52">
            <For each={ART_MODES}>
              {(item) => (
                <MenuItem
                  checked={artModeStore.mode === item}
                  onSelect={() => artModeStore.setMode(item)}
                >
                  {ART_MODE_LABEL[item]}
                </MenuItem>
              )}
            </For>
          </Menu>
        )}
      </Show>
      </div>
    </Show>
  );
}

/** Speaker (mutes) and a level line, for the art mode. */
export function ArtVolume() {
  const muted = () => playerStore.muted;
  const level = () => (muted() ? 0 : playerStore.volume);
  return (
    <div class="flex w-full max-w-[320px] items-center gap-3">
      <button
        type="button"
        class="grid size-8 flex-none place-items-center rounded-full text-secondary transition-colors hover:bg-white/10 hover:text-primary"
        aria-label={muted() ? 'Unmute' : 'Mute'}
        onClick={() => playerStore.toggleMute()}
      >
        <VolumeIcon level={level()} size={18} />
      </button>
      <input
        type="range"
        min={0}
        max={1}
        step={0.01}
        value={level()}
        aria-label="Volume"
        class="h-1 min-w-0 flex-1 cursor-pointer appearance-none rounded-full bg-white/18 accent-white [&::-webkit-slider-thumb]:size-3 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-white"
        style={{ background: `linear-gradient(90deg,#fff ${level() * 100}%,rgba(255,255,255,.18) ${level() * 100}%)` }}
        onInput={(event) => playerStore.setVolume(Number(event.currentTarget.value))}
      />
    </div>
  );
}

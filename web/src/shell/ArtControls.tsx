import { VolumeIcon } from '@/components/icons/Transport';
import { playerStore } from '@/store/player';

/** Speaker (mutes) and a level line, for the art mode and cinema controls. */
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

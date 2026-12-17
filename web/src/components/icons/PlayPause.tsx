/**
 * Morphing Play ↔ Pause icon.
 * Both shapes share an identical 2-path, 4-vertex structure so CSS `d: path(...)`
 * interpolates smoothly in Chromium/Firefox while the `d` attribute keeps Safari exact.
 */
const PLAY_L = 'M7 4.5 L12 7.63 L12 16.38 L7 19.5 Z';
const PLAY_R = 'M12 7.63 L19 12 L19 12 L12 16.38 Z';
const PAUSE_L = 'M7 5 L10.5 5 L10.5 19 L7 19 Z';
const PAUSE_R = 'M13.5 5 L17 5 L17 19 L13.5 19 Z';

export function PlayPause(props: { playing: boolean; size?: number; class?: string }) {
  const s = () => props.size ?? 28;
  return (
    <svg
      width={s()}
      height={s()}
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
      class={`pp-morph ${props.class ?? ''}`}
      data-playing={props.playing || undefined}
    >
      <path class="pp-l" d={props.playing ? PAUSE_L : PLAY_L} />
      <path class="pp-r" d={props.playing ? PAUSE_R : PLAY_R} />
    </svg>
  );
}

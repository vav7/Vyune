import { Show } from 'solid-js';
import { knownArtworkColor, useArtworkColor } from '@/lib/artworkColor';
import { ImageFrost } from '@/components/music/ImageFrost';

/**
 * Clean, band-free OLED player backdrop.
 * - Art / Motion modes: single smooth ImageFrost layer (zero stacked radial/linear gradients = zero banding stripes).
 * - MV mode: pure OLED black (#050505) so 100% of GPU goes to crisp, zero-lag video playback.
 */
export function ArtworkBackdrop(props: {
  artworkUrl: string | null;
  fallbackUrl?: string | null;
  motionVideo?: HTMLVideoElement | null;
  mode?: string;
}) {
  const measured = useArtworkColor(() => (props.mode === 'mv' ? null : props.artworkUrl));
  const color = () => measured() ?? knownArtworkColor(props.fallbackUrl ?? null) ?? null;

  return (
    <div
      class={`pointer-events-none absolute inset-0 -z-1 overflow-hidden ${props.mode === 'mv' ? 'bg-[#050505]' : 'bg-[#070708]'}`}
      aria-hidden="true"
    >
      <Show when={props.mode !== 'mv'}>
        <ImageFrost
          src={props.artworkUrl || props.fallbackUrl || null}
          palette={color()?.palette}
          dim={(color()?.lum ?? 0) > 0.6 ? 0.56 : 0.42}
          class="bg-transparent"
        />
      </Show>
    </div>
  );
}

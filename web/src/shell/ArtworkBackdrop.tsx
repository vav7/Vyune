import { knownArtworkColor, useArtworkColor } from '@/lib/artworkColor';
import { ImageFrost } from '@/components/music/ImageFrost';

/**
 * Restored exact Nov 29 (commit 66bae94) band-free OLED artwork backdrop.
 * - Uses GPU-blurred 240px ImageFrost layer (zero <canvas> banding, zero hue shift,
 *   100% faithful to the actual artwork color).
 * - Falls back to clean OLED dark (#070708) when no artwork is present (never dirty blue).
 */
export function ArtworkBackdrop(props: {
  artworkUrl: string | null;
  fallbackUrl?: string | null;
  variant?: 'fullscreen' | 'page' | 'inline';
  motionVideo?: HTMLVideoElement | null;
  mode?: string;
}) {
  const measured = useArtworkColor(() => props.artworkUrl || props.fallbackUrl || null);
  const color = () => measured() ?? knownArtworkColor(props.fallbackUrl ?? null) ?? null;

  return (
    <div
      class="pointer-events-none absolute inset-0 -z-1 overflow-hidden bg-[#070708]"
      aria-hidden="true"
    >
      <ImageFrost
        src={props.artworkUrl || props.fallbackUrl || null}
        palette={color()?.palette}
        dim={(color()?.lum ?? 0) > 0.6 ? 0.56 : props.variant === 'page' ? 0.54 : 0.42}
        class="bg-transparent"
      />
    </div>
  );
}

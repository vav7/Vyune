import { createEffect } from 'solid-js';
import { knownArtworkColor, lastArtworkColor, rememberArtworkColor, useArtworkColor } from '@/lib/artworkColor';
import { ImageFrost } from '@/components/music/ImageFrost';

/**
 * Instant, vibrant OLED art-bleed backdrop:
 * Paints the sampled palette immediately on frame 1 so there is no black flash,
 * while ImageFrost crossfades blurred high-saturation artwork above it.
 */
export function ArtworkBackdrop(props: {
  artworkUrl: string | null;
  fallbackUrl?: string | null;
  motionVideo?: HTMLVideoElement | null;
  mode?: string;
}) {
  const measured = useArtworkColor(() => props.artworkUrl);
  const color = () => measured() ?? knownArtworkColor(props.fallbackUrl ?? null) ?? lastArtworkColor();

  createEffect(() => {
    const c = measured();
    if (c) rememberArtworkColor(c);
  });

  const paletteStyle = () => {
    const c = color();
    const p = c?.palette;
    const base = c?.background ?? '#0a0a0a';
    const c1 = p?.[0] ?? base;
    const c2 = p?.[1] ?? base;
    return {
      'background-color': base,
      background: `radial-gradient(95% 85% at 18% 18%, ${c1} 0%, color-mix(in srgb, ${c1} 52%, transparent) 34%, transparent 72%), radial-gradient(90% 80% at 82% 82%, ${c2} 0%, color-mix(in srgb, ${c2} 48%, transparent) 36%, transparent 74%), ${base}`,
    };
  };

  return (
    <div
      class="pointer-events-none absolute inset-0 -z-1 overflow-hidden transition-colors duration-500"
      style={paletteStyle()}
      aria-hidden="true"
    >
      <ImageFrost
        src={props.artworkUrl || props.fallbackUrl || null}
        palette={color()?.palette}
        dim={(color()?.lum ?? 0) > 0.6 ? 0.34 : 0.22}
        class="bg-transparent"
      />
    </div>
  );
}

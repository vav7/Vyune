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
    const c3 = p?.[2] ?? c1;
    return {
      'background-color': base,
      background: [
        `radial-gradient(92% 86% at 16% 18% in oklab, ${c1} 0%, color-mix(in oklab, ${c1} 68%, transparent) 24%, color-mix(in oklab, ${c1} 34%, transparent) 48%, color-mix(in oklab, ${c1} 10%, transparent) 70%, transparent 94%)`,
        `radial-gradient(90% 84% at 84% 82% in oklab, ${c2} 0%, color-mix(in oklab, ${c2} 66%, transparent) 26%, color-mix(in oklab, ${c2} 30%, transparent) 50%, color-mix(in oklab, ${c2} 8%, transparent) 72%, transparent 96%)`,
        `radial-gradient(76% 70% at 76% 18% in oklab, ${c3} 0%, color-mix(in oklab, ${c3} 52%, transparent) 30%, color-mix(in oklab, ${c3} 16%, transparent) 58%, transparent 88%)`,
        base,
      ].join(', '),
    };
  };

  return (
    <div
      class="pointer-events-none absolute inset-0 -z-1 overflow-hidden transition-[background-color] duration-[1200ms] ease-[cubic-bezier(0.22,1,0.36,1)]"
      style={paletteStyle()}
      aria-hidden="true"
    >
      <ImageFrost
        src={props.artworkUrl || props.fallbackUrl || null}
        palette={color()?.palette}
        rich
        fadeMs={1150}
        dim={(color()?.lum ?? 0) > 0.65 ? 0.3 : 0.16}
        class="bg-transparent"
      />
    </div>
  );
}

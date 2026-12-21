import { createEffect, createSignal, For, onCleanup } from 'solid-js';
import { proxiedImg } from '@/lib/api';
import { artworkForPaint } from '@/lib/artwork';

interface Layer {
  url: string;
  id: number;
}

/**
 * Band-free GPU-blurred artwork backdrop:
 * Uses a tiny 120px artwork <img> promoted to its own GPU layer with a half-float
 * CSS blur filter, eliminating the 8-bit <canvas> contour scratches/banding.
 */
export function ImageFrost(props: {
  src: string | null;
  dim?: number;
  palette?: string[];
  class?: string;
  /** Rich full-screen bleed mode: vivid saturation + oklab base wash, zero heavy black curtain. */
  rich?: boolean;
  /** Crossfade duration in ms (defaults to slow 2400ms for calm Home/Search transitions). */
  fadeMs?: number;
}) {
  const [layers, setLayers] = createSignal<Layer[]>([]);
  const fadeMs = () => props.fadeMs ?? 2400;

  createEffect(() => {
    const source = props.src;
    if (!source) {
      setLayers([]);
      return;
    }
    setLayers((previous) =>
      previous.at(-1)?.url === source ? previous : [...previous, { url: source, id: Date.now() }].slice(-2),
    );
    const timer = window.setTimeout(() => setLayers((previous) => previous.slice(-1)), fadeMs() + 300);
    onCleanup(() => window.clearTimeout(timer));
  });

  const veilAlpha = () => Math.min(0.56, Math.max(0.12, props.dim ?? 0.24));
  const p = () => props.palette || [];

  return (
    <div class={`absolute inset-0 overflow-hidden bg-transparent ${props.class ?? ''}`} aria-hidden="true">
      {/* Smooth oklab palette base wash so even low-res thumbnails bloom into rich, band-free HD colour */}
      <div
        class="pointer-events-none absolute inset-[-12%] transition-opacity ease-[cubic-bezier(0.22,1,0.36,1)]"
        style={{
          'transition-duration': `${fadeMs()}ms`,
          opacity: props.rich ? (p().length ? '0.92' : '0') : p().length ? '0.55' : '0',
          background: p().length
            ? [
                `radial-gradient(68% 68% at 18% 22% in oklab, ${p()[0]!} 0%, color-mix(in oklab, ${p()[0]!} 60%, transparent) 32%, color-mix(in oklab, ${p()[0]!} 18%, transparent) 66%, transparent 100%)`,
                `radial-gradient(72% 72% at 84% 78% in oklab, ${p()[1] ?? p()[0]!} 0%, color-mix(in oklab, ${p()[1] ?? p()[0]!} 58%, transparent) 34%, color-mix(in oklab, ${p()[1] ?? p()[0]!} 16%, transparent) 68%, transparent 100%)`,
                `radial-gradient(60% 60% at 72% 20% in oklab, ${p()[2] ?? p()[0]!} 0%, color-mix(in oklab, ${p()[2] ?? p()[0]!} 48%, transparent) 38%, transparent 82%)`,
              ].join(', ')
            : 'none',
        }}
      />
      <For each={layers()}>{(layer) => <FrostLayer url={layer.url} rich={!!props.rich} fadeMs={fadeMs()} />}</For>
      <div
        class="absolute inset-0 transition-[background-color] ease-[cubic-bezier(0.22,1,0.36,1)]"
        style={{
          'transition-duration': `${Math.max(900, Math.round(fadeMs() * 0.75))}ms`,
          'background-color': `rgba(6, 6, 8, ${veilAlpha().toFixed(3)})`,
        }}
      />
    </div>
  );
}

function FrostLayer(props: { url: string; rich: boolean; fadeMs: number }) {
  const [ready, setReady] = createSignal(false);

  return (
    <img
      src={proxiedImg(artworkForPaint(props.url, props.rich ? 640 : 480))}
      alt=""
      aria-hidden="true"
      decoding="async"
      onLoad={() => setReady(true)}
      class={`pointer-events-none absolute inset-0 size-full object-cover transition-opacity ease-[cubic-bezier(0.22,1,0.36,1)] will-change-[opacity] ${
        props.rich
          ? '[filter:saturate(1.58)_contrast(1.06)_brightness(0.92)_blur(60px)] [transform:translate3d(0,0,0)_scale(1.32)] opacity-0'
          : '[filter:saturate(1.25)_brightness(0.98)_blur(54px)] [transform:translate3d(0,0,0)_scale(1.26)] opacity-0'
      } ${ready() ? (props.rich ? 'opacity-82' : 'opacity-90') : 'opacity-0'}`}
      style={{ 'transition-duration': `${props.fadeMs}ms` }}
    />
  );
}

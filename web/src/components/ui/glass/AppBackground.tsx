/*
 * AppBackground.tsx — Vyune dynamic ambient background engine.
 * Always locked to full Living motion flowing from the extracted --amb1..--amb4 palette.
 */

import { createEffect, createSignal, onCleanup, onMount, Show } from 'solid-js';
import { ImageFrost } from '@/components/music/ImageFrost';
import { pageArtStore } from '@/lib/pageArt';

export function AppBackground() {
  const [reducedMotion, setReducedMotion] = createSignal(false);
  const [paused, setPaused] = createSignal(typeof document !== 'undefined' && document.hidden);
  let rootRef!: HTMLDivElement;

  onMount(() => {
    const mq = matchMedia('(prefers-reduced-motion: reduce)');
    setReducedMotion(mq.matches);
    const onMq = () => setReducedMotion(mq.matches);
    mq.addEventListener('change', onMq);

    const onVis = () => setPaused(document.hidden);
    document.addEventListener('visibilitychange', onVis);

    const io = new IntersectionObserver(
      (entries) => setPaused(document.hidden || !entries[0]?.isIntersecting),
      { threshold: 0 },
    );
    io.observe(rootRef);

    onCleanup(() => {
      mq.removeEventListener('change', onMq);
      document.removeEventListener('visibilitychange', onVis);
      io.disconnect();
    });
  });

  createEffect(() => {
    if (reducedMotion()) setPaused(true);
  });

  return (
    <div
      ref={rootRef}
      aria-hidden="true"
      class="pointer-events-none fixed inset-0 z-0 overflow-hidden bg-[#070709]"
      style={{ '--ambient-intensity': 1 }}
    >
      <div class="vy-ambient" data-mode="living" data-paused={paused() || undefined}>
        <i class="vy-blob vy-blob-a" />
        <i class="vy-blob vy-blob-b" />
        <i class="vy-blob vy-blob-c" />
      </div>
      <Show when={pageArtStore.url}>
        {(url) => (
          <ImageFrost
            src={url()}
            dim={(pageArtStore.lum ?? 0) > 0.6 ? 0.42 : 0.28}
            palette={pageArtStore.palette ?? undefined}
            fadeMs={2800}
            class="opacity-90 transition-opacity duration-[2200ms] ease-[cubic-bezier(0.22,1,0.36,1)]"
          />
        )}
      </Show>
    </div>
  );
}

import { playerStore } from '@/store/player';

let pendingFlipRect: DOMRect | null = null;

/** Consume any pending source rect for the FLIP fallback inside FullScreenPlayer. */
export function takePosterFlipRect(): DOMRect | null {
  const r = pendingFlipRect;
  pendingFlipRect = null;
  return r;
}

/**
 * Open the full-screen player by morphing the source artwork into `.fs-poster`
 * via the View Transitions API where supported, with a FLIP fallback stored
 * for FullScreenPlayer's enter lifecycle.
 */
export function openPlayerWithMorph(fromEl: HTMLElement | null) {
  const reduce = matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
  const go = () => playerStore.setFullscreen(true);

  if (!fromEl || reduce) {
    pendingFlipRect = null;
    return go();
  }

  const doc = document as Document & {
    startViewTransition?: (cb: () => void) => { finished: Promise<void> };
  };

  if (typeof doc.startViewTransition !== 'function') {
    pendingFlipRect = fromEl.getBoundingClientRect();
    return go();
  }

  // Only one element may hold a given view-transition-name at a time.
  document.querySelectorAll<HTMLElement>('[style*="vy-poster"]').forEach((n) => {
    n.style.removeProperty('view-transition-name');
  });
  fromEl.style.viewTransitionName = 'vy-poster';

  const vt = doc.startViewTransition(() => {
    fromEl.style.viewTransitionName = '';
    go();
    requestAnimationFrame(() => {
      const dest = document.querySelector<HTMLElement>('.fs-poster');
      if (dest) dest.style.viewTransitionName = 'vy-poster';
    });
  });

  vt.finished.finally(() => {
    fromEl.style.removeProperty('view-transition-name');
    document.querySelector<HTMLElement>('.fs-poster')?.style.removeProperty('view-transition-name');
  });
}

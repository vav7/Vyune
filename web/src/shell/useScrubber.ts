import { createEffect, createSignal, onCleanup } from 'solid-js';
import { holdPlaybackLoop, subscribePlaybackFrame } from '@/lib/playbackLoop';
import { audio, playerStore } from '@/store/player';

/** A pointer event whose target is the element the handler is bound to. */
type PointerOn<T extends HTMLElement> = PointerEvent & { currentTarget: T };

export function clock(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const s = Math.floor(seconds);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/**
 * A seek line driven by the single master playback rAF loop (zero React/Solid
 * re-renders). Writes:
 *   • `transform: scaleX(ratio)` directly on the fill DOM node (GPU-only),
 *   • `transform: translate3d(x, -50%, 0)` directly on the thumb when attached,
 *   • `textContent` on elapsed/remaining spans ONLY when the whole second changes.
 */
export function useScrubber() {
  const barRef = { current: null as HTMLDivElement | null };
  const fillRef = { current: null as HTMLDivElement | null };
  const thumbRef = { current: null as HTMLElement | null };
  const elapsedRef = { current: null as HTMLSpanElement | null };
  const remainingRef = { current: null as HTMLSpanElement | null };
  const draggingRef = { current: null as number | null };
  const barRectRef = { current: null as DOMRect | null };
  const [dragging, setDragging] = createSignal(false);

  let releaseHold: (() => void) | null = null;
  let lastElapsedSec = -1;
  let lastRemainingSec = -1;
  let cachedWidth = 0;

  const paint = (time: number, duration: number) => {
    const dragged = draggingRef.current;
    const effectiveTime = dragged !== null && Number.isFinite(duration) && duration > 0 ? dragged * duration : time;
    const ratio = duration > 0 ? Math.min(1, Math.max(0, effectiveTime / duration)) : 0;

    if (fillRef.current) {
      fillRef.current.style.transform = `scaleX(${ratio})`;
    } else if (barRef.current) {
      barRef.current.style.setProperty('--progress', String(ratio));
    }

    if (thumbRef.current && cachedWidth > 0) {
      thumbRef.current.style.transform = `translate3d(${(ratio * cachedWidth).toFixed(2)}px, -50%, 0)`;
    } else if (barRef.current && thumbRef.current) {
      barRef.current.style.setProperty('--progress', String(ratio));
    }

    const wholeElapsed = Number.isFinite(effectiveTime) && effectiveTime >= 0 ? Math.floor(effectiveTime) : 0;
    if (elapsedRef.current && wholeElapsed !== lastElapsedSec) {
      lastElapsedSec = wholeElapsed;
      elapsedRef.current.textContent = clock(wholeElapsed);
    }

    const rem = Math.max(0, (duration || 0) - effectiveTime);
    const wholeRemaining = Number.isFinite(rem) ? Math.floor(rem) : 0;
    if (remainingRef.current && wholeRemaining !== lastRemainingSec) {
      lastRemainingSec = wholeRemaining;
      remainingRef.current.textContent = `-${clock(wholeRemaining)}`;
    }
  };

  createEffect(() => {
    const bar = barRef.current;
    const fill = fillRef.current;
    const observeTarget = bar ?? fill;
    if (!observeTarget) return;

    const measure = () => {
      const rect = observeTarget.getBoundingClientRect();
      cachedWidth = rect.width;
      if (draggingRef.current !== null) barRectRef.current = rect;
    };
    measure();

    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    ro?.observe(observeTarget);

    lastElapsedSec = -1;
    lastRemainingSec = -1;
    const unsub = subscribePlaybackFrame((_now, time, dur) => {
      paint(time, dur);
    });

    onCleanup(() => {
      unsub();
      ro?.disconnect();
      releaseHold?.();
      releaseHold = null;
    });
  });

  const fractionAt = (event: PointerOn<HTMLElement>) => {
    const rect = barRectRef.current ?? event.currentTarget.getBoundingClientRect();
    barRectRef.current = rect;
    if (rect.width <= 0) return 0;
    return Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
  };

  const endDrag = () => {
    draggingRef.current = null;
    setDragging(false);
    barRectRef.current = null;
    releaseHold?.();
    releaseHold = null;
  };

  const handlers = {
    onPointerDown: (e: PointerOn<HTMLElement>) => {
      if (!audio.src) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      const rect = e.currentTarget.getBoundingClientRect();
      barRectRef.current = rect;
      cachedWidth = rect.width;
      draggingRef.current = fractionAt(e);
      setDragging(true);
      if (!releaseHold) releaseHold = holdPlaybackLoop();
      paint(audio.currentTime || 0, Number.isFinite(audio.duration) ? audio.duration : 0);
    },
    onPointerMove: (e: PointerOn<HTMLElement>) => {
      if (draggingRef.current === null) return;
      draggingRef.current = fractionAt(e);
      paint(audio.currentTime || 0, Number.isFinite(audio.duration) ? audio.duration : 0);
    },
    onPointerUp: (e: PointerOn<HTMLElement>) => {
      if (draggingRef.current === null) return;
      if (Number.isFinite(audio.duration)) playerStore.seek(fractionAt(e) * audio.duration);
      endDrag();
    },
    onPointerCancel: () => {
      endDrag();
    },
  };

  return {
    setBarRef: (el: HTMLDivElement | null) => { barRef.current = el; },
    setFillRef: (el: HTMLDivElement | null) => { fillRef.current = el; },
    setThumbRef: (el: HTMLElement | null) => { thumbRef.current = el; },
    setElapsedRef: (el: HTMLSpanElement | null) => { elapsedRef.current = el; },
    setRemainingRef: (el: HTMLSpanElement | null) => { remainingRef.current = el; },
    dragging,
    handlers,
  };
}

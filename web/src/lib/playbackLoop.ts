/* playbackLoop.ts — Single master requestAnimationFrame scheduler for playback UI.
 *
 * Guarantees:
 *   • Exactly one rAF loop runs while any visual playback surface is active.
 *   • Stops immediately (0 ticks/sec) when:
 *       1. Audio is paused (and no scrubber drag is holding the loop open),
 *       2. document.visibilityState === 'hidden', or
 *       3. No subscribers remain mounted.
 *   • Discrete audio events (play, playing, seeked, seeking, timeupdate,
 *     durationchange, loadedmetadata, emptied) wake the loop cleanly for one
 *     sync frame while paused, then go right back to sleep.
 */

export type PlaybackFrameFn = (nowMs: number, audioTime: number, audioDuration: number) => void;

const subscribers = new Set<PlaybackFrameFn>();
let audioEl: HTMLAudioElement | null = null;
let rafId = 0;
let activeHolds = 0;
let listenersAttached = false;

const WAKE_EVENTS = [
  'play',
  'playing',
  'pause',
  'seeked',
  'seeking',
  'timeupdate',
  'durationchange',
  'loadedmetadata',
  'emptied',
] as const;

function shouldContinue(): boolean {
  if (!subscribers.size) return false;
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return false;
  if (activeHolds > 0) return true;
  return !!audioEl && !audioEl.paused;
}

function tick(nowMs: number): void {
  rafId = 0;
  if (!subscribers.size) return;
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;

  const time = audioEl?.currentTime || 0;
  const dur = audioEl && Number.isFinite(audioEl.duration) ? audioEl.duration : 0;

  // Iterate over a snapshot only if mutation happens; usually stable.
  for (const fn of subscribers) {
    fn(nowMs, time, dur);
  }

  if (shouldContinue()) {
    rafId = requestAnimationFrame(tick);
  }
}

function onVisibilityChange(): void {
  if (typeof document === 'undefined') return;
  if (document.visibilityState === 'hidden') {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
  } else {
    kickPlaybackLoop();
  }
}

function attachListeners(): void {
  if (listenersAttached || !audioEl) return;
  listenersAttached = true;
  for (const name of WAKE_EVENTS) {
    audioEl.addEventListener(name, kickPlaybackLoop);
  }
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibilityChange);
  }
}

function detachListeners(): void {
  if (!listenersAttached) return;
  listenersAttached = false;
  if (audioEl) {
    for (const name of WAKE_EVENTS) {
      audioEl.removeEventListener(name, kickPlaybackLoop);
    }
  }
  if (typeof document !== 'undefined') {
    document.removeEventListener('visibilitychange', onVisibilityChange);
  }
}

/** Bind the singleton HTMLAudioElement once (called by store/player.ts). */
export function bindPlaybackAudio(el: HTMLAudioElement): void {
  if (audioEl === el) return;
  if (listenersAttached) detachListeners();
  audioEl = el;
  if (subscribers.size > 0) attachListeners();
}

/** Schedule a single tick (or resume continuous ticking if playing/held). */
export function kickPlaybackLoop(): void {
  if (!subscribers.size) return;
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
  if (!rafId) {
    rafId = requestAnimationFrame(tick);
  }
}

/** Temporarily keep the master loop alive while paused (e.g. pointer scrubbing). */
export function holdPlaybackLoop(): () => void {
  activeHolds++;
  kickPlaybackLoop();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    activeHolds = Math.max(0, activeHolds - 1);
    if (!shouldContinue() && rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
  };
}

/** Subscribe to the single master playback rAF loop. Returns an unsubscribe fn. */
export function subscribePlaybackFrame(fn: PlaybackFrameFn): () => void {
  if (!subscribers.size) attachListeners();
  subscribers.add(fn);
  // Paint initial frame synchronously or on next frame without waking a runaway loop when paused.
  if (typeof document === 'undefined' || document.visibilityState === 'visible') {
    const time = audioEl?.currentTime || 0;
    const dur = audioEl && Number.isFinite(audioEl.duration) ? audioEl.duration : 0;
    fn(typeof performance !== 'undefined' ? performance.now() : 0, time, dur);
    if (shouldContinue()) kickPlaybackLoop();
  }
  return () => {
    subscribers.delete(fn);
    if (!subscribers.size) {
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      detachListeners();
    }
  };
}

import { audio, playerStore } from '@/store/player';

let ctx: AudioContext | null = null;
let analyser: AnalyserNode | null = null;
let bins: Uint8Array<ArrayBuffer> | null = null;
let raf = 0;
let running = false;
let zeroMs = 0;
let lastFrameT = 0;
const smooth = { bass: 0, mid: 0, air: 0 };

function isSameOriginAudio(): boolean {
  if (!audio.currentSrc && !audio.src) return false;
  try {
    const url = new URL(audio.currentSrc || audio.src, location.href);
    return url.origin === location.origin;
  } catch {
    return false;
  }
}

/** True once WebAudio has taken ownership of the `<audio>` element's output. */
export function isAudioRouted(): boolean {
  return ctx !== null;
}

function ensureGraph(): boolean {
  if (ctx) return true;
  if (!isSameOriginAudio()) return false;
  try {
    ctx = new AudioContext();
    const src = ctx.createMediaElementSource(audio);
    analyser = ctx.createAnalyser();
    analyser.fftSize = 512;
    analyser.smoothingTimeConstant = 0.7;
    src.connect(analyser);
    analyser.connect(ctx.destination);
    bins = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));
    return true;
  } catch {
    ctx = null;
    analyser = null;
    bins = null;
    return false;
  }
}

function band(from: number, to: number): number {
  if (!bins) return 0;
  let sum = 0;
  for (let i = from; i < to; i++) sum += bins[i]!;
  return sum / ((to - from) * 255);
}

function simulatedPulse(t: number) {
  const bass = 0.32 + 0.24 * Math.sin(t * 3.1) + 0.14 * Math.sin(t * 6.2 + 0.8);
  const mid = 0.26 + 0.18 * Math.sin(t * 4.7 + 1.1) + 0.10 * Math.cos(t * 2.3);
  const air = 0.20 + 0.15 * Math.sin(t * 7.9 + 2.0);
  return {
    bass: Math.max(0, Math.min(1, bass)),
    mid: Math.max(0, Math.min(1, mid)),
    air: Math.max(0, Math.min(1, air)),
  };
}

function tick(now: number) {
  if (!running) return;
  raf = requestAnimationFrame(tick);
  const dt = lastFrameT ? Math.min(100, now - lastFrameT) : 16;
  lastFrameT = now;

  if (document.hidden || !playerStore.playing) {
    smooth.bass *= 0.94;
    smooth.mid *= 0.94;
    smooth.air *= 0.94;
    zeroMs = 0;
  } else {
    if (!ctx && isSameOriginAudio()) {
      ensureGraph();
    }
    if (ctx && ctx.state === 'suspended') {
      void ctx.resume().catch(() => undefined);
    }

    let bass = 0;
    let mid = 0;
    let air = 0;

    if (analyser && bins) {
      analyser.getByteFrequencyData(bins);
      bass = band(1, 10);
      mid = band(10, 60);
      air = band(60, 160);
      if (bass + mid + air < 0.002 && !audio.paused) {
        zeroMs += dt;
      } else {
        zeroMs = 0;
      }
      if (zeroMs > 2000) {
        const sim = simulatedPulse(audio.currentTime || now * 0.001);
        bass = sim.bass;
        mid = sim.mid;
        air = sim.air;
      }
    } else {
      const sim = simulatedPulse(audio.currentTime || now * 0.001);
      bass = sim.bass;
      mid = sim.mid;
      air = sim.air;
    }

    smooth.bass += (bass - smooth.bass) * 0.25;
    smooth.mid += (mid - smooth.mid) * 0.2;
    smooth.air += (air - smooth.air) * 0.2;
  }

  const root = document.documentElement.style;
  root.setProperty('--pulse-bass', smooth.bass.toFixed(3));
  root.setProperty('--pulse-mid', smooth.mid.toFixed(3));
  root.setProperty('--pulse-air', smooth.air.toFixed(3));
}

export function startPulse() {
  if (running) return;
  running = true;
  zeroMs = 0;
  lastFrameT = 0;
  ensureGraph();
  if (ctx && ctx.state === 'suspended') {
    void ctx.resume().catch(() => undefined);
  }
  raf = requestAnimationFrame(tick);
}

export function stopPulse() {
  running = false;
  cancelAnimationFrame(raf);
  zeroMs = 0;
  lastFrameT = 0;
  const root = document.documentElement.style;
  root.removeProperty('--pulse-bass');
  root.removeProperty('--pulse-mid');
  root.removeProperty('--pulse-air');
}

import { createEffect, createSignal, onCleanup, untrack } from 'solid-js';
import { proxiedImg } from '@/lib/api';
import { artworkForPaint } from '@/lib/artwork';

/**
 * Exact desktop port of BitChord's `FullArtworkBlurBackdrop` + `rememberFullArtworkBlurImage`
 * (ArtworkMeshBackdrop.kt) with `DesktopCanvasBackdrop` frame sampling for Live Art clips:
 *
 *  - Decodes a tiny 128px copy of the cover once (never a live full-screen CSS `filter: blur()`).
 *  - Runs 3 separable box-blur passes (radius = min(w, h) / 12) in Float32 + 1.20× saturation
 *    (BitChord's `DesktopBackdropColorFilter`) + mean luminance once offscreen on CPU (<1 ms),
 *    with subtle ±0.5 ordered dither so dark gradients have zero 8-bit banding.
 *  - Falls back to `fallbackUrl` if the primary cover fails to load or taints the canvas.
 *  - When `mode === 'motion'` and a Live Art `<video>` is playing, samples a non-black frame
 *    (BitChord's `isLikelyBlackFrame` guard) so the backdrop follows the motion clip's grading.
 *  - Caches prepared bitmaps in a 16-entry LRU keyed by source URL (in-flight deduplicated).
 *  - Draws the cached bitmap overscaled 1.08× via one hardware bilinear sample.
 *  - Applies BitChord's exact desktop luminance-adaptive vertical scrim (`0.28/0.42/0.56` +
 *    luma terms) crossfaded over 500ms, plus the radial depth vignette at (50%, 38%), radius 78vmax.
 */

const FULL_BLUR_SOURCE_PX = 128;
const FULL_BLUR_PASSES = 3;
const FULL_BLUR_SATURATION = 1.2;
const FULL_BLUR_CACHE_MAX = 16;
const FULL_BLUR_CROSSFADE_MS = 500;
const FALLBACK_BG = '#121212';
const BLACK_FRAME_LUMA = 0.035;
const MOTION_REFRESH_MS = 3000;

interface PreparedBackdrop {
  dataUrl: string;
  lumaFactor: number;
}

const blurCache = new Map<string, PreparedBackdrop>();
const blurInflight = new Map<string, Promise<PreparedBackdrop | null>>();

function getCached(url: string): PreparedBackdrop | null {
  const hit = blurCache.get(url);
  if (!hit) return null;
  blurCache.delete(url);
  blurCache.set(url, hit);
  return hit;
}

function setCached(url: string, value: PreparedBackdrop) {
  if (blurCache.size >= FULL_BLUR_CACHE_MAX && !blurCache.has(url)) {
    blurCache.delete(blurCache.keys().next().value!);
  }
  blurCache.set(url, value);
}

/** Avoid double-proxying already same-origin `/api/img` or `data:`/`blob:` URLs. */
function toCorsArtworkUrl(rawUrl: string): string {
  const sized = artworkForPaint(rawUrl, FULL_BLUR_SOURCE_PX);
  if (!sized) return '';
  if (/^(?:\/api\/img\?|data:|blob:)/i.test(sized)) return sized;
  if (sized.startsWith('/') && !sized.startsWith('//')) return sized;
  return proxiedImg(sized);
}

/** One separable box-blur pass in float32 with edge clamping so borders never darken. */
function boxBlurPassF32(
  src: Float32Array,
  dst: Float32Array,
  width: number,
  height: number,
  radius: number,
  horizontal: boolean,
) {
  const inv = 1 / (radius * 2 + 1);

  if (horizontal) {
    for (let y = 0; y < height; y++) {
      const row = y * width;
      let r = 0;
      let g = 0;
      let b = 0;
      for (let k = -radius; k <= radius; k++) {
        const idx = (row + Math.min(width - 1, Math.max(0, k))) * 3;
        r += src[idx]!;
        g += src[idx + 1]!;
        b += src[idx + 2]!;
      }
      for (let x = 0; x < width; x++) {
        const out = (row + x) * 3;
        dst[out] = r * inv;
        dst[out + 1] = g * inv;
        dst[out + 2] = b * inv;

        const addIdx = (row + Math.min(width - 1, x + radius + 1)) * 3;
        const subIdx = (row + Math.max(0, x - radius)) * 3;
        r += src[addIdx]! - src[subIdx]!;
        g += src[addIdx + 1]! - src[subIdx + 1]!;
        b += src[addIdx + 2]! - src[subIdx + 2]!;
      }
    }
  } else {
    for (let x = 0; x < width; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      for (let k = -radius; k <= radius; k++) {
        const idx = (Math.min(height - 1, Math.max(0, k)) * width + x) * 3;
        r += src[idx]!;
        g += src[idx + 1]!;
        b += src[idx + 2]!;
      }
      for (let y = 0; y < height; y++) {
        const out = (y * width + x) * 3;
        dst[out] = r * inv;
        dst[out + 1] = g * inv;
        dst[out + 2] = b * inv;

        const addIdx = (Math.min(height - 1, y + radius + 1) * width + x) * 3;
        const subIdx = (Math.max(0, y - radius) * width + x) * 3;
        r += src[addIdx]! - src[subIdx]!;
        g += src[addIdx + 1]! - src[subIdx + 1]!;
        b += src[addIdx + 2]! - src[subIdx + 2]!;
      }
    }
  }
}

/** 4×4 Bayer matrix normalized to [-0.5, +0.5] to eliminate 8-bit banding on smooth dark gradients. */
const BAYER_4 = [
  0, 8, 2, 10,
  12, 4, 14, 6,
  3, 11, 1, 9,
  15, 7, 13, 5,
].map((v) => (v + 0.5) / 16 - 0.5);

function blurCanvasToBackdrop(
  source: CanvasImageSource,
  srcWidth: number,
  srcHeight: number,
  rejectBlackFrame = false,
): PreparedBackdrop | null {
  try {
    const scale = Math.min(1, FULL_BLUR_SOURCE_PX / Math.max(srcWidth, srcHeight));
    const w = Math.max(2, Math.round(srcWidth * scale));
    const h = Math.max(2, Math.round(srcHeight * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(source, 0, 0, w, h);
    const imgData = ctx.getImageData(0, 0, w, h);
    const px = imgData.data;
    const count = w * h;

    // BitChord's `isLikelyBlackFrame` guard for freshly created video surfaces.
    if (rejectBlackFrame) {
      let sum = 0;
      const step = Math.max(1, Math.floor(count / 256));
      let n = 0;
      for (let i = 0; i < count; i += step) {
        const o = i * 4;
        sum += (0.2126 * px[o]! + 0.7152 * px[o + 1]! + 0.0722 * px[o + 2]!) / 255;
        n++;
      }
      if (n === 0 || sum / n < BLACK_FRAME_LUMA) return null;
    }

    const bufA = new Float32Array(count * 3);
    const bufB = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      const o = i * 4;
      const t = i * 3;
      bufA[t] = px[o]!;
      bufA[t + 1] = px[o + 1]!;
      bufA[t + 2] = px[o + 2]!;
    }

    const radius = Math.max(2, Math.floor(Math.min(w, h) / 12));
    for (let p = 0; p < FULL_BLUR_PASSES; p++) {
      boxBlurPassF32(bufA, bufB, w, h, radius, true);
      boxBlurPassF32(bufB, bufA, w, h, radius, false);
    }

    // Apply BitChord's DesktopBackdropColorFilter (1.20× saturation) + compute meanLuminance + dither.
    let lumaSum = 0;
    for (let y = 0; y < h; y++) {
      const rowOff = y * w;
      const bRow = (y & 3) * 4;
      for (let x = 0; x < w; x++) {
        const i = rowOff + x;
        const t = i * 3;
        const o = i * 4;
        const r = bufA[t]! / 255;
        const g = bufA[t + 1]! / 255;
        const b = bufA[t + 2]! / 255;
        const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        lumaSum += l;
        const dither = BAYER_4[bRow + (x & 3)]!;
        px[o] = Math.min(255, Math.max(0, Math.round((l + (r - l) * FULL_BLUR_SATURATION) * 255 + dither)));
        px[o + 1] = Math.min(255, Math.max(0, Math.round((l + (g - l) * FULL_BLUR_SATURATION) * 255 + dither)));
        px[o + 2] = Math.min(255, Math.max(0, Math.round((l + (b - l) * FULL_BLUR_SATURATION) * 255 + dither)));
        px[o + 3] = 255;
      }
    }

    const meanLuma = count > 0 ? lumaSum / count : 0.2;
    const lumaFactor = Math.min(1, Math.max(0, (meanLuma - 0.12) / 0.42));
    ctx.putImageData(imgData, 0, 0);
    return {
      dataUrl: canvas.toDataURL('image/png'),
      lumaFactor,
    };
  } catch {
    return null;
  }
}

function loadUrlBlur(rawUrl: string): Promise<PreparedBackdrop | null> {
  const hit = getCached(rawUrl);
  if (hit) return Promise.resolve(hit);
  const existing = blurInflight.get(rawUrl);
  if (existing) return existing;

  const corsUrl = toCorsArtworkUrl(rawUrl);
  if (!corsUrl) return Promise.resolve(null);

  const task = new Promise<PreparedBackdrop | null>((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.decoding = 'async';
    img.onload = () => {
      const out = blurCanvasToBackdrop(img, img.naturalWidth || 1, img.naturalHeight || 1);
      if (out) setCached(rawUrl, out);
      resolve(out);
    };
    img.onerror = () => resolve(null);
    img.src = corsUrl;
  }).finally(() => {
    blurInflight.delete(rawUrl);
  });

  blurInflight.set(rawUrl, task);
  return task;
}

function scrimGradient(luma: number): string {
  const top = (0.28 + 0.20 * luma).toFixed(3);
  const mid = (0.42 + 0.20 * luma).toFixed(3);
  const bot = (0.56 + 0.18 * luma).toFixed(3);
  return `linear-gradient(180deg, rgba(0,0,0,${top}) 0%, rgba(0,0,0,${mid}) 55%, rgba(0,0,0,${bot}) 100%)`;
}

export function ArtworkBackdrop(props: {
  artworkUrl: string | null;
  fallbackUrl?: string | null;
  motionVideo?: HTMLVideoElement | null;
  mode?: string;
}) {
  const [shown, setShown] = createSignal<PreparedBackdrop | null>(null);
  const [incoming, setIncoming] = createSignal<PreparedBackdrop | null>(null);
  const [incomingVisible, setIncomingVisible] = createSignal(false);

  const createTransition = () => {
    let cancelled = false;
    let fadeTimer = 0;

    const commit = (next: PreparedBackdrop | null) => {
      if (cancelled || !next) return;
      const prevIncoming = untrack(incoming);
      const cur = prevIncoming ?? untrack(shown);
      if (prevIncoming) {
        setShown(prevIncoming);
        setIncoming(null);
        setIncomingVisible(false);
      }
      if (cur?.dataUrl === next.dataUrl) return;
      if (!cur) {
        setShown(next);
        return;
      }
      window.clearTimeout(fadeTimer);
      setIncoming(next);
      setIncomingVisible(false);
      requestAnimationFrame(() => {
        if (!cancelled) setIncomingVisible(true);
      });
      fadeTimer = window.setTimeout(() => {
        if (cancelled) return;
        setShown(next);
        setIncoming(null);
        setIncomingVisible(false);
      }, FULL_BLUR_CROSSFADE_MS + 40);
    };

    const cleanup = () => {
      cancelled = true;
      window.clearTimeout(fadeTimer);
    };

    return { commit, cleanup, isCancelled: () => cancelled };
  };

  // Still artwork pipeline (tries primary `artworkUrl`, then `fallbackUrl` on error/CORS failure).
  createEffect(() => {
    const primary = props.artworkUrl || null;
    const fallback = props.fallbackUrl && props.fallbackUrl !== primary ? props.fallbackUrl : null;
    // Track mode transitions so leaving Live Art crossfades smoothly back to the still cover.
    const _isMotion = props.mode === 'motion';
    void _isMotion;
    if (!primary && !fallback) {
      setShown(null);
      setIncoming(null);
      setIncomingVisible(false);
      return;
    }

    const tx = createTransition();
    const candidates = [primary, fallback].filter((u): u is string => Boolean(u));

    const run = async () => {
      for (const url of candidates) {
        if (tx.isCancelled()) return;
        const immediate = getCached(url);
        if (immediate) {
          tx.commit(immediate);
          return;
        }
        const loaded = await loadUrlBlur(url);
        if (loaded) {
          tx.commit(loaded);
          return;
        }
      }
    };

    void run();
    onCleanup(tx.cleanup);
  });

  // Live Art (`motion`) frame sampling (BitChord `DesktopCanvasBackdrop` parity):
  // samples every 3s while visible & playing so the backdrop follows the motion clip's grading.
  createEffect(() => {
    const vid = props.mode === 'motion' ? props.motionVideo : null;
    if (!vid) return;

    const tx = createTransition();
    const sample = () => {
      if (tx.isCancelled() || vid.readyState < 2 || !vid.videoWidth || !vid.videoHeight) return;
      const frame = blurCanvasToBackdrop(vid, vid.videoWidth, vid.videoHeight, true);
      if (frame) tx.commit(frame);
    };

    vid.addEventListener('loadeddata', sample);
    sample();
    const timer = window.setInterval(() => {
      if (!vid.paused) sample();
    }, MOTION_REFRESH_MS);

    onCleanup(() => {
      vid.removeEventListener('loadeddata', sample);
      window.clearInterval(timer);
      tx.cleanup();
    });
  });

  return (
    <div
      class="pointer-events-none absolute inset-0 -z-1 overflow-hidden"
      style={{ 'background-color': FALLBACK_BG }}
      aria-hidden="true"
    >
      {shown() && (
        <>
          <img
            src={shown()!.dataUrl}
            alt=""
            draggable={false}
            class="pointer-events-none absolute inset-0 size-full object-cover [transform:scale(1.08)]"
          />
          <div
            class="pointer-events-none absolute inset-0"
            style={{ background: scrimGradient(shown()!.lumaFactor) }}
          />
        </>
      )}
      {incoming() && (
        <div
          class="pointer-events-none absolute inset-0 transition-opacity ease-[cubic-bezier(0.4,0,0.2,1)]"
          style={{
            opacity: incomingVisible() ? 1 : 0,
            'transition-duration': `${FULL_BLUR_CROSSFADE_MS}ms`,
          }}
        >
          <img
            src={incoming()!.dataUrl}
            alt=""
            draggable={false}
            class="pointer-events-none absolute inset-0 size-full object-cover [transform:scale(1.08)]"
          />
          <div
            class="pointer-events-none absolute inset-0"
            style={{ background: scrimGradient(incoming()!.lumaFactor) }}
          />
        </div>
      )}

      {/* BitChord radial depth vignette centered at (50%, 38%), radius 78vmax */}
      <div
        class="pointer-events-none absolute inset-0"
        style={{
          background:
            'radial-gradient(circle 78vmax at 50% 38%, transparent 0%, rgba(0,0,0,0.10) 60%, rgba(0,0,0,0.28) 100%)',
        }}
      />
    </div>
  );
}

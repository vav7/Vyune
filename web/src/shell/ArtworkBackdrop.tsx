import { createEffect, createMemo, createSignal, onCleanup, untrack } from 'solid-js';
import { proxiedImg } from '@/lib/api';
import { artworkForPaint } from '@/lib/artwork';
import { useArtworkColor } from '@/lib/artworkColor';

/**
 * Dual-Mirror Inverted Aurora Frosted Glass Backdrop:
 *   - Bakes a single 512×512 CPU canvas per artwork (cached in a 20-entry LRU)
 *     so there are ZERO live CSS blur filters and ZERO frame drops during playback.
 *   - Composites two opposing stretched halves:
 *       • Left → Center: normal pyramid-blurred artwork.
 *       • Right → Center: 180°-inverted (mirrored) artwork with an analogous/split
 *         hue shift so single-color covers (e.g. all-red or pure-white) bloom into
 *         multi-tonal aurora depth instead of turning flat one-color.
 *   - Adds a 3rd counter-shifted soft diagonal ribbon to rescue pure-white / pure-black art.
 *   - Finishes with an overscanned blur pass + subtle ±1.5-LSB micro-dither to eliminate
 *     8-bit color banding completely.
 */

const WASH_SIZE = 512;
const PYRAMID = [128, 32, 16, 32, 128] as const;
const CACHE_MAX = 20;
const FADE_MS = 850;

const washCache = new Map<string, string>();
const washInflight = new Map<string, Promise<string | null>>();

function getCached(url: string): string | null {
  const hit = washCache.get(url);
  if (!hit) return null;
  washCache.delete(url);
  washCache.set(url, hit);
  return hit;
}

function setCached(url: string, dataUrl: string) {
  if (washCache.size >= CACHE_MAX && !washCache.has(url)) {
    washCache.delete(washCache.keys().next().value!);
  }
  washCache.set(url, dataUrl);
}

function candidateUrls(rawUrl: string): string[] {
  const small = artworkForPaint(rawUrl, 120) || rawUrl;
  const isSameOrigin = /^(?:\/api\/img\?|data:|blob:)/i.test(small) || (small.startsWith('/') && !small.startsWith('//'));
  const list: string[] = [];
  if (isSameOrigin) {
    list.push(small);
  } else {
    if (/^https:\/\/[^/]+\.mzstatic\.com\//i.test(small)) list.push(small);
    list.push(proxiedImg(small));
    if (rawUrl !== small) list.push(proxiedImg(rawUrl));
  }
  return [...new Set(list.filter(Boolean))];
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  r /= 255;
  g /= 255;
  b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
  else if (max === g) h = ((b - r) / d + 2) / 6;
  else h = ((r - g) / d + 4) / 6;
  return [h * 360, s, l];
}

function analyzeArtwork(canvas: HTMLCanvasElement) {
  const sample = document.createElement('canvas');
  sample.width = sample.height = 16;
  const sctx = sample.getContext('2d', { willReadFrequently: true });
  if (!sctx) return { hue: 260, sat: 0.4, lum: 0.35, mono: false, bright: false, dark: false };
  sctx.drawImage(canvas, 0, 0, 16, 16);
  const data = sctx.getImageData(0, 0, 16, 16).data;
  let sinSum = 0;
  let cosSum = 0;
  let satSum = 0;
  let lumSum = 0;
  let count = 0;
  for (let i = 0; i < data.length; i += 4) {
    const [h, s, l] = rgbToHsl(data[i]!, data[i + 1]!, data[i + 2]!);
    const rad = (h * Math.PI) / 180;
    const w = 0.15 + s;
    sinSum += Math.sin(rad) * w;
    cosSum += Math.cos(rad) * w;
    satSum += s;
    lumSum += l;
    count++;
  }
  const n = Math.max(1, count);
  const meanSat = satSum / n;
  const meanLum = lumSum / n;
  const rLen = Math.hypot(sinSum, cosSum) / Math.max(0.001, count * (0.15 + meanSat));
  const meanHue = ((Math.atan2(sinSum, cosSum) * 180) / Math.PI + 360) % 360;
  return {
    hue: meanHue,
    sat: meanSat,
    lum: meanLum,
    // High circular concentration OR very low saturation => single-color / monochrome cover
    mono: rLen > 0.72 || meanSat < 0.18,
    bright: meanLum > 0.72,
    dark: meanLum < 0.17,
  };
}

function bakeAuroraWash(rawUrl: string): Promise<string | null> {
  const hit = getCached(rawUrl);
  if (hit) return Promise.resolve(hit);
  const existing = washInflight.get(rawUrl);
  if (existing) return existing;

  const task = new Promise<string | null>((resolve) => {
    const sources = candidateUrls(rawUrl);
    const image = new Image();
    image.crossOrigin = 'anonymous';
    image.decoding = 'async';
    image.referrerPolicy = 'no-referrer';

    const tryNext = () => {
      const next = sources.shift();
      if (!next) return resolve(null);
      image.src = next;
    };

    image.onload = () => {
      try {
        const nw = image.naturalWidth || 1;
        const nh = image.naturalHeight || 1;
        const scale = WASH_SIZE / Math.min(nw, nh);
        const w = nw * scale;
        const h = nh * scale;

        // 1. Base cover draw & multi-resolution pyramid blur (silky smooth, zero blocky edges)
        const buffer = document.createElement('canvas');
        buffer.width = buffer.height = WASH_SIZE;
        const bctx = buffer.getContext('2d');
        if (!bctx) return resolve(null);
        bctx.imageSmoothingQuality = 'high';
        bctx.drawImage(image, (WASH_SIZE - w) / 2, (WASH_SIZE - h) / 2, w, h);

        const stats = analyzeArtwork(buffer);

        for (const edge of PYRAMID) {
          const temp = document.createElement('canvas');
          temp.width = temp.height = edge;
          const tctx = temp.getContext('2d');
          if (!tctx) return resolve(null);
          tctx.imageSmoothingQuality = 'high';
          tctx.drawImage(buffer, 0, 0, edge, edge);
          buffer.width = buffer.height = edge;
          bctx.drawImage(temp, 0, 0);
        }

        const blurred = document.createElement('canvas');
        blurred.width = blurred.height = WASH_SIZE;
        const blctx = blurred.getContext('2d');
        if (!blctx) return resolve(null);
        blctx.imageSmoothingQuality = 'high';
        blctx.drawImage(buffer, 0, 0, WASH_SIZE, WASH_SIZE);

        // 2. Smart aurora color harmony shifts so single-color/red/white covers stay multi-tonal
        const shiftRight = stats.mono ? 42 : 22;
        const shiftCenter = stats.mono ? -36 : -18;
        const baseSat = stats.mono ? 215 : 185;
        const baseBright = stats.bright ? 0.62 : stats.dark ? 1.42 : 1.05;

        const out = document.createElement('canvas');
        out.width = out.height = WASH_SIZE;
        const ctx = out.getContext('2d');
        if (!ctx) return resolve(null);
        ctx.imageSmoothingQuality = 'high';

        // Deep rich aurora base so translucent white covers never vanish and dark covers stay velvety
        const baseHue = (stats.hue + 210) % 360;
        const baseGrad = ctx.createLinearGradient(0, 0, WASH_SIZE, WASH_SIZE);
        baseGrad.addColorStop(0, `hsl(${stats.hue.toFixed(0)}, ${Math.round(Math.max(38, stats.sat * 85))}%, ${stats.bright ? 26 : 16}%)`);
        baseGrad.addColorStop(0.55, `hsl(${((stats.hue + shiftRight) % 360).toFixed(0)}, ${Math.round(Math.max(42, stats.sat * 78))}%, 14%)`);
        baseGrad.addColorStop(1, `hsl(${baseHue.toFixed(0)}, 40%, 10%)`);
        ctx.fillStyle = baseGrad;
        ctx.fillRect(0, 0, WASH_SIZE, WASH_SIZE);

        // Helper to paint a stretched blurred half with a soft edge-to-center alpha fade
        const maskCanvas = document.createElement('canvas');
        maskCanvas.width = maskCanvas.height = WASH_SIZE;
        const mctx = maskCanvas.getContext('2d');
        if (!mctx) return resolve(null);

        // 3a. LEFT → CENTER: normal image stretched outward from left edge toward center
        mctx.globalCompositeOperation = 'source-over';
        mctx.clearRect(0, 0, WASH_SIZE, WASH_SIZE);
        if ('filter' in mctx) {
          mctx.filter = `blur(24px) saturate(${baseSat}%) brightness(${baseBright.toFixed(2)})`;
        }
        mctx.drawImage(blurred, -64, -64, WASH_SIZE * 0.92, WASH_SIZE + 128);
        mctx.filter = 'none';
        mctx.globalCompositeOperation = 'destination-in';
        const leftMask = mctx.createLinearGradient(0, 0, WASH_SIZE * 0.86, 0);
        leftMask.addColorStop(0, 'rgba(0,0,0,0.96)');
        leftMask.addColorStop(0.48, 'rgba(0,0,0,0.72)');
        leftMask.addColorStop(1, 'rgba(0,0,0,0)');
        mctx.fillStyle = leftMask;
        mctx.fillRect(0, 0, WASH_SIZE, WASH_SIZE);
        ctx.drawImage(maskCanvas, 0, 0);

        // 3b. RIGHT → CENTER: 180° inverted/mirrored image with hue-harmonized aurora shift
        mctx.globalCompositeOperation = 'source-over';
        mctx.clearRect(0, 0, WASH_SIZE, WASH_SIZE);
        mctx.save();
        if ('filter' in mctx) {
          mctx.filter = `blur(28px) hue-rotate(${shiftRight}deg) saturate(${Math.min(240, baseSat + 15)}%) brightness(${(baseBright * 1.06).toFixed(2)})`;
        }
        mctx.translate(WASH_SIZE + 64, WASH_SIZE + 64);
        mctx.scale(-1, -1);
        mctx.drawImage(blurred, 0, 0, WASH_SIZE * 0.92, WASH_SIZE + 128);
        mctx.restore();
        mctx.filter = 'none';
        mctx.globalCompositeOperation = 'destination-in';
        const rightMask = mctx.createLinearGradient(WASH_SIZE, 0, WASH_SIZE * 0.14, 0);
        rightMask.addColorStop(0, 'rgba(0,0,0,0.94)');
        rightMask.addColorStop(0.5, 'rgba(0,0,0,0.68)');
        rightMask.addColorStop(1, 'rgba(0,0,0,0)');
        mctx.fillStyle = rightMask;
        mctx.fillRect(0, 0, WASH_SIZE, WASH_SIZE);
        ctx.drawImage(maskCanvas, 0, 0);

        // 3c. Diagonal aurora center bloom (breaks up single-color / all-red / pure-white art)
        ctx.save();
        ctx.globalCompositeOperation = 'screen';
        const bloomHueA = (stats.hue + shiftCenter + 360) % 360;
        const bloomHueB = (stats.hue + shiftRight * 1.4 + 360) % 360;
        const bloomA = ctx.createRadialGradient(WASH_SIZE * 0.34, WASH_SIZE * 0.24, 10, WASH_SIZE * 0.34, WASH_SIZE * 0.24, WASH_SIZE * 0.62);
        bloomA.addColorStop(0, `hsla(${bloomHueA.toFixed(0)}, ${stats.mono ? 88 : 74}%, ${stats.bright ? 66 : 58}%, ${stats.mono ? 0.34 : 0.24})`);
        bloomA.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = bloomA;
        ctx.fillRect(0, 0, WASH_SIZE, WASH_SIZE);

        const bloomB = ctx.createRadialGradient(WASH_SIZE * 0.72, WASH_SIZE * 0.78, 10, WASH_SIZE * 0.72, WASH_SIZE * 0.78, WASH_SIZE * 0.6);
        bloomB.addColorStop(0, `hsla(${bloomHueB.toFixed(0)}, ${stats.mono ? 84 : 70}%, ${stats.bright ? 64 : 52}%, ${stats.mono ? 0.32 : 0.22})`);
        bloomB.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = bloomB;
        ctx.fillRect(0, 0, WASH_SIZE, WASH_SIZE);
        ctx.restore();

        // 4. Final overscanned smooth pass so edges never show hard transitions
        const finalCanvas = document.createElement('canvas');
        finalCanvas.width = finalCanvas.height = WASH_SIZE;
        const fctx = finalCanvas.getContext('2d', { willReadFrequently: true });
        if (!fctx) return resolve(null);
        fctx.imageSmoothingQuality = 'high';
        if ('filter' in fctx) {
          fctx.filter = 'blur(30px) saturate(112%) contrast(104%)';
        }
        fctx.drawImage(out, -96, -96, WASH_SIZE + 192, WASH_SIZE + 192);
        fctx.filter = 'none';

        // 5. Micro ±1.5-LSB dither eliminates 8-bit gradient banding completely
        const imgData = fctx.getImageData(0, 0, WASH_SIZE, WASH_SIZE);
        const px = imgData.data;
        let seed = 0x9e3779b9;
        for (let i = 0; i < px.length; i += 4) {
          seed = (seed * 1664525 + 1013904223) >>> 0;
          const n = ((seed >>> 24) / 255 - 0.5) * 3.0;
          px[i] = Math.max(0, Math.min(255, px[i]! + n));
          px[i + 1] = Math.max(0, Math.min(255, px[i + 1]! + n));
          px[i + 2] = Math.max(0, Math.min(255, px[i + 2]! + n));
        }
        fctx.putImageData(imgData, 0, 0);

        const dataUrl = finalCanvas.toDataURL('image/png');
        setCached(rawUrl, dataUrl);
        resolve(dataUrl);
      } catch {
        tryNext();
      }
    };

    image.onerror = tryNext;
    tryNext();
  }).finally(() => {
    washInflight.delete(rawUrl);
  });

  washInflight.set(rawUrl, task);
  return task;
}

export function ArtworkBackdrop(props: {
  artworkUrl: string | null;
  fallbackUrl?: string | null;
  variant?: 'fullscreen' | 'page' | 'inline';
}) {
  const sourceUrl = () => props.artworkUrl || props.fallbackUrl || null;
  const palette = useArtworkColor(sourceUrl);
  const bgStyle = createMemo(() => {
    const p = palette();
    const [a, b, c] = p?.palette || [];
    return {
      'background-color': p?.background || '#16111c',
      'background-image':
        `radial-gradient(ellipse at 16% 86%, ${a || '#4d224e'}, transparent 72%), ` +
        `radial-gradient(ellipse at 82% 18%, ${b || '#1f4d6e'}, transparent 68%), ` +
        `linear-gradient(135deg, ${c || '#1e1326'}, #0d0b14)`,
    };
  });

  const [shown, setShown] = createSignal<string | null>(null);
  const [incoming, setIncoming] = createSignal<string | null>(null);
  const [incomingReady, setIncomingReady] = createSignal(false);

  createEffect(() => {
    const primary = props.artworkUrl || null;
    const fallback = props.fallbackUrl && props.fallbackUrl !== primary ? props.fallbackUrl : null;
    const candidates = [primary, fallback].filter((u): u is string => Boolean(u));
    if (!candidates.length) {
      setShown(null);
      setIncoming(null);
      setIncomingReady(false);
      return;
    }

    let cancelled = false;
    let fadeTimer = 0;

    const commit = (dataUrl: string) => {
      if (cancelled) return;
      const prevIncoming = untrack(incoming);
      const cur = prevIncoming ?? untrack(shown);
      if (prevIncoming) {
        setShown(prevIncoming);
        setIncoming(null);
        setIncomingReady(false);
      }
      if (cur === dataUrl) return;
      if (!cur) {
        setShown(dataUrl);
        return;
      }
      window.clearTimeout(fadeTimer);
      setIncoming(dataUrl);
      setIncomingReady(false);
      requestAnimationFrame(() => {
        if (!cancelled) setIncomingReady(true);
      });
      fadeTimer = window.setTimeout(() => {
        if (cancelled) return;
        setShown(dataUrl);
        setIncoming(null);
        setIncomingReady(false);
      }, FADE_MS + 60);
    };

    const run = async () => {
      for (const url of candidates) {
        if (cancelled) return;
        const cached = getCached(url);
        if (cached) {
          commit(cached);
          return;
        }
        const baked = await bakeAuroraWash(url);
        if (baked) {
          commit(baked);
          return;
        }
      }
    };

    void run();
    onCleanup(() => {
      cancelled = true;
      window.clearTimeout(fadeTimer);
    });
  });

  const isFullscreen = () => props.variant === 'fullscreen';

  return (
    <div
      class={`ambient${isFullscreen() ? ' ambient--fullscreen' : ''}`}
      style={{ 'background-color': palette()?.background || '#16111c' }}
      aria-hidden="true"
    >
      <div class={`ambient-field${isFullscreen() ? ' ambient-aurora' : ''}`} style={bgStyle()}>
        {shown() && (
          <img
            src={shown()!}
            alt=""
            draggable={false}
            data-ready="true"
          />
        )}
        {incoming() && (
          <img
            src={incoming()!}
            alt=""
            draggable={false}
            data-ready={incomingReady() ? 'true' : undefined}
          />
        )}
      </div>
    </div>
  );
}

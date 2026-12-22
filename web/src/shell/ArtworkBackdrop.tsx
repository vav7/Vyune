import { createEffect, createMemo, createSignal, onCleanup, untrack } from 'solid-js';
import { proxiedImg } from '@/lib/api';
import { artworkForPaint } from '@/lib/artwork';
import { useArtworkColor } from '@/lib/artworkColor';

/**
 * Exact port of vyuneHD (`Ambient.tsx` + `stage.css`):
 *   - Draws a 512×512 cover wash once on CPU from a tiny 100px thumbnail (no live blur filters).
 *   - Multi-resolution pyramid down/up pass [128, 32, 12, 32, 128, 256] gives smooth falloff everywhere.
 *   - Final overscanned pass: `ctx.filter = "blur(36px) saturate(195%) contrast(108%)"`,
 *     drawn at (-130, -130, 772, 772) so edges never darken or band.
 *   - Layered over the extracted radial/linear `ambient-field` gradient and `.ambient::after` veil.
 *   - Caches baked washes in a 16-entry LRU so track switches crossfade cleanly with zero flash.
 */

const WASH_SIZE = 512;
const PYRAMID = [128, 32, 12, 32, 128, 256] as const;
const CACHE_MAX = 16;
const FADE_MS = 700;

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
  const small = artworkForPaint(rawUrl, 100) || rawUrl;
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

function bakeWash(rawUrl: string): Promise<string | null> {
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

        const buffer = document.createElement('canvas');
        buffer.width = buffer.height = WASH_SIZE;
        const layer = buffer.getContext('2d');
        if (!layer) return resolve(null);
        layer.drawImage(image, (WASH_SIZE - w) / 2, (WASH_SIZE - h) / 2, w, h);

        // Multi-resolution pyramid gives Safari and Chromium identical soft falloff.
        for (const edge of PYRAMID) {
          const temp = document.createElement('canvas');
          temp.width = temp.height = edge;
          const surface = temp.getContext('2d');
          if (!surface) return resolve(null);
          surface.imageSmoothingQuality = 'high';
          surface.drawImage(buffer, 0, 0, edge, edge);
          buffer.width = buffer.height = edge;
          layer.drawImage(temp, 0, 0);
        }

        const out = document.createElement('canvas');
        out.width = out.height = WASH_SIZE;
        const ctx = out.getContext('2d');
        if (!ctx) return resolve(null);
        ctx.imageSmoothingQuality = 'high';
        if ('filter' in ctx) {
          ctx.filter = 'blur(36px) saturate(195%) contrast(108%)';
        }
        ctx.drawImage(buffer, -130, -130, 772, 772);

        const dataUrl = out.toDataURL('image/png');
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
      'background-color': p?.background || '#20090c',
      'background-image':
        `radial-gradient(ellipse at 18% 90%, ${a || '#95132c'}, transparent 70%), ` +
        `radial-gradient(ellipse at 72% 15%, ${b || '#cc451d'}, transparent 67%), ` +
        `linear-gradient(130deg, ${c || '#42100e'}, #100605)`,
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
      }, FADE_MS + 40);
    };

    const run = async () => {
      for (const url of candidates) {
        if (cancelled) return;
        const cached = getCached(url);
        if (cached) {
          commit(cached);
          return;
        }
        const baked = await bakeWash(url);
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
      style={{ 'background-color': palette()?.background || '#20090c' }}
      aria-hidden="true"
    >
      <div class="ambient-field" style={bgStyle()}>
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

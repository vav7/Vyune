/* artwork.ts — size-snapping to CDN edge-prewarmed tiers for instant thumbnail painting.
 *
 * Uses YouTube Music's own cached ladder sizes (=w60/120/226/544/1200-h...-l90-rj),
 * JioSaavn's native 50/150/500 `.jpg` tokens, and avoids speculative vi_webp rewrites
 * that fail on signed `sqp=` URLs or older videos.
 */

const SQUARE_SIZES = [60, 120, 226, 544, 1200];

const RESIZABLE = /googleusercontent\.com|ggpht\.com/;
const SAAVN = /saavncdn\.com/;
const YTIMG = /ytimg\.com/i;
const MZSTATIC = /mzstatic\.com/i;

export const isVideoThumbnail = (url?: string | null) => !!url && /(?:^|\/\/)(?:i\d*\.)?ytimg\.com\//i.test(url);

/**
 * Ask the CDN for a size matched to displayWidth × DPR using prewarmed CDN tokens.
 */
export function sizedArtwork(url: string | null | undefined, cssPx: number, aspect = 1): string {
  if (!url) return '';
  // Preserve exact original thumbnail URLs for non-square 16:9 video / banner surfaces.
  if (Math.abs(aspect - 1) > 0.01) return url;
  const dpr = Math.min(typeof window === 'undefined' ? 2 : window.devicePixelRatio || 1, 2);
  const needed = cssPx * dpr;

  if (SAAVN.test(url)) {
    const px = needed >= 180 ? 500 : needed >= 60 ? 150 : 50;
    return saavnAtPixels(url, px);
  }
  if (MZSTATIC.test(url)) {
    const size = needed >= 680 ? 1200 : needed >= 260 ? 600 : needed >= 130 ? 300 : 120;
    return url
      .replace('{w}x{h}', `${size}x${size}`)
      .replace('{w}', String(size))
      .replace('{h}', String(size))
      .replace('{c}', 'bb')
      .replace('{f}', 'webp')
      .replace(/\d+x\d+(bb|cc|SC)?\.(jpe?g|png|webp)/i, `${size}x${size}$1.webp`)
      .replace(/\d+x\d+(bb|cc|SC)?\./, `${size}x${size}$1.`);
  }
  if (YTIMG.test(url)) {
    // Signed ?sqp= URLs break if path changes; unsigned URLs upgrade cleanly to hqdefault.jpg / mqdefault.jpg.
    if (/[?&]sqp=/i.test(url)) return url;
    const res = needed >= 420 ? 'hqdefault' : 'mqdefault';
    return url.replace(/(?:maxresdefault|sddefault|hqdefault|mqdefault|default)\.(jpg|webp)/i, `${res}.jpg`);
  }
  if (!RESIZABLE.test(url)) return url;
  const size = SQUARE_SIZES.find((s) => s >= needed) ?? SQUARE_SIZES[SQUARE_SIZES.length - 1]!;
  return artworkAtPixels(url, size);
}

/** A square artwork at an exact CDN-cached size (media session, canvases, cards). */
export function artworkAtPixels(url: string, px: number): string {
  if (!RESIZABLE.test(url)) return url;
  const base = url.split(/[=?]/)[0];
  return `${base}=w${px}-h${px}-l90-rj`;
}

/** A JioSaavn CDN artwork at one of its ladder sizes (50, 150, 500). */
export function saavnAtPixels(url: string, px = 500): string {
  if (!url) return '';
  return url
    .replace(/^http:\/\//i, 'https://')
    .replace(/[-_](?:50x50|150x150|500x500)(\.\w+)?$/, `-${px}x${px}.jpg`);
}

/**
 * Tiny/medium artwork for blur frost layers & palette extraction.
 */
export function artworkForPaint(url: string | null | undefined, px = 180): string {
  if (!url) return '';
  if (SAAVN.test(url)) return saavnAtPixels(url, px >= 300 ? 500 : px >= 90 ? 150 : 50);
  if (MZSTATIC.test(url)) return sizedArtwork(url, px, 1);
  if (YTIMG.test(url)) {
    if (/[?&]sqp=/i.test(url)) return url;
    return url.replace(/(?:maxresdefault|sddefault|hqdefault|mqdefault|default)\.(jpg|webp)/i, 'mqdefault.jpg');
  }
  if (!RESIZABLE.test(url)) return url;
  const size = px >= 1200 ? 1200 : px >= 544 ? 544 : px >= 226 ? 226 : px >= 120 ? 120 : 60;
  return artworkAtPixels(url, size);
}

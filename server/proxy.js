/**
 * proxy.js — CORS-proof media & image proxies.
 *
 * Why: <img>/<audio> tags don't need CORS, but Web Audio analysis (visualizer),
 * canvas work, and some browsers' strict modes do — and a few CDNs flake on
 * hotlinking. These proxies make every upstream asset same-origin:
 *
 *   GET /api/img?url=…    → cached image passthrough (7-day browser cache)
 *   GET /api/media?url=…  → Range-capable audio passthrough (seek works)
 *
 * Hard host allowlists — never an open proxy.
 */

import { UA } from './cache.js';
import { getYT } from './yt.js';

/**
 * Image hosts, as exact names and as suffixes.
 *
 * The suffix rule matters: Google's image CDN answers under a family of
 * host names — lh3, yt3, yt4, yt5, yt6 .googleusercontent.com, and the
 * .ggpht.com family. A playlist's picture comes from yt3.googleusercontent
 * and a search row's from lh3, so an exact list left half the artwork
 * unproxied — and the canvas read of an unproxied picture fails, which is
 * why the backdrop stayed flat grey for those tracks.
 *
 * Apple's is the same story: the artist hero, the title logo and the motion
 * preview come from is1-ssl through is5-ssl .mzstatic.com, so the family is
 * matched by suffix rather than listed one host at a time.
 */
const IMG_HOSTS = new Set([
  'i.ytimg.com',
  'c.saavncdn.com',
  'aac.saavncdn.com',
  'is1-ssl.mzstatic.com',
  'e-cdns-images.dzcdn.net',
  'music.youtube.com',
  'www.youtube.com',
  // The Cover Art Archive serves release art from archive.org's item hosts.
  // A sleeve chosen from MusicBrainz has to be readable by the browser, and
  // the canvas read that colours the page fails on an unproxied picture.
  'coverartarchive.org',
]);

const IMG_HOST_SUFFIX = /\.(?:googleusercontent\.com|ggpht\.com|mzstatic\.com|archive\.org)$/;

const MEDIA_HOST_RE = /(^|\.)(googlevideo\.com|saavncdn\.com|youtube\.com)$/;

/** Parse the single byte range requested by an audio element. */
function parseByteRange(value) {
  const match = String(value || '').match(/^bytes=(\d+)-(\d*)$/i);
  if (!match) return null;
  const start = Number(match[1]);
  const end = match[2] ? Number(match[2]) : null;
  if (!Number.isSafeInteger(start) || start < 0 || (end !== null && (!Number.isSafeInteger(end) || end < start))) return null;
  return { start, end };
}

function allowed(urlStr, mode) {
  try {
    const u = new URL(urlStr);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    const host = u.hostname.toLowerCase();
    if (mode === 'img') {
      return IMG_HOSTS.has(host) || IMG_HOST_SUFFIX.test(host) ? u : null;
    }
    return MEDIA_HOST_RE.test(host) ? u : null;
  } catch {
    return null;
  }
}

const IMG_LRU = new Map();
const MAX_IMG_LRU = 150;

export function registerProxies(app) {
  /* ------------------------------- images ------------------------------- */
  app.get('/api/img', async (c) => {
    const u = allowed(String(c.req.query('url') || ''), 'img');
    if (!u) return c.json({ error: 'host not allowed' }, 403);
    const cacheKey = u.toString();
    const cached = IMG_LRU.get(cacheKey);
    if (cached) {
      IMG_LRU.delete(cacheKey);
      IMG_LRU.set(cacheKey, cached);
      return new Response(cached.buf, {
        status: 200,
        headers: {
          'Content-Type': cached.type,
          'Cache-Control': 'public, max-age=604800, immutable',
          'Access-Control-Allow-Origin': '*',
        },
      });
    }
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 8000);
      const up = await fetch(u, { headers: { 'User-Agent': UA }, signal: ctrl.signal });
      clearTimeout(t);
      if (!up.ok || !up.body) return c.body(null, up.status || 502);
      const type = up.headers.get('content-type') || 'image/jpeg';
      const buf = new Uint8Array(await up.arrayBuffer());
      if (buf.byteLength > 0 && buf.byteLength <= 1_000_000) {
        IMG_LRU.set(cacheKey, { buf, type });
        if (IMG_LRU.size > MAX_IMG_LRU) IMG_LRU.delete(IMG_LRU.keys().next().value);
      }
      return new Response(buf, {
        status: 200,
        headers: {
          'Content-Type': type,
          'Cache-Control': 'public, max-age=604800, immutable',
          'Access-Control-Allow-Origin': '*',
        },
      });
    } catch {
      return c.body(null, 502);
    }
  });

  /* ------------------------------- media ------------------------------- */
  app.get('/api/media', async (c) => {
    return streamMedia(c, c.req.query('url'), c.req.query('size'));
  });
}

const MAX_CACHED_AUDIO_BYTES = 16 * 1024 * 1024;
const MAX_CACHED_AUDIO_TRACKS = 16;
const audioTrackCache = new Map();

function getCachedAudio(url) {
  const hit = audioTrackCache.get(url);
  if (!hit) return null;
  if (Date.now() > hit.expiresAt) {
    audioTrackCache.delete(url);
    return null;
  }
  // Refresh LRU order
  audioTrackCache.delete(url);
  audioTrackCache.set(url, hit);
  return hit;
}

function setCachedAudio(url, buf, contentType) {
  if (!buf?.byteLength || buf.byteLength > MAX_CACHED_AUDIO_BYTES) return;
  if (audioTrackCache.size >= MAX_CACHED_AUDIO_TRACKS && !audioTrackCache.has(url)) {
    audioTrackCache.delete(audioTrackCache.keys().next().value);
  }
  audioTrackCache.set(url, { buf, contentType, expiresAt: Date.now() + 2 * 3600_000 });
}

// Cache only complete, bounded responses as they stream to the listener.
// A cancelled seek never starts a second download or stores a partial recording.
function cacheCompleteAudio(body, url, contentType, length) {
  const bytes = new Uint8Array(length);
  let offset = 0;
  return body.pipeThrough(new TransformStream({
    transform(chunk, controller) {
      if (offset + chunk.byteLength <= length) bytes.set(chunk, offset);
      offset += chunk.byteLength;
      controller.enqueue(chunk);
    },
    flush() {
      if (offset === length) setCachedAudio(url, bytes, contentType);
    },
  }));
}

/**
 * Universal Byte-Range Media Streaming Engine.
 * Streams audio and high-definition video directly to HTML5 media elements.
 * Features:
 * - Whole-track audio RAM LRU cache (0ms seeking, prevents mid-song stalls)
 * - Proper byte-range slicing (HTTP 206)
 * - 'Content-Disposition: inline' to prevent download manager (IDM) interception
 * - Upstream Google Video 403 header recovery + AbortSignal cleanup
 */
export async function streamMedia(c, rawUrl, declaredSize = null) {
  const u = allowed(String(rawUrl || ''), 'media');
  if (!u) return c.json({ error: 'host not allowed' }, 403);
  const signal = c.req.raw?.signal || null;
  if (signal?.aborted) return c.body(null, 499);

  try {
    const isYouTube = /\.googlevideo\.com$/i.test(u.hostname);
    const isSaavn = /\.saavncdn\.com$/i.test(u.hostname);

    const sizeParam = Number(declaredSize ?? c.req.query('size'));
    const totalSize = Number.isSafeInteger(sizeParam) && sizeParam > 0 ? sizeParam : null;
    const range = c.req.header('range');
    const requested = parseByteRange(range);
    if (range && !requested) return c.body(null, 416);

    const isAudioRequest = isSaavn || /mime=audio/i.test(u.href) || (totalSize !== null && totalSize <= MAX_CACHED_AUDIO_BYTES);

    // 1) Serve from whole-track RAM cache if already downloaded (0ms seek & zero mid-song stalls)
    const cached = getCachedAudio(u.href);
    if (cached) {
      const total = cached.buf.byteLength;
      const start = requested?.start ?? 0;
      if (start >= total) {
        c.header('Content-Range', `bytes */${total}`);
        return c.body(null, 416);
      }
      const end = requested?.end !== null && requested?.end !== undefined
        ? Math.min(requested.end, total - 1)
        : total - 1;
      const slice = range ? cached.buf.subarray(start, end + 1) : cached.buf;
      const headers = {
        'Content-Type': cached.contentType || 'audio/mp4',
        'Accept-Ranges': 'bytes',
        'Access-Control-Allow-Origin': '*',
        'Content-Disposition': 'inline',
        'Cache-Control': 'no-store',
        'Content-Length': String(slice.byteLength),
      };
      if (range) {
        headers['Content-Range'] = `bytes ${start}-${end}/${total}`;
        return new Response(slice, { status: 206, headers });
      }
      return new Response(slice, { status: 200, headers });
    }

    const headers = { 'User-Agent': UA };
    const finalUrl = new URL(u.href);
    let youtubeRange = null;

    if (isYouTube) {
      const start = requested?.start ?? 0;
      if (totalSize !== null && start >= totalSize) {
        c.header('Content-Range', `bytes */${totalSize}`);
        return c.body(null, 416);
      }
      youtubeRange = { start, totalSize, requested };
      const streamClient = (finalUrl.searchParams.get('c') || '').toUpperCase();
      const clientVersion = finalUrl.searchParams.get('cver');
      const clientIds = {
        VISIONOS: '82',
        ANDROID_VR: '28',
        TV_EMBEDDED: '85',
        IOS: '5',
        ANDROID: '3',
        WEB: '1',
        WEB_REMIX: '67',
      };
      const clientUAs = {
        VISIONOS: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
        ANDROID_VR: 'Mozilla/5.0 (Linux; Android 12; Quest 3 Build/SQ3A.220605.009.A1) AppleWebKit/537.36 (KHTML, like Gecko) OculusBrowser/33.0.0.35.53.585721111 SamsungBrowser/4.0 Chrome/122.0.6261.119 Mobile VR Safari/537.36',
        TV_EMBEDDED: 'Mozilla/5.0 (SMART-TV; Linux; Tizen 5.0) AppleWebKit/538.1 (KHTML, like Gecko) Version/5.0 NativeClient-FreeBSD Safari/538.1',
        IOS: 'com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)',
        ANDROID: 'com.google.android.youtube/20.10.38 (Linux; U; Android 14) gzip',
        WEB: UA,
        WEB_REMIX: UA,
      };

      if (clientUAs[streamClient]) {
        headers['User-Agent'] = clientUAs[streamClient];
      } else {
        const session = await getYT().catch(() => null);
        headers['User-Agent'] = session?.session?.user_agent || UA;
      }
      if (clientVersion) headers['X-YouTube-Client-Version'] = clientVersion;
      if (clientIds[streamClient]) headers['X-YouTube-Client-Name'] = clientIds[streamClient];
      // Google Video request rules: only web clients need origin headers;
      // mobile/app clients (ANDROID, IOS, VISIONOS, ANDROID_VR, TV_EMBEDDED) are rejected with 403 if origin headers are sent.
      const isWebClient = streamClient === 'WEB' || streamClient === 'MWEB' || streamClient === 'WEB_REMIX';
      if (isWebClient) {
        headers.Origin = 'https://www.youtube.com';
        headers.Referer = 'https://www.youtube.com/';
        headers['X-Origin'] = 'https://www.youtube.com';
      }

      // Use one bounded request for normal-length songs so WebM index reads
      // do not have to race a second connection to the CDN.
      if (range) {
        if (requested?.end === null) {
          const chunkEnd = totalSize !== null ? Math.min(start + 8 * 1024 * 1024 - 1, totalSize - 1) : start + 1048575;
          headers.Range = `bytes=${start}-${chunkEnd}`;
        } else {
          headers.Range = range;
        }
      }
    } else if (isSaavn && range) {
      headers.Range = range;
    }

    let up = await fetch(finalUrl.href, { headers, signal });

    // If upstream rejects with 403/401 (e.g. Google Video header mismatch), retry immediately with clean minimal headers
    if (isYouTube && !up.ok && (up.status === 403 || up.status === 401)) {
      const cleanHeaders = { 'User-Agent': UA };
      if (headers.Range) cleanHeaders.Range = headers.Range;
      const retryUp = await fetch(finalUrl.href, { headers: cleanHeaders, signal });
      if (retryUp.ok || retryUp.status === 206) {
        up = retryUp;
      }
    }

    // An upstream that refuses the range is answered once more without one
    if (!up.ok && up.status !== 206 && range && !isYouTube) {
      up = await fetch(u.href, { headers: { 'User-Agent': UA }, signal });
    }
    if (!up.ok && up.status !== 206) return c.body(null, up.status || 502);
    if (isYouTube && range && up.status === 200 && youtubeRange?.start > 0) {
      return c.body(null, 502);
    }

    const defaultType = finalUrl.searchParams.get('mime') || (isYouTube && finalUrl.href.includes('mime=video') ? 'video/mp4' : 'audio/mpeg');
    const contentType = up.headers.get('content-type') || defaultType;

    const out = {
      'Content-Type': contentType,
      'Accept-Ranges': 'bytes',
      'Access-Control-Allow-Origin': '*',
      'Content-Disposition': 'inline',
      'Cache-Control': 'no-store',
    };
    const len = up.headers.get('content-length');
    if (len) out['Content-Length'] = len;
    const cr = up.headers.get('content-range');
    if (cr) out['Content-Range'] = cr;
    else if (youtubeRange && up.status === 206 && youtubeRange.totalSize !== null) {
      const bodyLength = Number(len);
      const end =
        Number.isSafeInteger(bodyLength) && bodyLength > 0
          ? youtubeRange.start + bodyLength - 1
          : (youtubeRange.requested?.end ?? youtubeRange.totalSize - 1);
      out['Content-Range'] = `bytes ${youtubeRange.start}-${Math.min(end, youtubeRange.totalSize - 1)}/${youtubeRange.totalSize}`;
    }

    const length = Number(len);
    const complete = up.status === 200 || cr === 'bytes 0-' + (length - 1) + '/' + length;
    const body = isAudioRequest && complete && up.body && length > 0 && length <= MAX_CACHED_AUDIO_BYTES
      ? cacheCompleteAudio(up.body, u.href, contentType, length) : up.body;
    return new Response(body, { status: up.status, headers: out });
  } catch (err) {
    if (signal?.aborted) return c.body(null, 499);
    return c.body(null, 502);
  }
}

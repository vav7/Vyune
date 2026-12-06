import { Ytdl, createPoTokenProvider } from '@distube/ytdl-core';
import { Readable } from 'node:stream';

let ytdlPromise = null;
export async function getYtdl() {
  if (!ytdlPromise) {
    ytdlPromise = (async () => {
      try {
        const getPoToken = await createPoTokenProvider();
        return new Ytdl({ getPoToken });
      } catch (err) {
        console.warn('[videoStream] createPoTokenProvider fallback to default:', err?.message || err);
        return new Ytdl();
      }
    })();
  }
  return ytdlPromise;
}

const videoFormatCache = new Map();

/**
 * Resolves pristine audio stream using local PO-token provider to bypass bot challenges.
 */
export async function resolveDistubeAudioStream(videoId, preferOpus = false) {
  if (!videoId || !/^[a-zA-Z0-9_-]{11}$/.test(videoId)) return null;
  try {
    const ytdl = await getYtdl();
    const info = await ytdl.getInfo(`https://www.youtube.com/watch?v=${videoId}`);
    const audioFormats = (info.formats || []).filter((f) => f.hasAudio && !f.hasVideo);
    if (!audioFormats.length) return null;

    let chosen = null;
    if (preferOpus) {
      chosen = audioFormats
        .filter((f) => /webm|opus/i.test(f.container || f.mimeType || ''))
        .sort((a, b) => (b.audioBitrate || 0) - (a.audioBitrate || 0))[0];
    }
    if (!chosen) {
      chosen = audioFormats
        .filter((f) => /mp4|aac|m4a/i.test(f.container || f.mimeType || ''))
        .sort((a, b) => (b.audioBitrate || 0) - (a.audioBitrate || 0))[0];
    }
    if (!chosen) {
      chosen = audioFormats.sort((a, b) => (b.audioBitrate || 0) - (a.audioBitrate || 0))[0];
    }
    if (!chosen?.url) return null;

    return {
      url: chosen.url,
      mime: chosen.mimeType?.split(';')[0] || (chosen.container === 'mp4' ? 'audio/mp4' : 'audio/webm'),
      bitrate: (chosen.audioBitrate || 128) * 1000,
      contentLength: chosen.contentLength ? parseInt(chosen.contentLength, 10) : null,
      client: 'YTDL_PO',
    };
  } catch (err) {
    console.warn(`[videoStream] audio stream resolution failed for ${videoId}:`, err?.message || err);
    return null;
  }
}

const UPSTREAM_CLIENT_IDS = {
  VISIONOS: '82',
  ANDROID_VR: '28',
  TV_EMBEDDED: '85',
  IOS: '5',
  ANDROID: '3',
  WEB: '1',
  WEB_REMIX: '67',
};

const UPSTREAM_CLIENT_UAS = {
  VISIONOS: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
  ANDROID_VR: 'Mozilla/5.0 (Linux; Android 12; Quest 3 Build/SQ3A.220605.009.A1) AppleWebKit/537.36 (KHTML, like Gecko) OculusBrowser/33.0.0.35.53.585721111 SamsungBrowser/4.0 Chrome/122.0.6261.119 Mobile VR Safari/537.36',
  TV_EMBEDDED: 'Mozilla/5.0 (SMART-TV; Linux; Tizen 5.0) AppleWebKit/538.1 (KHTML, like Gecko) Version/5.0 NativeClient-FreeBSD Safari/538.1',
  IOS: 'com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)',
  ANDROID: 'com.google.android.youtube/20.10.38 (Linux; U; Android 14) gzip',
};

function buildUpstreamHeaders(streamUrl, rangeValue) {
  let streamClient = '';
  try {
    streamClient = (new URL(streamUrl).searchParams.get('c') || '').toUpperCase();
  } catch {}
  const headers = {
    'User-Agent': UPSTREAM_CLIENT_UAS[streamClient] || 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36',
    Accept: '*/*',
    'Accept-Encoding': 'identity',
  };
  if (UPSTREAM_CLIENT_IDS[streamClient]) {
    headers['X-YouTube-Client-Name'] = UPSTREAM_CLIENT_IDS[streamClient];
  }
  if (streamClient === 'WEB' || streamClient === 'MWEB' || streamClient === 'WEB_REMIX') {
    headers.Origin = 'https://www.youtube.com';
    headers.Referer = 'https://www.youtube.com/';
    headers['X-Origin'] = 'https://www.youtube.com';
  }
  if (rangeValue) {
    headers.Range = rangeValue;
  }
  return headers;
}

function pickBestVideoFormat(videoFormats) {
  if (!videoFormats?.length) return null;
  const isAv1 = (f) => /av01/i.test(f.codecs || f.mimeType || '');
  const nonAv1 = videoFormats.some((f) => !isAv1(f) && (f.height || 0) >= 480)
    ? videoFormats.filter((f) => !isAv1(f))
    : videoFormats;
  const hd = nonAv1.filter((f) => (f.height || 0) <= 1080 && (f.height || 0) >= 480);
  const pool = hd.length > 0 ? hd : nonAv1;

  return [...pool].sort((a, b) => {
    const avcA = /avc1|h264/i.test(a.codecs || a.mimeType || '');
    const avcB = /avc1|h264/i.test(b.codecs || b.mimeType || '');
    if (avcA !== avcB) return avcA ? -1 : 1;
    const hA = Math.min(a.height || 0, 1080);
    const hB = Math.min(b.height || 0, 1080);
    if (hA !== hB) return hB - hA;
    const mp4A = /mp4/i.test(a.container || a.mimeType || '');
    const mp4B = /mp4/i.test(b.container || b.mimeType || '');
    if (mp4A !== mp4B) return mp4A ? -1 : 1;
    return (b.bitrate || 0) - (a.bitrate || 0);
  })[0];
}

async function resolveFastVideoEntry(videoId, refresh = false) {
  try {
    const { resolveVideoStream } = await import('./yt.js');
    const resolved = await resolveVideoStream(videoId, { refresh });
    if (!resolved?.url) return null;
    return {
      directUrl: resolved.url,
      format: {
        mimeType: resolved.mime || 'video/mp4',
        container: /webm/i.test(resolved.mime || '') ? 'webm' : 'mp4',
        contentLength: resolved.contentLength || null,
      },
      expiresAt: resolved.expiresAt || (Date.now() + 3 * 3600_000),
    };
  } catch (err) {
    console.warn(`[videoStream] resolveVideoStream failed for ${videoId}:`, err?.message || err);
    return null;
  }
}

async function resolveYtdlVideoEntry(videoId, refresh = false, skipFast = false) {
  const now = Date.now();
  if (refresh) {
    videoFormatCache.delete(videoId);
  }
  const existing = videoFormatCache.get(videoId);
  if (existing && now < existing.expiresAt) {
    return existing;
  }

  if (!skipFast) {
    const fastEntry = await resolveFastVideoEntry(videoId, refresh);
    if (fastEntry) {
      videoFormatCache.set(videoId, fastEntry);
      return fastEntry;
    }
  }

  try {
    const ytdl = await getYtdl();
    const info = await ytdl.getInfo(`https://www.youtube.com/watch?v=${videoId}`);
    const videoFormats = (info.formats || []).filter(
      (f) => f.hasVideo && (f.container === 'mp4' || f.container === 'webm')
    );
    if (!videoFormats.length) return null;

    const chosen = pickBestVideoFormat(videoFormats);
    if (!chosen) return null;
    const entry = {
      info,
      format: chosen,
      expiresAt: now + 4 * 3600_000,
    };
    videoFormatCache.set(videoId, entry);
    return entry;
  } catch (err) {
    console.warn(`[videoStream] ytdl.getInfo failed for ${videoId}:`, err?.message || err);
    return null;
  }
}

/**
 * Streams 1080p/720p hardware-accelerated YouTube music video with full RFC 7233 range support.
 * Uses ytdl.getInfo + ytdl.download with bounded <=2MB Range chunks and AbortSignal cleanup.
 */
export async function proxyVideoStream(videoId, rangeHeader, method = 'GET', signal = null, refresh = false) {
  if (!videoId || !/^[a-zA-Z0-9_-]{11}$/.test(videoId)) {
    return new Response(JSON.stringify({ error: 'invalid_video_id' }), { status: 400 });
  }

  if (signal?.aborted) {
    return new Response(null, { status: 499 });
  }

  let cached = await resolveYtdlVideoEntry(videoId, refresh);
  if (!cached?.format || (!cached.directUrl && !cached.info)) {
    return new Response(JSON.stringify({ error: 'no_video_format' }), { status: 404 });
  }

  const format = cached.format;
  const mimeType = format.mimeType?.split(';')[0] || (format.container === 'mp4' ? 'video/mp4' : 'video/webm');
  const total = format.contentLength ? parseInt(format.contentLength, 10) : 0;

  let start = 0;
  let end = undefined;
  let isRange = false;

  if (rangeHeader && rangeHeader.startsWith('bytes=')) {
    isRange = true;
    const parts = rangeHeader.replace('bytes=', '').split('-');
    start = parseInt(parts[0], 10) || 0;
    if (parts[1]) {
      end = parseInt(parts[1], 10);
    }
  }

  if (total > 0 && start >= total) {
    return new Response(null, {
      status: 416,
      headers: { 'Content-Range': `bytes */${total}` },
    });
  }

  const resHeaders = new Headers();
  resHeaders.set('Content-Type', mimeType);
  resHeaders.set('Content-Disposition', 'inline');
  resHeaders.set('Accept-Ranges', 'bytes');
  resHeaders.set('Cache-Control', 'public, max-age=7200');
  resHeaders.set('Access-Control-Allow-Origin', '*');
  resHeaders.set('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
  resHeaders.set('Access-Control-Allow-Headers', 'Range, Content-Range, Accept-Ranges, Content-Type');
  resHeaders.set('Access-Control-Expose-Headers', 'Content-Range, Accept-Ranges, Content-Length');

  // Cap Range requests to <=2 MB and clamp to total - 1 so Chrome open-ended Range requests never stall.
  const MAX_CHUNK = 2 * 1024 * 1024;
  const rawEnd = isRange
    ? (end !== undefined ? Math.min(end, start + MAX_CHUNK - 1) : start + MAX_CHUNK - 1)
    : undefined;
  const actualEnd = rawEnd !== undefined
    ? (total > 0 ? Math.min(total - 1, rawEnd) : rawEnd)
    : undefined;
  if (isRange && actualEnd !== undefined) {
    resHeaders.set('Content-Range', `bytes ${start}-${actualEnd}/${total || '*'}`);
    resHeaders.set('Content-Length', String(actualEnd - start + 1));
  } else if (total > 0) {
    resHeaders.set('Content-Length', String(total));
  }

  if (method === 'HEAD') {
    return new Response(null, {
      status: isRange ? 206 : 200,
      headers: resHeaders,
    });
  }

  const rangeOpt = actualEnd !== undefined ? { start, end: actualEnd } : (isRange ? { start } : undefined);

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      if (cached.directUrl) {
        const rangeVal = isRange
          ? (actualEnd !== undefined ? `bytes=${start}-${actualEnd}` : `bytes=${start}-`)
          : undefined;
        const up = await fetch(cached.directUrl, {
          headers: buildUpstreamHeaders(cached.directUrl, rangeVal),
          signal,
        });
        if (!up.ok || !up.body) throw new Error(`Upstream HTTP ${up.status}`);
        return new Response(up.body, {
          status: isRange ? 206 : 200,
          headers: resHeaders,
        });
      }

      const ytdl = await getYtdl();
      const nodeStream = await ytdl.download(cached.info, {
        format: cached.format,
        range: rangeOpt,
      });

      let destroyed = false;
      const cleanup = () => {
        if (destroyed) return;
        destroyed = true;
        try {
          if (!nodeStream.destroyed) {
            nodeStream.destroy();
          }
        } catch {}
      };

      if (signal) {
        signal.addEventListener('abort', cleanup, { once: true });
      }
      nodeStream.on('close', cleanup);
      nodeStream.on('end', cleanup);
      nodeStream.on('error', cleanup);

      const webStream = Readable.toWeb(nodeStream);

      return new Response(webStream, {
        status: isRange ? 206 : 200,
        headers: resHeaders,
      });
    } catch (err) {
      if (signal?.aborted) throw err;
      console.warn(`[videoStream] download error for ${videoId} (attempt ${attempt + 1}):`, err?.message || err);
      if (attempt === 0) {
        const skipFast = Boolean(cached.directUrl);
        cached = await resolveYtdlVideoEntry(videoId, true, skipFast);
        if (!cached?.format || (!cached.directUrl && !cached.info)) break;
      }
    }
  }

  videoFormatCache.delete(videoId);
  return new Response(JSON.stringify({ error: 'stream_unavailable' }), { status: 404 });
}

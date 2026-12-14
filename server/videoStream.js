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
const ytdlReadyCache = new Map();
const ytdlWarmupMap = new Map();
const resolving = new Map();
const INITIAL_BYTES = 256 * 1024;

// Each format-cache entry owns at most one opening fragment (16 entries, 4 MiB).
// Forward each chunk immediately. Never cache an incomplete or cancelled range.
function cacheOpening(body, entry, length) {
  const buffer = new Uint8Array(length);
  let offset = 0;
  return body.pipeThrough(new TransformStream({
    transform(chunk, controller) {
      if (offset + chunk.byteLength <= length) buffer.set(chunk, offset);
      offset += chunk.byteLength;
      controller.enqueue(chunk);
    },
    flush() {
      if (offset === length) entry.opening = buffer;
    },
  }));
}

function remember(cache, id, entry) {
  // ytdl metadata includes a full player response. Bound memory for long listening sessions.
  if (!cache.has(id) && cache.size >= 16) cache.delete(cache.keys().next().value);
  cache.set(id, entry);
}

function sameRendition(left, right) {
  return left?.itag && left.itag === right?.itag && left.contentLength &&
    Number(left.contentLength) === Number(right?.contentLength);
}

const IOS_SAFE_LIMIT = 16 * 1024 * 1024;
let pendingWarmTimer = null;
let pendingWarmVideoId = null;

function isClientDisconnect(err, signal) {
  if (signal?.aborted) return true;
  const msg = err?.message || String(err || '');
  return /connection was closed|aborted|econnreset/i.test(msg);
}

function scheduleYtdlWarmup(videoId) {
  if (Date.now() < ytdlReadyCache.get(videoId)?.expiresAt || ytdlWarmupMap.has(videoId)) return;
  if (pendingWarmTimer && pendingWarmVideoId !== videoId) {
    clearTimeout(pendingWarmTimer);
    pendingWarmTimer = null;
  }
  if (pendingWarmVideoId === videoId && pendingWarmTimer) return;
  pendingWarmVideoId = videoId;
  pendingWarmTimer = setTimeout(() => {
    pendingWarmTimer = null;
    if (pendingWarmVideoId === videoId) {
      void warmYtdlEntry(videoId);
    }
  }, 2500);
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

async function resolveIosFastEntry(videoId) {
  try {
    const { getYT } = await import('./yt.js');
    const yt = await getYT();
    const raw = await Promise.race([
      yt.actions.execute('/player', { videoId, client: 'IOS' }),
      new Promise((resolve) => setTimeout(() => resolve(null), 4000)),
    ]);
    const adaptive = raw?.data?.streamingData?.adaptiveFormats || [];
    const videos = adaptive.filter((f) => f.mimeType?.includes('video') && f.url);
    const chosen = pickBestVideoFormat(videos);
    if (!chosen?.url) return null;
    return {
      directUrl: chosen.url,
      format: {
        itag: chosen.itag,
        mimeType: chosen.mimeType,
        container: /webm/i.test(chosen.mimeType || '') ? 'webm' : 'mp4',
        contentLength: chosen.contentLength || null,
      },
      expiresAt: Date.now() + 3 * 3600_000,
    };
  } catch {
    return null;
  }
}

function warmYtdlEntry(videoId, force = false) {
  const now = Date.now();
  if (!force) {
    const hit = ytdlReadyCache.get(videoId);
    if (hit && now < hit.expiresAt) return Promise.resolve(hit);
  }
  const inflight = ytdlWarmupMap.get(videoId);
  if (inflight && !force) return inflight;

  const task = (async () => {
    try {
      const ytdl = await getYtdl();
      const info = await ytdl.getInfo(`https://www.youtube.com/watch?v=${videoId}`);
      const videoFormats = (info.formats || []).filter(
        (f) => f.hasVideo && (f.container === 'mp4' || f.container === 'webm')
      );
      const chosen = pickBestVideoFormat(videoFormats);
      if (!chosen) return null;
      const entry = {
        info,
        format: chosen,
        expiresAt: Date.now() + 4 * 3600_000,
      };
      remember(ytdlReadyCache, videoId, entry);
      return entry;
    } catch (err) {
      console.warn(`[videoStream] ytdl.getInfo failed for ${videoId}:`, err?.message || err);
      return null;
    }
  })().finally(() => {
    if (ytdlWarmupMap.get(videoId) === task) ytdlWarmupMap.delete(videoId);
  });

  ytdlWarmupMap.set(videoId, task);
  return task;
}

async function resolveYtdlVideoEntry(videoId, refresh = false, skipFast = false) {
  const now = Date.now();
  if (refresh) {
    videoFormatCache.delete(videoId);
    if (skipFast) ytdlReadyCache.delete(videoId);
  }

  if (skipFast) {
    const warmed = await warmYtdlEntry(videoId, refresh);
    if (warmed) remember(videoFormatCache, videoId, warmed);
    return warmed;
  }

  const existing = videoFormatCache.get(videoId);
  if (existing && now < existing.expiresAt) {
    return existing;
  }

  const fastEntry = await resolveIosFastEntry(videoId);
  if (fastEntry) {
    remember(videoFormatCache, videoId, fastEntry);
    scheduleYtdlWarmup(videoId);
    return fastEntry;
  }

  const warmed = await warmYtdlEntry(videoId, refresh);
  if (warmed) remember(videoFormatCache, videoId, warmed);
  return warmed;
}

// HEAD, metadata and range requests from a single playback share one lookup.
function resolveShared(videoId, refresh) {
  const key = videoId + (refresh ? ':refresh' : '');
  if (resolving.has(key)) return resolving.get(key);
  const task = resolveYtdlVideoEntry(videoId, refresh).finally(() => resolving.delete(key));
  resolving.set(key, task);
  return task;
}

export async function proxyVideoStream(videoId, rangeHeader, method = 'GET', signal = null, refresh = false) {
  if (!videoId || !/^[a-zA-Z0-9_-]{11}$/.test(videoId)) {
    return new Response(JSON.stringify({ error: 'invalid_video_id' }), { status: 400 });
  }

  if (signal?.aborted) {
    return new Response(null, { status: 499 });
  }

  // A refreshed URL is reused for every subsequent browser range or seek.
  let cached = await resolveShared(videoId, refresh && (!rangeHeader || /^bytes=0-/i.test(rangeHeader)));
  if (signal?.aborted) return new Response(null, { status: 499 });
  if (!cached?.format || (!cached.directUrl && !cached.info)) {
    return new Response(JSON.stringify({ error: 'no_video_format' }), { status: 404 });
  }

  const total = Number(cached.format.contentLength) || 0;
  const range = rangeHeader?.match(/^bytes=(\d*)-(\d*)$/i);
  const isRange = !!range;
  const suffix = range && !range[1] ? Number(range[2]) : 0;
  const start = suffix ? Math.max(0, total - suffix) : Number(range?.[1] || 0);
  const end = !suffix && range?.[2] ? Number(range[2]) : undefined;
  if (rangeHeader && (!range || (!range[1] && !suffix) ||
      !Number.isSafeInteger(start) || (end !== undefined && (!Number.isSafeInteger(end) || end < start)) ||
      (total > 0 && start >= total))) {
    return new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */' + (total || '*') } });
  }
  // Proactively switch to already-warmed ytdl entry past 16MB so IOS never hits its ~18-20MB 403 wall.
  if (cached.directUrl && start >= IOS_SAFE_LIMIT) {
    const ready = ytdlReadyCache.get(videoId);
    if (ready && Date.now() < ready.expiresAt && sameRendition(cached.format, ready.format)) {
      cached = ready;
      remember(videoFormatCache, videoId, ready);
    }
  }

  const format = cached.format;
  const mimeType = format.mimeType?.split(';')[0] || (format.container === 'mp4' ? 'video/mp4' : 'video/webm');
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
  const MAX_CHUNK = start === 0 ? INITIAL_BYTES : 2 * 1024 * 1024;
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

  if (isRange && !start && cached.opening?.length > actualEnd) {
    return new Response(cached.opening.subarray(0, actualEnd + 1), { status: 206, headers: resHeaders });
  }
  const response = (body) => {
    const opening = isRange && !start && actualEnd === Math.min(total, INITIAL_BYTES) - 1;
    return new Response(opening ? cacheOpening(body, cached, actualEnd + 1) : body, {
      status: isRange ? 206 : 200,
      headers: resHeaders,
    });
  };

  const rangeOpt = actualEnd !== undefined ? { start, end: actualEnd } : (isRange ? { start } : undefined);

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      // Stream as soon as headers arrive. Buffering the entire first range delayed the first frame.
      const url = cached.directUrl || (!cached.useDownloader && cached.format.url);
      if (url) {
        try {
          const headers = isRange ? { Range: 'bytes=' + start + '-' + actualEnd } : {};
          const up = await fetch(url, { headers, signal });
          if (!up.ok || !up.body || (isRange && up.status !== 206)) {
            await up.body?.cancel();
            throw new Error('Upstream HTTP ' + up.status);
          }
          for (const name of ['Content-Length', 'Content-Range']) {
            if (up.headers.has(name)) resHeaders.set(name, up.headers.get(name));
          }
          return response(up.body);
        } catch (err) {
          if (cached.directUrl || isClientDisconnect(err, signal)) throw err;
          cached.useDownloader = true;
        }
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

      return response(Readable.toWeb(nodeStream));
    } catch (err) {
      if (isClientDisconnect(err, signal)) return new Response(null, { status: 499 });
      if (attempt > 0) {
        console.warn('[videoStream] download failed', videoId, err?.message || err);
        break;
      }
      const fallback = await resolveYtdlVideoEntry(videoId, !cached.directUrl, true);
      if (!fallback?.info || !fallback.format) break;
      if (!sameRendition(format, fallback.format)) {
        // Never splice different encodings. Restart from a fresh header on the first range only.
        if (start || !cached.directUrl) break;
        return proxyVideoStream(videoId, rangeHeader, method, signal);
      }
      cached = fallback;
    }
  }

  videoFormatCache.delete(videoId);
  return new Response(JSON.stringify({ error: 'stream_unavailable' }), { status: 404 });
}

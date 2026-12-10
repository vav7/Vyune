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
const headerCache = new Map();
const SUB_CHUNK = 512 * 1024;
const IOS_SAFE_LIMIT = 16 * 1024 * 1024;
let pendingWarmTimer = null;
let pendingWarmVideoId = null;

function isClientDisconnect(err, signal) {
  if (signal?.aborted) return true;
  const msg = err?.message || String(err || '');
  return /connection was closed|aborted|econnreset/i.test(msg);
}

function scheduleYtdlWarmup(videoId) {
  if (ytdlReadyCache.has(videoId) || ytdlWarmupMap.has(videoId)) return;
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

function cacheHeaderSlice(videoId, bytes, total, mimeType) {
  if (!bytes?.byteLength) return;
  if (headerCache.size >= 24 && !headerCache.has(videoId)) {
    headerCache.delete(headerCache.keys().next().value);
  }
  const slice = bytes.byteLength > SUB_CHUNK ? bytes.slice(0, SUB_CHUNK) : bytes.slice();
  headerCache.set(videoId, { buf: slice, total, mimeType, expiresAt: Date.now() + 3 * 3600_000 });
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
      ytdlReadyCache.set(videoId, entry);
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
    if (warmed) videoFormatCache.set(videoId, warmed);
    return warmed;
  }

  const existing = videoFormatCache.get(videoId);
  if (existing && now < existing.expiresAt) {
    return existing;
  }

  const fastEntry = await resolveIosFastEntry(videoId);
  if (fastEntry) {
    videoFormatCache.set(videoId, fastEntry);
    scheduleYtdlWarmup(videoId);
    return fastEntry;
  }

  const warmed = await warmYtdlEntry(videoId, refresh);
  if (warmed) videoFormatCache.set(videoId, warmed);
  return warmed;
}

async function fetchParallelRange(url, start, end, signal) {
  if (signal?.aborted) throw new Error('aborted');
  const size = end - start + 1;
  if (size <= SUB_CHUNK) {
    const res = await fetch(url, { headers: { Range: `bytes=${start}-${end}` }, signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return new Uint8Array(await res.arrayBuffer());
  }

  const slices = [];
  for (let s = start; s <= end; s += SUB_CHUNK) {
    slices.push([s, Math.min(end, s + SUB_CHUNK - 1)]);
  }
  const parts = await Promise.all(
    slices.map(async ([s, e]) => {
      const res = await fetch(url, { headers: { Range: `bytes=${s}-${e}` }, signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return new Uint8Array(await res.arrayBuffer());
    })
  );
  const out = new Uint8Array(parts.reduce((acc, p) => acc + p.byteLength, 0));
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.byteLength;
  }
  return out;
}

/**
 * Streams 1080p/720p hardware-accelerated YouTube music video with full RFC 7233 range support.
 * Starts immediately on unencrypted IOS (0-16MB) while pre-warming ytdl in the background,
 * caches the moov header, and parallelizes throttled sub-chunks with AbortSignal cleanup.
 */
export async function proxyVideoStream(videoId, rangeHeader, method = 'GET', signal = null, refresh = false) {
  if (!videoId || !/^[a-zA-Z0-9_-]{11}$/.test(videoId)) {
    return new Response(JSON.stringify({ error: 'invalid_video_id' }), { status: 400 });
  }

  if (signal?.aborted) {
    return new Response(null, { status: 499 });
  }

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

  let cached = await resolveYtdlVideoEntry(videoId, refresh, false);
  if (!cached?.format || (!cached.directUrl && !cached.info)) {
    return new Response(JSON.stringify({ error: 'no_video_format' }), { status: 404 });
  }

  // Proactively switch to already-warmed ytdl entry past 16MB so IOS never hits its ~18-20MB 403 wall.
  if (cached.directUrl && start >= IOS_SAFE_LIMIT) {
    const ready = ytdlReadyCache.get(videoId);
    if (ready && Date.now() < ready.expiresAt) {
      cached = ready;
      videoFormatCache.set(videoId, ready);
    }
  }

  const format = cached.format;
  const mimeType = format.mimeType?.split(';')[0] || (format.container === 'mp4' ? 'video/mp4' : 'video/webm');
  const total = format.contentLength ? parseInt(format.contentLength, 10) : 0;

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

  // Instant 0ms serve for cached moov header probes on seek/startup.
  if (isRange && start === 0 && actualEnd !== undefined && actualEnd < SUB_CHUNK) {
    const hdr = headerCache.get(videoId);
    if (hdr && Date.now() < hdr.expiresAt && hdr.buf.byteLength > actualEnd) {
      return new Response(hdr.buf.subarray(0, actualEnd + 1), {
        status: 206,
        headers: resHeaders,
      });
    }
  }

  const rangeOpt = actualEnd !== undefined ? { start, end: actualEnd } : (isRange ? { start } : undefined);

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      if (cached.directUrl) {
        const upHeaders = {};
        if (isRange) {
          upHeaders.Range = actualEnd !== undefined ? `bytes=${start}-${actualEnd}` : `bytes=${start}-`;
        }
        const up = await fetch(cached.directUrl, { headers: upHeaders, signal });
        if (!up.ok || !up.body) throw new Error(`Upstream HTTP ${up.status}`);
        if (start === 0 && isRange && actualEnd !== undefined && actualEnd <= MAX_CHUNK) {
          const bytes = new Uint8Array(await up.arrayBuffer());
          cacheHeaderSlice(videoId, bytes, total, mimeType);
          return new Response(bytes, { status: 206, headers: resHeaders });
        }
        return new Response(up.body, {
          status: isRange ? 206 : 200,
          headers: resHeaders,
        });
      }

      if (isRange && actualEnd !== undefined && cached.format?.url) {
        try {
          const bytes = await fetchParallelRange(cached.format.url, start, actualEnd, signal);
          if (start === 0) cacheHeaderSlice(videoId, bytes, total, mimeType);
          return new Response(bytes, { status: 206, headers: resHeaders });
        } catch (err) {
          if (isClientDisconnect(err, signal)) return new Response(null, { status: 499 });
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

      const webStream = Readable.toWeb(nodeStream);

      return new Response(webStream, {
        status: isRange ? 206 : 200,
        headers: resHeaders,
      });
    } catch (err) {
      if (isClientDisconnect(err, signal)) return new Response(null, { status: 499 });
      if (attempt === 0 && cached.directUrl) {
        // Silent handoff from IOS (e.g. past ~18MB 403 gate) to pre-warmed ytdl entry.
        cached = await resolveYtdlVideoEntry(videoId, false, true);
        if (!cached?.info || !cached?.format) break;
        continue;
      }
      console.warn(`[videoStream] download error for ${videoId} (attempt ${attempt + 1}):`, err?.message || err);
      if (attempt === 0) {
        cached = await resolveYtdlVideoEntry(videoId, true, true);
        if (!cached?.info || !cached?.format) break;
      }
    }
  }

  videoFormatCache.delete(videoId);
  return new Response(JSON.stringify({ error: 'stream_unavailable' }), { status: 404 });
}

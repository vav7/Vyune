/**
 * VYUNE — server entry.
 *
 * A lean Hono API in front of:
 *   • YouTube.js (InnerTube)  — search, suggestions, genres, playlists, radio,
 *                               YT Music lyrics, stream resolution cascade
 *   • JioSaavn (direct)       — search + 320kbps streaming fallback
 *
 * The runtime is Bun (`bun server/index.js`): one process, Bun's HTTP server
 * in front of Hono's router, and no Node.js in the loop.
 *
 * Everything is cached; nothing blocks; the static frontend is served from ./dist.
 */

import { curatedHome } from './curated.js';
import { Hono } from 'hono';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import fs from 'node:fs';
import { etag } from 'hono/etag';
import { TTLCache, AsyncResolver, withTimeout, persistCaches } from './cache.js';
import * as yt from './yt.js';
import { isNotArtist } from './yt.js';
import * as saavn from './saavn.js';
import { artistImages } from './artistimages.js';
import { normalizeFilter, searchContinuation, searchPage, searchSuggestions, searchTypeahead } from './search.js';
import { mergeSearchPages } from './search-quality.js';
import { identify } from './identify.js';
import { registerProxies, streamMedia } from './proxy.js';
import { globalTopTracks, globalChartPlaylists } from './globalcharts.js';
import { spotifyTrack } from './spotify.js';
import { artistArt, trackMotionArt, trackMusicVideos, warmAppleCatalog, appleCuratedPlaylists, appleChartSongs, appleNewAlbums, appleAlbumPage, appleCatalogToken, appleCatalogGet } from './appleart.js';
import { ranked as rankRecordings, score as scoreRecording, toMatchCandidate } from './match.js';
import { saavnPlaylist } from './feeds.js';
import { cleanTitle } from './lyrics/text.js';
import { proxyVideoStream } from './videoStream.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Load optional local environment values without a runtime dependency. Real
// deployment secrets should be set in the host's environment variables.
try {
  const envText = fs.readFileSync(path.join(__dirname, '..', '.env'), 'utf8');
  for (const line of envText.split(/\r?\n/)) {
    const entry = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!entry || process.env[entry[1]] !== undefined) continue;
    const value = entry[2].replace(/^(['"])(.*)\1$/, '$2').replace(/\s+#.*$/, '');
    process.env[entry[1]] = value;
  }
} catch (err) {
  if (err.code !== 'ENOENT') console.warn('[config] could not read .env:', err.message);
}

const PORT = Number(process.env.PORT || 3000);

const app = new Hono();

/* Process-level guard rails: a weird upstream response must never take the
   whole server down. Log and keep serving. */
process.on('unhandledRejection', (err) => {
  console.error('[process] unhandled rejection:', err?.message || err);
});
process.on('uncaughtException', (err) => {
  console.error('[process] uncaught exception:', err?.message || err);
});

/**
 * Every API answer is checked again on the next request.
 *
 * The browser is allowed to keep a response it has already seen, and these
 * answers change shape as the engine improves — an artist's banner went from
 * a square tile to Apple's own photograph, and a stale copy kept the old one
 * on screen for a day. The server caches what it can; the browser should not
 * keep an answer the server would give again.
 */
app.use('/api/*', async (c, next) => {
  c.header('Cache-Control', 'no-cache');
  await next();
});
// Revalidation without re-sending: the browser asks "still this version?" and gets a 304 with no body.
// Content routes only; media and image proxies stream and must never be buffered for hashing.
for (const route of ['home', 'charts', 'genres', 'genres/playlists', 'playlist', 'album', 'artist', 'search', 'search/page', 'lyrics', 'apple-motion', 'track']) {
  app.use(`/api/${route}`, etag());
}

app.onError((err, c) => {
  const msg = err?.message || String(err || '');
  if (c.req.raw?.signal?.aborted || /connection was closed|aborted|econnreset/i.test(msg)) {
    return c.body(null, 499);
  }
  console.error(`[api] ${c.req.path}:`, msg);
  return c.json({ error: 'internal' }, 500);
});

app.notFound((c) => c.json({ error: 'not_found' }, 404));

/* CORS-proof asset proxies (images + Range-capable media) */
registerProxies(app);

/* ---------------- caches ---------------- */

const searchCache = new AsyncResolver(new TTLCache({ max: 400, ttl: 10 * 60_000 }), { ttl: 10 * 60_000 });
const suggestCache = new AsyncResolver(new TTLCache({ max: 800, ttl: 30 * 60_000 }), { ttl: 30 * 60_000 });
const genreCache = new AsyncResolver(new TTLCache({ max: 10, ttl: 24 * 3600_000 }), { ttl: 24 * 3600_000, staleFor: 7 * 24 * 3600_000 });
const genrePlCache = new AsyncResolver(new TTLCache({ max: 60, ttl: 12 * 3600_000 }), { ttl: 12 * 3600_000, staleFor: 7 * 24 * 3600_000 });
const playlistCache = new AsyncResolver(new TTLCache({ max: 200, ttl: 6 * 3600_000 }), { ttl: 6 * 3600_000, staleFor: 7 * 24 * 3600_000 });
const chartsCache = new AsyncResolver(new TTLCache({ max: 5, ttl: 6 * 3600_000 }), { ttl: 6 * 3600_000, staleFor: 7 * 24 * 3600_000 });
const artistCache = new AsyncResolver(new TTLCache({ max: 300, ttl: 12 * 3600_000 }), { ttl: 12 * 3600_000, staleFor: 7 * 24 * 3600_000 });
const albumCache = new AsyncResolver(new TTLCache({ max: 300, ttl: 12 * 3600_000 }), { ttl: 12 * 3600_000, staleFor: 7 * 24 * 3600_000 });
const trackCache = new AsyncResolver(new TTLCache({ max: 500, ttl: 24 * 3600_000 }), { ttl: 24 * 3600_000, staleFor: 7 * 24 * 3600_000 });
const artworkCache = new AsyncResolver(new TTLCache({ max: 600, ttl: 24 * 3600_000 }), { ttl: 24 * 3600_000 });
// Stream URLs: googlevideo ~6h validity, saavn CDN long-lived — cache 45min.
const streamCache = new AsyncResolver(new TTLCache({ max: 600, ttl: 45 * 60_000 }), { ttl: 45 * 60_000 });

/* ---------------- search ----------------
 * The Search tab's engine (search.js): YouTube Music's
 * own filtered search in YouTube's own order, paged by continuation token,
 * plus a suggestions call and an unfiltered typeahead. Nothing re-ranks it. */

const rowsOnly = (page) => (page ? { rows: page.rows, continuation: page.continuation } : null);

/** GET /api/search/page?q=&filter=all|songs|videos|albums|artists|playlists|saavn */
app.get('/api/search/page', async (c) => {
  const q = String(c.req.query('q') || '').trim();
  const rawFilter = String(c.req.query('filter') || 'all').toLowerCase();
  if (rawFilter === 'saavn') {
    if (!q) return c.json({ query: q, filter: 'saavn', rows: [], continuation: null });
    const saavnTracks = await saavn.saavnSearch(q, 30);
    const rows = saavnTracks.map((track) => ({ kind: 'track', track }));
    return c.json({ query: q, filter: 'saavn', rows, continuation: null });
  }
  const filter = normalizeFilter(rawFilter);
  if (!q) return c.json({ query: q, filter, rows: [], continuation: null });
  // A search that failed says nothing about the query, so it is never cached.
  const page = await searchCache.resolve(`page:${filter}:${q.toLowerCase()}`, async () =>
    rowsOnly(await searchPage(q, filter)),
  );
  if (!page) return c.json({ error: 'search_temporarily_unavailable' }, 503);
  return c.json({ query: q, filter, ...page });
});

/** GET /api/search/more?token=&filter= — the next page of a search. */
app.get('/api/search/more', async (c) => {
  const token = String(c.req.query('token') || '').trim();
  const filter = normalizeFilter(c.req.query('filter'));
  if (!token) return c.json({ rows: [], continuation: null });
  const page = rowsOnly(await searchContinuation(token, filter));
  if (!page) return c.json({ error: 'search_temporarily_unavailable' }, 503);
  return c.json({ filter, ...page });
});

/** GET /api/search/typeahead?q= — live song/artist/album rows while typing. */
app.get('/api/search/typeahead', async (c) => {
  const q = String(c.req.query('q') || '').trim();
  if (!q) return c.json({ rows: [] });
  const rows = await suggestCache.resolve(`ta:${q.toLowerCase()}`, async () => {
    const found = await searchTypeahead(q);
    if (!found?.length) return null; // an empty answer is a hiccup, never kept
    const ranked = mergeSearchPages([found], q);
    return ranked.length ? ranked : found;
  });
  return c.json({ rows: rows || [] });
});

/** GET /api/suggest?q= — what the search box would complete the text to. */
app.get('/api/suggest', async (c) => {
  const q = String(c.req.query('q') || '').trim();
  if (!q) return c.json({ items: [] });
  const items =
    (await suggestCache.resolve(`sg:${q.toLowerCase()}`, async () => {
      const found = await searchSuggestions(q);
      if (!found.length) return null;
      const seen = new Set();
      const cleaned = [];
      for (const item of found) {
        const text = String(item || '').trim();
        const key = text.toLowerCase();
        if (!text || seen.has(key)) continue;
        seen.add(key);
        cleaned.push(text);
      }
      return cleaned.length ? cleaned : null;
    })) || [];
  return c.json({ items });
});

/**
 * GET /api/search?q=&type=songs|albums|artists|playlists|videos
 * The flat list other pages (Go, Home shelves) ask for. It is the same
 * filtered search as above, flattened, in YouTube's order.
 */
app.get('/api/search', async (c) => {
  const q = String(c.req.query('q') || '').trim();
  const type = String(c.req.query('type') || 'songs').toLowerCase();
  if (!q) return c.json({ query: q, type, results: [] });
  const limit = Math.min(parseInt(c.req.query('limit') || '20', 10) || 20, 40);
  const filter = normalizeFilter(type);
  const page = await searchCache.resolve(`page:${filter}:${q.toLowerCase()}`, async () =>
    rowsOnly(await searchPage(q, filter)),
  );
  if (!page) return c.json({ error: 'search_temporarily_unavailable' }, 503);
  const results = page.rows
    .filter((row) => (row.kind === 'browse' ? filter !== 'all' && filter !== 'songs' : true))
    .map((row) => (row.kind === 'browse' ? row.item : row.track))
    .slice(0, limit);
  return c.json({ query: q, type, results });
});

/* ---------------- streaming ---------------- */

/**
 * GET /api/stream?id=<videoId>&title=&artist=&upload=1
 *   → { url, source: 'yt', mime, bitrate }
 * Resolve the selected YouTube Music recording first, then use a strict match
 * from its official Songs shelf and JioSaavn if that ID is unavailable.
 * `refresh=1` bypasses the cache.
 */
function officialSongMatches(tracks, title, artist, album, duration, isExplicit = null) {
  const candidates = (tracks || [])
    .filter((track) => track?.id && !track.isUpload)
    .map(toMatchCandidate)
    .filter(Boolean);
  return rankRecordings(candidates, {
    title,
    artist,
    album: album || null,
    durationSec: duration || null,
    isExplicit,
    isVideo: false,
  });
}

app.get('/api/stream', async (c) => {
  const id = String(c.req.query('id') || '').trim();
  const rawTitle = String(c.req.query('title') || '').trim();
  const rawArtist = String(c.req.query('artist') || '').trim();
  let album = String(c.req.query('album') || '').trim();
  const duration = parseFloat(c.req.query('duration') || '0') > 0 ? parseFloat(c.req.query('duration') || '0') : 0;
  if (!id) return c.json({ error: 'id required' }, 400);
  const refresh = c.req.query('refresh') === '1';
  const preferOpus = c.req.query('codec') === 'opus';
  const wrapper = String(c.req.query('wrapper') || 'auto');
  const direct = c.req.query('direct') === '1';
  // The row is somebody's upload rather than the catalogue's own audio.
  const isUpload = !direct && c.req.query('upload') === '1';
  const expParam = c.req.query('explicit');
  const isExplicit = expParam === '1' || expParam === 'true' ? true : expParam === '0' || expParam === 'false' ? false : null;

  let title = rawTitle;
  let artist = rawArtist;
  // Preserve featured artists (e.g. "Dracula (ft. JENNIE)") before cleanTitle strips credits
  const featMatch = rawTitle.match(/(?:[([ ]|\b)(?:feat|ft|featuring)\.?\s+([^)\]]+)/i);
  const featArtist = featMatch?.[1]?.trim() || '';
  if (rawTitle.includes('|')) {
    const parts = rawTitle.split('|').map((p) => p.trim()).filter(Boolean);
    title = cleanTitle(parts[0], rawArtist);
    if (!album && parts[1] && !isNotArtist(parts[1])) {
      album = parts[1];
    }
  } else if (!artist && rawTitle.includes(' - ')) {
    const parts = rawTitle.split(/\s*[-–—]\s*/);
    artist = parts[0].trim();
    title = cleanTitle(parts.slice(1).join(' - '), artist);
  } else {
    title = cleanTitle(rawTitle, rawArtist);
  }
  if (featArtist && !artist.toLowerCase().includes(featArtist.toLowerCase())) {
    artist = artist ? `${artist}, ${featArtist}` : featArtist;
  }
  const streamSearchTitle = featArtist ? `${title} feat. ${featArtist}` : title;

  const key = `st:${id}${direct ? ':d' : ''}${isUpload ? ':u' : ''}${isExplicit === true ? ':e' : isExplicit === false ? ':c' : ''}${preferOpus ? ':opus' : ''}:${wrapper}`;
  if (refresh) {
    streamCache.cache.delete(key);
    // Keep the shared browsing session alive during a single-track refresh.
  }

  const out = await streamCache.resolve(key, async () => {
    const withProxy = (o) => {
      const params = new URLSearchParams({ url: o.url });
      if (Number.isSafeInteger(o.contentLength) && o.contentLength > 0) params.set('size', String(o.contentLength));
      return { ...o, proxy: `/api/media?${params}` };
    };

    // Direct video stream for the selected YouTube ID (strictly rejects non-ATV / OMV cuts unless allowNonAtv)
    const tryVideo = async (videoId, { allowNonAtv = false } = {}) => {
      if (!videoId) return null;
      const stream = await yt.resolveStream(videoId, { preferOpus, wrapper }).catch(() => null);
      if (!stream || (!allowNonAtv && stream.isVideoCut)) return null;
      return withProxy({ url: stream.url, source: 'yt', mime: stream.mime, bitrate: stream.bitrate, contentLength: stream.contentLength });
    };

    // Direct original-video audio (Artist MVs / Live performances): strictly stream the selected video ID's own sound.
    if (direct && /^[\w-]{11}$/.test(id)) {
      const fast = await yt.resolveFastAudio(id, preferOpus).catch(() => null);
      if (fast?.url) {
        return withProxy({
          url: fast.url,
          source: 'yt',
          mime: fast.mime,
          bitrate: fast.bitrate,
          contentLength: fast.contentLength,
        });
      }
      const viaYoutube = await tryVideo(id, { allowNonAtv: true });
      if (viaYoutube) return viaYoutube;
      return null;
    }

    // 1) Direct Saavn track (instant ~40ms resolution)
    if (c.req.query('source') === 'saavn' || (id && !/^[\w-]{11}$/.test(id))) {
      const svTrack = await saavn.saavnDetails(id).catch(() => null);
      if (svTrack) {
        const media = await saavn.saavnStreamUrl(svTrack).catch(() => null);
        if (media?.url) {
          const params = new URLSearchParams({ url: media.url });
          return {
            url: media.url,
            proxy: `/api/media?${params}`,
            source: 'saavn',
            bitrate: media.bitrate || 320000,
            mime: 'audio/mp4',
          };
        }
      }
    }

    let triedDirectFast = false;
    let cachedStudioHits = null;
    // 2) Pure t=0 race: JioSaavn (320kbps) vs Fast YouTube ATV Audio (VISIONOS + ANDROID_VR)
    if (wrapper !== 'yt-dlp' && title) {
      const saavnPromise = (async () => {
        try {
          const match = await withTimeout(
            saavn.findSaavnMatch(streamSearchTitle, artist, {
              album,
              duration,
              featArtist,
              explicit: isExplicit,
              isVideo: isUpload,
            }),
            2000,
            null
          ).catch(() => null);
          if (match) {
            const media = await saavn.saavnStreamUrl(match).catch(() => null);
            if (media?.url) {
              const params = new URLSearchParams({ url: media.url });
              return {
                url: media.url,
                proxy: `/api/media?${params}`,
                source: 'saavn',
                bitrate: media.bitrate || 320000,
                mime: 'audio/mp4',
              };
            }
          }
        } catch {}
        return null;
      })();

      // Pure t=0 race: JioSaavn 320kbps vs YouTube ATV studio audio (rejecting MV video cuts) with zero artificial delay.
      if (!isUpload && id && /^[\w-]{11}$/.test(id)) {
        triedDirectFast = true;
        const fastYtPromise = (async () => {
          const fast = await yt.resolveFastAudio(id, preferOpus).catch(() => null);
          if (!fast?.url || fast.isVideoCut) return null;
          return withProxy({
            url: fast.url,
            source: 'yt',
            mime: fast.mime,
            bitrate: fast.bitrate,
            contentLength: fast.contentLength,
          });
        })();

        const raceWinner = await Promise.any([
          saavnPromise.then((res) => (res ? res : Promise.reject(new Error('no_saavn')))),
          fastYtPromise.then((res) => (res ? res : Promise.reject(new Error('no_yt')))),
        ]).catch(() => null);

        if (raceWinner) {
          return raceWinner;
        }
      } else {
        // Video / upload track: immediately race JioSaavn against official YouTube Music studio search in parallel
        const studioYtPromise = (async () => {
          const studioTracks = await yt.searchSongs(`${streamSearchTitle} ${artist}`.trim(), 6).catch(() => []);
          cachedStudioHits = studioTracks;
          const cleanCandidates = studioTracks
            .filter(
              (t) =>
                !t.isUpload &&
                !/(?:live|concert|tour|stage|performance|rehearsal|skit|dialogue|scene|reaction|cover)/i.test(t.title || '')
            )
            .map(toMatchCandidate)
            .filter(Boolean);
          const ranked = rankRecordings(cleanCandidates, {
            title,
            artist,
            album: album || null,
            durationSec: duration || null,
            isExplicit,
            isVideo: true,
          });
          const bestStudio = ranked[0] || null;
          if (!bestStudio?.id) return null;
          const fast = await yt.resolveFastAudio(bestStudio.id, preferOpus).catch(() => null);
          if (fast?.url && !fast.isVideoCut) {
            return withProxy({
              url: fast.url,
              source: 'yt',
              mime: fast.mime,
              bitrate: fast.bitrate,
              contentLength: fast.contentLength,
            });
          }
          return tryVideo(bestStudio.id);
        })();

        const raceWinner = await Promise.any([
          saavnPromise.then((res) => (res ? res : Promise.reject(new Error('no_saavn')))),
          studioYtPromise.then((res) => (res ? res : Promise.reject(new Error('no_studio')))),
        ]).catch(() => null);
        if (raceWinner) return raceWinner;
      }
    }

    // 3) YouTube Studio Track Fallback:
    // If the track is missing on JioSaavn, or was a video/MV track from a playlist:
    // Prioritize clean official studio album recording over dialogue/skits/noise
    if (title) {
      cachedStudioHits ??= await yt.searchSongs(`${title} ${artist}`.trim(), 6).catch(() => []);
      const clean = cachedStudioHits
        .filter(
          (t) =>
            !t.isUpload &&
            !/(?:live|concert|tour|stage|performance|rehearsal|skit|dialogue|scene|reaction|cover)/i.test(t.title)
        )
        .map(toMatchCandidate)
        .filter(Boolean);
      const ranked = rankRecordings(clean, {
        title,
        artist,
        album: album || null,
        durationSec: duration || null,
        isExplicit,
        isVideo: isUpload,
      });
      const studioMatch = ranked[0] || null;
      if (studioMatch?.id && studioMatch.id !== id) {
        const studioStream = await tryVideo(studioMatch.id);
        if (studioStream) return studioStream;
      }
    }

    // 4) Direct YouTube stream for requested ID (strict ATV for songs; allow non-ATV only for explicit upload/video items)
    if (!triedDirectFast && id && /^[\w-]{11}$/.test(id)) {
      const viaYoutube = await tryVideo(id, { allowNonAtv: isUpload });
      if (viaYoutube) return viaYoutube;
    }

    // 5) Final verified search fallback on YouTube (reusing fetched hits)
    if (title) {
      const hits = cachedStudioHits || (await yt.searchSongs(`${title} ${artist}`.trim(), 6).catch(() => []));
      for (const hit of officialSongMatches(hits, title, artist, album, duration, isExplicit).slice(0, 3)) {
        if (hit.id === id) continue;
        const stream = await tryVideo(hit.id);
        if (stream) return stream;
      }
    }

    return null;
  });

  if (!out) {
    return c.json(
      {
        error: 'no_stream',
        hint: 'No playable official stream was available from YouTube or JioSaavn for this recording.',
      },
      503,
    );
  }
  return c.json(out);
});

/** GET /api/saavn/search?q= — dedicated saavn search (browse the Indian catalog). */
app.get('/api/saavn/search', async (c) => {
  const q = String(c.req.query('q') || '').trim();
  if (!q) return c.json({ results: [] });
  const results = await searchCache.resolve(`sv:${q.toLowerCase()}`, async () => {
    const raw = await saavn.saavnSearch(q, 25);
    return raw?.length ? raw.map((t) => ({ ...t, encrypted: undefined })) : null;
  });
  return c.json({ results: results || [] });
});

/** GET /api/saavn/stream?id= */
app.get('/api/saavn/stream', async (c) => {
  const id = String(c.req.query('id') || '').trim();
  if (!id) return c.json({ error: 'id required' }, 400);
  const title = String(c.req.query('title') || '').trim();
  const artist = String(c.req.query('artist') || '').trim();
  const album = String(c.req.query('album') || '').trim();
  const duration = parseFloat(c.req.query('duration') || '0') > 0 ? parseFloat(c.req.query('duration') || '0') : 0;
  const expParam = c.req.query('explicit');
  const isExplicit = expParam === '1' || expParam === 'true' ? true : expParam === '0' || expParam === 'false' ? false : null;
  const preferOpus = c.req.query('codec') === 'opus';
  const wrapper = String(c.req.query('wrapper') || 'auto');
  const key = `svst:${id}${isExplicit === true ? ':e' : isExplicit === false ? ':c' : ''}${preferOpus ? ':opus' : ''}:${wrapper}`;
  if (c.req.query('refresh') === '1') streamCache.cache.delete(key);
  const out = await streamCache.resolve(key, async () => {
    if (wrapper !== 'yt-dlp') {
      const media = await saavn.saavnStreamUrl({ id });
      if (media?.url) {
        const params = new URLSearchParams({ url: media.url });
        return {
          url: media.url,
          proxy: `/api/media?${params}`,
          source: 'saavn',
          bitrate: media.bitrate || 320000,
          mime: 'audio/mp4',
        };
      }
    }

    // Saavn catalogs the request but its CDN can lack or refuse the stream.
    // Keep the selected song alive by resolving its exact official YT audio.
    if (!title || !artist) return null;
    const hits = await yt.searchSongs(`${title} ${artist}`.trim(), 8);
    for (const candidate of officialSongMatches(hits, title, artist, album, duration, isExplicit).slice(0, 4)) {
      const stream = await yt.resolveStream(candidate.id, { preferOpus, wrapper });
      if (stream) {
        const params = new URLSearchParams({ url: stream.url });
        if (Number.isSafeInteger(stream.contentLength) && stream.contentLength > 0) {
          params.set('size', String(stream.contentLength));
        }
        return {
          url: stream.url,
          proxy: `/api/media?${params}`,
          source: 'yt',
          mime: stream.mime,
          bitrate: stream.bitrate,
          contentLength: stream.contentLength,
        };
      }
    }
    return null;
  });
  if (!out) return c.json({ error: 'no_stream' }, 503);
  return c.json(out);
});

/* ---------------- official music video streaming ---------------- */

app.get('/api/mv/resolve', async (c) => {
  const id = String(c.req.query('id') || '').trim();
  const title = String(c.req.query('title') || '').trim();
  const artist = String(c.req.query('artist') || '').trim();
  const album = String(c.req.query('album') || '').trim();
  const artistIds = String(c.req.query('artistIds') || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const duration = parseFloat(c.req.query('duration') || '0') > 0 ? parseFloat(c.req.query('duration') || '0') : 0;
  if (!title && !id) return c.json({ error: 'title or id required' }, 400);

  const mv = await yt.resolveMusicVideo(title, artist, id, { album, duration, artistIds });
  return c.json(mv?.videoId ? mv : { videoId: null, available: false, title, thumbnail: '' });
});

app.on(['GET', 'HEAD'], '/api/video/:id', async (c) => {
  const id = String(c.req.param('id') || '').trim();
  if (!id) return c.json({ error: 'id required' }, 400);
  const refresh = c.req.query('refresh') === '1';
  return await proxyVideoStream(id, c.req.header('range'), c.req.method, c.req.raw?.signal, refresh);
});

/* ---------------- browse: genres, charts, playlists, radio ---------------- */

app.get('/api/genres', async (c) => {
  const cats = await genreCache.resolve('genres', () => yt.genreCategories());
  return c.json({ categories: cats || [] });
});

app.get('/api/genres/playlists', async (c) => {
  const params = String(c.req.query('params') || '');
  if (!params) return c.json({ error: 'params required' }, 400);
  const result = await genrePlCache.resolve(`gpl:${params}`, () => yt.genrePlaylists(params));
  return c.json({ items: result?.items || [], sections: result?.sections || [] });
});

app.get('/api/charts', async (c) => {
  const [global, c2] = await Promise.all([
    globalTopTracks(50),
    chartsCache.resolve('charts', () => yt.chartsContent()).catch(() => null),
  ]);
  const tracks = (global && global.length > 0) ? global : (c2?.tracks || []);
  const items = (c2?.playlists && c2.playlists.length > 0) ? c2.playlists : globalChartPlaylists();
  return c.json({ tracks, items });
});


/**
 * GET /api/home — everything the home page needs, in ONE request.
 *
 * The page used to open four cold requests (charts, global charts, genres, curated rows), each stuck behind
 * its own upstream. Now they run together, each bounded to 4 s and individually allowed to fail, and the
 * assembled answer is cached stale-while-revalidate and persisted: after the first visit the page paints
 * from a snapshot while the fresh one is fetched.
 */
const homeCache = new AsyncResolver(new TTLCache({ max: 4, ttl: 10 * 60_000 }), { ttl: 10 * 60_000, staleFor: 24 * 3600_000, negativeTtl: 8_000 });
const part = (promise, fallback, timeoutMs = 5_000) => withTimeout(Promise.resolve(promise).catch(() => fallback), timeoutMs, fallback);

async function buildHome() {
  const [appleSongs, appleAlbums, ytAlbums, global, genres, curated, charts, applePlaylists] = await Promise.all([
    part(appleChartSongs(20), [], 6_500),
    part(appleNewAlbums(16), [], 6_500),
    part(yt.newReleasesAlbums(16), [], 5_000),
    part(globalTopTracks(20), [], 5_000),
    part(genreCache.resolve('genres', () => yt.genreCategories()), null, 5_000),
    part(curatedHome(), null, 5_000),
    part(chartsCache.resolve('charts', () => yt.chartsContent()), null, 5_000),
    part(appleCuratedPlaylists(), [], 6_500),
  ]);
  const primaryTracks = (appleSongs && appleSongs.length > 0)
    ? appleSongs
    : (global && global.length > 0)
      ? global
      : (charts?.tracks || []);
  const chartItems = (charts?.playlists && charts.playlists.length > 0) ? charts.playlists : globalChartPlaylists();
  const seenAlbums = new Set();
  const newReleases = [...(appleAlbums || []), ...(ytAlbums || [])].filter((a) => {
    const key = String(a?.title || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
    if (!key || seenAlbums.has(key)) return false;
    seenAlbums.add(key);
    return true;
  }).slice(0, 20);

  const out = {
    charts: { tracks: primaryTracks, items: chartItems },
    global: { tracks: primaryTracks },
    newReleases,
    genres: { categories: genres || [] },
    curated: { rows: curated?.rows || [] },
    apple: { playlists: applePlaylists || [] },
  };
  const empty = !out.charts.tracks.length && !out.global.tracks.length && !out.newReleases.length && !out.curated.rows.length && !out.apple.playlists.length;
  return empty ? null : out; // nothing at all is a miss, not an answer to keep
}

app.get('/api/home', async (c) => {
  const data = await homeCache.resolve(
    'home:v4',
    buildHome,
    (v) => (v && (!v.apple?.playlists?.length || !v.newReleases?.length) ? 30_000 : 10 * 60_000),
  );
  return c.json(
    data || {
      charts: { tracks: [], items: [] },
      global: { tracks: [] },
      newReleases: [],
      genres: { categories: [] },
      curated: { rows: [] },
      apple: { playlists: [] },
    },
  );
});

app.get('/api/playlist', async (c) => {
  const id = String(c.req.query('id') || '');
  if (!id) return c.json({ error: 'id required' }, 400);

  // An Apple Music playlist (pl.***) — resolve directly via Apple catalog API
  if (id.startsWith('pl.')) {
    const cachedApple = await playlistCache.resolve(`apple_pl:${id}`, async () => {
      const token = await appleCatalogToken();
      if (!token) return null;
      const data = await appleCatalogGet(`https://amp-api.music.apple.com/v1/catalog/us/playlists/${id}`, token);
      const p = data?.data?.[0];
      if (!p) return null;
      const rawTracks = p.relationships?.tracks?.data || [];
      const tracks = rawTracks.map((t, idx) => {
        const attr = t.attributes || {};
        const art = attr.artwork?.url;
        const thumb = art ? art.replace('{w}x{h}', '600x600') : null;
        return {
          id: `apple:${t.id || idx}`,
          title: attr.name || '',
          artists: attr.artistName ? [attr.artistName] : [],
          album: attr.albumName || '',
          duration: Math.round((attr.durationInMillis || 0) / 1000),
          thumb,
          explicit: attr.contentRating === 'explicit',
          source: 'apple',
        };
      }).filter((t) => t.title);

      const art = p.attributes?.artwork?.url;
      const thumb = art ? art.replace('{w}x{h}', '544x544').replace('{c}', 'bb').replace('{f}', 'webp') : null;
      const rawDesc =
        p.attributes?.description?.standard ||
        p.attributes?.description?.short ||
        p.attributes?.editorialNotes?.standard ||
        p.attributes?.editorialNotes?.short ||
        null;
      const description = rawDesc ? String(rawDesc).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() : null;
      return {
        id,
        title: p.attributes?.name || 'Apple Music Playlist',
        subtitle: p.attributes?.curatorName || 'Apple Music',
        thumb,
        description,
        tracks,
        source: 'apple',
      };
    });
    if (cachedApple) return c.json(cachedApple);
  }

  // A numeric id is a JioSaavn playlist — handle directly without stalling on YouTube
  if (/^\d+$/.test(id)) {
    const regional = await playlistCache.resolve(`saavn_pl:${id}`, () => saavnPlaylist(id));
    if (regional) return c.json(regional);
  }

  // First paint must not wait on a long playlist's continuation pages: answer with page one
  // (≈1 round trip) and finish the rest behind it. The client asks again with full=1 and
  // finds the complete list already cached.
  const wantFull = c.req.query('full') === '1';
  const fullKey = `pl:v3:${id}`;
  let pl;
  if (wantFull || playlistCache.cache.get(fullKey) !== undefined) {
    pl = await playlistCache.resolve(fullKey, () => yt.getPlaylist(id));
  } else {
    pl = await playlistCache.resolve(`pl1:v3:${id}`, () => yt.getPlaylist(id, { pages: 0 }));
    if (pl && !pl.partial) {
      playlistCache.cache.set(fullKey, pl);
    } else if (pl?.partial) {
      playlistCache.warm(fullKey, () => yt.getPlaylist(id));
    }
  }
  if (pl) return c.json(pl);
  return c.json({ error: 'not_found' }, 404);
});

app.get('/api/radio', async (c) => {
  const id = String(c.req.query('id') || '').trim();
  const title = String(c.req.query('title') || '').trim();
  const artist = String(c.req.query('artist') || '').trim();
  const album = String(c.req.query('album') || '').trim();
  const duration = parseFloat(c.req.query('duration') || '0') > 0 ? parseFloat(c.req.query('duration') || '0') : 0;
  let seedId = id;
  if (!seedId && title) {
    // JioSaavn remains the preferred source for the selected track. Resolve
    // its matching official YouTube Music song only as a seed for YouTube's
    // own recommendation queue for catalog songs.
    const hits = await yt.searchSongs(`${title} ${artist}`.trim(), 10);
    seedId = officialSongMatches(hits, title, artist, album, duration)[0]?.id || '';
  }
  if (!seedId) return c.json({ tracks: [] });
  const tracks = await searchCache.resolve(`radio:${seedId}`, () => yt.getRadio(seedId));
  return c.json({ tracks });
});

/** Lightweight track card for share links (/t/:id) — metadata only. */
app.get('/api/track', async (c) => {
  const id = String(c.req.query('id') || '');
  if (!id) return c.json({ error: 'id required' }, 400);
  const t = await trackCache.resolve(`tk:${id}`, () => yt.getTrackCard(id));
  if (!t) return c.json({ error: 'not_found' }, 404);
  return c.json(t);
});

/* ---------------- artist / album / identity ---------------- */

app.get('/api/artist', async (c) => {
  const id = String(c.req.query('id') || '');
  if (!id) return c.json({ error: 'id required' }, 400);
  const key = `ar:v3:${id}`;
  const page = await artistCache.resolve(key, () => yt.getArtistPage(id));
  if (!page) return c.json({ error: 'artist_temporarily_unavailable' }, 503);
  // Do not cache a transient empty InnerTube response or present a blank
  // artist shell as a successful page; the client retries this 503.
  if (!page.topSongs?.length && !page.discography?.length && !page.sections?.some((s) => s.items?.length)) {
    artistCache.cache.delete(key);
    return c.json({ error: 'artist_temporarily_unavailable' }, 503);
  }
  return c.json(page);
});

app.get('/api/album', async (c) => {
  const rawId = String(c.req.query('id') || '');
  let id = rawId;
  try {
    if (rawId.includes('%')) id = decodeURIComponent(rawId);
  } catch {}
  if (!id) return c.json({ error: 'id required' }, 400);
  if (id.startsWith('apple_al:')) {
    const key = `al:v3:${id}`;
    const page = await albumCache.resolve(key, () => appleAlbumPage(id));
    if (!page) return c.json({ error: 'not_found' }, 404);
    return c.json(page);
  }
  const key = `al:v3:${id}`;
  const page = await albumCache.resolve(key, () => yt.getAlbumPage(id));
  if (!page) return c.json({ error: 'not_found' }, 404);
  if (!page.tracks?.length) albumCache.cache.delete(key);
  return c.json(page);
});

// Resolve authentic official square studio album art (JioSaavn -> iTunes 1200x1200bb -> YouTube Music 1080x1080).
// Ensures tracks from video playlists show official sleeve artwork instead of 16:9 video stills.
app.get('/api/artwork', async (c) => {
  const rawTitle = String(c.req.query('title') || '').trim();
  const rawArtist = String(c.req.query('artist') || '').trim();
  let album = String(c.req.query('album') || '').trim();
  const duration = parseFloat(c.req.query('duration') || '0') > 0 ? parseFloat(c.req.query('duration') || '0') : 0;
  if (!rawTitle) return c.json({ error: 'title required' }, 400);

  let title = rawTitle;
  let artist = rawArtist;
  // Preserve featured artists (e.g. "Dracula (ft. JENNIE)") before cleanTitle strips credits
  const featMatch = rawTitle.match(/(?:[([ ]|\b)(?:feat|ft|featuring)\.?\s+([^)\]]+)/i);
  const featArtist = featMatch?.[1]?.trim() || '';
  if (rawTitle.includes('|')) {
    const parts = rawTitle.split('|').map((p) => p.trim()).filter(Boolean);
    title = cleanTitle(parts[0], rawArtist);
    if (!album && parts[1] && !isNotArtist(parts[1])) {
      album = parts[1];
    }
  } else if (!artist && rawTitle.includes(' - ')) {
    const parts = rawTitle.split(/\s*[-–—]\s*/);
    artist = parts[0].trim();
    title = cleanTitle(parts.slice(1).join(' - '), artist);
  } else {
    title = cleanTitle(rawTitle, rawArtist);
  }
  if (featArtist && !artist.toLowerCase().includes(featArtist.toLowerCase())) {
    artist = artist ? `${artist}, ${featArtist}` : featArtist;
  }
  const streamSearchTitle = featArtist ? `${title} feat. ${featArtist}` : title;

  const key = [title, artist, album, duration ? Math.round(duration) : ''].join('|').toLowerCase();
  const result = await artworkCache.resolve(`art:v2:${key}`, async () => {
    const target = { title, artist, album: album || null, durationSec: duration || null };
    const isYtStill = (u) => /(?:^|\/\/)(?:i\d*\.)?ytimg\.com\//i.test(u || '');
    const isCompAlbum = (alb) =>
      !!alb &&
      /\b(?:best\s+of|greatest\s+hits|essentials|anthology|top\s+hits|super\s*hits|evergreen|golden\s+hits|non[\s-]*stop|jukebox|collection)\b/i.test(
        alb
      );
    const upscaleYt = (u) =>
      u && /googleusercontent\.com|ggpht\.com/i.test(u) ? `${u.split(/[=?]/)[0]}=w1200-h1200-l90-rj` : u;

    // Race all 3 studio artwork providers in parallel and verify with match.js scoring
    const itunesTask = (async () => {
      try {
        const itunesQuery = [title, artist || album].filter(Boolean).join(' ');
        const token = await withTimeout(appleCatalogToken().catch(() => null), 1200, null);
        if (token) {
          const ampUrl = `https://amp-api.music.apple.com/v1/catalog/us/search?term=${encodeURIComponent(itunesQuery)}&types=songs&limit=10`;
          const ampBody = await withTimeout(appleCatalogGet(ampUrl, token), 1800, null);
          const songs = ampBody?.results?.songs?.data || [];
          if (songs.length) {
            const candidates = songs
              .filter((s) => s?.attributes?.artwork?.url)
              .map((s) => {
                const a = s.attributes;
                const artUrl = a.artwork.url.replace('{w}', '1200').replace('{h}', '1200').replace('{f}', 'jpg');
                return toMatchCandidate({
                  title: a.name || '',
                  artists: [a.artistName || ''],
                  album: a.albumName || '',
                  duration: a.durationInMillis ? a.durationInMillis / 1000 : 0,
                  thumb: artUrl,
                });
              })
              .filter(Boolean);
            return rankRecordings(candidates, target)
              .filter((b) => scoreRecording(b, target) >= 45)
              .map((b) => ({ source: 'Apple', thumb: b.thumb, album: b.album || null, isComp: isCompAlbum(b.album) }));
          }
        }
        const res = await withTimeout(
          fetch(`https://itunes.apple.com/search?term=${encodeURIComponent(itunesQuery)}&entity=song&limit=10`),
          1800,
          null
        );
        if (!res?.ok) return [];
        const data = await res.json().catch(() => null);
        const candidates = (data?.results || [])
          .filter((r) => r?.artworkUrl100)
          .map((r) =>
            toMatchCandidate({
              title: r.trackName || '',
              artists: [r.artistName || ''],
              album: r.collectionName || '',
              duration: r.trackTimeMillis ? r.trackTimeMillis / 1000 : 0,
              thumb: r.artworkUrl100.replace('100x100bb', '1200x1200bb'),
            })
          )
          .filter(Boolean);
        return rankRecordings(candidates, target)
          .filter((b) => scoreRecording(b, target) >= 45)
          .map((b) => ({ source: 'Apple', thumb: b.thumb, album: b.album || null, isComp: isCompAlbum(b.album) }));
      } catch {}
      return [];
    })();

    const ytTask = (async () => {
      try {
        const yHits = await withTimeout(yt.searchSongs(`${title} ${artist}`.trim(), 6), 1800, []);
        const studioHits = yHits
          .filter((t) => !t.isUpload && t.thumb && !isYtStill(t.thumb))
          .map(toMatchCandidate)
          .filter(Boolean);
        return rankRecordings(studioHits, target)
          .filter((b) => scoreRecording(b, target) >= 45)
          .map((b) => ({ source: 'YouTube', thumb: upscaleYt(b.thumb), album: b.album || null, isComp: isCompAlbum(b.album) }));
      } catch {}
      return [];
    })();

    const saavnTask = (async () => {
      try {
        const match = await withTimeout(
          saavn.findSaavnMatch(title, artist, { album, duration }),
          1800,
          null
        );
        if (match?.thumb) {
          return [{ source: 'JioSaavn', thumb: match.thumb, album: match.album || null, isComp: isCompAlbum(match.album) }];
        }
      } catch {}
      return [];
    })();

    const [itunesList, ytList, saavnList] = await Promise.all([itunesTask, ytTask, saavnTask]);
    const all = [...ytList, ...itunesList, ...saavnList];
    const nonComp = all.filter((c) => !c.isComp);
    const pool = nonComp.length ? nonComp : all;
    const deduped = [];
    const seen = new Set();
    for (const item of pool) {
      if (!item.thumb || seen.has(item.thumb)) continue;
      seen.add(item.thumb);
      deduped.push({ source: item.source, thumb: item.thumb, album: item.album });
    }
    const primary =
      deduped.find((c) => c.source === 'YouTube') ||
      deduped.find((c) => c.source === 'Apple') ||
      deduped[0] ||
      null;
    return { thumb: primary?.thumb || null, candidates: deduped };
  });
  c.header('Cache-Control', 'public, max-age=604800, stale-while-revalidate=2592000');
  return c.json(result || { thumb: null, candidates: [] });
});

/**
 * Apple's own artist banner: the hero photograph, the title logo typeset
 * over it, and the looping motion clip. Progressive enhancement — the
 * YouTube header stays underneath when Apple has nothing for the artist.
 */
app.get('/api/apple-artist', async (c) => {
  const name = String(c.req.query('name') || '').trim();
  if (!name) return c.json({ error: 'name required' }, 400);
  const empty = { hero: null, logo: null, motion: null, wideMotion: null, preview: null, widePreview: null };
  try {
    // Apple is progressive artwork. Keep the YouTube banner responsive while
    // its uncached page lookup continues and fills the server cache.
    const art = await withTimeout(artistArt(name), 4_500, undefined);
    if (art === undefined) return c.json({ ...empty, transient: true });
    return c.json(art || empty);
  } catch (err) {
    console.warn('[apple] artist artwork request failed:', err?.message || err);
    // Don't turn an optional Apple enhancement into a failing artist page.
    return c.json({ ...empty, transient: true });
  }
});

/** Extra HD pictures of an artist, for the slideshow when Apple has no clip. */
app.get('/api/artist-images', async (c) => {
  const name = String(c.req.query('name') || '').trim();
  if (!name) return c.json({ error: 'name required' }, 400);
  const images = await withTimeout(artistImages(name), 5_000, []);
  return c.json({ images: images || [] });
});

/** Apple album motion for the full-screen player; falls back to 30s Apple MV preview when no motion art exists. */
app.get('/api/apple-motion', async (c) => {
  let title = String(c.req.query('title') || '').trim();
  let artist = String(c.req.query('artist') || '').trim();
  const artistsParam = String(c.req.query('artists') || '').trim();
  const channel = String(c.req.query('channel') || '').trim();
  const album = String(c.req.query('album') || '').trim();
  if (!artist && channel) artist = channel.replace(/\s*[-–|]\s*(?:topic|vevo)\s*$/i, '').trim();
  if (!artist && title.includes(' - ')) {
    const parts = title.split(/\s*[-–—]\s*/);
    artist = parts[0].trim();
    title = parts.slice(1).join(' - ').trim();
  }
  if (!title) return c.json({ error: 'title required' }, 400);
  const artistList = artistsParam
    ? artistsParam.split('|').map((s) => s.trim()).filter(Boolean)
    : artist
      ? [artist]
      : [];
  const [art, mvs] = await Promise.all([
    withTimeout(trackMotionArt({ title, artist, album }).catch(() => null), 4500, null),
    withTimeout(trackMusicVideos({ title, artists: artistList, album, channel }).catch(() => []), 4500, []),
  ]);
  const mvList = Array.isArray(mvs) ? mvs : [];
  const primaryMv = mvList[0] || null;
  if (art?.url) {
    return c.json({ ...art, mv: primaryMv, mvs: mvList });
  }
  return c.json({
    url: null,
    aspect: primaryMv ? 1 : null,
    mv: primaryMv,
    mvs: mvList,
  });
});



/** Song identity: canonical metadata + ISRC (iTunes × Deezer × lrc.red). */
app.get('/api/identify', async (c) => {
  const title = String(c.req.query('title') || '').trim();
  if (!title) return c.json({ error: 'title required' }, 400);
  const expParam = c.req.query('explicit');
  const isExplicit = expParam === '1' || expParam === 'true' ? true : expParam === '0' || expParam === 'false' ? false : null;
  const out = await identify({
    title,
    artist: String(c.req.query('artist') || '').trim(),
    album: String(c.req.query('album') || '').trim() || undefined,
    duration: parseFloat(c.req.query('duration') || '0') > 0 ? parseFloat(c.req.query('duration') || '0') : undefined,
    isExplicit,
  });
  return c.json(out || { isrc: null, canonical: null, confidence: 0, sources: [] });
});

/* ---------------- lyrics (mounted in Phase 2) ---------------- */

try {
  const { registerLyricsRoutes } = await import('./lyrics/index.js');
  registerLyricsRoutes(app);
  console.log('[api] lyrics engine mounted');
} catch (err) {
  console.warn('[api] lyrics engine not available yet:', err.message);
}

/* ---------------- static frontend + SPA fallback ---------------- */

// An unknown API path is a 404 in JSON, never the HTML shell.
app.all('/api/*', (c) => c.json({ error: 'not_found' }, 404));

const DIST = path.join(__dirname, '..', 'dist');
if (!fs.existsSync(path.join(DIST, 'index.html'))) {
  console.error('\n  [!] No frontend build found. Run:  bun run build\n');
}

const { serveStatic, spaFallback } = await import('./static.js');
app.use('*', serveStatic(DIST));
app.get('*', spaFallback(DIST));

/* ---------------- warm start ---------------- */

const DATA_DIR = path.join(__dirname, '..', 'data');
const lyricCaches = (await import('./lyrics/index.js')).lyricsPersist();
// Not awaited: the site starts answering first; warm caches fill in behind it.
const warm = persistCaches(path.join(DATA_DIR, 'cache'), {
  ...lyricCaches,
  genre: genreCache.cache,
  genrePl: genrePlCache.cache,
  playlist: playlistCache.cache,
  charts: chartsCache.cache,
  home: homeCache.cache,
  artist: artistCache.cache,
  album: albumCache.cache,
  track: trackCache.cache,
});
warm.catch(() => {});

/* ---------------- boot ---------------- */

export { app };

// Deliberately no `export default { port, fetch }`: Bun auto-serves that, and
// the explicit Bun.serve below would then fail to bind the same port.

if (typeof Bun !== 'undefined') {
  const server = Bun.serve({
    port: PORT,
    fetch: app.fetch,
    // Keep-alive a little longer than the default: the browser reuses
    // connections for the asset and API calls that follow a navigation.
    idleTimeout: 60,
    development: false,
  });
  console.log(`\n  VYUNE ▶ http://localhost:${server.port}  (Bun + Hono, Solid build)\n`);
} else {
  // Node fallback, for a machine without Bun. Same Hono app, same routes.
  const { createServer } = await import('node:http');
  const { Readable } = await import('node:stream');
  createServer(async (req, res) => {
    const origin = `http://${req.headers.host || 'localhost'}`;
    const url = new URL(req.url || '/', origin);
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) {
      if (Array.isArray(v)) v.forEach((x) => headers.append(k, x));
      else if (v != null) headers.set(k, String(v));
    }
    const hasBody = req.method !== 'GET' && req.method !== 'HEAD';
    const body = hasBody ? await new Response(Readable.toWeb(req)).arrayBuffer() : undefined;
    const response = await app.fetch(new Request(url, { method: req.method, headers, body, duplex: 'half' }), {});
    res.writeHead(response.status, Object.fromEntries(response.headers));
    if (response.body) {
      for await (const chunk of response.body) res.write(chunk);
    }
    res.end();
  }).listen(PORT, () => {
    console.log(`\n  VYUNE ▶ http://localhost:${PORT}  (Node + Hono, Solid build)\n`);
  });
}

// Pre-warm the InnerTube session & visitorData so first search and first stream are instant.
yt.getYT().then(() => {
  console.log('[yt] session ready');
  yt.getVisitorData().catch(() => {});
  globalTopTracks(20).catch(() => {});
}).catch((e) => console.error('[yt] init failed:', e.message));
// Pre-warm Apple's catalog token too. It is the slow half of the artist
// banner lookup, and the token is good for months — fetching it now means
// the first artist page gets its banner immediately instead of waiting.
warmAppleCatalog().catch(() => {});

// Warm the pages everyone opens first immediately upon boot so the first visitor
// receives an instantaneous (<5ms) response from in-memory cache without waiting.
(async () => {
  try {
    await warmAppleCatalog().catch(() => {});
    const homeData = await homeCache.resolve('home:v4', buildHome);
    const topPlaylists = (homeData?.curated?.rows || [])
      .flatMap((r) => r.items || [])
      .slice(0, 32);
    for (const item of topPlaylists) {
      if (item?.id) {
        playlistCache.warm(`pl1:${item.id}`, () => yt.getPlaylist(item.id, { pages: 0 }));
      }
    }
  } catch {}

  for (const route of ['/api/charts', '/api/genres']) {
    try {
      await app.fetch(new Request(`http://localhost${route}`));
    } catch {}
  }
})().catch(() => {});

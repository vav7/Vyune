/* search.js — the Search tab's engine: direct YouTube Music InnerTube search,
 * continuation, suggestions and typeahead.
 *
 * Exact JS port of vyune-—-feel-every-frequency/server/search.ts:
 *   • Calls music.youtube.com/youtubei/v1 directly with client WEB_REMIX.
 *   • Keeps YouTube Music's own order (no multi-API mixing, no re-ranking).
 *   • Uses anonymous requests for live typeahead so results match YTMusic cleanly.
 *   • Pages with the response's own continuation token.
 *   • Preserves distinct videoIds (e.g. "O Meri Jaan" Life in a Metro vs Tum Mile).
 */

import { createHash } from 'node:crypto';
import { collectRenderers, kindForBrowseId, parseDuration, pickThumb } from './yt.js';
import { safeFetch, UA } from './cache.js';

export const SEARCH_FILTERS = {
  all: null,
  songs: 'EgWKAQIIAWoKEAkQChAFEAMQBA==',
  videos: 'EgWKAQIQAWoKEAkQChAFEAMQBA==',
  albums: 'EgWKAQIYAWoKEAkQChAFEAMQBA==',
  artists: 'EgWKAQIgAWoKEAkQChAFEAMQBA==',
  playlists: 'EgWKAQIoAWoKEAkQChAFEAMQBA==',
};

export const normalizeFilter = (value) => {
  const key = String(value || 'all').toLowerCase();
  return Object.hasOwn(SEARCH_FILTERS, key) ? key : 'all';
};

/* ------------------------------------------------------------------ */
/* Small readers over the raw renderer JSON                            */
/* ------------------------------------------------------------------ */

const runsText = (node) =>
  node?.runs ? node.runs.map((run) => run.text || '').join('') : node?.simpleText || '';

const DURATION = /^\d{1,2}(?::\d{2}){1,2}$/;
const VIDEO_WORD = /\bvideos?\b/i;
const TYPE_WORDS = new Set(['song', 'video', 'episode', 'single', 'album', 'ep', 'playlist', 'artist', 'podcast', 'profile']);

export function isNotArtist(part) {
  if (!part || typeof part !== 'string') return true;
  const s = part.trim();
  if (!s) return true;
  if (TYPE_WORDS.has(s.toLowerCase())) return true;
  if (/\b\d{1,2}(?::\d{2}){1,2}\b/.test(s)) return true;
  if (/\b(?:plays?|views?|listeners?|subscribers?|streams?|monthly|audience|crore|cr|lakh)\b/i.test(s)) return true;
  if (/^[\d.,\s]+[kmb]?$/i.test(s)) return true;
  if (/^(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\s+\d{1,2},?\s*\d{4}$/i.test(s)) return true;
  if (/^\d{4}$/.test(s)) return true;
  if (/^[•·|,&/–—\s\-:]+$/.test(s)) return true;
  return false;
}

function splitArtists(raw = '') {
  return String(raw || '')
    .split(/\s*(?:,|&|\b(?:feat|ft|featuring|with)\.?)\s*/i)
    .map((s) => s.trim())
    .filter(Boolean);
}

const pageTypeOf = (endpoint) =>
  String(
    endpoint?.browseEndpointContextSupportedConfigs?.browseEndpointContextMusicConfig?.pageType || '',
  ).toUpperCase();

/** BitChord's explicit video-type check; returns null when InnerTube omits it. */
function watchVideoFlag(videoType) {
  if (videoType === 'MUSIC_VIDEO_TYPE_OMV' || videoType === 'MUSIC_VIDEO_TYPE_UGC') return true;
  if (videoType === 'MUSIC_VIDEO_TYPE_ATV') return false;
  return null;
}

/** A catalogue song's art is square; a music-video upload's is widescreen. */
function isNotSquare(thumbs) {
  const best = [...(thumbs || [])].sort((a, b) => (b.width || 0) - (a.width || 0))[0];
  if (!best?.width || !best?.height) return false;
  const ratio = best.width / best.height;
  return ratio < 0.85 || ratio > 1.15;
}

function pickOriginalThumb(thumbs) {
  const best = [...(thumbs || [])].sort((a, b) => (b.width || 0) - (a.width || 0))[0];
  return best?.url || pickThumb(thumbs);
}

function hasExplicitBadge(renderer) {
  const badges = [...(renderer?.badges || []), ...(renderer?.subtitleBadges || [])];
  return badges.some(
    (badge) => badge?.musicInlineBadgeRenderer?.icon?.iconType === 'MUSIC_EXPLICIT_BADGE',
  );
}

function splitBylineSegments(runs = []) {
  const segments = [[]];
  for (const run of runs) {
    const text = typeof run?.text === 'string' ? run.text : '';
    if (!text.includes('•')) {
      segments[segments.length - 1].push(run);
      continue;
    }
    const pieces = text.split('•');
    pieces.forEach((piece, index) => {
      if (index > 0) segments.push([]);
      if (piece) segments[segments.length - 1].push({ ...run, text: piece });
    });
  }
  return segments;
}

/** The artists and album a run list links out to, keeping unlinked co-artists in the artist segment. */
function creditsOf(runs = []) {
  const artists = [];
  const artistIds = [];
  let album = null;
  let albumId = null;

  const isArtistRun = (run) => {
    const endpoint = run?.navigationEndpoint?.browseEndpoint;
    const id = endpoint?.browseId;
    const text = String(run?.text || '').trim();
    if (!id || !text) return false;
    const type = pageTypeOf(endpoint);
    return (type.includes('ARTIST') || (!type && id.startsWith('UC'))) && !isNotArtist(text);
  };

  const isAlbumRun = (run) => {
    const endpoint = run?.navigationEndpoint?.browseEndpoint;
    const id = endpoint?.browseId;
    if (!id || !run?.text) return false;
    const type = pageTypeOf(endpoint);
    return type.includes('ALBUM') || id.startsWith('MPRE') || id.startsWith('FEmusic_library_album');
  };

  for (const segment of splitBylineSegments(runs)) {
    const hasLinkedArtist = segment.some(isArtistRun);
    for (const run of segment) {
      const endpoint = run?.navigationEndpoint?.browseEndpoint;
      const id = endpoint?.browseId;
      const rawText = String(run?.text || '');
      const text = rawText.trim();
      if (!text) continue;
      if (id && isAlbumRun(run)) {
        if (!albumId) {
          album = text;
          albumId = id;
        }
        continue;
      }
      if (id && isArtistRun(run)) {
        artists.push(text);
        artistIds.push(id);
        continue;
      }
      if (hasLinkedArtist && !id) {
        for (const part of splitArtists(rawText)) {
          if (isNotArtist(part)) continue;
          artists.push(part);
          artistIds.push(null);
        }
      }
    }
  }
  return { artists, artistIds, album, albumId };
}

function splitByline(runs = []) {
  const text = runs.map((run) => run.text || '').join('');
  const parts = text
    .split(/\s*•\s*/)
    .map((part) => part.trim())
    .filter(Boolean);
  const rowType = parts.map((part) => part.toLowerCase()).find((part) => TYPE_WORDS.has(part)) || null;
  const plainArtist = parts.find((part) => !isNotArtist(part)) || null;
  const duration = [...parts].reverse().find((part) => DURATION.test(part)) || null;
  return { parts, rowType, plainArtist, duration };
}

function watchVideoTypeOf(renderer) {
  const own =
    renderer?.overlay?.musicItemThumbnailOverlayRenderer?.content?.musicPlayButtonRenderer
      ?.playNavigationEndpoint?.watchEndpoint?.watchEndpointMusicSupportedConfigs
      ?.watchEndpointMusicConfig?.musicVideoType ||
    renderer?.navigationEndpoint?.watchEndpoint?.watchEndpointMusicSupportedConfigs
      ?.watchEndpointMusicConfig?.musicVideoType ||
    renderer?.onTap?.watchEndpoint?.watchEndpointMusicSupportedConfigs
      ?.watchEndpointMusicConfig?.musicVideoType ||
    renderer?.onTap?.watchEndpoint?.musicVideoType ||
    renderer?.musicVideoType ||
    null;
  if (typeof own === 'string' && own) return own;
  const nested = collectRenderers(renderer, 'musicVideoType')[0];
  return typeof nested === 'string' && nested ? nested : null;
}

function trackFrom({ id, title, byline, thumbs, fixedDuration = null, explicit, fallback = null, videoType = null }) {
  const { rowType, plainArtist, duration } = splitByline(byline);
  if (rowType === 'episode' || rowType === 'podcast') return null;
  const linked = creditsOf(byline);
  const fb = fallback || { artistId: '', artistName: '' };
  const validLinkedArtists = linked.artists.filter((a) => !isNotArtist(a));
  const validFbArtist = fb.artistName && !isNotArtist(fb.artistName) ? fb.artistName : null;
  const validPlainArtist = plainArtist && !isNotArtist(plainArtist) ? plainArtist : null;

  const artists = validLinkedArtists.length
    ? validLinkedArtists
    : validFbArtist
      ? [validFbArtist]
      : validPlainArtist
        ? [validPlainArtist]
        : [];
  const artistIds = validLinkedArtists.length
    ? linked.artistIds
    : validFbArtist && fb.artistId
      ? [fb.artistId]
      : [];
  const video = watchVideoFlag(videoType) ?? (rowType === 'video' || isNotSquare(thumbs));
  const musicVideoType = typeof videoType === 'string' && videoType ? videoType : null;
  return {
    id,
    source: 'yt',
    title,
    artists,
    artistIds,
    album: linked.album,
    albumId: linked.albumId,
    duration: parseDuration(duration || fixedDuration || ''),
    thumb: video ? pickOriginalThumb(thumbs) : pickThumb(thumbs),
    explicit: !!explicit,
    channel: video && validPlainArtist ? validPlainArtist : null,
    musicVideoType,
    isUpload: video,
    isVideo: video,
    mvVideoId: musicVideoType === 'MUSIC_VIDEO_TYPE_OMV' ? id : null,
  };
}

function parseTrackRow(renderer, fallback = null) {
  const id =
    renderer?.playlistItemData?.videoId ||
    renderer?.overlay?.musicItemThumbnailOverlayRenderer?.content?.musicPlayButtonRenderer
      ?.playNavigationEndpoint?.watchEndpoint?.videoId;
  if (!id) return null;
  const columns = renderer.flexColumns || [];
  const title = runsText(columns[0]?.musicResponsiveListItemFlexColumnRenderer?.text).trim();
  if (!title) return null;
  const byline = columns
    .slice(1)
    .flatMap((c, i) => {
      const runs = c?.musicResponsiveListItemFlexColumnRenderer?.text?.runs || [];
      return i > 0 ? [{ text: ' • ' }, ...runs] : runs;
    });
  const fixedDuration = (renderer.fixedColumns || [])
    .map((column) => runsText(column?.musicResponsiveListItemFixedColumnRenderer?.text).trim())
    .find((text) => DURATION.test(text));
  return trackFrom({
    id,
    title,
    byline,
    videoType: watchVideoTypeOf(renderer),
    thumbs: renderer.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails,
    fixedDuration: fixedDuration || null,
    explicit: hasExplicitBadge(renderer),
    fallback,
  });
}

function browseKind(pageType, id) {
  if (pageType.includes('ALBUM')) return 'album';
  if (pageType.includes('ARTIST')) return 'artist';
  if (pageType.includes('PLAYLIST')) return 'playlist';
  const inferred = kindForBrowseId(id);
  return inferred === 'album' || inferred === 'artist' || inferred === 'playlist' ? inferred : null;
}

function parseBrowseRow(renderer) {
  const endpoint = renderer?.navigationEndpoint?.browseEndpoint;
  const id = endpoint?.browseId;
  if (!id) return null;
  const pageType = pageTypeOf(endpoint);
  if (pageType.includes('NON_MUSIC_AUDIO_TRACK') || pageType.includes('PODCAST')) return null;
  const columns = renderer.flexColumns || [];
  const title = runsText(columns[0]?.musicResponsiveListItemFlexColumnRenderer?.text).trim();
  if (!title) return null;
  const subtitle = runsText(columns[1]?.musicResponsiveListItemFlexColumnRenderer?.text).trim();
  // "Daily Top Music Videos" style playlists open onto nothing playable; albums named "Video Games" are real releases.
  if (pageType.includes('PLAYLIST') && (VIDEO_WORD.test(title) || VIDEO_WORD.test(subtitle))) return null;
  const kind = browseKind(pageType, id);
  if (!kind) return null;
  return {
    id,
    kind,
    title,
    subtitle: subtitle || null,
    thumb: pickThumb(renderer.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails),
  };
}

function parseCardSong(card) {
  const id = card?.onTap?.watchEndpoint?.videoId;
  if (!id) return null;
  const title = runsText(card.title).trim();
  if (!title) return null;
  return trackFrom({
    id,
    title,
    videoType: watchVideoTypeOf(card),
    byline: card.subtitle?.runs || [],
    thumbs: card.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails,
    explicit: hasExplicitBadge({ subtitleBadges: card.subtitleBadges }),
  });
}

function parseCardBrowse(card) {
  const endpoint = card?.onTap?.browseEndpoint;
  const id = endpoint?.browseId;
  if (!id) return null;
  const pageType = pageTypeOf(endpoint);
  if (pageType.includes('NON_MUSIC_AUDIO_TRACK')) return null;
  const title = runsText(card.title).trim();
  if (!title) return null;
  const subtitle = runsText(card.subtitle).trim();
  if (pageType.includes('PLAYLIST') && (VIDEO_WORD.test(title) || VIDEO_WORD.test(subtitle))) return null;
  const kind = browseKind(pageType, id);
  if (!kind) return null;
  return {
    id,
    kind,
    title,
    subtitle: subtitle || null,
    thumb: pickThumb(card.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails),
  };
}

function cardCredit(card) {
  const endpoint = card?.onTap?.browseEndpoint;
  if (!endpoint || !pageTypeOf(endpoint).includes('ARTIST')) return null;
  const name = runsText(card.title).trim();
  if (!name) return null;
  return { artistId: endpoint.browseId, artistName: name };
}

export function continuationToken(root) {
  const endpoint = collectRenderers(root, 'continuationItemRenderer')[0]?.continuationEndpoint;
  const direct = endpoint?.continuationCommand?.token;
  if (direct) return direct;
  for (const command of endpoint?.commandExecutorCommand?.commands || []) {
    if (command?.continuationCommand?.token) return command.continuationCommand.token;
  }
  return collectRenderers(root, 'nextContinuationData')[0]?.continuation || null;
}

export function parseSearchPage(data, { includeVideos = false } = {}) {
  const rows = [];
  const seen = new Set();

  const push = (row, key) => {
    if (!key || seen.has(key)) return;
    seen.add(key);
    rows.push(row);
  };

  const cards = includeVideos ? [] : collectRenderers(data, 'musicCardShelfRenderer');
  for (const card of cards) {
    const song = parseCardSong(card);
    if (song) {
      if (!song.isVideo) push({ kind: 'top', track: song }, `v:${song.id}`);
      continue;
    }
    const item = parseCardBrowse(card);
    if (item) push({ kind: 'browse', item, top: true }, `b:${item.id}`);
  }

  const borrowed = new Map();
  for (const card of cards) {
    const credit = cardCredit(card);
    if (!credit) continue;
    for (const row of collectRenderers(card, 'musicResponsiveListItemRenderer')) borrowed.set(row, credit);
  }

  for (const renderer of collectRenderers(data, 'musicResponsiveListItemRenderer')) {
    const item = parseBrowseRow(renderer);
    if (item) {
      push({ kind: 'browse', item }, `b:${item.id}`);
      continue;
    }
    const track = parseTrackRow(renderer, borrowed.get(renderer) || null);
    if (track && track.isVideo === includeVideos) push({ kind: 'track', track }, `v:${track.id}`);
  }
  return { rows, continuation: continuationToken(data) };
}

export function parseSearchSuggestions(data) {
  const out = [];
  for (const renderer of collectRenderers(data, 'searchSuggestionRenderer')) {
    const query =
      renderer?.navigationEndpoint?.searchEndpoint?.query || runsText(renderer?.suggestion);
    if (query && query.trim() && !out.includes(query.trim())) out.push(query.trim());
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Network — direct music.youtube.com/youtubei/v1 (WEB_REMIX parity)   */
/* ------------------------------------------------------------------ */

const MUSIC_ORIGIN = 'https://music.youtube.com';
const MUSIC_BASE = `${MUSIC_ORIGIN}/youtubei/v1`;
const FALLBACK_CLIENT_VERSION = '1.20250101.01.00';
const CLIENT_VERSION_TTL_MS = 6 * 60 * 60_000;
const FALLBACK_VERSION_TTL_MS = 5 * 60_000;
const SAPISID_NAMES = ['SAPISID', '__Secure-3PAPISID', '__Secure-1PAPISID'];

let cachedClientVersion = null;
let clientVersionInflight = null;

async function getClientVersion() {
  if (cachedClientVersion && cachedClientVersion.expiresAt > Date.now()) {
    return cachedClientVersion.value;
  }
  if (clientVersionInflight) return clientVersionInflight;
  clientVersionInflight = (async () => {
    try {
      const response = await safeFetch(MUSIC_ORIGIN, {
        timeout: 4000,
        headers: {
          'User-Agent': UA,
          'Accept-Language': 'en-US,en;q=0.9',
        },
      });
      if (response?.ok) {
        const html = await response.text();
        const match = html.match(/"INNERTUBE_CLIENT_VERSION":"([^"]+)"/);
        if (match?.[1]) {
          cachedClientVersion = { value: match[1], expiresAt: Date.now() + CLIENT_VERSION_TTL_MS };
          return match[1];
        }
      }
    } catch {
      /* fall back */
    } finally {
      clientVersionInflight = null;
    }
    if (cachedClientVersion) return cachedClientVersion.value;
    cachedClientVersion = { value: FALLBACK_CLIENT_VERSION, expiresAt: Date.now() + FALLBACK_VERSION_TTL_MS };
    return FALLBACK_CLIENT_VERSION;
  })();
  return clientVersionInflight;
}

function sapisidFrom(cookieHeader) {
  const jar = new Map();
  for (const entry of cookieHeader.split(';')) {
    const idx = entry.indexOf('=');
    if (idx <= 0) continue;
    const name = entry.slice(0, idx).trim();
    const value = entry.slice(idx + 1).trim();
    if (name && value) jar.set(name, value);
  }
  for (const name of SAPISID_NAMES) {
    const value = jar.get(name);
    if (value) return value;
  }
  return null;
}

function sapisidHash(sapisid, origin = MUSIC_ORIGIN) {
  const timestamp = Math.floor(Date.now() / 1000);
  const digest = createHash('sha1').update(`${timestamp} ${sapisid} ${origin}`).digest('hex');
  return `SAPISIDHASH ${timestamp}_${digest}`;
}

async function postMusic(endpoint, bodyExtras, { query, timeoutMs = 6000, anonymous = false } = {}) {
  const clientVersion = await getClientVersion();
  const url = new URL(`${MUSIC_BASE}/${endpoint}`);
  url.searchParams.set('prettyPrint', 'false');
  url.searchParams.set('hl', 'en');
  if (query) {
    for (const [key, value] of Object.entries(query)) {
      url.searchParams.set(key, value);
    }
  }
  const headers = {
    'Content-Type': 'application/json',
    Origin: MUSIC_ORIGIN,
    'X-Origin': MUSIC_ORIGIN,
    Referer: `${MUSIC_ORIGIN}/`,
    'X-YouTube-Client-Name': '67',
    'X-YouTube-Client-Version': clientVersion,
    'Accept-Language': 'en-US,en;q=0.9',
    'User-Agent': UA,
  };
  const cookie = !anonymous ? process.env.YT_COOKIE?.trim() : '';
  if (cookie) {
    headers.Cookie = cookie;
    const sapisid = sapisidFrom(cookie);
    if (sapisid) headers.Authorization = sapisidHash(sapisid);
  }
  try {
    const response = await fetch(url.toString(), {
      method: 'POST',
      headers,
      body: JSON.stringify({
        context: {
          client: {
            clientName: 'WEB_REMIX',
            clientVersion,
            hl: 'en',
            gl: 'US',
          },
          user: { lockedSafetyMode: false },
          request: { useSsl: true },
        },
        ...bodyExtras,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return null;
    return await response.json();
  } catch {
    return null;
  }
}

async function rawSearch(query, params, ms = 6000, anonymous = false) {
  return postMusic(
    'search',
    { query, ...(params ? { params } : {}) },
    { timeoutMs: ms, anonymous },
  );
}

export async function searchPage(query, filter = 'all') {
  const name = normalizeFilter(filter);
  const data = await rawSearch(query, SEARCH_FILTERS[name]);
  if (!data) return null;
  return parseSearchPage(data, { includeVideos: name === 'videos' });
}

export async function searchContinuation(token, filter = 'all') {
  const data = await postMusic(
    'search',
    { continuation: token },
    {
      query: { ctoken: token, continuation: token, type: 'next' },
      timeoutMs: 6000,
    },
  );
  if (!data) return null;
  const name = normalizeFilter(filter);
  return parseSearchPage(data, { includeVideos: name === 'videos' });
}

export async function searchSuggestions(input) {
  const data = await postMusic(
    'music/get_search_suggestions',
    { input },
    { timeoutMs: 3500, anonymous: true },
  );
  return data ? parseSearchSuggestions(data) : [];
}

/** Live media rows for the typeahead: anonymous mixed search in YTMusic's exact order. */
export async function searchTypeahead(input) {
  const data = await rawSearch(input, null, 6000, true);
  if (!data) return null;
  return parseSearchPage(data, { includeVideos: false }).rows;
}

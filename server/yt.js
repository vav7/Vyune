/**
 * yt.js — YouTube.js (InnerTube) wrapper.
 *
 * Single shared Innertube session, normalized Track DTOs, and helpers for:
 *  - music search (song-filtered → flat, popularity-ordered results)
 *  - search suggestions (autocomplete)
 *  - official Moods & Genres categories + their curated playlists
 *  - charts, playlists, up-next radio
 *  - stream URL resolution through YouTube.js, VISIONOS/IOS, and Piped/Invidious.
 *
 * Everything upstream can fail; nothing here throws — callers get null/[].
 */

import { isBlacklisted, searchableTitle } from './match.js';
import { Innertube, Platform, UniversalCache } from 'youtubei.js';
import { safeFetch, withTimeout } from './cache.js';
import { extractSocialMap, wikiSocial } from './social.js';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

/**
 * The search filter that asks YouTube Music for one kind of result.
 *
 * This is the whole trick to "the label's own recording, not somebody's
 * upload". With `musicSearchType.song` set, the answer is YouTube Music's
 * "Songs" shelf: the catalogue's own audio, filed under its title, its
 * credited artists and its album. Without it, the same query also answers
 * with the "Videos" shelf — which is nothing but other people's uploads:
 * lyric videos, slowed-and-reverbmed copies, hour-long loops, and tracks a
 * generator wrote from the song's name.
 *
 * Those were being harvested into the song results, and one of them was
 * what played.
 *
 * The filter is YouTube's own protobuf, base64'd into the `params`
 * argument — the same encoding YouTube.js and ytmusicapi send.
 */
const MUSIC_SEARCH_TYPES = new Set(['song', 'video', 'album', 'artist', 'playlist']);
let searchFilterProto = null;

async function searchParams(kind) {
  if (!MUSIC_SEARCH_TYPES.has(kind)) return undefined;
  try {
    if (!searchFilterProto) {
      // The protobuf lives inside the package but is not in its exports map,
      // so it is resolved by path rather than by name.
      const require = createRequire(import.meta.url);
      const pkg = require.resolve('youtubei.js/package.json');
      const file = path.join(path.dirname(pkg), 'dist/protos/generated/misc/params.js');
      searchFilterProto = await import(pathToFileURL(file).href);
    }
    const writer = searchFilterProto.SearchFilter.encode({
      filters: { musicSearchType: { [kind]: true } },
    });
    return encodeURIComponent(Buffer.from(writer.finish()).toString('base64'));
  } catch (err) {
    console.warn('[yt] search filter unavailable:', err.message);
    return undefined;
  }
}

let ytPromise = null;

export function getYT() {
  if (!ytPromise) {
    // youtubei.js needs the page's signature/n-parameter functions evaluated
    // before deciphered audio URLs are playable. Without this evaluator
    // this cascade finds formats but
    // silently discards every encrypted URL.
    Platform.shim.eval = async (data, env) => {
      const properties = [];
      if (env.n) properties.push(`n: exportedVars.nFunction(${JSON.stringify(env.n)})`);
      if (env.sig) properties.push(`sig: exportedVars.sigFunction(${JSON.stringify(env.sig)})`);
      return new Function(`${data.output}\nreturn { ${properties.join(', ')} }`)();
    };
    ytPromise = Innertube.create({
      cache: new UniversalCache(false),
      generate_session_locally: true,
      retrieve_player: true,
      location: process.env.YT_LOCATION || 'US',
      ...(process.env.YT_COOKIE ? { cookie: process.env.YT_COOKIE } : {}),
    }).catch(async (err) => {
      console.warn('[yt] Innertube create with player failed, falling back to basic session:', err?.message || err);
      return Innertube.create({
        cache: new UniversalCache(false),
        generate_session_locally: true,
        retrieve_player: false,
        location: process.env.YT_LOCATION || 'US',
        ...(process.env.YT_COOKIE ? { cookie: process.env.YT_COOKIE } : {}),
      }).catch((innerErr) => {
        ytPromise = null;
        throw innerErr;
      });
    });
  }
  return ytPromise;
}

/* ------------------------------------------------------------------ */
/* Normalized DTOs                                                     */
/* ------------------------------------------------------------------ */

/** Bump googleusercontent/ggpht art URLs to 1080px. They arrive at 60-544px
 *  with a zoo of suffix formats (=s60-c, =w120-h120-l90-rj, ?w=544 …). */
export function hiRes(url, px = 1080) {
  if (!url) return url;
  const u = String(url);
  if (/\.(googleusercontent|ggpht)\.com/.test(u)) {
    const base = u.split(/[=?]/)[0];
    return `${base}=w${px}-h${px}-l90-rj`;
  }
  return u
    .replace(/([?&])w=\d+/, `$1w=${px}`)
    .replace(/=w\d+-h\d+(-[a-z0-9-]+)?$/, `=w${px}-h${px}$1`)
    .replace(/-w\d+-h\d+(-l\d+-r[jw])?$/, `-w${px}-h${px}$1`);
}

export function pickThumb(thumbs, want = 'high') {
  if (!thumbs?.length) return null;
  const byW = [...thumbs].sort((a, b) => (b.width || 0) - (a.width || 0));
  if (want === 'low') return hiRes(byW[byW.length - 1].url, 226);
  // For music releases and tracks, square (1:1) is the official release artwork; prefer it if present
  const squares = byW.filter((t) => t.width && t.height && Math.abs(t.width - t.height) / t.width < 0.15);
  const picked = (squares[0] || byW[0]).url;
  return hiRes(picked, want === 'poster' ? 1080 : 544);
}

/** Exact thumbnail helper for Music Videos / Live Performances (keeps original dimensions and URL intact). */
function pickWideThumb(thumbs, videoId) {
  const list = [...(thumbs || [])].sort((a, b) => (b.width || 0) - (a.width || 0));
  if (list[0]?.url) return list[0].url;
  return videoId ? `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg` : null;
}

/** Artist headers have landscape channel art; never run it through square hiRes(). */
function pickArtistBanner(thumbs) {
  const landscape = (thumbs || [])
    .filter((t) => t?.url && t.width > 0 && t.height > 0 && t.width / t.height >= 1.5)
    .sort((a, b) => (b.width * b.height) - (a.width * a.height));
  const source = landscape[0];
  if (!source) return null;

    // Ask YouTube's image CDN for a crisp 2048px edge JPEG at the source's native ratio.
  if (/\.(?:googleusercontent|ggpht)\.com/i.test(source.url)) {
    const height = Math.round(2048 / (source.width / source.height));
    return `${source.url.split(/[=?]/)[0]}=w2048-h${height}-l90-rj`;
  }
  return source.url;
}

/**
 * Whether a row is the catalogue's own audio ("Song") or somebody's upload
 * ("Video").
 *
 * The distinction decides what may be PLAYED. A catalogue row is the label's
 * own recording, filed under the title, the artists and the album — it is the
 * right recording by construction. An upload is somebody's copy of something:
 * a cover, a live cut, a remix, an hour-long loop, or a track a generator
 * wrote from the song's name. Playing it is how the wrong song gets played,
 * so these are handed to the catalogue matcher instead (see /api/stream).
 */
function rowTypeText(item) {
  const cols = item?.fixed_columns || item?.fixedColumns || [];
  const type = cols[1]?.title?.text || cols[1]?.title?.runs?.map((r) => r.text).join('') || '';
  return String(type).trim().toLowerCase();
}

const ARTIST_TYPE_WORDS = new Set(['song', 'video', 'episode', 'single', 'album', 'ep', 'playlist', 'artist', 'podcast', 'profile']);

export const normKey = (s = '') => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}\p{M}]+/gu, ' ').trim();

export function isNotArtist(part) {
  if (!part || typeof part !== 'string') return true;
  const s = part.trim();
  if (!s) return true;
  if (ARTIST_TYPE_WORDS.has(s.toLowerCase())) return true;
  if (/\b\d{1,2}(?::\d{2}){1,2}\b/.test(s)) return true;
  if (/\b(?:plays?|views?|listeners?|subscribers?|streams?|monthly|audience|crore|cr|lakh)\b/i.test(s)) return true;
  if (/^[\d.,\s]+[kmb]?$/i.test(s)) return true;
  if (/^(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\s+\d{1,2},?\s*\d{4}$/i.test(s)) return true;
  if (/^\d{4}$/.test(s)) return true;
  if (/^[•·|,&/–—\s\-:]+$/.test(s)) return true;
  return false;
}

/**
 * Clean and separate song title and artist.
 * Handles patterns like "Artist - Title", "Artist – Title", "Artist : Title".
 * If title starts with Artist, separates them so title is strictly the song name.
 */
export function parseTitleAndArtist(rawTitle, rawArtists = [], channel = null) {
  let title = String(rawTitle || '').trim();
  let artists = (Array.isArray(rawArtists) ? rawArtists : [])
    .map((a) => (typeof a === 'string' ? a : a?.name || a?.text || ''))
    .filter((a) => a && !isNotArtist(a));

  const dashMatch = title.match(/^([^–—\-:|]+)\s*[-–—:|]\s*(.+)$/);
  if (dashMatch) {
    const prefix = dashMatch[1].trim();
    const suffix = dashMatch[2].trim();
    const prefixNorm = prefix.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
    const hasArtistMatch = artists.some((a) => String(a || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '') === prefixNorm);
    const channelNorm = String(channel || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
    const channelMatch = channelNorm && (channelNorm.includes(prefixNorm) || prefixNorm.includes(channelNorm));
    const isVersionSuffix = /^(live|remix|acoustic|instrumental|version|edit|mix|slowed|sped up|karaoke|official)\b/i.test(suffix);

    if (!isVersionSuffix && (hasArtistMatch || channelMatch || artists.length === 0)) {
      if (!artists.length && prefix && !isNotArtist(prefix)) {
        artists.push(prefix);
      }
      title = suffix;
    }
  }

  return { title, artists };
}

/** Normalize any music item (search/playlist/home) into the Track DTO. */
export function mapTrack(item, fallbackArtist) {
  if (!item) return null;
  const id = item.id;
  if (!id) return null;
  const artistObjs = item.artists || item.authors || [];
  let artists = artistObjs.map((a) => a?.name).filter((n) => n && !isNotArtist(n));
  if (!artists.length && fallbackArtist && !isNotArtist(fallbackArtist)) artists.push(fallbackArtist);
  // Keep 1:1 index alignment between artists[] and artistIds[]
  const artistIds = artistObjs
    .filter((a) => a?.name && !isNotArtist(a.name))
    .map((a) => a?.id || a?.channel_id || null);
  const rawTitle = typeof item.title === 'string' ? item.title : item.title?.text || '';
  const channel = item.author?.name || item.author || null;
  const parsed = parseTitleAndArtist(rawTitle, artists, typeof channel === 'string' ? channel : null);
  const title = parsed.title;
  artists = parsed.artists.filter((a) => !isNotArtist(a));
  const durSec =
    typeof item.duration === 'number'
      ? item.duration
      : parseDuration(
          item.duration?.text ||
            item.duration ||
            item.fixed_columns?.[0]?.title?.text ||
            item.fixed_columns?.[0]?.title?.toString?.() ||
            item.fixedColumns?.[0]?.musicResponsiveListItemFixedColumnRenderer?.text?.runs?.[0]?.text,
        );
  const type = rowTypeText(item);
  return {
    id,
    source: 'yt',
    title,
    artists,
    artistIds,
    album: item.album?.name || item.album?.text || null,
    albumId: item.album?.id || null,
    duration: durSec || 0,
    thumb: pickThumb(item.thumbnails),
    explicit: !!item.is_explicit,
    channel: typeof channel === 'string' ? channel : null,
    // No type column means the row is not a video — treat it as catalogue.
    isUpload: type ? type.includes('video') : false,
  };
}

/**
 * What kind of page a browse id opens.
 *
 * The card needs to say so: a card whose kind is missing is assumed to be a
 * playlist, and an artist row sent to the playlist page answers 404.
 */
export function kindForBrowseId(id = '') {
  const s = String(id);
  if (s.startsWith('UC')) return 'artist';
  if (s.startsWith('MPRE')) return 'album';
  if (s.startsWith('VLRD') || s.startsWith('RD')) return 'radio';
  if (s.startsWith('VLPL') || s.startsWith('PL')) return 'playlist';
  if (s.startsWith('VL')) return 'playlist';
  return null;
}

/** Card DTO for two-row items (albums/playlists/artists/videos). */
export function mapCard(item) {
  if (!item) return null;
  const title = typeof item.title === 'string' ? item.title : item.title?.text;
  const id = item.id || item.title?.runs?.[0]?.endpoint?.payload?.browseId;
  if (!id || !title) return null;
  const subtitle =
    typeof item.subtitle === 'string'
      ? item.subtitle
      : item.subtitle?.text || (item.subtitle?.runs || []).map((r) => r.text).join(' • ');
  const year = ((subtitle || '').match(/\b(?:19|20)\d{2}\b/) || [])[0] || null;
  const type = /\bsingle\b/i.test(subtitle || '')
    ? 'Single'
    : /\bep\b/i.test(subtitle || '')
      ? 'EP'
      : /\balbum\b/i.test(subtitle || '')
        ? 'Album'
        : null;
  return {
    id,
    title,
    subtitle: subtitle || null,
    thumb: pickThumb(item.thumbnails),
    year: year ? parseInt(year, 10) : null,
    type,
    // The kind decides where the card goes, so it is worked out from the
    // browse id when the caller does not already know it.
    kind: item.kind || kindForBrowseId(id),
  };
}

export function parseDuration(text) {
  if (typeof text === 'number') return text;
  if (!text || typeof text !== 'string') return 0;
  const parts = text.split(':').map((n) => parseInt(n, 10));
  if (parts.some(isNaN)) return 0;
  return parts.reduce((a, b) => a * 60 + b, 0);
}

/* ------------------------------------------------------------------ */
/* Search                                                              */
/* ------------------------------------------------------------------ */

/**
 * Song-filtered YT Music search → flat array of Tracks,
 * already ordered by YouTube's own relevance/popularity.
 *
 * The filter is what keeps the answer to the catalogue: only the "Songs"
 * shelf — the label's own audio, filed with its credited artists and its
 * album. The unfiltered answer is never harvested, because it also carries
 * the "Videos" shelf: other people's uploads, which is where the covers,
 * the slowed copies and the generated slop come from.
 */
export async function searchSongs(query, limit = 25) {
  try {
    const yt = await getYT();
    const res = await withTimeout(yt.music.search(query, { type: 'song' }), 7000, null);
    if (res) {
      const shelf = res.contents?.[0];
      const items = (shelf?.contents || shelf?.items || []).filter(
        (i) => i.type === 'MusicResponsiveListItem' && i.id && i.item_type !== 'video',
      );
      const isStudio = (t) => !/(?:live|concert|tour|stage|performance|rehearsal|skit|dialogue|scene|reaction|cover)/i.test(t.title);
      const tracks = items
        .map(mapTrack)
        .filter((track) => track && !track.isUpload)
        .sort((a, b) => Number(isStudio(b)) - Number(isStudio(a)));
      if (tracks.length) return tracks.slice(0, limit);
    }
    const raw = await rawSearchSongs(query, limit);
    return raw.tracks;
  } catch (err) {
    console.error('[yt] search failed:', err.message);
    const raw = await rawSearchSongs(query, limit);
    return raw.tracks;
  }
}

function dedupById(tracks) {
  const seen = new Set();
  return tracks.filter((t) => (seen.has(t.id) ? false : seen.add(t.id)));
}

/**
 * The catalogue's own songs for a query, on the raw renderer walk.
 *
 * The songs filter is what makes this the catalogue: the answer is the
 * "Songs" shelf — the label's own audio, with its credited artists and its
 * album — and never the "Videos" shelf of other people's uploads.
 *
 * Crash-proof by construction: youtubei.js' parsed classes throw on
 * YouTube's newest node types, and the hand-mapped walk does not care what
 * shape the node has.
 */
export async function rawSearchSongs(query, limit = 25) {
  try {
    const yt = await getYT();
    const params = await searchParams('song');
    const resp = await withTimeout(
      yt.actions.execute('/search', {
        query,
        ...(params ? { params } : {}),
        client: 'YTMUSIC',
      }),
      4000,
      null,
    );
    if (!resp?.data) return { tracks: [], corrected: null, unavailable: true };

    const srf = collectRenderers(resp.data, 'showingResultsForRenderer')[0];
    const corrected =
      srf?.correctedQuery?.runs?.map((r) => r.text).join('') ||
      srf?.correctedQuery?.simpleText ||
      null;

    const tracks = [];
    const shelves = collectRenderers(resp.data, 'musicShelfRenderer');
    for (const shelf of shelves) {
      for (const c of shelf.contents || []) {
        const row = c.musicResponsiveListItemRenderer;
        if (!row) continue;
        const t = mapRawListItem(row);
        if (t && !t.isUpload) tracks.push(t);
        if (tracks.length >= limit) break;
      }
      if (tracks.length >= limit) break;
      // A long shelf is paged: follow its continuation.
      const token =
        (shelf.contents || []).find((c) => c.continuationItemRenderer)
          ?.continuationItemRenderer?.continuationEndpoint?.continuationCommand?.token ||
        collectRenderers(shelf, 'musicShelfContinuationRenderer')[0]
          ?.continuationEndpoint?.continuationCommand?.token ||
        null;
      if (!token) continue;
      const more = await rawContinue(token);
      if (!more?.data) continue;
      for (const r of collectRenderers(more.data, 'musicResponsiveListItemRenderer')) {
        const t = mapRawListItem(r);
        if (t && !t.isUpload) tracks.push(t);
        if (tracks.length >= limit) break;
      }
    }

    if (tracks.length) return { tracks: dedupById(tracks).slice(0, limit), corrected };

    // The filter came up empty — the unfiltered answer is the fallback, and
    // only its catalogue rows are taken.
    const loose = await withTimeout(
      yt.actions.execute('/search', { query, client: 'YTMUSIC' }),
      2500,
      null,
    ).catch(() => null);
    if (!loose?.data) return { tracks: [], corrected, unavailable: true };
    const looseTracks = [];
    for (const r of collectRenderers(loose?.data, 'musicResponsiveListItemRenderer')) {
      if (classifyRawRow(r) !== 'song') continue;
      const t = mapRawListItem(r);
      if (t && !t.isUpload) looseTracks.push(t);
      if (looseTracks.length >= limit) break;
    }
    if (looseTracks.length) return { tracks: dedupById(looseTracks).slice(0, limit), corrected };

    // A card shelf can point at a music video or an arbitrary upload. Do not
    // turn that into a playable song when the official Songs shelf is empty.
    return { tracks: [], corrected, unavailable: false };
  } catch (err) {
    console.error('[yt] rawSearchSongs failed:', err.message);
    return { tracks: [], corrected: null, unavailable: true };
  }
}

/** What is this raw list row? song / video / album / artist / playlist */
function browsePageType(nav = {}) {
  return String(
    nav?.browseEndpointContextSupportedConfigs?.browseEndpointContextMusicConfig?.pageType ||
      nav?.browseEndpoint?.browseEndpointContextSupportedConfigs?.browseEndpointContextMusicConfig?.pageType ||
      '',
  ).toUpperCase();
}

/**
 * The music videos for a song.
 *
 * YouTube Music's own "Video" shelf is not reachable through the typed
 * search — the video rows sit in the unfiltered answer, and the only thing
 * that marks them is the byline, which opens with the kind:
 *
 *   "Video • Arijit Singh • 194M views"
 *
 * The song rows open with "Song", the artist rows with "Artist", and so on.
 * That prefix is what this reads.
 */
export async function searchVideos(query, limit = 12) {
  try {
    const yt = await getYT();
    const resp = await withTimeout(
      yt.actions.execute('/search', {
        query,
        params: 'EgWKAQIQAWoKEAMQBBAJEAoQBQ%3D%3D',
        client: 'YTMUSIC',
      }),
      4_000,
      null,
    ).catch(() => null);
    if (!resp?.data) return [];
    const out = [];
    for (const r of collectRenderers(resp.data, 'musicResponsiveListItemRenderer')) {
      const byline = (r.flexColumns?.[1]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs || [])
        .map((x) => x.text)
        .join('');
      const track = mapRawListItem(r);
      if (!track?.id || !track.title) continue;
      const mvType =
        r.overlay?.musicItemThumbnailOverlayRenderer?.content?.musicPlayButtonRenderer?.playNavigationEndpoint?.watchEndpoint
          ?.watchEndpointMusicSupportedConfigs?.watchEndpointMusicConfig?.musicVideoType ||
        r.navigationEndpoint?.watchEndpoint?.watchEndpointMusicSupportedConfigs?.watchEndpointMusicConfig?.musicVideoType ||
        JSON.stringify(r).match(/"musicVideoType":"(MUSIC_VIDEO_TYPE_[A-Z_]+)"/)?.[1] ||
        null;
      out.push({ ...track, kind: 'video', channel: byline, musicVideoType: mvType });
      if (out.length >= limit) break;
    }
    // Strictly prefer MUSIC_VIDEO_TYPE_OMV ahead of UGC
    out.sort((a, b) => (a.musicVideoType === 'MUSIC_VIDEO_TYPE_OMV' ? -1 : b.musicVideoType === 'MUSIC_VIDEO_TYPE_OMV' ? 1 : 0));
    return dedupById(out);
  } catch (err) {
    console.error('[yt] searchVideos failed:', err.message);
    return [];
  }
}

export function classifyRawRow(r) {
  const endpoints = [
    r.navigationEndpoint,
    ...(r.flexColumns || []).flatMap((c) =>
      (c.musicResponsiveListItemFlexColumnRenderer?.text?.runs || []).map((run) => run.navigationEndpoint),
    ),
  ].filter(Boolean);
  for (const nav of endpoints) {
    const be = nav.browseEndpoint || nav;
    const pageType = browsePageType(nav);
    if (pageType.includes('ARTIST') || be?.browseId?.startsWith('UC')) return 'artist';
    // An album can carry a playlist playback endpoint as well as its browse
    // endpoint. Check the catalogue page type/id before the playback route.
    if (pageType.includes('ALBUM') || be?.browseId?.startsWith('MPRE')) return 'album';
    if (pageType.includes('PLAYLIST') || nav.watchPlaylistEndpoint || nav.watchEndpoint?.playlistId || /^(VL)?(?:PL|UU|RD)/.test(be?.browseId || '')) return 'playlist';
  }
  if (r.playlistItemData?.videoId) return 'song';
  if (r.navigationEndpoint?.watchEndpoint?.videoId) {
    const sub = ((r.flexColumns?.[1]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs) || [])
      .map((x) => x.text)
      .join('')
      .toLowerCase();
    return sub.includes('view') ? 'video' : 'song';
  }
  return 'song';
}

function rawTwoRowId(r) {
  const nav = r?.title?.runs?.[0]?.navigationEndpoint || r?.navigationEndpoint || {};
  return nav.browseEndpoint?.browseId || nav.browseId || nav.watchPlaylistEndpoint?.playlistId ||
    nav.watchEndpoint?.playlistId || nav.watchEndpoint?.videoId || null;
}

function rawTwoRowThumbnails(r) {
  return (
    r?.thumbnailRenderer?.musicThumbnailRenderer?.thumbnail?.thumbnails ||
    r?.thumbnailRenderer?.croppedSquareThumbnailRenderer?.thumbnail?.thumbnails ||
    r?.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails ||
    r?.thumbnail?.croppedSquareThumbnailRenderer?.thumbnail?.thumbnails ||
    r?.thumbnail?.thumbnails ||
    r?.thumbnails ||
    []
  );
}

export function classifyRawTwoRow(r) {
  const nav = r.title?.runs?.[0]?.navigationEndpoint || r.navigationEndpoint || {};
  const be = nav.browseEndpoint || nav;
  const pageType = browsePageType(nav);
  if (pageType.includes('ARTIST')) return 'artist';
  if (pageType.includes('ALBUM') || be?.browseId?.startsWith('MPRE')) return 'album';
  if (pageType.includes('PLAYLIST') || nav.watchPlaylistEndpoint || nav.watchEndpoint?.playlistId) return 'playlist';
  if (be?.browseId?.startsWith('UC')) return 'artist';
  if (/^(VL)?(?:PL|UU|RD)/.test(be?.browseId || '')) return 'playlist';
  if (r.title?.runs?.[0]?.navigationEndpoint?.watchEndpoint) return 'video';
  return 'album';
}

/* ------------------------------------------------------------------ */
/* Artist & Album pages (music-player parity discography)              */
/* ------------------------------------------------------------------ */

/**
 * Give the tracks that arrived without a length one.
 *
 * An artist's "Top songs" shelf omits the runtime — the rows carry only a
 * title, a credit and a play count. A zero-length track cannot be matched
 * against the catalogue, so the stream resolver never finds it and the song
 * appears broken. YouTube answers the length for a video in a single small
 * request, and a handful of them go out at once.
 */
async function fillMissingDurations(tracks) {
  const missing = tracks.filter((t) => !t.duration && t.id);
  if (!missing.length) return;
  try {
    const yt = await getYT();
    await Promise.all(
      missing.map(async (track) => {
        try {
          const info = await yt.getBasicInfo(track.id);
          const seconds = Number(info?.basic_info?.duration);
          if (Number.isFinite(seconds) && seconds > 0) track.duration = seconds;
        } catch {
          // A video that will not answer keeps its zero length; the matcher
          // falls back to title and credit for those.
        }
      }),
    );
  } catch {
    // No session, no lengths. The page is still worth showing.
  }
}

const artistPageCache = new Map();
const ARTIST_CACHE_TTL_MS = 15 * 60_000;

export async function getArtistPage(artistId) {
  const cached = artistPageCache.get(artistId);
  if (cached && Date.now() < cached.expiresAt) return cached.value;
  // RAW renderer walk on purpose: youtubei.js' runtime class generator throws on
  // YouTube's newest node types; hand-mapping keeps artist pages crash-proof.
  try {
    const yt = await getYT();
    const resp = await rawBrowse(artistId);
    // rawBrowse intentionally returns null when InnerTube times out. A failed
    // fetch is a recoverable miss, not a malformed artist response.
    if (!resp?.data) return null;
    const data = resp.data;

    /* header */
    let name = '';
    let desc = null;
    let thumb = null;
    let subscribers = null;
    let listeners = null;
    const heads = collectRenderers(data, 'musicImmersiveHeaderRenderer').concat(
      collectRenderers(data, 'musicResponsiveHeaderRenderer'),
    );
    const h = heads[0];
    if (h) {
      name = h.title?.runs?.[0]?.text || h.title?.text || '';
      desc = (h.description?.runs || []).map((r) => r.text).join('') || h.description?.text || null;
      thumb = pickArtistBanner(
        h.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails ||
          h.thumbnail?.croppedSquareThumbnailRenderer?.thumbnail?.thumbnails ||
          h.thumbnail?.contents ||
          [],
      );
      const mlc = h.monthlyListenerCount;
      const sbCount =
      h.subscriptionButton?.subscribeButtonRenderer?.subscriberCountText?.runs?.[0]?.text ||
      h.subscriptionButton?.subscriberCount?.text ||
      h.subscription_button?.subscriber_count?.text;
      listeners = (mlc?.runs?.[0]?.text || mlc?.text || mlc?.simpleText || '')
        .replace(/\s*monthly audience\s*$/i, '') || null;
      subscribers = sbCount ? String(sbCount).replace(/\s*subscribers?\s*$/i, '') : null;
    }

    if (!desc) {
      const about = collectRenderers(data, 'musicDescriptionShelfRenderer')[0];
      desc =
        (about?.description?.runs || []).map((r) => r.text).join('') ||
        about?.description?.text ||
        null;
    }

    const page = {
      id: artistId,
      name: name || 'Artist',
      description: desc,
      subscribers,
      listeners,
      thumb,
      channelBanner: null,
      avatar: null,
      topSongs: [],
      videos: [],
      liveVideos: [],
      sections: [],
      similar: [],
      discography: [],
      links: [],
      aboutMeta: null,
    };

    const aboutPromise = fetchArtistAbout(yt, artistId, data, name);

    const discoEndpoints = {};
    const discoSeed = []; // visible carousel rows (fallback + merge source)

    /* shelves → top songs */
    for (const shelf of collectRenderers(data, 'musicShelfRenderer')) {
      const title = shelf.title?.runs?.[0]?.text || '';
      const isArtistSongsShelf = /song|track/i.test(title);
      const rows = (shelf.contents || [])
        .map((c) => c.musicResponsiveListItemRenderer)
        .filter(Boolean)
        .map(mapRawListItem)
        // A linked artist Songs shelf is already the catalogue's own track
        // list. Some rows omit album metadata, which otherwise mislabels them
        // as uploads and triggers a failed catalogue rematch during playback.
        .map((track) =>
          track && isArtistSongsShelf && !/video/i.test(track.type || '') && track.artistIds?.includes(artistId)
            ? { ...track, isUpload: false }
            : track,
        )
        .filter(Boolean);
      if (/song|track/i.test(title) || (!page.topSongs.length && rows.length)) {
        page.topSongs = page.topSongs.concat(rows);
        // Artist pages often expose only the first five tracks and put the
        // rest behind the Songs shelf continuation. Follow a small number of
        // pages so the artist's Top Songs shelf has enough real catalog tracks
        // to browse and autoplay, without crawling the whole channel.
        let token =
          (shelf.contents || []).find((c) => c.continuationItemRenderer)
            ?.continuationItemRenderer?.continuationEndpoint?.continuationCommand?.token ||
          collectRenderers(shelf, 'continuationItemRenderer')[0]
            ?.continuationEndpoint?.continuationCommand?.token ||
          null;
        for (let pageNo = 0; token && pageNo < 3 && page.topSongs.length < 25; pageNo++) {
          const more = await withTimeout(
            yt.actions.execute('/browse', { continuation: token, client: 'YTMUSIC', parse: false }),
            4500,
            null,
          );
          if (!more?.data) break;
          const extraRows = collectRenderers(more.data, 'musicResponsiveListItemRenderer')
            .map(mapRawListItem)
            .filter((track) => track && (!isArtistSongsShelf || !/video/i.test(track.type || '')))
            .map((track) =>
              isArtistSongsShelf && track.artistIds?.includes(artistId)
                ? { ...track, isUpload: false }
                : track,
            );
          page.topSongs.push(...extraRows);
          token = collectRenderers(more.data, 'continuationItemRenderer')[0]
            ?.continuationEndpoint?.continuationCommand?.token || null;
        }
        // If YouTube Music truncated the shelf at 5 items behind "See all" (bottomEndpoint / header endpoint), fetch full song list!
        const allEp =
          shelf.bottomEndpoint?.browseEndpoint ||
          shelf.title?.runs?.[0]?.navigationEndpoint?.browseEndpoint ||
          null;
        if (page.topSongs.length <= 6 && allEp?.browseId) {
          const fullSongsResp = await withTimeout(
            yt.actions.execute('/browse', {
              browseId: allEp.browseId,
              ...(allEp.params ? { params: allEp.params } : {}),
              client: 'YTMUSIC',
              parse: false,
            }),
            5000,
            null,
          ).catch(() => null);
          if (fullSongsResp?.data) {
            const fullRows = collectRenderers(fullSongsResp.data, 'musicResponsiveListItemRenderer')
              .map(mapRawListItem)
              .filter((track) => track && (!isArtistSongsShelf || !/video/i.test(track.type || '')))
              .map((track) =>
                isArtistSongsShelf && track.artistIds?.includes(artistId)
                  ? { ...track, isUpload: false }
                  : track,
              );
            if (fullRows.length > page.topSongs.length) {
              page.topSongs = fullRows;
            }
          }
        }
      }
    }

    // Artist shelves can contain fan uploads and music videos alongside the
    // catalogue rows. Keep the official album-backed recordings first.
    const orderedTopSongs = dedupById(page.topSongs).sort((a, b) => Number(!!a.isUpload) - Number(!!b.isUpload));
    const officialTopSongs = orderedTopSongs.filter((track) => !track.isUpload);
    // Keep fan uploads out of the primary shelf when the artist has linked
    // catalogue songs. If the upstream page has no catalogue rows at all,
    // retain only a few playable fallbacks rather than returning an empty shelf.
    page.topSongs = officialTopSongs.length ? officialTopSongs : orderedTopSongs.slice(0, 3);

    // The artist's "Top songs" shelf carries no runtime of its own — the rows
    // are title, credit and play count, with the album and the length left
    // out. A track with no length cannot be matched against the catalogue,
    // so it is fetched here, in parallel, for the handful of rows the page
    // shows. Without this every artist song arrives as a zero-length upload.
    await fillMissingDurations(page.topSongs);

    /* carousels → sections / similar / discography endpoints */
    for (const car of collectRenderers(data, 'musicCarouselShelfRenderer')) {
      const header = car.header?.musicCarouselShelfBasicHeaderRenderer || {};
      const title = header.title?.runs?.[0]?.text || '';
      const tl = title.toLowerCase();
      const headerEp = header.title?.runs?.[0]?.navigationEndpoint?.browseEndpoint;
      if (headerEp?.browseId?.startsWith('MPAD')) {
        if (/albums/.test(tl)) discoEndpoints.albums = headerEp;
        else if (/singles|eps/.test(tl)) discoEndpoints.singles = headerEp;
      }
      const items = (car.contents || [])
        .map((c) => c.musicTwoRowItemRenderer)
        .filter(Boolean)
        .map((r) =>
          mapCard({
            id: rawTwoRowId(r),
            title: r.title?.runs?.[0]?.text,
            subtitle: { runs: r.subtitle?.runs || [], text: (r.subtitle?.runs || []).map((x) => x.text).join('') },
            thumbnails: rawTwoRowThumbnails(r),
            kind: classifyRawTwoRow(r),
          }),
        )
        .filter(Boolean);
      if (/^albums?$/.test(tl)) discoSeed.push(...items.map((c) => ({ ...c, type: c.type || 'Album' })));
      else if (/singles|eps/.test(tl)) discoSeed.push(...items.map((c) => ({ ...c, type: c.type || 'Single' })));
      if (!items.length) continue;
      if (/fans might also like|similar/.test(tl)) {
        page.similar = items;
        continue;
      }
      if (/^albums?$|singles/.test(tl)) continue; // superseded by discography
      if (/video|live|performance|concert/.test(tl)) {
        const videoEntries = (car.contents || [])
          .map((c) => c.musicTwoRowItemRenderer || c.musicResponsiveListItemRenderer)
          .filter(Boolean)
          .map((r) => {
            const nav = r.title?.runs?.[0]?.navigationEndpoint || r.navigationEndpoint || {};
            const vid =
              nav.watchEndpoint?.videoId ||
              r.playlistItemData?.videoId ||
              r.overlay?.musicItemThumbnailOverlayRenderer?.content?.musicPlayButtonRenderer?.playNavigationEndpoint?.watchEndpoint?.videoId ||
              null;
            const vTitle = runsText(r.title) || r.title?.text || '';
            const vSub =
              runsText(r.subtitle) ||
              (r.subtitle?.runs || []).map((x) => x.text).join('') ||
              null;
            if (!vid || !/^[a-zA-Z0-9_-]{11}$/.test(vid) || !vTitle) return null;
            return {
              id: vid,
              title: vTitle,
              subtitle: vSub,
              thumb: pickWideThumb(rawTwoRowThumbnails(r), vid),
              kind: /live|performance|concert|session|unplugged/i.test(tl) || /\b(?:live|concert|session|unplugged)\b/i.test(vTitle) ? 'live' : 'mv',
            };
          })
          .filter(Boolean);
        for (const v of videoEntries) {
          if (v.kind === 'live') page.liveVideos.push(v);
          else page.videos.push(v);
        }
        continue;
      }
      // Keep "Featured on" / playlist shelves (filtering out auto radio mixes)
      // so ArtistPage can display them right after Music Videos.
      const keepPlaylists = /featured\s+on|appears\s+on|playlist/i.test(tl);
      const artistItems = items.filter((item) =>
        keepPlaylists ? item.kind !== 'radio' : item.kind !== 'playlist' && item.kind !== 'radio',
      );
      if (artistItems.length) page.sections.push({ title: title || 'More', items: artistItems });
    }
    page.videos = dedupById(page.videos);
    page.liveVideos = dedupById(page.liveVideos);

    /* Full discography via MPAD browse. The params are universal across
       artists, so when a header carries no endpoint (Dr. Dre etc.) we
       synthesize MPAD<artistId> ourselves. Plus one continuation page. */
    const MPAD = {
      albums: discoEndpoints.albums || { browseId: 'MPAD' + artistId, params: 'ggMIegYIARoCAQI=' },
      singles: discoEndpoints.singles || { browseId: 'MPAD' + artistId, params: 'ggMIegYIAhoCAQI=' },
    };
    if (discoSeed.length >= 12 && !discoEndpoints.albums && !discoEndpoints.singles) {
      // The artist page already supplied a full release shelf. Reusing that
      // catalogue data avoids two extra Browse calls on the common path.
      page.discography = dedupById(discoSeed).sort((a, b) => (b.year || 0) - (a.year || 0));
    } else try {
      const fetchDisco = async (payload, kind) => {
        const tokenOf = (data) => {
          const continuation = collectRenderers(data, 'continuationItemRenderer')[0];
          return (
            continuation?.continuationEndpoint?.continuationCommand?.token ||
            continuation?.continuationEndpoint?.browseEndpoint?.continuation ||
            continuation?.continuationEndpoint?.continuationCommand?.continuation
          );
        };
        // One retry on a slow first answer, then follow the continuations: a
        // long catalogue must not stop at its first dozen releases.
        let r2 = await withTimeout(
          yt.actions.execute('/browse', { browseId: payload.browseId, params: payload.params, client: 'YTMUSIC', parse: false }),
          9000,
          null,
        );
        if (!r2) {
          r2 = await withTimeout(
            yt.actions.execute('/browse', { browseId: payload.browseId, params: payload.params, client: 'YTMUSIC', parse: false }),
            7000,
            null,
          );
        }
        if (!r2) return [];
        const rows = mapTwoRowItems(r2.data).map((c) => ({ ...c, type: c.type || kind }));
        let token = tokenOf(r2.data);
        for (let pageNo = 0; token && pageNo < 6 && rows.length < 150; pageNo++) {
          const more = await withTimeout(
            yt.actions.execute('/browse', { continuation: token, client: 'YTMUSIC', parse: false }),
            6000,
            null,
          );
          if (!more) break;
          rows.push(...mapTwoRowItems(more.data).map((c) => ({ ...c, type: c.type || kind })));
          token = tokenOf(more.data);
        }
        return rows;
      };
      const [albums, singles] = await Promise.all([
        fetchDisco(MPAD.albums, 'Album'),
        fetchDisco(MPAD.singles, 'Single'),
      ]);
      const seen = new Set();
      page.discography = [...albums, ...singles, ...discoSeed]
        .filter((c) => (seen.has(c.id) ? false : seen.add(c.id)))
        .sort((a, b) => (b.year || 0) - (a.year || 0));
    } catch (err) {
      console.error('[yt] discography browse failed:', err.message);
      const seen = new Set();
      page.discography = discoSeed.filter((c) => (seen.has(c.id) ? false : seen.add(c.id)));
    }

    const about = await withTimeout(aboutPromise, 9000, null).catch(() => null);
    if (about) {
      // Strictly keep YouTube Music's own artist bio (`page.description`).
      // NEVER overwrite it with a regular YouTube channel description.
      if (about.links?.length) page.links = about.links;
      if (about.meta) page.aboutMeta = about.meta;
      if (about.avatar) page.avatar = about.avatar;
      if (about.channelBanner) page.channelBanner = about.channelBanner;
    }
    // Only fall back to Wikipedia when YouTube Music itself has no artist bio at all.
    if (!page.description && page.name && page.name !== 'Artist') {
      const wikiBio = await withTimeout(wikipediaBio(page.name), 1800, null).catch(() => null);
      if (wikiBio) page.description = wikiBio;
    }
    page.description = cleanBioText(page.description);
    // Keep `page.thumb` strictly as the wide landscape YT Music banner — NEVER overwrite with a square avatar.
    try {
      page.radioId = null;
    } catch {}
    if (artistPageCache.size > 80) artistPageCache.delete(artistPageCache.keys().next().value);
    artistPageCache.set(artistId, { value: page, expiresAt: Date.now() + ARTIST_CACHE_TTL_MS });
    return page;
  } catch (err) {
    console.error('[yt] artist page failed:', err.message);
    return null;
  }
}

function cleanBioText(text) {
  if (!text || typeof text !== 'string') return null;
  const cleaned = text
    .replace(/(?:\r?\n|\s)*(?:Description\s+provided\s+by|From)\s+Wikipedia[\s\S]*$/i, '')
    .replace(/(?:\r?\n|\s)*Wikipedia\.?\s*$/i, '')
    .trim();
  return cleaned || null;
}

function unwrapRedirectUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  let u = rawUrl.trim();
  if (!u) return null;
  if (u.startsWith('//')) u = `https:${u}`;
  else if (!/^https?:\/\//i.test(u)) u = `https://${u}`;
  try {
    const parsed = new URL(u);
    if (/youtube\.com$/i.test(parsed.hostname) && parsed.pathname === '/redirect') {
      const target = parsed.searchParams.get('q');
      if (target) return unwrapRedirectUrl(target);
    }
    return /^https?:$/i.test(parsed.protocol) ? parsed.toString() : null;
  } catch {
    return null;
  }
}

const STREAMING_OR_PROMO_RE = /(?:^|\.)(?:spotify\.com|music\.apple\.com|itunes\.apple\.com|music\.youtube\.com|youtube\.com|youtu\.be|soundcloud\.com|deezer\.com|tidal\.com|pandora\.com|audiomack\.com|napster\.com|boomplay\.com|gaana\.com|jiosaavn\.com|saavn\.com|wynk\.in|bandcamp\.com|music\.amazon\.[a-z.]+|lnk\.to|smarturl\.it|fanlink\.to|ffm\.to|song\.link|odesli\.co|orcd\.co|distrokid\.com|hyperfollow\.com|found\.ee|presave\.io|discord\.gg|discord\.com)$/i;
const STREAMING_TITLE_RE = /\b(?:spotify|apple\s*music|itunes|soundcloud|tidal|deezer|amazon\s*music|youtube\s*music|jiosaavn|gaana|wynk|pandora|audiomack|pre-?save|out\s+now|listen\s+now|sign\s+up|discord|merch|store|shop|tickets?|tour)\b/i;

function isDisallowedBioLink(url, title = '') {
  if (/support\.google\.com\/youtube/i.test(url) || /auto-generated by youtube/i.test(String(title || ''))) return true;
  if (STREAMING_TITLE_RE.test(String(title || ''))) return true;
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.replace(/^(www|m|mobile)\./i, '').toLowerCase();
    if (STREAMING_OR_PROMO_RE.test(host)) return true;
    if (/^amazon\.[a-z.]+$/i.test(host) && /music/i.test(parsed.pathname)) return true;
  } catch {
    return true;
  }
  return false;
}

async function fetchArtistAbout(yt, artistId, rawData, artistName = '') {
  const rawLinkUrls = [];
  const links = [];
  const seenUrls = new Set();
  const addLink = (title, rawUrl) => {
    if (rawUrl) rawLinkUrls.push(rawUrl);
    const url = unwrapRedirectUrl(rawUrl);
    if (!url) return;
    // Keep strictly socials & official website — no streaming platforms, smart links, or promo noise.
    if (isDisallowedBioLink(url, title)) return;
    let norm = url.replace(/\/+$/, '').toLowerCase();
    try {
      const nu = new URL(url);
      const nhost = nu.hostname.replace(/^(www|m|mobile)\./i, '').toLowerCase().replace(/^twitter\.com$/, 'x.com').replace(/^threads\.com$/, 'threads.net');
      norm = `${nhost}${nu.pathname.replace(/\/+$/, '').toLowerCase()}`;
    } catch {}
    if (seenUrls.has(norm)) return;
    seenUrls.add(norm);
    let label = String(title || '').trim();
    if (!label) {
      try {
        label = new URL(url).hostname.replace(/^www\./i, '');
      } catch {
        label = 'Link';
      }
    }
    links.push({ title: label, url });
  };

  let description = null;
  let meta = null;
  let avatar = null;
  let channelBanner = null;
  let primaryChannelTitle = '';

  const ingestChannelAbout = async (channelId) => {
    const ch = await withTimeout(yt.getChannel(channelId), 3800, null).catch(() => null);
    if (!ch) return { title: '', gotSocial: false };
    const chTitle = String(ch?.metadata?.title || '').trim();
    const isTopicCh = /\s*-\s*topic\s*$/i.test(chTitle);
    if (!avatar && ch?.metadata?.avatar?.length) {
      const sortedAv = [...ch.metadata.avatar].sort((a, b) => (b.width || 0) - (a.width || 0));
      avatar = sortedAv[0]?.url || null;
    }
    // Pull uncropped 16:9 TV-resolution banner from official (non-Topic) YouTube channel.
    if (!isTopicCh && !channelBanner) {
      const rawBanner = ch?.header?.content?.banner?.image?.[0]?.url || null;
      if (rawBanner && /\.(?:googleusercontent|ggpht)\.com/i.test(rawBanner)) {
        channelBanner = `${rawBanner.split('=')[0]}=w2048-h1152-c-no-nd-rj`;
      }
    }
    const beforeCount = links.length;
    if (ch?.getAbout) {
      const about = await withTimeout(ch.getAbout(), 3800, null).catch(() => null);
      // youtubei.js v10+ nests channel about fields under `about.metadata` (AboutChannelView).
      const am = about?.metadata || about;
      if (am) {
        const descText =
          typeof am.description === 'string'
            ? am.description.trim()
            : am.description?.text || am.description?.toString?.() || '';
        if (descText && descText !== 'undefined' && (!description || descText.length > description.length)) {
          description = descText.trim();
        }
        for (const item of am.links || []) {
          const t = item?.title?.text || item?.title?.toString?.() || '';
          const l =
            item?.link?.runs?.[0]?.endpoint?.payload?.url ||
            item?.link?.runs?.[0]?.endpoint?.metadata?.url ||
            item?.link?.text ||
            item?.link?.toString?.() ||
            '';
          addLink(t, l);
        }
        for (const pl of am.primary_links || about?.primary_links || []) {
          const t = pl?.title?.text || pl?.title?.toString?.() || '';
          const u = pl?.endpoint?.payload?.url || pl?.endpoint?.metadata?.url || '';
          addLink(t, u);
        }
        if (!meta) {
          const views = am.view_count || about?.view_count || null;
          const country = am.country || about?.country || null;
          const joined = am.joined_date?.text || am.joined_date?.toString?.() || about?.joined_date?.toString?.() || null;
          if (views || country || joined) {
            meta = {
              views: views ? String(views).replace(/\s*views?\s*$/i, '').trim() : null,
              country: country ? String(country).trim() : null,
              joined: joined && joined !== 'undefined' ? String(joined).trim() : null,
            };
          }
        }
      }
    }
    return { title: chTitle, gotSocial: links.length > beforeCount };
  };

  const inspectNodes = (node) => {
    for (const vm of collectRenderers(node, 'aboutChannelViewModel')) {
      if (vm.description && !description) description = String(vm.description).trim();
      for (const lv of vm.links || []) {
        const lm = lv?.channelExternalLinkViewModel || lv;
        const t = lm?.title?.content || runsText(lm?.title) || '';
        const l =
          lm?.link?.content ||
          runsText(lm?.link) ||
          lm?.link?.commandRuns?.[0]?.onTap?.innertubeCommand?.urlEndpoint?.url ||
          '';
        addLink(t, l);
      }
      if (!meta && (vm.viewCountText || vm.country || vm.joinedDateText)) {
        meta = {
          views: vm.viewCountText ? String(vm.viewCountText).replace(/\s*views?\s*$/i, '').trim() : null,
          country: vm.country ? String(vm.country).trim() : null,
          joined: runsText(vm.joinedDateText) || null,
        };
      }
    }
    for (const lm of collectRenderers(node, 'channelExternalLinkViewModel')) {
      const t = lm?.title?.content || runsText(lm?.title) || '';
      const l =
        lm?.link?.content ||
        runsText(lm?.link) ||
        lm?.link?.commandRuns?.[0]?.onTap?.innertubeCommand?.urlEndpoint?.url ||
        '';
      addLink(t, l);
    }
    for (const legacy of collectRenderers(node, 'channelAboutFullMetadataRenderer')) {
      const d = runsText(legacy.description);
      if (d && !description) description = d;
      for (const pl of legacy.primaryLinks || []) {
        addLink(runsText(pl.title), pl.navigationEndpoint?.urlEndpoint?.url);
      }
    }
  };

  if (rawData) inspectNodes(rawData);

  const wikiPromise = artistName ? wikiSocial(artistName).catch(() => ({})) : Promise.resolve({});

  try {
    const primary = await ingestChannelAbout(artistId);
    primaryChannelTitle = primary.title;

    const hasInstagramOrSocial = () =>
      links.some((l) => /(?:instagram|twitter|x\.com|tiktok|facebook|threads)\./i.test(l.url));
    const isTopic = /\s*-\s*topic\s*$/i.test(primaryChannelTitle);

    // YouTube Music artist pages often point to the auto-generated "- Topic" channel,
    // which carries NO bio links. Look up the artist's real official YouTube channel
    // and pull its bio links directly!
    if ((isTopic || !hasInstagramOrSocial()) && artistName && artistName !== 'Artist') {
      const chSearch = await withTimeout(yt.search(artistName, { type: 'channel' }), 3200, null).catch(() => null);
      const normName = artistName.toLowerCase().replace(/[^a-z0-9]+/g, '');
      const candidates = (chSearch?.channels || chSearch?.results || [])
        .map((c) => {
          const cid = c?.id || '';
          const title = String(c?.author?.name || c?.title?.text || c?.title || '').trim();
          const normTitle = title.toLowerCase().replace(/[^a-z0-9]+/g, '');
          const isBad = /-\s*topic$|podcast|fan\s*page|fan\s*club|lyrics|karaoke|reaction|-\s*live$|edits|clips|updates|archive|covers/i.test(title);
          const isVerified = Boolean(c?.author?.is_verified || c?.author?.is_verified_artist);
          let score = 0;
          if (!cid || cid === artistId || isBad) return null;
          if (normTitle === normName) score += 100;
          else if (normTitle === `${normName}official` || normTitle === `${normName}music`) score += 85;
          else if (normTitle.includes(normName) && normTitle.length <= normName.length + 12) score += 45;
          else return null;
          if (c?.author?.is_verified_artist) score += 40;
          else if (isVerified) score += 25;
          return { id: cid, title, score };
        })
        .filter(Boolean)
        .sort((a, b) => b.score - a.score)
        .slice(0, 2);

      for (const cand of candidates) {
        const res = await ingestChannelAbout(cand.id);
        if (res.gotSocial && hasInstagramOrSocial()) break;
      }
    }
  } catch {}

  // Also harvest any social media or official website URLs written directly inside the YouTube channel bio text.
  if (description) {
    const bioUrls = description.match(/https?:\/\/[^\s<>()"',]+|(?:www\.)?(?:instagram\.com|x\.com|twitter\.com|tiktok\.com|facebook\.com|threads\.net|soundcloud\.com|linktr\.ee)\/[^\s<>()"',]+/gi) || [];
    for (const raw of bioUrls) {
      addLink('', raw.replace(/[.,;:!?)]+$/, ''));
    }
  }

  // Extract official socials from YouTube channel bio FIRST.
  // Only fall back to Wikidata for missing official profiles (never inject SoundCloud from Wikidata).
  const ytSocials = extractSocialMap(rawLinkUrls);
  const wiki = await wikiPromise;
  const hasYtPrimarySocial = Boolean(
    ytSocials.Instagram || ytSocials.X || ytSocials.TikTok || ytSocials.Facebook || ytSocials.Threads,
  );
  const mergedSocials = hasYtPrimarySocial ? ytSocials : { ...wiki, ...ytSocials };
  for (const [label, url] of Object.entries(mergedSocials)) {
    if (!hasYtPrimarySocial || ytSocials[label]) {
      addLink(label, url);
    }
  }

  if (!links.length && !description && !meta && !avatar && !channelBanner) return null;
  return { description, links: links.slice(0, 12), meta, avatar, channelBanner };
}

/** A short biography from Wikipedia when YouTube Music has none; only accepted if it is plainly a musician. */
async function wikipediaBio(name) {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2500);
    try {
      const resp = await fetch(`https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(name.replace(/\s+/g, '_'))}`, {
        signal: controller.signal,
        headers: { accept: 'application/json', 'user-agent': 'Mozilla/5.0' },
      });
      if (!resp.ok) return null;
      const body = await resp.json();
      const text = String(body?.extract || '').trim();
      const looksMusical = /\b(singer|musician|rapper|band|composer|songwriter|producer|dj|vocalist|guitarist|pianist|group|duo)\b/i.test(`${body?.description || ''} ${text.slice(0, 240)}`);
      return text && looksMusical && body?.type !== 'disambiguation' ? text : null;
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return null;
  }
}

export async function getAlbumPage(albumId) {
  try {
    const yt = await getYT();
    const alb = await withTimeout(yt.music.getAlbum(albumId), 5000, null).catch(() => null);
    if (alb) {
      const parsed = mapAlbumPage(alb, albumId);
      // The typed parser sometimes returns a header with no parsed tracks for
      // new renderer variants. Treat that as a partial response and try raw
      // InnerTube JSON before the route turns a valid release into an empty
      // album page.
      if (parsed?.tracks?.length) {
        if (!parsed.description) {
          const rawDesc = await withTimeout(rawBrowse(albumId), 2200, null).catch(() => null);
          parsed.description = runsText(collectRenderers(rawDesc?.data, 'musicDescriptionShelfRenderer')[0]?.description) || null;
        }
        return parsed;
      }
    }

    // The parsed album classes can reject newer InnerTube renderer nodes.
    // Browse the same album as raw JSON so a parser change doesn't turn every
    // release after the first search result into a 404.
    const raw = await rawBrowse(albumId);
    if (!raw?.data) return null;
    const h =
      collectRenderers(raw.data, 'musicDetailHeaderRenderer')[0] ||
      collectRenderers(raw.data, 'musicResponsiveHeaderRenderer')[0] ||
      collectRenderers(raw.data, 'musicImmersiveHeaderRenderer')[0] ||
      {};
    const shelf =
      collectRenderers(raw.data, 'musicPlaylistShelfRenderer')[0] ||
      collectRenderers(raw.data, 'musicShelfRenderer')[0] ||
      {};
    const runs = h.subtitle?.runs || h.straplineTextOne?.runs || h.strapline_text_one?.runs || [];
    const authors = runs
      .filter((r) => {
        const nav = r.navigationEndpoint || r.endpoint || {};
        const id = nav.browseEndpoint?.browseId || nav.payload?.browseId;
        return id && (/^UC/.test(id) || browsePageType(nav).includes('ARTIST'));
      })
      .map((r) => {
        const nav = r.navigationEndpoint || r.endpoint || {};
        return { name: r.text, id: nav.browseEndpoint?.browseId || nav.payload?.browseId };
      });
    const title = runsText(h.title) || 'Album';
    const subtitleText = runsText(h.subtitle) || runsText(h.straplineTextOne) || runsText(h.strapline_text_one) || '';
    const thumb = pickThumb(
      h.thumbnail?.croppedSquareThumbnailRenderer?.thumbnail?.thumbnails ||
        h.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails ||
        h.thumbnail?.contents ||
        h.thumbnails ||
        [],
    );
    const rows = (shelf.contents || [])
      .map((entry) => entry.musicResponsiveListItemRenderer)
      .filter(Boolean);
    const artistName = authors[0]?.name || null;
    const tracks = rows
      .map((row, i) => {
        const t = mapRawListItem(row, artistName);
        if (!t) return null;
        t.trackNumber = i + 1;
        if (!t.thumb || /(?:^|\/\/)(?:i\d*\.)?ytimg\.com\//i.test(t.thumb)) t.thumb = thumb;
        if (!t.album) t.album = title;
        if (!t.albumId) t.albumId = albumId;
        return t;
      })
      .filter(Boolean);
    if (!tracks.length) return null;
    const descShelf = collectRenderers(raw.data, 'musicDescriptionShelfRenderer')[0];
    const description = cleanBioText(
      runsText(h.description) ||
        h.description?.text ||
        runsText(descShelf?.description) ||
        descShelf?.description?.text ||
        null,
    );
    const year = (subtitleText.match(/\b(?:19|20)\d{2}\b/) || [])[0] || null;
    return { id: albumId, title, subtitle: subtitleText || `${tracks.length} tracks`, year, thumb, description, artists: authors, tracks };
  } catch (err) {
    console.error('[yt] album page failed:', err.message);
    return null;
  }
}

function mapAlbumPage(alb, albumId) {
  const h = alb.header || {};
  const title = h.title?.text || h.title || 'Album';
  const subtitleText =
      h.subtitle?.text || (h.subtitle?.runs || []).map((r) => r.text).join(' • ') || '';
    // artists come as browse-endpoint runs inside the subtitle ("Album • Artist • 2023")
  const authors = (h.subtitle?.runs || [])
      .filter((r) => r.endpoint?.payload?.browseId && /^UC/.test(r.endpoint.payload.browseId))
      .map((r) => ({ name: r.text, id: r.endpoint.payload.browseId }));
  const year = (subtitleText.match(/\b(?:19|20)\d{2}\b/) || [])[0] || null;
  const thumb = pickThumb(
      h.thumbnail?.contents ||
        h.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails ||
        h.thumbnails ||
        [],
    );
  const artistName = authors[0]?.name || h.strapline_text_one?.text || null;
  const tracks = (alb.contents || [])
      .map((it, i) => {
        const t = mapTrack(it, artistName);
        if (t) {
          t.trackNumber = i + 1;
          if (!t.thumb || /(?:^|\/\/)(?:i\d*\.)?ytimg\.com\//i.test(t.thumb)) t.thumb = thumb;
          if (!t.album) t.album = title;
          if (!t.albumId) t.albumId = albumId;
        }
        return t;
      })
      .filter(Boolean);
  const secondSub =
      h.second_subtitle?.text || (h.second_subtitle?.runs || []).map((r) => r.text).join('') || '';
  const joined = `${subtitleText} ${secondSub}`;
  const subtitleBits = [
      subtitleText,
      secondSub && !subtitleText.includes(secondSub) ? secondSub : null,
      tracks.length && !joined.includes(String(tracks.length)) ? `${tracks.length} tracks` : null,
    ].filter(Boolean);
  return {
    id: albumId,
    title,
    subtitle: [...new Set(subtitleBits)].join(' • '),
    year,
    thumb,
    description: h.description?.text || null,
    artists: authors,
    tracks,
  };
}

/* ------------------------------------------------------------------ */
/* Genres / Moods (official YouTube Music categories)                  */
/* ------------------------------------------------------------------ */

async function rawBrowse(browseId, params) {
  const yt = await getYT();
  return withTimeout(yt.actions.execute('/browse', {
    browseId,
    ...(params ? { params } : {}),
    client: 'YTMUSIC',
    parse: false,
  }), 8000, null);
}

/** Collect every renderer of a type from a raw InnerTube response. */
export function collectRenderers(data, rendererKey, out = []) {
  if (Array.isArray(data)) {
    for (const v of data) collectRenderers(v, rendererKey, out);
    return out;
  }
  if (data && typeof data === 'object') {
    if (data[rendererKey]) out.push(data[rendererKey]);
    for (const k of Object.keys(data)) collectRenderers(data[k], rendererKey, out);
  }
  return out;
}

const runsText = (node) =>
  node?.runs?.map((r) => r.text).join('') || node?.simpleText || node?.text || '';

/** 32 official moods & genres categories (Chill, Party, Hip-hop, J-Pop…). */
export async function genreCategories() {
  const resp = await rawBrowse('FEmusic_moods_and_genres');
  // Keep transient InnerTube failures out of the resolver cache. The route
  // returns an empty DTO for this request, and the next request can retry.
  if (!resp?.data) return null;
  const btns = collectRenderers(resp.data, 'musicNavigationButtonRenderer');
  const seen = new Set();
  const cats = [];
  for (const b of btns) {
    const label = runsText(b.buttonText);
    const params = b.clickCommand?.browseEndpoint?.params;
    const labelKey = normTitleKey(label);
    if (!label || !params || seen.has(params) || seen.has(`label:${labelKey}`)) continue;
    seen.add(params);
    seen.add(`label:${labelKey}`);
    cats.push({ label, params });
  }
  return cats;
}

/** Curated official playlists inside one genre category (deduped — shelves
 *  on category pages repeat the same playlists across rows). */
export async function genrePlaylists(params) {
  const resp = await rawBrowse('FEmusic_moods_and_genres_category', params);
  if (!resp?.data) return null;
  const seenIds = new Set();
  const seenSignatures = new Set();
  const sections = [];
  const addSection = (title, candidates) => {
    const items = [];
    for (const p of candidates) {
      if (p.kind !== 'playlist') continue;
      const idKey = String(p.id || '').trim();
      // Playlist titles repeat across different curators. Use the credit line
      // with the title as a fallback identity, while exact browse IDs remain
      // authoritative for detecting repeated cards across shelves.
      const signature = `${normTitleKey(p.title)}:${normTitleKey(p.subtitle || '')}`;
      if ((idKey && seenIds.has(idKey)) || (signature !== ':' && seenSignatures.has(signature))) continue;
      if (idKey) seenIds.add(idKey);
      if (signature !== ':') seenSignatures.add(signature);
      items.push(p);
    }
    if (items.length) sections.push({ title: title || 'Playlists', items });
  };

  // Keep YouTube Music's own shelf labels, so a category page reads as a
  // curated set of groups instead of an undifferentiated wall of cards.
  for (const shelf of collectRenderers(resp.data, 'musicCarouselShelfRenderer')) {
    const header = shelf.header?.musicCarouselShelfBasicHeaderRenderer || {};
    const title = runsText(header.title);
    const cards = (shelf.contents || [])
      .map((entry) => entry.musicTwoRowItemRenderer)
      .filter(Boolean)
      .map((r) => mapCard({
        id: rawTwoRowId(r),
        title: runsText(r.title),
        subtitle: { runs: r.subtitle?.runs || [], text: runsText(r.subtitle) },
        thumbnails: r.thumbnailRenderer?.musicThumbnailRenderer?.thumbnail?.thumbnails,
        kind: classifyRawTwoRow(r),
      }))
      .filter(Boolean);
    addSection(title, cards);
  }
  // Some categories return a flat layout rather than carousel shelves.
  if (!sections.length) addSection('Playlists', mapTwoRowItems(resp.data));
  return { items: sections.flatMap((section) => section.items), sections };
}

/** Combining marks are kept — they are the Devanagari vowel signs. */
const normTitleKey = (t = '') => String(t).toLowerCase().replace(/[^\p{L}\p{N}\p{M}]+/gu, '').slice(0, 40);

/** Top charts: trending track list + chart playlists.
 *  Note: the charts browse page currently exposes a *Top artists* shelf plus
 *  chart playlist carousels — the trending TRACKS come from the primary
 *  chart playlist itself (cached alongside this response). */
export async function chartsContent() {
  const resp = await rawBrowse('FEmusic_charts');
  if (!resp?.data) return null;
  const data = resp.data;
  const playlists = mapTwoRowItems(data).filter((p) => p.kind === 'playlist').slice(0, 12);

  let tracks = [];
  const pick =
    playlists.find((p) => /top 100|trending|viral|top songs/i.test(p.title)) ||
    playlists[0];
  if (pick) {
    const pl = await getPlaylist(pick.id);
    tracks = pl?.tracks?.slice(0, 50) || [];
  }
  return { tracks, playlists };
}

export async function newReleasesAlbums(limit = 16) {
  const resp = await rawBrowse('FEmusic_new_releases_albums');
  if (!resp?.data) return [];
  return mapTwoRowItems(resp.data)
    .filter((item) => item.kind === 'album' && item.id && item.title && item.thumb)
    .slice(0, limit);
}

/** Hand-mapped musicResponsiveListItemRenderer JSON → Track DTO. */
function mapRawListItem(r) {
  try {
    const flex = r.flexColumns || [];
    const col0 = flex[0]?.musicResponsiveListItemFlexColumnRenderer;
    const titleRuns = (col0?.text || col0?.title)?.runs || [];
    const rawTitle = titleRuns.map((x) => x.text).join('') || (col0?.text || col0?.title)?.text || '';
    if (!rawTitle) return null;
    const titleCol = titleRuns[0];
    const id =
      r.playlistItemData?.videoId ||
      r.navigationEndpoint?.watchEndpoint?.videoId ||
      titleCol?.navigationEndpoint?.watchEndpoint?.videoId ||
      r.overlay?.musicItemThumbnailOverlayRenderer?.content?.musicPlayButtonRenderer
        ?.playNavigationEndpoint?.watchEndpoint?.videoId;
    if (!id) return null;
    const allCols = flex.slice(1);
    const subRuns = allCols.flatMap(
      (col) => (col?.musicResponsiveListItemFlexColumnRenderer?.text || col?.musicResponsiveListItemFlexColumnRenderer?.title)?.runs || []
    );
    const artists = [];
    const artistIds = [];
    const plain = [];
    let album = null;
    let albumId = null;
    for (const run of subRuns) {
      const bid = run.navigationEndpoint?.browseEndpoint?.browseId;
      const pageType = run.navigationEndpoint?.browseEndpoint?.browseEndpointContextSupportedConfigs?.musicBrowseEndpointContextSupportedConfigs?.pageType || '';
      if (bid && (bid.startsWith('UC') || pageType.includes('ARTIST'))) {
        if (!isNotArtist(run.text)) {
          artists.push(run.text.trim());
          artistIds.push(bid);
        }
      } else if (bid && (bid.startsWith('MPRE') || bid.startsWith('FEmusic_library_album') || pageType.includes('ALBUM'))) {
        album = run.text;
        albumId = bid;
      } else if (run.text && !isNotArtist(run.text)) {
        // no browse endpoint: plain text — channel or album title
        plain.push(run.text.trim());
      }
    }
    // If no linked album was found, check if a 3rd flex column (flex[2]) has the album name
    if (!album && flex[2]) {
      const col2Runs = (flex[2]?.musicResponsiveListItemFlexColumnRenderer?.text || flex[2]?.musicResponsiveListItemFlexColumnRenderer?.title)?.runs || [];
      const col2Text = col2Runs.map((x) => x.text).join('').trim();
      if (col2Text && !isNotArtist(col2Text)) {
        album = col2Text;
      }
    }
    // Playlist rows carry their credit in the long byline instead of the
    // flex column; without this the rows came back with no artist at all.
    if (!artists.length) {
      for (const run of r.longBylineText?.runs || []) {
        const bid = run.navigationEndpoint?.browseEndpoint?.browseId;
        if (bid && bid.startsWith('UC') && !isNotArtist(run.text)) {
          artists.push(run.text.trim());
          artistIds.push(bid);
        } else if (run.text && !isNotArtist(run.text)) {
          plain.push(run.text.trim());
        }
      }
    }
    const durText =
      r.fixedColumns?.[0]?.musicResponsiveListItemFixedColumnRenderer?.text?.runs?.[0]?.text;
    const typeCol =
      r.fixedColumns?.[1]?.musicResponsiveListItemFixedColumnRenderer?.text?.runs?.map((x) => x.text).join('') ||
      '';
    const type = String(typeCol).trim().toLowerCase();
    const subText = plain
      .filter((part) => !isNotArtist(part))
      .join(' ')
      .trim();
    // When the fixed column is missing, the duration is often the trailing
    // m:ss in the byline (e.g. "Artist • 3:45" or "Artist • 4:23 • 1,234 views").
    const bylineText = (r.longBylineText?.runs || []).map((run) => run.text || '').join(' ');
    const durationSource = [bylineText, ...subRuns.map((run) => run.text || '')].join(' ');
    const durationMatches = [...durationSource.matchAll(/\b(\d{1,2}:\d{2})\b/g)];
    const durFromByline = durationMatches.at(-1)?.[1] || null;
    const effectiveDur = parseDuration(durText) ? durText : durFromByline;
    // The catalogue's own row is filed under a release — an album with its
    // own browse id — and carries no view count. Somebody's upload carries
    // neither: it is a lyric video, a slowed copy, a cover, or a track a
    // generator wrote from the song's name.
    const hasViews = /\bviews?\b/i.test(plain.join(' '));
    const isCatalogue = !!albumId;
    const parsed = parseTitleAndArtist(rawTitle, artists, subText);
    const title = parsed.title;
    if (!artists.length && parsed.artists.length) {
      artists.push(...parsed.artists.filter((a) => !isNotArtist(a)));
    }
    return {
      id,
      source: 'yt',
      title,
      artists: artists.filter((a) => !isNotArtist(a)),
      artistIds,
      album,
      albumId,
      duration: parseDuration(effectiveDur),
      thumb: pickThumb(r.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails),
      explicit: false,
      channel: subText && !isNotArtist(subText) ? subText : null,
      // An upload, or a row the catalogue filed without a credited artist —
      // either way it is not the release, so the stream resolver sends it
      // through the catalogue matcher before it is ever played.
      isUpload: type.includes('video') || hasViews || !isCatalogue || artistIds.length === 0,
      type,
    };
  } catch {
    return null;
  }
}

function mapTwoRowItems(data) {
  const rows = collectRenderers(data, 'musicTwoRowItemRenderer');
  const out = [];
  for (const r of rows) {
    const titleRun = r.title?.runs?.[0];
    const id =
      titleRun?.navigationEndpoint?.browseEndpoint?.browseId ||
      titleRun?.navigationEndpoint?.watchPlaylistEndpoint?.playlistId ||
      titleRun?.navigationEndpoint?.watchEndpoint?.videoId ||
      r.navigationEndpoint?.browseEndpoint?.browseId ||
      r.navigationEndpoint?.watchPlaylistEndpoint?.playlistId ||
      r.navigationEndpoint?.watchEndpoint?.videoId;
    if (!id) continue;
    const isRadio = !!titleRun?.navigationEndpoint?.watchPlaylistEndpoint;
    const base = mapCard({
      id,
      title: titleRun.text,
      subtitle: { runs: r.subtitle?.runs || [], text: (r.subtitle?.runs || []).map((x) => x.text).join('') },
      thumbnails: r.thumbnailRenderer?.musicThumbnailRenderer?.thumbnail?.thumbnails,
      kind: classifyRawTwoRow(r),
    });
    if (!base) continue;
    // mapCard already distinguishes albums (MPRE…), artists (UC…), and
    // playlists. Preserve that result; treating every two-row item as a
    // playlist makes discography album links route to the playlist endpoint.
    out.push({ ...base, kind: isRadio ? 'radio' : base.kind || 'playlist' });
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Playlists                                                           */
/* ------------------------------------------------------------------ */

/**
 * The browse id for a playlist. YouTube Music browses a playlist under
 * "VL" + its type letter + the rest of the id: "PLFgqu…" is browsed as
 * "VLPLFgqu…", a radio "RDAMVM…" as "VLRDAMVM…", a channel's uploads
 * "UU…" as "VLUU…".
 */
export function playlistBrowseId(id) {
  const s = String(id || '').trim();
  if (!s) return '';
  if (s.startsWith('VL')) return s;
  if (s.startsWith('PL')) return `VLPL${s.slice(2)}`;
  if (s.startsWith('RD')) return `VLRD${s.slice(2)}`;
  if (s.startsWith('UU')) return `VLUU${s.slice(2)}`;
  return `VL${s}`;
}

/** The next page of a long list. */
async function rawContinue(token) {
  const yt = await getYT();
  return withTimeout(
    yt.actions.execute('/browse', { continuation: token, client: 'YTMUSIC' }),
    8000,
    null,
  );
}

/** The playlist's header: title, who made it, how many songs, the picture. */
function mapPlaylistHeader(renderer) {
  if (!renderer) return {};
  const title = runsText(renderer.title) || null;
  const subtitleRuns = renderer.subtitle?.runs || [];
  const secondRuns = renderer.secondSubtitle?.runs || [];
  const authorRun = subtitleRuns.find((r) =>
    r.navigationEndpoint?.browseEndpoint?.browseId?.startsWith('UC'),
  );
  const author = authorRun?.text || null;
  const count =
    [...subtitleRuns, ...secondRuns]
      .map((r) => r.text)
      .join(' ')
      .match(/\b[\d.,]+\s+(?:songs?|tracks?)\b/i)?.[0] || null;
  const thumb = pickThumb(
    renderer.thumbnail?.croppedSquareThumbnailRenderer?.thumbnail?.thumbnails ||
      renderer.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails ||
      renderer.thumbnail?.thumbnails ||
      [],
  );
  const description = runsText(renderer.description) || renderer.description?.text || null;
  return { title, author, count, thumb, description };
}

/**
 * A playlist, on the raw renderer walk.
 *
 * youtubei.js' parsed playlist classes throw on YouTube's newest node
 * types — the same reason the artist page is hand-mapped — and that throw
 * became an empty page: the handler caught it and answered 404, so the
 * playlist showed its shell and no tracks. The raw walk does not care what
 * shape the node has.
 */
export async function getPlaylist(playlistId, { pages: maxPages = 4 } = {}) {
  const browseId = playlistBrowseId(playlistId);
  if (!browseId) return null;
  try {
    const resp = await rawBrowse(browseId);
    if (!resp?.data) return null;

    const header = mapPlaylistHeader(
      collectRenderers(resp.data, 'musicResponsiveHeaderRenderer')[0] ||
        collectRenderers(resp.data, 'musicDetailHeaderRenderer')[0],
    );
    const shelf = collectRenderers(resp.data, 'musicPlaylistShelfRenderer')[0];
    // The shelf's contents are wrappers — { musicResponsiveListItemRenderer: … }
    // — so the renderer has to be taken out of its wrapper before it is read.
    let rows = (shelf?.contents || [])
      .map((c) => c.musicResponsiveListItemRenderer)
      .filter(Boolean);

    // A long playlist is paged: follow the continuation a few times, so the
    // list is the playlist and not its first screen.
    let token =
      (shelf?.contents || []).find((c) => c.continuationItemRenderer)
        ?.continuationItemRenderer?.continuationEndpoint?.continuationCommand?.token || null;
    let pages = 0;
    while (token && pages < maxPages) {
      const more = await rawContinue(token);
      if (!more?.data) break;
      const moreRows = collectRenderers(more.data, 'musicResponsiveListItemRenderer');
      if (!moreRows.length) break;
      rows = rows.concat(moreRows);
      const moreShelf = collectRenderers(more.data, 'musicPlaylistShelfRenderer')[0];
      token =
        (moreShelf?.contents || []).find((c) => c.continuationItemRenderer)
          ?.continuationItemRenderer?.continuationEndpoint?.continuationCommand?.token ||
        collectRenderers(more.data, 'continuationItemRenderer')[0]
          ?.continuationEndpoint?.continuationCommand?.token ||
        null;
      pages++;
    }

    const tracks = rows.map((r) => mapRawListItem(r)).filter(Boolean);
    if (!tracks.length) return null;

    const subtitleBits = [header.author, header.count].filter(Boolean);
    const descShelf = collectRenderers(resp.data, 'musicDescriptionShelfRenderer')[0];
    const description =
      header.description ||
      runsText(descShelf?.description) ||
      descShelf?.description?.text ||
      null;
    return {
      id: playlistId,
      title: header.title || playlistId,
      subtitle: subtitleBits.length ? subtitleBits.join(' • ') : null,
      thumb: header.thumb || tracks[0]?.thumb || null,
      description,
      tracks,
      // true while more pages exist upstream that this answer has not fetched yet
      partial: !!token && pages >= maxPages,
    };
  } catch (err) {
    console.error('[yt] playlist failed:', err.message);
    return null;
  }
}

/** YouTube's own "start radio from this song" queue. */
export async function getRadio(videoId) {
  // Follow YouTube Music's own watch-next radio continuation using the Innertube
  // /next queue; each continuation is another batch of YouTube's actual suggested tracks.
  try {
    const yt = await getYT();
    let resp = await withTimeout(
      yt.actions.execute('/next', { videoId, client: 'YTMUSIC', parse: false }),
      8000,
      null,
    );
    const tracks = [];
    const seen = new Set([videoId]);
    let token = null;
    let playlistId = null;
    // Radio recommendations are delivered in small batches. Walk a bounded
    // number of pages so AutoPlay can keep a useful queue for longer songs.
    for (let pageNo = 0; resp?.data && pageNo < 5 && tracks.length < 50; pageNo++) {
      const data = resp.data;
      const panels = collectRenderers(data, 'playlistPanelVideoRenderer');
      for (const it of panels) {
          const id = it.videoId || it.endpoint?.payload?.videoId;
          if (!id || seen.has(id)) continue;
          seen.add(id);
          const artists = (it.longBylineText?.runs || [])
            .filter((r) => r.navigationEndpoint?.browseEndpoint?.browseId?.startsWith('UC') && !isNotArtist(r.text))
            .map((r) => r.text.trim());
          const plain = (it.longBylineText?.runs || [])
            .map((r) => (r.text || '').trim())
            .filter((t) => t && !isNotArtist(t))
            .join(', ');
          const finalArtists = artists.length ? artists : (plain && !isNotArtist(plain) ? [plain] : []);
          tracks.push({
            id,
            source: 'yt',
            title: runsText(it.title),
            artists: finalArtists,
            album: null,
            duration: parseDuration(it.duration),
            thumb: pickThumb(it.thumbnail?.thumbnails),
            explicit: false,
          });
      }
      const continuation = collectRenderers(data, 'nextRadioContinuationData')[0];
      token = continuation?.continuation || null;
      const panel = collectRenderers(data, 'playlistPanelRenderer')[0];
      playlistId = panel?.playlistId || playlistId;
      // A continuation response may expose the token at the panel level.
      token ||= panel?.continuations?.[0]?.nextRadioContinuationData?.continuation ||
        panel?.continuations?.[0]?.nextContinuationData?.continuation || null;
      if (!token || tracks.length >= 50) break;
      resp = await withTimeout(
        yt.actions.execute('/next', {
          videoId,
          ...(playlistId ? { playlistId } : {}),
          continuation: token,
          client: 'YTMUSIC',
          parse: false,
        }),
        8000,
        null,
      );
    }
    const titled = tracks.filter((track) => track.title);
    if (titled.length) return titled;
  } catch {
    /* fall through to the parsed panel if InnerTube changes its payload */
  }
  try {
    const yt = await getYT();
    const up = await withTimeout(yt.music.getUpNext(videoId, true), 8000, null);
    if (!up) return [];
    const tracks = (up.contents || [])
      .map((it) => {
        // v18 up-next rows are PlaylistPanelVideo: id lives in video_id
        const id = it.id || it.video_id || it.endpoint?.payload?.videoId;
        if (!id) return null;
        return mapTrack({
          id,
          title: it.title?.text || it.title,
          artists: it.artists || [],
          album: it.album?.name || it.album || null,
          duration: typeof it.duration === 'number' ? it.duration : it.duration?.seconds,
          thumbnails:
            it.thumbnails ||
            (Array.isArray(it.thumbnail)
              ? it.thumbnail
              : it.thumbnail?.contents || it.thumbnail?.thumbnails),
        });
      })
      .filter(Boolean);
    return tracks;
  } catch {
    return [];
  }
}

/* ------------------------------------------------------------------ */
/* YT Music native lyrics (unsynced)                                   */
/* ------------------------------------------------------------------ */

export async function getYTMusicLyrics(videoId) {
  try {
    const yt = await getYT();
    const shelf = await yt.music.getLyrics(videoId);
    const text = shelf?.description?.text || shelf?.description?.toString?.() || '';
    return text.trim() ? text.trim() : null;
  } catch {
    return null;
  }
}

/** Captions/transcript (best effort — blocked on some IPs). */
export async function getTranscript(videoId) {
  try {
    const yt = await getYT();
    const info = await yt.getInfo(videoId, 'WEB');
    const tr = await info.getTranscript();
    const segs = tr?.transcript?.content?.body?.initial_segments || [];
    return segs
      .map((s) => ({
        startMs: s.start_ms || 0,
        endMs: s.end_ms || 0,
        text: (s.snippet?.runs || []).map((r) => r.text).join(''),
      }))
      .filter((s) => s.text.trim());
  } catch {
    return [];
  }
}

/** Official watch-next metadata for a video: clean title, full artist list,
 *  album + year, exact duration. This is the same data ytmusicapi builds its
 *  song objects from — perfect for de-dirtying lyrics matching. */
export async function getTrackWatchMeta(videoId) {
  try {
    const yt = await getYT();
    const up = await withTimeout(yt.music.getUpNext(videoId), 6000, null);
    const t = up?.contents?.[0];
    if (!t) return null;
    const title = typeof t.title === 'string' ? t.title : t.title?.text;
    if (!title) return null;
    return {
      title,
      artists: (t.artists || []).map((a) => a?.name).filter(Boolean),
      artistIds: (t.artists || []).map((a) => a?.id || a?.channel_id).filter(Boolean),
      album: t.album?.name || null,
      albumId: t.album?.id || null,
      year: t.album?.year || null,
      duration: typeof t.duration === 'number' ? t.duration : t.duration?.seconds || 0,
    };
  } catch (err) {
    console.error('[yt] watch meta failed:', err.message);
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* Single-track card (share links)                                     */
/* ------------------------------------------------------------------ */

export async function getTrackCard(videoId) {
  try {
    const meta = await getTrackWatchMeta(videoId);
    if (meta?.title) {
      return {
        id: videoId,
        source: 'yt',
        title: meta.title,
        artists: meta.artists || [],
        artistIds: meta.artistIds || [],
        album: meta.album || null,
        albumId: meta.albumId || null,
        duration: meta.duration || 0,
        thumb: pickThumbFromVideoId(videoId),
        explicit: false,
      };
    }
  } catch {
    /* fall through */
  }
  // oEmbed first: public, keyless, immune to player bot-checks
  try {
    const r = await safeFetch(
      `https://www.youtube.com/oembed?url=${encodeURIComponent('https://www.youtube.com/watch?v=' + videoId)}&format=json`,
      { timeout: 6000 },
    );
    if (r?.ok) {
      const j = await r.json();
      if (j.title) {
        return {
          id: videoId,
          source: 'yt',
          title: String(j.title),
          artists: j.author_name ? [String(j.author_name)] : [],
          album: null,
          duration: 0, // filled client-side from audio metadata on play
          thumb: j.thumbnail_url || pickThumbFromVideoId(videoId),
          explicit: false,
        };
      }
    }
  } catch {
    /* fall through */
  }
  try {
    const yt = await getYT();
    const info = await yt.music.getInfo(videoId);
    const b = info.basic_info || {};
    const author = b.author?.name || b.author || '';
    return {
      id: videoId,
      source: 'yt',
      title: b.title || 'Unknown',
      artists: author ? [author] : [],
      album: null,
      duration: b.duration || 0,
      thumb: pickThumb(b.thumbnails) || pickThumbFromVideoId(videoId),
      explicit: false,
    };
  } catch (err) {
    console.error('[yt] track card failed:', err.message);
    return null;
  }
}

function pickThumbFromVideoId(id) {
  return `https://i.ytimg.com/vi/${id}/hqdefault.jpg`;
}

/** Drop the Innertube session (fresh player cipher) — used when a client
 *  reports stale/403 stream URLs so retries don't reuse a dead cipher. */
export function resetSession() {
  ytPromise = null;
}

/* ------------------------------------------------------------------ */
/* Stream resolution (VISIONOS fast path + IOS fallback)               */
/* ------------------------------------------------------------------ */

/**
 * Resolve the best audio-only stream URL for a video id.
 * Tries each client until one returns playable streaming data.
 * @returns {{url:string, mime?:string, bitrate?:number, client:string}|null}
 */

const FAST_CLIENTS = [
  {
    name: 'VISIONOS',
    version: '1.02',
    id: '82',
    ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
  },
  {
    name: 'ANDROID_VR',
    version: '1.60.19',
    id: '28',
    ua: 'com.google.android.apps.youtube.vr.oculus/1.60.19 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip',
  },
];

const fastClientCooldown = new Map();

let cachedVisitorData = '';
let visitorDataFetchedAt = 0;
let visitorDataPromise = null;

/**
 * Fetches and caches a fresh YouTube visitorData token
 * so VISIONOS / ANDROID_VR player requests succeed immediately without LOGIN_REQUIRED / 403.
 */
export async function getVisitorData() {
  const now = Date.now();
  if (cachedVisitorData && now - visitorDataFetchedAt < 6 * 60 * 60_000) {
    return cachedVisitorData;
  }
  if (visitorDataPromise) return visitorDataPromise;

  visitorDataPromise = (async () => {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 2000);
      const res = await fetch('https://www.youtube.com/youtubei/v1/visitor_id?prettyPrint=false', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Youtube-Client-Name': '82',
          'X-Youtube-Client-Version': '1.02',
          'User-Agent': FAST_CLIENTS[0].ua,
        },
        body: JSON.stringify({
          context: {
            client: {
              clientName: 'VISIONOS',
              clientVersion: '1.02',
              hl: 'en',
              gl: 'US',
            },
          },
        }),
        signal: ctrl.signal,
      });
      clearTimeout(timer);
      if (res.ok) {
        const data = await res.json().catch(() => null);
        const id = data?.responseContext?.visitorData;
        if (id) {
          cachedVisitorData = id;
          visitorDataFetchedAt = Date.now();
          return id;
        }
      }
    } catch {}
    return cachedVisitorData || '';
  })().finally(() => {
    visitorDataPromise = null;
  });

  return visitorDataPromise;
}

/**
 * Tokenless Fast Audio Stream Resolver.
 * Races raw POST https://www.youtube.com/youtubei/v1/player?prettyPrint=false for VISIONOS and ANDROID_VR
 * with a cached X-Goog-Visitor-Id and 2,500ms timeout.
 */
export async function resolveFastAudio(videoId, preferOpus = false) {
  if (!/^[a-zA-Z0-9_-]{11}$/.test(videoId)) return null;

  const now = Date.now();
  const availableClients = FAST_CLIENTS.filter(
    (c) => (fastClientCooldown.get(`${c.name}:${videoId}`) || 0) < now
  );
  if (!availableClients.length) return null;

  const visitorData = await getVisitorData();

  const resolveClient = async (client) => {
    const key = `${client.name}:${videoId}`;
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 1800);

      const headers = {
        'Content-Type': 'application/json',
        'X-Youtube-Client-Name': client.id,
        'X-Youtube-Client-Version': client.version,
        'User-Agent': client.ua,
      };
      if (visitorData) headers['X-Goog-Visitor-Id'] = visitorData;

      const res = await fetch('https://www.youtube.com/youtubei/v1/player?prettyPrint=false', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          context: {
            client: {
              clientName: client.name,
              clientVersion: client.version,
              hl: 'en',
              gl: 'US',
              ...(visitorData ? { visitorData } : {}),
            },
          },
          videoId,
        }),
        signal: ctrl.signal,
      });
      clearTimeout(timer);

      if (!res.ok) {
        fastClientCooldown.set(key, Date.now() + 30_000);
        throw new Error(`HTTP ${res.status}`);
      }

      const data = await res.json();
      if (data.playabilityStatus?.status !== 'OK') {
        if (data.playabilityStatus?.status === 'LOGIN_REQUIRED') {
          cachedVisitorData = '';
          visitorDataFetchedAt = 0;
        }
        fastClientCooldown.set(key, Date.now() + 30_000);
        throw new Error(`Playability: ${data.playabilityStatus?.status}`);
      }

      const adaptive = data.streamingData?.adaptiveFormats || [];
      const audioFormats = adaptive.filter(
        (f) =>
          f.url &&
          f.mimeType?.includes('audio') &&
          !f.isAutoDubbed &&
          f.audioTrack?.audioIsDefault !== false &&
          !f.isDrc &&
          !/drc/i.test(f.qualityLabel || '')
      );

      if (!audioFormats.length) {
        fastClientCooldown.set(key, Date.now() + 10 * 60_000);
        throw new Error('No direct audio format');
      }

      const sorted = [...audioFormats].sort((a, b) => {
        if (preferOpus) {
          const isOpusA = a.itag === 251 || /opus|webm/i.test(a.mimeType || '');
          const isOpusB = b.itag === 251 || /opus|webm/i.test(b.mimeType || '');
          if (isOpusA !== isOpusB) return isOpusA ? -1 : 1;
        } else {
          // Prefer AAC itag 141 or 140
          const isAacA = a.itag === 141 || a.itag === 140 || /mp4a|mp4/i.test(a.mimeType || '');
          const isAacB = b.itag === 141 || b.itag === 140 || /mp4a|mp4/i.test(b.mimeType || '');
          if (isAacA !== isAacB) return isAacA ? -1 : 1;
        }
        return (b.bitrate || 0) - (a.bitrate || 0);
      });

      const chosen = sorted[0];
      if (!chosen?.url) {
        fastClientCooldown.set(key, Date.now() + 10 * 60_000);
        throw new Error('No valid stream url');
      }

      const isVideoCut = !isStudioAtvDetails(data.videoDetails);

      return {
        url: chosen.url,
        mime: chosen.mimeType?.split(';')[0] || (preferOpus ? 'audio/webm' : 'audio/mp4'),
        bitrate: chosen.bitrate || 130000,
        contentLength: chosen.contentLength ? Number(chosen.contentLength) : null,
        client: client.name,
        isVideoCut,
      };
    } catch (err) {
      fastClientCooldown.set(key, Date.now() + 10 * 60_000);
      throw err;
    }
  };

  return await Promise.any(availableClients.map(resolveClient)).catch(() => null);
}

function isStudioAtvDetails(vd) {
  const author = String(vd?.author || '');
  const desc = String(vd?.shortDescription || '').trim();
  const type = String(vd?.musicVideoType || '');
  return (
    type === 'MUSIC_VIDEO_TYPE_ATV' ||
    /\s-\s*topic$/i.test(author) ||
    /^Provided to YouTube by\b/i.test(desc)
  );
}

async function resolveIosFallbackAudio(videoId, preferOpus = false) {
  try {
    const yt = await getYT();
    const raw = await withTimeout(yt.actions.execute('/player', { videoId, client: 'IOS' }), 4000, null);
    if (raw?.data?.playabilityStatus?.status !== 'OK') return null;
    const adaptive = raw?.data?.streamingData?.adaptiveFormats || [];
    const audioFormats = adaptive.filter(
      (f) =>
        f.url &&
        f.mimeType?.includes('audio') &&
        !f.isAutoDubbed &&
        f.audioTrack?.audioIsDefault !== false &&
        !f.isDrc &&
        !/drc/i.test(f.qualityLabel || '')
    );
    if (!audioFormats.length) return null;
    const sorted = [...audioFormats].sort((a, b) => {
      if (preferOpus) {
        const isOpusA = a.itag === 251 || /opus|webm/i.test(a.mimeType || '');
        const isOpusB = b.itag === 251 || /opus|webm/i.test(b.mimeType || '');
        if (isOpusA !== isOpusB) return isOpusA ? -1 : 1;
      } else {
        const isAacA = a.itag === 141 || a.itag === 140 || /mp4a|mp4/i.test(a.mimeType || '');
        const isAacB = b.itag === 141 || b.itag === 140 || /mp4a|mp4/i.test(b.mimeType || '');
        if (isAacA !== isAacB) return isAacA ? -1 : 1;
      }
      return (b.bitrate || 0) - (a.bitrate || 0);
    });
    const chosen = sorted[0];
    if (!chosen?.url) return null;
    return {
      url: chosen.url,
      mime: chosen.mimeType?.split(';')[0] || 'audio/mp4',
      bitrate: chosen.bitrate || 130000,
      contentLength: chosen.contentLength ? Number(chosen.contentLength) : null,
      client: 'IOS',
      isVideoCut: !isStudioAtvDetails(raw.data.videoDetails),
    };
  } catch {
    return null;
  }
}

export async function resolveStream(videoId, { skipClients = [], preferOpus = false } = {}) {
  if (!/^[a-zA-Z0-9_-]{11}$/.test(videoId)) return null;

  // Race both working YouTube audio routes in parallel (VISIONOS direct + youtubei.js IOS)
  // so a slow/blocked primary never adds 4+ seconds before falling back.
  try {
    return await Promise.any([
      resolveFastAudio(videoId, preferOpus).then((r) => (r?.url ? r : Promise.reject(new Error('no_visionos')))),
      resolveIosFallbackAudio(videoId, preferOpus).then((r) => (r?.url ? r : Promise.reject(new Error('no_ios')))),
    ]);
  } catch {
    return null;
  }
}

const mvResolveCache = new Map();

function normSequel(str) {
  if (!str) return '';
  return str
    .toLowerCase()
    .replace(/\biv\b/g, '4')
    .replace(/\biii\b/g, '3')
    .replace(/\bii\b/g, '2')
    .replace(/\bi\b/g, '1')
    .replace(/[^\w\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function detectPart(str) {
  if (!str) return null;
  const s = normSequel(str);
  // 1. Explicit Part / Pt / Vol / Chapter
  const m = s.match(/(?:part|pt|vol|volume|chapter)\s*([0-9]+)/);
  if (m) return parseInt(m[1], 10);
  // 2. Sequel number after franchise word: e.g. "awarapan 2", "hate story 4", "dhoom 3"
  const m2 = s.match(/\b[a-z]{3,}\s+([2-9])\b/);
  if (m2) return parseInt(m2[1], 10);
  // 3. Keywords indicating continuation or sequel 2
  if (/\b(?:continues|continuation|new version|returns|reloaded|reboot)\b/.test(s)) return 2;
  return null;
}

// 1. Hard-rejected keywords (no live, TV/late-night shows, radio sessions, lyrics, fan-made/edits, audio-only, interviews)
const BANNED_RE =
  /\b(live|concert|unplugged|acoustic|session|performance|performs|tour|festival|jimmy\s*kimmel|jimmy\s*fallon|tonight\s*show|stephen\s*colbert|late\s*show|late\s*night|seth\s*meyers|james\s*corden|graham\s*norton|snl|saturday\s*night\s*live|tiny\s*desk|npr\s*music|colors\s*show|bbc\s*radio|live\s*lounge|iheartradio|siriusxm|vevo\s*lift|genius|open\s*mic|on\s*air|lyrical|lyric\s*-?\s*video|lyrics\s*-?\s*video|lyric|lyrics|with\s*lyrics|official\s*lyric|full\s*lyric|sub\s*espa[nñ]ol|eng\s*sub|sub\s*eng|subtitled|color\s*coded|han\s*rom\s*eng|audio|official\s*audio|full\s*audio|visualizer|visualiser|motion\s*poster|canvas|montage|recap|highlights?|outtakes?|bloopers?|unseen|fan\s*made|fanmade|fan\s*club|officials|edit|status|whatsapp|shorts|#shorts|teaser|trailer|promo|making|making\s*of|bts|behind\s*the\s*scenes|reaction|cover|karaoke|instrumental|vocals?\s*only|acapella|acappella|backing\s*track|stems?|8d|slowed|reverb|sped\s*up|lofi|lo-fi|mashup|jukebox|remix|dj\s*mix|interview|talk\s*show|podcast|q&a|vlog|speech|documentary|review|tutorial|dance\s*practice|choreography|audition|in\s*room|singing|jamming|rehearsal|practice|casual|at\s*home|home\s*video|room\s*recording|homerecording|selfie|snippet|preview|tribute|7clouds|syrebralvibes|cloudkid|unique\s*vibes|shadow\s*music)\b/i;
const BANNED_ALL_RE = new RegExp(BANNED_RE.source, 'gi');

function hasBannedMvKeyword(text, srcText = '') {
  if (!text) return false;
  if (isBlacklisted(text)) return true;
  const normSrc = String(srcText || '').toLowerCase();
  for (const m of String(text).matchAll(BANNED_ALL_RE)) {
    const kw = m[0].toLowerCase().trim();
    const escaped = kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const inSrc = /^\w/.test(kw) && /\w$/.test(kw)
      ? new RegExp(`\\b${escaped}\\b`, 'i').test(normSrc)
      : normSrc.includes(kw);
    if (!inSrc) return true;
  }
  return false;
}

// 2. Trusted official Indian & global label channels (blocks fan-made re-uploads)
const INDIAN_LABELS_RE =
  /\b(t-series|sony\s*music|zee\s*music|yrf|yash\s*raj|saregama|tips\s*official|tips\s*films|venus|shemaroo|speed\s*records|white\s*hill|eros\s*now|ultra\s*bollywood|ishtar\s*music|junglee\s*music|aditya\s*music|lahari\s*music|think\s*music|muzik247|desi\s*music\s*factory|vyrl|panorama\s*music|times\s*music|gaane\s*sune\s*ansune|bollywood\s*classics|goldmines|dharma|red\s*chillies|vishesh\s*films|fox\s*star|viacom18|pen\s*movies|balaji\s*motion|utv\s*motion|nadiadwala)\b/i;

const GLOBAL_LABELS_RE =
  /\b(atlantic|interscope|republic|columbia|warner|universal|def\s*jam|rca\s*records|capitol|island\s*records|epic\s*records|fueled\s*by\s*ramen|monstercat|spinnin|ultra\s*records|hybe|jyp|smtown|yg\s*entertainment|xl\s*recordings|beggars|domino|sub\s*pop|matador|4ad|virgin\s*records|emi|geffen|polydor|parlophone)\b/i;

const ROMAN_MAP = { i: '1', ii: '2', iii: '3', iv: '4', v: '5', vi: '6', vii: '7', viii: '8', ix: '9', x: '10' };
const ROMAN = { ii: '2', iii: '3', iv: '4', v: '5', vi: '6' };

const tokens = (s = '') =>
  s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\$/g, 's')
    .replace(/\bi\s+am\b/g, 'im')
    .replace(/['’‘`]/g, '')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter(Boolean);

/** Same as tokens(), but canonicalizes standalone Roman numerals (ii↔2, iv↔4, etc.) for album/franchise matching. */
const canonTokens = (s = '') => tokens(s).map((t) => ROMAN_MAP[t] || t);

function sequelNumbers(s = '', cleanArtist = '') {
  const out = new Set();
  let norm = s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (cleanArtist) {
    for (const part of cleanArtist.split(/[,;&/]|(?:\b(?:feat|ft|with|and)\b)/i)) {
      const a = part.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
      if (a.length >= 2) norm = norm.split(a).join(' ');
    }
  }

  for (const m of norm.matchAll(/\b(?:part|pt|vol|volume|chapter)\s*([0-9]{1,2})\b/g)) {
    out.add(m[1]);
  }
  for (const m of norm.matchAll(/\b[a-z]{3,}\s+([2-9])\b/g)) {
    out.add(m[1]);
  }
  for (const t of norm.split(/\s+/)) {
    if (ROMAN[t]) out.add(ROMAN[t]);
  }
  return out;
}

function sameSequel(src, cand, cleanArtist = '', album = '') {
  // Strip bracketed film/edition packaging AND the canonicalized album/franchise phrase
  // (e.g. "Hate Story IV" === "hate story 4", even inside `Song (From "Hate Story Iv")`)
  // so a film sequel number is never mistaken for a song sequel.
  const srcToks = tokens(src).filter((w) => w.length > 1);
  const albInfo = extractAlbumIdentity(album, srcToks);
  const rawBare = String(album || '')
    .replace(/\(.*?\)|\[.*?\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const stripPackaging = (str) => {
    let s = String(str || '')
      .replace(/\((?:[^)]*\b)?(?:from|ost|soundtrack|motion\s+picture|official|video|music|remaster(?:ed)?|deluxe|edition)[^)]*\)/gi, ' ')
      .replace(/\[(?:[^\]]*\b)?(?:from|ost|soundtrack|motion\s+picture|official|video|music|remaster(?:ed)?|deluxe|edition)[^\]]*\]/gi, ' ');
    let norm = canonTokens(s).join(' ');
    if (albInfo.hasDistinctAlbum && albInfo.phrase.length >= 3) {
      const escapedPhrase = albInfo.phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      norm = norm.replace(new RegExp(`\\b${escapedPhrase}\\b`, 'gi'), ' ');
    }
    if (rawBare.length >= 3) {
      const escapedBare = canonTokens(rawBare).join(' ').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (escapedBare.length >= 3) {
        norm = norm.replace(new RegExp(`\\b${escapedBare}\\b`, 'gi'), ' ');
      }
    }
    return norm;
  };
  const a = sequelNumbers(stripPackaging(src), cleanArtist);
  const b = sequelNumbers(stripPackaging(cand), cleanArtist);
  if (a.size !== b.size) return false;
  for (const n of a) if (!b.has(n)) return false;
  return true;
}

function isOfficialChannel(channel, cleanArtist, isVerifiedArtist = false) {
  const ch = channel.toLowerCase().trim();
  if (!ch || /-\s*topic$/.test(ch)) return null; // never pick auto-generated audio Topic channels
  if (/\b(fan|unofficial|reupload|archive|lyrics?|club|youtube\s*vevo)\b/i.test(ch)) return null;

  // Priority 1: Label authority (major record labels are the primary owners of official video songs)
  if (INDIAN_LABELS_RE.test(ch)) return 'indian_label';
  if (GLOBAL_LABELS_RE.test(ch)) return 'global_label';

  const normAlpha = (s) =>
    String(s || '')
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/\$/g, 's')
      .replace(/[^a-z0-9]/g, '');

  const chAlpha = normAlpha(ch);

  // Split multi-artist strings (e.g. "Adele", "Arijit Singh, Pritam", "The Weeknd & Daft Punk")
  const individualArtists = (cleanArtist || '')
    .split(/[,;&/]|(?:\b(?:feat|ft|with|and)\b)/i)
    .map((a) => a.trim())
    .filter(Boolean);

  for (const artist of individualArtists) {
    const artistAlpha = normAlpha(artist);
    if (!artistAlpha) continue;

    // Strict Vevo check: `<artist>vevo` / `<artist>officialvevo` / `official<artist>vevo` / `atvevo` / `onvevo`
    if (
      chAlpha === `${artistAlpha}vevo` ||
      chAlpha === `${artistAlpha}officialvevo` ||
      chAlpha === `official${artistAlpha}vevo` ||
      chAlpha === `${artistAlpha}atvevo` ||
      chAlpha === `${artistAlpha}onvevo`
    ) {
      return 'vevo';
    }

    // Direct channel match (exact or `<artist>official` / `official<artist>` / `<artist>music`)
    if (
      chAlpha === artistAlpha ||
      chAlpha === `${artistAlpha}official` ||
      chAlpha === `official${artistAlpha}` ||
      chAlpha === `${artistAlpha}music` ||
      (isVerifiedArtist && artistAlpha.length >= 4 && chAlpha.includes(artistAlpha))
    ) {
      return 'artist';
    }
  }

  if (isVerifiedArtist) return 'verified';

  return null; // anything else (fan channels, random uploaders) -> rejected
}

const ARTIST_STOPWORDS = new Set(['the', 'and', 'for', 'with', 'feat', 'ft', 'dj', 'mr', 'ms', 'mc', 'dr']);

const ALBUM_GENERIC_RE = /\b(?:original|motion|picture|soundtrack|ost|from|the|single|ep|album|deluxe|edition|version|remaster(?:ed)?|new|title|track|song|film)\b/gi;

function extractAlbumIdentity(album = '', titleWords = []) {
  let source = String(album || '').trim();
  // If a single's album field is `Song Title (From "Hate Story Iv")`, pull out the real franchise inside `From ...`.
  const fromMatch = source.match(/(?:\(|\[|\b)from\s+["'“”‘’]?([^)"'\]“”‘’]+)["'“”‘’]?/i);
  if (fromMatch && fromMatch[1] && fromMatch[1].trim().length >= 3) {
    source = fromMatch[1].trim();
  }
  const cleaned = source
    .replace(/\([^)]*\)/g, (m) => m.replace(ALBUM_GENERIC_RE, ' '))
    .replace(/\[[^\]]*\]/g, (m) => m.replace(ALBUM_GENERIC_RE, ' '))
    .replace(ALBUM_GENERIC_RE, ' ');
  const titleSet = new Set(titleWords.map((t) => ROMAN_MAP[t] || t));
  const rawTokens = canonTokens(cleaned).filter((w) => !ARTIST_STOPWORDS.has(w) && !titleSet.has(w));
  const meaningful = rawTokens.filter((w) => w.length >= 3 || /^\d{1,2}$/.test(w) || /^(?:19|20)\d{2}$/.test(w));
  const numbers = meaningful.filter((w) => /^\d{1,2}$/.test(w));
  const phrase = rawTokens.join(' ').trim();
  const hasDistinctAlbum =
    meaningful.length > 0 && !(meaningful.length === 1 && meaningful[0].length < 4 && !/^\d+$/.test(meaningful[0]));
  return { words: meaningful, numbers, phrase, hasDistinctAlbum };
}

/**
 * Returns { tier, score }:
 *   tier  1 = exact/complete album/franchise match (including Roman↔Arabic sequel number!)
 *   tier  0 = no distinct album constraint (or partial neutral)
 *   tier -1 = clear album/sequel mismatch (e.g. "Awarapan" vs "Awarapan 2", or 2005 original vs "Hate Story 4")
 */
function albumMatchInfo(candText, albumInfo) {
  if (!albumInfo?.hasDistinctAlbum) return { tier: 0, score: 0 };
  const cToks = canonTokens(candText);
  const candSet = new Set(cToks);
  const candPhrase = cToks.join(' ');
  const matched = albumInfo.words.filter((w) => candSet.has(w));
  const allNumsMatch = albumInfo.numbers.every((n) => candSet.has(n));

  if (albumInfo.phrase.length >= 4 && candPhrase.includes(albumInfo.phrase) && allNumsMatch) {
    return { tier: 1, score: 140 };
  }
  if (matched.length === albumInfo.words.length && allNumsMatch) {
    return { tier: 1, score: 120 };
  }
  if (albumInfo.words.length >= 2 && matched.length >= albumInfo.words.length - 1 && allNumsMatch) {
    return { tier: 1, score: 85 };
  }
  return { tier: -1, score: -240 };
}

function albumMatchScore(candText, albumInfo) {
  return albumMatchInfo(candText, albumInfo).score;
}

export function pickBestMusicVideo(candidates, { cleanTitle, cleanArtist, album = '', artistIds = [], targetDuration = 0, returnAll = false }) {
  const titleWords = tokens(cleanTitle).filter((w) => w.length > 1);
  const primaryArtist = (cleanArtist || '').split(/,|&|\bfeat\.?\b|\bft\.?\b/i)[0].trim();
  const primaryArtistWords = tokens(primaryArtist).filter((w) => w.length >= 3 && !ARTIST_STOPWORDS.has(w));
  const artistWords = tokens(cleanArtist).filter((w) => w.length >= 3 && !ARTIST_STOPWORDS.has(w));
  const albumInfo = extractAlbumIdentity(album, titleWords);
  const albumWords = albumInfo.words;
  const linkedArtistIds = new Set((artistIds || []).filter(Boolean));
  const srcText = `${cleanTitle} ${album}`;
  const normCleanTitle = tokens(cleanTitle).join(' ');
  const normCleanArtist = tokens(cleanArtist).join(' ');

  if (!titleWords.length) return null;

  const valid = [];

  for (const v of candidates) {
    const rawTitle = (v?.title?.text || v?.title || '').trim();
    const channel = (v?.author?.name || v?.author?.text || v?.channel || v?.author || '').trim();
    const duration = Number(v?.duration?.seconds || v?.duration || 0);
    if (!rawTitle || !channel) continue;

    // A. Reject banned types (live, lyrics, fan-made, remix, interview, etc.) unless the song itself has that word.
    // Exceptions (only from official artist/Vevo/label/OMV/verified-OAC channels, penalized so real MVs always win):
    //   1. "Official (Music) Video" carrying only `live`/`tour`.
    //   2. Official "(Exclusive/Official) Performance Video" when no standard MV exists (e.g. LISA's "MONEY").
    //   3. Official "(Visualizer)" uploads when no full music video exists (e.g. LISA's "Christmas Came Early").
    const isYtMusicOmv = v?._ytMusicOmv === true;
    const isExplicitOfficialVideo = /\bofficial\s*(?:music\s*)?video\b|\bofficial\s*mv\b/i.test(rawTitle);
    const isExplicitPerfVideo = /\b(?:exclusive|official)\s+(?:music\s+)?performance\s+video\b|\bperformance\s+video\b/i.test(rawTitle);
    let isOfficialLiveVideo = false;
    let isOfficialPerfVideo = false;
    let isOfficialVisualizer = false;
    if (hasBannedMvKeyword(rawTitle, srcText)) {
      const nonLiveSrc = `${srcText} live tour`;
      const nonPerfSrc = `${srcText} performance`;
      const nonVisSrc = `${srcText} visualizer visualiser`;
      if (isExplicitOfficialVideo && !hasBannedMvKeyword(rawTitle, nonLiveSrc)) {
        isOfficialLiveVideo = true;
      } else if (isExplicitPerfVideo && !hasBannedMvKeyword(rawTitle, nonPerfSrc)) {
        isOfficialPerfVideo = true;
      } else if (!hasBannedMvKeyword(rawTitle, nonVisSrc)) {
        isOfficialVisualizer = true;
      } else {
        continue;
      }
    }

    // Reject auto-generated YouTube "- Topic" audio-only tracks (static album art, never an MV)
    if (/\s-\s*topic$/i.test(channel)) continue;
    // Reject if channel has banned keywords (like "Live Concerts"), unless YTM explicitly marked it as an OMV
    // (e.g. Cole Bennett's "Lyrical Lemonade" channel hosts official OMVs like Eminem's "Godzilla").
    if (!isYtMusicOmv && hasBannedMvKeyword(channel)) continue;

    // B. Duration sanity (blocks shorts/teasers while allowing 2-min Bollywood video cuts & cinematic MV intros/outros)
    if (duration > 0) {
      if (duration < 60 || duration > 720) continue;
      if (targetDuration > 0) {
        const minDur = Math.max(90, Math.round(targetDuration * 0.35));
        const maxDur = Math.min(720, Math.round(targetDuration * 1.65 + 110));
        if (duration < minDur || duration > maxDur) continue;
      }
    }

    // C. Sequel lock on song title (never compare album sequel numbers against MV title)
    if (!sameSequel(cleanTitle, rawTitle, cleanArtist, album)) continue;

    // D. Song title precision check (allows official MVs with movie/cast/label credits when exact title phrase matches)
    // Strip "(Featured in ...)" / "(From ...)" so a parenthetical album/film name never impersonates the song title
    // (e.g. "Leave With Me (Featured in Always Lalisa)" must NOT match the song "LALISA").
    const titleForHits = rawTitle.replace(/\((?:featured\s+in|from)\b[^)]*\)|\[(?:featured\s+in|from)\b[^\]]*\]/gi, ' ');
    const strippedTitle = rawTitle
      .replace(/\(.*?\)|\[.*?\]/g, ' ')
      .replace(/\b(?:official|music|video|full|song|mv|4k|8k|hd|uhd|2160p|4320p|remastered|feat\.?|ft\.?)\b/gi, ' ');
    const candTokens = tokens(strippedTitle);
    const candWords = new Set(tokens(titleForHits));
    const hits = titleWords.filter((w) => candWords.has(w)).length;
    const minRatio = titleWords.length <= 3 ? 1.0 : 0.85;
    if (hits / titleWords.length < minRatio) continue;

    // For pipe-delimited titles ("Song Name | Movie | Singer"), the song's title words must appear
    // in the primary title segment (not solely inside a movie/album name after `|`).
    let primarySeg = rawTitle;
    if (rawTitle.includes('|')) {
      const segments = rawTitle.split('|').map((s) => s.trim()).filter(Boolean);
      const COLLAB_TOKENS = new Set(['x', 'ft', 'feat', 'and', 'with', 'vs']);
      const firstSegWords = tokens(segments[0] || '').filter((w) => !COLLAB_TOKENS.has(w));
      const firstIsArtist = artistWords.length > 0 && firstSegWords.length > 0 && firstSegWords.every((w) => artistWords.includes(w));
      primarySeg = firstIsArtist && segments[1] ? segments[1] : segments[0] || '';
      const titleSegWords = new Set(tokens(primarySeg));
      const segHits = titleWords.filter((w) => titleSegWords.has(w)).length;
      if (segHits / titleWords.length < minRatio) continue;
    }

    const knownWords = new Set([...titleWords, ...artistWords, ...albumWords]);
    const extraTokens = candTokens.filter((w) => w.length > 1 && !knownWords.has(w));
    const coreCleanTitle = normCleanTitle.replace(/\s+\b(?:version|edit|reprise)\b$/i, '').trim();
    const candPhrase = candTokens.join(' ');
    // Also check the primary segment with parentheses/brackets unwrapped (not deleted),
    // so e.g. "Daddy Cool - KING Version" matches "Daddy Cool (KING Version) | Cast | Label".
    const unwrappedPrimaryPhrase = tokens(
      primarySeg.replace(/[()[\]]/g, ' ').replace(/\b(?:official|music|video|full|song|mv|4k|8k|hd|uhd|2160p|4320p|remastered|feat\.?|ft\.?)\b/gi, ' '),
    ).join(' ');
    const hasExactPhrase =
      (normCleanTitle.length >= 3 && (candPhrase.includes(normCleanTitle) || unwrappedPrimaryPhrase.includes(normCleanTitle))) ||
      (coreCleanTitle.length >= 3 && (candPhrase.includes(coreCleanTitle) || unwrappedPrimaryPhrase.includes(coreCleanTitle)));
    // Reject only if there's NO exact title phrase AND it's NOT a YouTube Music OMV AND it has many unrelated words
    if (!isYtMusicOmv && !hasExactPhrase && extraTokens.length > Math.max(3, titleWords.length)) continue;

    // E. Official channel ONLY (linked artist channel ID, YouTube Music OMV, Vevo, artist's own/verified channel, or official labels)
    const candChannelId = v?.author?.id || v?.channelId || '';
    const isLinkedArtistId = Boolean(candChannelId && linkedArtistIds.has(candChannelId));
    const isVerifiedArtist = Boolean(v?.author?.is_verified_artist || v?.author?.is_verified);
    const isOacOnly = Boolean(v?.author?.is_verified_artist);
    const authority =
      (isLinkedArtistId ? 'artist' : null) ||
      isOfficialChannel(channel, cleanArtist, isVerifiedArtist) ||
      (isYtMusicOmv ? 'ytmusic_omv' : null) ||
      (isVerifiedArtist ? 'verified' : null);
    if (!authority) continue;
    if (
      isOfficialLiveVideo &&
      authority !== 'artist' &&
      authority !== 'vevo' &&
      authority !== 'indian_label' &&
      authority !== 'global_label'
    ) {
      continue;
    }
    if (
      isOfficialPerfVideo &&
      authority !== 'artist' &&
      authority !== 'vevo' &&
      authority !== 'indian_label' &&
      authority !== 'global_label' &&
      authority !== 'ytmusic_omv' &&
      !(authority === 'verified' && isOacOnly)
    ) {
      continue;
    }
    if (
      isOfficialVisualizer &&
      authority !== 'artist' &&
      authority !== 'vevo' &&
      authority !== 'indian_label' &&
      authority !== 'global_label' &&
      authority !== 'ytmusic_omv'
    ) {
      continue;
    }

    // For label or generic verified channels, confirm primary artist OR >=2 artist tokens OR album appears in title/artists
    if (authority === 'indian_label' || authority === 'global_label' || authority === 'verified' || authority === 'ytmusic_omv') {
      const candText = `${rawTitle} ${(v?.artists || []).join(' ')} ${channel}`;
      const candTokenSet = new Set(tokens(candText));
      const normRaw = tokens(candText).join(' ');
      const hasFullArtist = normCleanArtist.length >= 3 && normRaw.includes(normCleanArtist);
      const hasPrimaryArtist = primaryArtistWords.length > 0 && primaryArtistWords.every((w) => candTokenSet.has(w));
      const matchedArtistCount = artistWords.filter((w) => candTokenSet.has(w)).length;
      const hasArtistTokens = hasPrimaryArtist || (artistWords.length > 0 && matchedArtistCount >= Math.min(2, artistWords.length));
      const hasAlbum = albumWords.length > 0 && albumWords.every((w) => candTokenSet.has(w));
      if (!hasFullArtist && !hasArtistTokens && !hasAlbum) continue;
    }

    // --- Step 2: Google-style authority + album + relevance ranking ---
    let rank = 0;

    if (isYtMusicOmv) rank += 90;
    if (isLinkedArtistId) rank += 50;
    if (hasExactPhrase) rank += 30;
    if (extraTokens.length === 0) rank += 20;

    // Match album/franchise strictly against the VIDEO TITLE (never description cross-promo links!)
    const albumMeta = albumMatchInfo(rawTitle, albumInfo);
    if (albumMeta.score > 0) rank += albumMeta.score;
    else if (albumMeta.score < 0) rank += albumMeta.score;

    // Prefer 8K / 4K remasters
    if (/\b(8k|4320p)\b/i.test(rawTitle)) rank += 35;
    else if (/\b(4k|2160p|uhd|remastered)\b/i.test(rawTitle)) rank += 25;

    // Prefer explicit music video labels
    if (/\bofficial\s*(music\s*)?video\b|\bofficial\s*mv\b/i.test(rawTitle)) rank += 40;
    else if (/\bfull\s*video\s*song\b|\bofficial\s*video\s*song\b/i.test(rawTitle)) rank += 35;
    else if (/\bfull\s*video\b|\bvideo\s*song\b/i.test(rawTitle)) rank += 25;

    // Channel authority tie-breaker
    if (authority === 'ytmusic_omv') rank += 45;
    else if (authority === 'vevo') rank += 40;
    else if (authority === 'artist') rank += 35;
    else if (authority === 'indian_label') rank += 35;
    else if (authority === 'global_label') rank += 30;
    else if (authority === 'verified') rank += 20;

    // Gaussian duration proximity kernel (prefers Full Video over short cuts while still allowing official cuts)
    if (duration > 0 && targetDuration > 0) {
      const diff = duration - targetDuration;
      rank += Math.round(28 * Math.exp(-(diff * diff) / (2 * 45 * 45)));
    }

    // View-count authority bonus: genuine high-view official MVs outrank low-view 4K re-uploads.
    // Album/franchise tier is still sorted strictly first, so sequels/remakes are never overridden.
    const views = Number(v.view_count || v.views || 0);
    if (views >= 100_000) {
      rank += Math.min(48, Math.round(Math.log10(views / 10_000) * 14));
    }

    // Studio official MVs must always outrank an "Official Video - Live from Tour", "Performance Video", or "(Visualizer)" release
    if (isOfficialLiveVideo) rank -= 120;
    if (isOfficialPerfVideo) rank -= 95;
    if (isOfficialVisualizer) rank -= 130;

    const albTier = albumMatchInfo(rawTitle, albumInfo).tier;
    valid.push({ video: v, rank, albTier });
  }

  if (!valid.length) return returnAll ? [] : null; // No official MV found -> stay as-is
  // Lexicographic sort: album/franchise tier first (never let legacy 2005/2007 hits override an explicit remake/sequel!)
  valid.sort((a, b) => (b.albTier - a.albTier) || (b.rank - a.rank));
  return returnAll ? valid.map((v) => v.video) : valid[0].video;
}

export async function resolveMusicVideo(title, artist, songVideoId, opts = {}) {
  const rawAlbum = String(opts.album || '').trim();
  let artistIds = Array.isArray(opts.artistIds) ? opts.artistIds.filter(Boolean) : [];
  let targetDuration = parseFloat(opts.duration || '0') > 0 ? parseFloat(opts.duration || '0') : 0;

  const cleanArtist = (artist || '')
    .replace(/\(.*?\)/g, '')
    .replace(/\[.*?\]/g, '')
    .replace(/feat\..*$/i, '')
    .replace(/ft\..*$/i, '')
    .trim();

  const cleanTitle = searchableTitle((title || '').replace(/[-–—]+/g, ' '), cleanArtist) || (title || '').trim();
  // Also extract franchise/movie from single titles like `Aashiq Banaya Aapne (From "Hate Story Iv")` even if `album` is empty!
  const titleFromMatch = String(title || '').match(/(?:\(|\[|\b)from\s+["'“”‘’]?([^)"'\]“”‘’]+)["'“”‘’]?/i);
  let album = rawAlbum || (titleFromMatch?.[1]?.trim() || '');

  // Always include songVideoId in cache key when present so same-title songs from different albums
  // (e.g. "O Meri Jaan" Life In A Metro vs Tum Mile) never collide in cache.
  const idCacheKey = songVideoId && /^[\w-]{11}$/.test(songVideoId) ? songVideoId : '';
  const buildCacheKey = (alb, dur) => {
    const tWords = tokens(cleanTitle).filter((w) => w.length > 1);
    const albInfo = extractAlbumIdentity(alb, tWords);
    const searchAlb = albInfo.hasDistinctAlbum ? albInfo.phrase : '';
    return [idCacheKey, cleanTitle, cleanArtist, searchAlb || alb, dur ? Math.round(dur) : ''].join('|').toLowerCase();
  };

  let queryKey = buildCacheKey(album, targetDuration);
  // Stale 6-hour MV cache removed per request so algorithm updates take effect immediately.
  try {
    const yt = await getYT();

    // Tier 0: Direct /next lookup extracts authoritative album, linked artistIds, duration AND any OMV counterpartRenderer.
    const fetchNextMeta = () =>
      idCacheKey
        ? withTimeout(
            yt.actions.execute('/next', { videoId: idCacheKey, client: 'YTMUSIC', parse: false }),
            2_500,
            null,
          )
            .then((res) => {
              const wrappers = collectRenderers(res?.data, 'playlistPanelVideoWrapperRenderer');
              let counterpartId = null;
              for (const w of wrappers) {
                const cp = w?.counterpart?.[0]?.counterpartRenderer?.playlistPanelVideoRenderer;
                const cpId = cp?.videoId;
                const cpType =
                  cp?.navigationEndpoint?.watchEndpoint?.watchEndpointMusicSupportedConfigs?.watchEndpointMusicConfig
                    ?.musicVideoType;
                if (cpId && cpId !== idCacheKey && (!cpType || cpType === 'MUSIC_VIDEO_TYPE_OMV')) {
                  counterpartId = cpId;
                  break;
                }
              }
              const primary =
                wrappers[0]?.primaryRenderer?.playlistPanelVideoRenderer ||
                collectRenderers(res?.data, 'playlistPanelVideoRenderer')[0];
              let nextAlbum = '';
              const nextArtistIds = [];
              for (const run of primary?.longBylineText?.runs || []) {
                const ep = run?.navigationEndpoint?.browseEndpoint;
                const pt = String(ep?.browseEndpointContextSupportedConfigs?.browseEndpointContextMusicConfig?.pageType || '').toUpperCase();
                if (!nextAlbum && (pt.includes('ALBUM') || ep?.browseId?.startsWith('MPRE'))) {
                  nextAlbum = String(run?.text || '').trim();
                } else if (ep?.browseId && (pt.includes('ARTIST') || ep.browseId.startsWith('UC'))) {
                  nextArtistIds.push(ep.browseId);
                }
              }
              const lenStr = primary?.lengthText?.runs?.[0]?.text || '';
              const nextDuration = lenStr ? parseDuration(lenStr) : 0;
              return { counterpartId, nextAlbum, nextArtistIds, nextDuration };
            })
            .catch(() => ({ counterpartId: null, nextAlbum: '', nextArtistIds: [], nextDuration: 0 }))
        : Promise.resolve({ counterpartId: null, nextAlbum: '', nextArtistIds: [], nextDuration: 0 });

    // If caller didn't supply album/duration/artistIds (e.g. played from typeahead), fetch /next FIRST
    // so album disambiguation ("Life In A Metro" vs "Tum Mile") uses the track's real YTMusic album!
    let nextMeta = null;
    if (idCacheKey && (!album || !artistIds.length || !targetDuration)) {
      nextMeta = await fetchNextMeta();
      if (!album && nextMeta.nextAlbum) album = nextMeta.nextAlbum;
      if (!artistIds.length && nextMeta.nextArtistIds.length) artistIds = nextMeta.nextArtistIds;
      if (!targetDuration && nextMeta.nextDuration > 0) targetDuration = nextMeta.nextDuration;
      queryKey = buildCacheKey(album, targetDuration);
    }

    const titleWordsForAlb = tokens(cleanTitle).filter((w) => w.length > 1);
    const canonAlbumInfo = extractAlbumIdentity(album, titleWordsForAlb);
    const searchAlbum = canonAlbumInfo.hasDistinctAlbum ? canonAlbumInfo.phrase : '';

    // Tier 1: YouTube Music's Videos filter shelf (OMV) + Tier 2: Google-style YouTube official MV queries
    const primaryArtist = cleanArtist.split(/,|&|\bfeat\.?\b|\bft\.?\b/i)[0].trim() || cleanArtist;
    const ytMusicPromise = searchVideos(`"${cleanTitle}" ${primaryArtist}`.trim(), 8).catch(() => []);
    const queries = [
      searchAlbum
        ? `${cleanTitle} ${searchAlbum} official video`.trim()
        : `${primaryArtist} ${cleanTitle} official music video`.trim(),
      `${primaryArtist} ${cleanTitle} official music video`.trim(),
    ];

    const [resolvedNext, ytmVideos, ...settled] = await Promise.all([
      nextMeta ? Promise.resolve(nextMeta) : fetchNextMeta(),
      ytMusicPromise,
      ...queries.map((q) => yt.search(q, { type: 'video' }).catch(() => null)),
    ]);
    const counterpartId = resolvedNext?.counterpartId || null;

    const counterpartCandidate =
      counterpartId && (!songVideoId || counterpartId !== songVideoId)
        ? [{ id: counterpartId, _ytMusicOmv: true }]
        : [];

    const deduped = new Map();
    for (const v of ytmVideos || []) {
      if (v?.musicVideoType === 'MUSIC_VIDEO_TYPE_UGC') continue; // skip fan/UGC uploads from YTM Videos shelf
      if (v?.id && !deduped.has(v.id)) {
        deduped.set(v.id, {
          id: v.id,
          title: v.title,
          channel: (v.artists || []).join(', ') || v.channel || '',
          artists: v.artists || [],
          duration: v.duration || 0,
          _ytMusicOmv: v.musicVideoType === 'MUSIC_VIDEO_TYPE_OMV',
        });
      }
    }
    for (const r of settled) {
      for (const v of r?.videos || []) {
        const id = v?.id;
        if (!id) continue;
        const prev = deduped.get(id);
        if (!prev) {
          deduped.set(id, v);
        } else if (prev._ytMusicOmv && !v._ytMusicOmv) {
          // Keep YTM's OMV flag while copying plain fields from YT Search's Video class instance
          // (never object-spread a youtubei.js Video instance — its `id`/`duration` are prototype getters).
          const rawViews = String(v?.view_count?.text || v?.view_count || '').replace(/[^\d]/g, '');
          deduped.set(id, {
            id,
            title: v?.title?.text || v?.title || prev.title,
            channel: v?.author?.name || v?.author?.text || prev.channel || '',
            channelId: v?.author?.id || '',
            author: v?.author
              ? {
                  id: v.author.id || '',
                  name: v.author.name || v.author.text || '',
                  is_verified_artist: Boolean(v.author.is_verified_artist),
                  is_verified: Boolean(v.author.is_verified),
                }
              : undefined,
            artists: prev.artists || v?.artists || [],
            duration: Number(v?.duration?.seconds || v?.duration || prev.duration || 0),
            view_count: rawViews ? Number(rawViews) : 0,
            _ytMusicOmv: true,
          });
        }
      }
    }

    const ranked = pickBestMusicVideo([...deduped.values()], {
      cleanTitle,
      cleanArtist,
      album,
      artistIds,
      targetDuration,
      returnAll: true,
    });

    // Include up to 2 top official-channel search hits whose search snippet title may have been
    // auto-translated by YouTube (e.g. Hindi ↔ English), so getBasicInfo can read their real title.
    const topIds = new Set((ranked || []).map((c) => c?.id).filter(Boolean));
    const translatedFallback = [];
    for (const r of settled) {
      for (const v of (r?.videos || []).slice(0, 3)) {
        if (!v?.id || topIds.has(v.id)) continue;
        const ch = (v?.author?.name || v?.author?.text || v?.channel || '').trim();
        const dur = Number(v?.duration?.seconds || v?.duration || 0);
        const isOac = Boolean(v?.author?.is_verified_artist || v?.author?.is_verified);
        if (!ch || !isOfficialChannel(ch, cleanArtist, isOac)) continue;
        if (dur > 0 && (dur < 60 || dur > 720)) continue;
        if (hasBannedMvKeyword(v?.title?.text || v?.title || '', `${cleanTitle} ${album}`) || hasBannedMvKeyword(ch)) continue;
        topIds.add(v.id);
        translatedFallback.push(v);
        if (translatedFallback.length >= 2) break;
      }
      if (translatedFallback.length >= 2) break;
    }

    // Double-check top 5 candidates (+ up to 2 translated official-channel hits) via getBasicInfo in parallel,
    // re-verifying actual title/channel/duration through pickBestMusicVideo and ranking by authority + quality + views.
    const seenCandIds = new Set();
    const topCandidates = [
      ...counterpartCandidate,
      ...(ranked || []).filter((c) => c?.id).slice(0, 8),
      ...translatedFallback,
    ].filter((c) => c?.id && (seenCandIds.has(c.id) ? false : seenCandIds.add(c.id)));
    const verifiedInfos = await Promise.all(
      topCandidates.map(async (cand, idx) => {
        if (songVideoId && cand.id === songVideoId && cand._ytMusicOmv !== true) return null;
        const info = await yt.getBasicInfo(cand.id).catch(() => null);
        const realTitle = info?.basic_info?.title || cand.title?.text || cand.title || '';
        const realChannel = info?.basic_info?.author || info?.basic_info?.channel?.name || cand.channel || '';
        const realChannelId = info?.basic_info?.channel_id || info?.basic_info?.channel?.id || '';
        const realDesc = info?.basic_info?.short_description || '';
        const realDuration = Number(info?.basic_info?.duration || cand?.duration?.seconds || cand?.duration || 0);
        const viewCount = Number(info?.basic_info?.view_count || 0);
        const likeCount = Number(info?.basic_info?.like_count || 0);
        const commentCount = Number(
          info?.basic_info?.comment_count ||
          info?.engagement_panels?.find?.((p) => /comment/i.test(p?.panel_identifier || ''))?.header?.contextual_info?.runs?.[0]?.text?.replace(/[^\d]/g, '') ||
          0,
        );
        if (!realTitle || !realChannel) return null;
        if (/\s-\s*topic$/i.test(realChannel) || /^Provided to YouTube by\b/i.test(realDesc.trim())) return null;
        if (/\b(?:lyric(?:al)?\s*-?\s*video|lyrics\s*-?\s*video|with\s*lyrics)\b/i.test(`${realTitle} ${realDesc.slice(0, 240)}`) && !/\blyric/i.test(cleanTitle)) {
          return null;
        }

        const isLinkedArtistId = Boolean(realChannelId && artistIds.includes(realChannelId));
        const isOac = Boolean(isLinkedArtistId || cand?.author?.is_verified_artist || cand?.author?.is_verified);
        const verified = pickBestMusicVideo(
          [
            {
              id: cand.id,
              title: realTitle,
              channel: realChannel,
              channelId: realChannelId,
              description: realDesc.slice(0, 400),
              artists: cand.artists || [],
              duration: realDuration,
              view_count: viewCount,
              author: { id: realChannelId, name: realChannel, is_verified_artist: isOac },
              _ytMusicOmv: cand._ytMusicOmv === true,
            },
          ],
          { cleanTitle, cleanArtist, album, artistIds, targetDuration },
        );
        if (!verified) return null;

        const auth =
          (isLinkedArtistId ? 'artist' : null) ||
          isOfficialChannel(realChannel, cleanArtist, isOac) ||
          (cand._ytMusicOmv ? 'ytmusic_omv' : null) ||
          (isOac ? 'verified' : null);
        if (!auth) return null;
        const hasOfficialTag = /\bofficial\s*(music\s*)?video\b|\bofficial\s*mv\b/i.test(realTitle);
        if (viewCount > 0 && auth === 'verified' && !cand._ytMusicOmv && viewCount < (hasOfficialTag ? 10_000 : 50_000)) {
          return null;
        }

        // Check album/movie strictly against realTitle (never short_description cross-promo links!).
        const albumMeta = albumMatchInfo(realTitle, canonAlbumInfo);
        const albumBonus = albumMeta.score;
        const authBonus =
          auth === 'ytmusic_omv' || auth === 'vevo' || isLinkedArtistId
            ? 28
            : auth === 'indian_label' || auth === 'global_label' || auth === 'artist'
              ? 22
              : 0;
        // Only reward 4K/8K tags when the upload has meaningful view authority so low-view re-uploads
        // cannot beat the real official VEVO/label music video.
        const qualityBonus =
          viewCount >= 500_000 || !viewCount
            ? /\b(8k|4320p)\b/i.test(realTitle)
              ? 35
              : /\b(4k|2160p|uhd|remastered)\b/i.test(realTitle)
                ? 25
                : 0
            : 0;
        const livePenalty = /\b(?:live|tour)\b/i.test(realTitle) && !/\b(?:live|tour)\b/i.test(cleanTitle) ? -80 : 0;
        const videoTagBonus = /\bofficial\s*(music\s*)?video\b|\bofficial\s*mv\b/i.test(realTitle)
          ? 28
          : /\bfull\s*video(?:\s*song)?\b|\bvideo\s*song\b/i.test(realTitle)
            ? 24
            : 0;
        const durationBonus =
          realDuration > 0 && targetDuration > 0
            ? Math.round(28 * Math.exp(-Math.pow((realDuration - targetDuration) / 45, 2)))
            : 0;
        const classicRemasterBonus =
          !canonAlbumInfo.hasDistinctAlbum && /\bbollywood\s*classics\b/i.test(realChannel) && viewCount >= 100_000 ? 45 : 0;
        const engagementScore =
          Math.round(Math.log10(Math.max(10, viewCount)) * 28) +
          Math.round(Math.log10(Math.max(10, likeCount)) * 8) +
          Math.round(Math.log10(Math.max(10, commentCount)) * 6);
        const score =
          (topCandidates.length - idx) * 2 +
          albumBonus +
          authBonus +
          qualityBonus +
          videoTagBonus +
          durationBonus +
          classicRemasterBonus +
          livePenalty +
          engagementScore;
        return {
          albTier: albumMeta.tier,
          score,
          result: {
            videoId: cand.id,
            title: realTitle,
            thumbnail: `https://i.ytimg.com/vi/${cand.id}/hqdefault.jpg`,
          },
        };
      })
    );

    const best = verifiedInfos
      .filter(Boolean)
      .sort((a, b) => (b.albTier - a.albTier) || (b.score - a.score))[0];
    if (best?.result) {
      return best.result;
    }
  } catch (err) {
    console.warn('[yt] resolveMusicVideo error:', err?.message || err);
  }

  return null;
}


# VYUNE — System Design

How VYUNE resolves, caches, renders, and streams audio, official music videos, lyrics, and artwork — what runs where, what is cached, and how failures degrade gracefully.
For component-level sequence diagrams, see **[ARCHITECTURE.md](ARCHITECTURE.md)**.

- [1. Principles](#1-principles)
- [2. System Topology](#2-system-topology)
- [3. First Load: From URL to Pixels](#3-first-load-from-url-to-pixels)
- [4. The Data Layer & Global Home Feed](#4-the-data-layer--global-home-feed)
- [5. Audio & Official Music Video Pipelines](#5-audio--official-music-video-pipelines)
- [6. Synced Lyrics Engine](#6-synced-lyrics-engine)
- [7. Artwork, Motion & Ambient Wash](#7-artwork-motion--ambient-wash)
- [8. Caching Matrix](#8-caching-matrix)
- [9. Failure Model](#9-failure-model)
- [10. Design System](#10-design-system)
- [11. Testing](#11-testing)

---

## 1. Principles

1. **Paint first, fetch second.** `index.html` renders the shell skeleton immediately; data and media hydrate asynchronously.
2. **One request per screen.** Pages issue one request (`/api/home`, `/api/album`, `/api/artist`, `/api/playlist`); the server fans out to upstreams with per-source timeouts.
3. **Everything upstream can fail; nothing throws.** Every upstream call is timeout-bounded and returns a value or `null`.
4. **Stale beats empty.** `AsyncResolver` serves stale snapshots immediately while refreshing in the background (SWR) on both server and browser.
5. **A miss is recoverable; a wrong match is not.** Audio matching (`match.js`), lyrics verification (`verify.js`), and MV selection (`pickBestMusicVideo`) reject covers, live cuts, lyric videos, and spoofed channels rather than serving the wrong recording.
6. **Audio starts immediately.** MV resolution and next-track prefetching never compete with the active track's audio startup.

---

## 2. System Topology

```mermaid
flowchart LR
  subgraph Browser["Browser / PWA (SolidJS)"]
    HTML["index.html<br/>inline skeleton"] --> APP["SolidJS App<br/>Router + TanStack Query"]
    APP <--> LS[("localStorage<br/>query snapshot")]
    SW["Service Worker<br/>shell + hashed assets"]
  end

  subgraph Server["Bun + Hono (single process)"]
    STATIC["static.js<br/>brotli + immutable assets"]
    API["/api/* Routes"]
    CACHE[("TTLCache + AsyncResolver<br/>SWR + in-flight dedupe<br/>data/cache/*.json")]
    API <--> CACHE
  end

  APP -- "GET /, /assets/*" --> STATIC
  APP -- "fetch /api/*" --> API

  API --> YT["YouTube Music / InnerTube<br/>(yt.js + videoStream.js)"]
  API --> SV["JioSaavn 320 kbps<br/>(saavn.js + feeds.js)"]
  API --> ID["iTunes · Deezer · lrc.red<br/>(identify.js)"]
  API --> LY["Lyrics Providers ×10+<br/>(server/lyrics/)"]
  API --> AP["Apple Music Catalog & Pages<br/>(appleart.js)"]
  APP -- "/api/img · /api/media · /api/video/:id" --> PX["Same-Origin Proxies<br/>(proxy.js · videoStream.js)"]
  PX --> CDN[("Audio, Video & Image CDNs")]
```

**Runtime:** Single Bun process (`server/index.js`) with Hono routing `/api/*` and `static.js` serving `dist/`. Node 20+ works via `dev:node`.

### Server Modules

| File | Responsibility |
| :--- | :--- |
| `index.js` | HTTP routes, `/api/home` fan-out, `/api/stream` studio race, `/api/mv/resolve`, `/api/video/:id` |
| `cache.js` | `TTLCache`, `AsyncResolver` (SWR + in-flight dedupe), `withTimeout`, disk snapshot persistence |
| `static.js` | Brotli pre-compressed static asset serving, `ETag` / `immutable` headers, SPA fallback |
| `yt.js` | InnerTube search/browse, `VISIONOS` fast studio audio, `YTMUSIC` `OMV` search, Official MV Resolver |
| `videoStream.js` | `IOS` fast-start, `512 KB` `moov` `headerCache`, `ytdl 5.2.2` pre-warm, parallel `512 KB` sub-chunking & `<= 2 MB` RFC 7233 video proxy |
| `saavn.js` / `feeds.js` | JioSaavn search, strict `match.js` pairing, 320 kbps AAC streams, playlist feeds |
| `match.js` | Strict recording-identity & duration/credit/version matcher |
| `identify.js` | Canonical track identity & ISRC resolution across iTunes, Deezer, and lrc.red |
| `lyrics/` | 10+ provider concurrent lyrics engine (`engine.js`, `verify.js`, `shape.js`, `parse/`, `providers/`) |
| `appleart.js` | Apple Music Charts, New Releases (`apple_al:`), artist banners, and HLS motion artwork |
| `curated.js` / `globalcharts.js` | Global Home shelves (regional clutter filtered) and worldwide top tracks |
| `proxy.js` | Same-origin allow-listed image proxy & Range-capable audio proxy with whole-track RAM LRU cache (`16` tracks, `<= 16 MB`) |

---

## 3. First Load: From URL to Pixels

1. `index.html` paints the app shell immediately (`< 120 KB` initial brotli JS payload verified by `boot.test.mjs`).
2. `queryPersist.ts` hydrates cached `home`, `artist`, `album`, `playlist`, and `artwork` queries from `localStorage` (`<= 1.4 MB`, `<= 3 days`) with their original timestamps.
3. Hashed assets (`/assets/*`) are served `Cache-Control: public, max-age=31536000, immutable` and cached by the service worker.

---

## 4. The Data Layer & Global Home Feed

### 4.1 `GET /api/home` Fan-Out

```mermaid
flowchart TB
  R["GET /api/home (home:v3)"] --> H{"homeCache (SWR)"}
  H -- "fresh / stale" --> OUT["Respond JSON"]
  H -- "miss" --> FAN
  subgraph FAN["Parallel fan-out (each ≤ 4s, isolated failures)"]
    AS["Apple Chart Songs (US)"]:::p
    AA["Apple New Albums (apple_al:)"]:::p
    YA["YT New Release Albums"]:::p
    GL["Global Top Tracks"]:::p
    CU["Curated Global Rows (curated:v2)"]:::p
    AP["Apple Curated Playlists"]:::p
  end
  FAN --> ASM["Deduplicate & Assemble"] --> OUT
  classDef p fill:#141418,stroke:#444,color:#eee
```

- `curated.js` (`curated:v2`) builds **Global Hits**, **Mood & Moments**, and **Workout, Focus & Late Nights**, filtering out regional titles so the Home feed stays globally focused.
- Album routes support both YouTube Music `MPREb_...` IDs and Apple Music `apple_al:<id>` albums (`appleAlbumPage` in `appleart.js`).

### 4.2 Search

- YouTube Music filtered search preserving YouTube's ordering with continuation paging (`server/search.js`).
- `SearchPage.tsx` renders as a transparent liquid-glass sheet (`bg-black/50 backdrop-blur-[32px] backdrop-saturate-[2]`) with a glass `SearchBar` clear control.

---

## 5. Audio & Official Music Video Pipelines

### 5.1 Studio Audio Cascade (`GET /api/stream`)

```mermaid
flowchart TB
  REQ["GET /api/stream?id=&title=&artist=&album=&duration="] --> RACE
  subgraph RACE["Parallel Studio Race (0ms wait)"]
    SV["JioSaavn 320 kbps AAC<br/>(strict match.js verification)"]
    YT_FAST["YouTube VISIONOS /player<br/>(with cached visitorData)"]
  end
  SV -- "valid studio match" --> OK["Return { url, proxy, source }"]
  YT_FAST -- "!isVideoCut (- Topic / ATV)" --> OK
  YT_FAST -- "isVideoCut (OMV/MV)" --> WAIT["Reject MV cut; wait for studio"]
  RACE -- "both miss" --> STUDIO["yt.searchSongs (ATV studio)<br/>→ resolveStream() (VISIONOS + IOS race)"]
  STUDIO --> OK
```

- **Zero-delay startup:** JioSaavn and `VISIONOS` race in parallel. `resolveFastAudio` inspects `data.videoDetails` from the same `/player` response (`0 ms` extra overhead) and sets `isVideoCut = true` if the stream is a non-`Topic` MV/VEVO upload, preventing MV intros/outros from breaking lyrics sync.
- **No dead fallbacks:** Removed dead `ANDROID_VR` (`LOGIN_REQUIRED`) and `yt-dlp` audio paths; `resolveStream()` races `VISIONOS` direct and `youtubei.js` `IOS` in parallel (`Promise.any`) as the studio fallback.
- **Client contention guard (`player.ts` + `FullScreenPlayer.tsx`):** Next-track prefetching triggers on the `audio` `playing` event, and `OfficialMvPlayer` mounts only when `settled() && !playerStore.loading`.

### 5.2 Official Music Video Resolution (`GET /api/mv/resolve`)

1. **Tier 0 (`/next` counterpart):** Queries `YTMUSIC /next` with `songVideoId` in parallel and reads `playlistPanelVideoWrapperRenderer -> counterpart -> counterpartRenderer -> playlistPanelVideoRenderer` (`MUSIC_VIDEO_TYPE_OMV`).
2. **Tier 1 (`YTMUSIC` Videos filter):** Queries `YTMUSIC /search` with `params: EgWKAQIQAWoKEAMQBBAJEAoQBQ%3D%3D`, extracting `musicVideoType` (`MUSIC_VIDEO_TYPE_OMV` vs `MUSIC_VIDEO_TYPE_UGC`) and dropping `UGC` fan uploads.
3. **Tier 2 (Official YouTube search + `getBasicInfo` verification):** Queries official MV terms and verifies the top 5 candidates in parallel via `yt.getBasicInfo`:
   - `isOfficialChannel()` accepts Official Artist Channels (`is_verified_artist`), exact `<artist>vevo` / `<artist>atvevo` / `<artist>onvevo`, and major labels (`T-Series`, `Sony Music`, `YRF`, `Zee Music`, `Atlantic`, `Interscope`, etc.), blocking `- Topic`, fan, lyrics, and spoofed VEVO channels.
   - `BANNED_RE` rejects `Live`, `Lyric`, `Audio`, `Montage`, `Recap`, `Highlights`, `BTS`, `Cover`, `Remix`, `Teaser`, `Trailer`, `Sped Up`, `Slowed`, etc.
   - `sequelNumbers()` compares song titles only (stripping artist names and ignoring album sequel numbers).
   - Verified candidates are ranked by authority, exactness, and `log10(view_count) * 15`.
   - Browser caches valid hits for `24h` (`mv-resolve-v9`) and `null` misses for `30s` (`5 min` server-side).

### 5.3 Video Streaming Proxy (`GET /api/video/:id`)

- `proxyVideoStream()` in `server/videoStream.js` resolves up to `1080p` H.264 MP4 (avoiding AV1), using an `IOS` `/player` fast-start stream with background `@distube/ytdl-core` `5.2.2` pre-warming (`2.5s` delay) so long videos hand off silently if `IOS` hits a mid-stream `403`.
- A `512 KB` `headerCache` serves initial `moov` header probes at `0 ms`, `fetchParallelRange` downloads `512 KB` sub-chunks in parallel, every upstream `Range` request is clamped to `<= 2 MB` (`actualEnd = min(total - 1, start + 2MB - 1)`), and `AbortSignal` destroys abandoned streams immediately.
- `OfficialMvPlayer.tsx` syncs video to `audio.currentTime` via `playbackRate` (`0.97–1.03` for `0.2–1.2s` drift, hard-seeking only on `forceSeek` or `> 1.2s` drift with a `2.5s` cooldown) and recovers once on error with `?refresh=1`.

---

## 6. Synced Lyrics Engine

`server/lyrics/` races 10+ providers concurrently (*AMLL, lrc.red, BiniLyrics, BetterLyrics, SimpMusic, NetEase, KuGou, Unison, LRCLIB, YouTube Music*):

- **Strict Tier Priority:** `word-synced > line-synced > estimated`. Line-synced results return immediately with `upgrading: true` while word-synced sheets continue hunting in the background.
- **Unified HD Display:** `AmLyricsView.tsx`, `AmLyrics.ts` (Shadow DOM), `LyricsPanel.tsx`, and `lyrics.css` enforce `750` weight `'MC SF Pro Display'` / `'Inter Variable'` with `0.55` inactive opacity across every provider, plus a `-10s` to `+10s` timing offset scroller.

---

## 7. Artwork, Motion & Ambient Wash

- **Images (`/api/img`):** Same-origin allow-listed image proxy with 7-day cache for canvas color extraction.
- **Artist Banners & Album Motion (`appleart.js`):** Public Apple Music artist hero banners, transparent logos, and HLS motion clips (`hls.js`) without cookies or API keys.
- **Ambient Backdrop (`AppBackground.tsx` & `ArtworkBackdrop.tsx`):** Single-layer poster-derived ambient tinting (`--amb1` / `--amb2`) plus `ImageFrost` (120px GPU-blurred artwork `<img>` with luminance-aware veil), keeping clean square artwork corners (`0px` on Home cards/posters) and zero overlapping blur layers.

---

## 8. Caching Matrix

| Layer | Target | Freshness / TTL |
| :--- | :--- | :--- |
| Browser HTTP | `/assets/<hash>.*`, fonts | `immutable`, 1 year |
| Browser HTTP | `index.html`, `sw.js`, manifest | `no-cache` (revalidate) |
| Browser App | TanStack Query + `localStorage` | Per-query `staleTime`; `mv-resolve-v9` (`24h` hit / `30s` miss) |
| Server | `home:v3`, `curated:v2`, charts, albums, artists | `AsyncResolver` SWR (`10m–6h`) + `data/cache/*.json` |
| Server | `mvResolveCache` | `6h` valid MV / `5m` negative TTL |
| Server | `videoFormatCache` | `4h` `ytdl.getInfo` session entry (in-memory only) |
| Server | Lyrics cache | `7d` synced; `12s` upgrading; `10m` estimated; `30s` miss |
| Server | Audio stream URLs | Short-lived, **never persisted to disk** |

---

## 9. Failure Model

| Failure | Behavior |
| :--- | :--- |
| JioSaavn miss or slow | `VISIONOS` studio/`ATV` stream answers in parallel (`~300–500ms`) |
| `VISIONOS` returns MV cut (`isVideoCut`) | Rejected in race; falls back to JioSaavn or `yt.searchSongs` studio `ATV` track |
| `VISIONOS` blocked / `LOGIN_REQUIRED` | Invalidates cached `visitorData` and cascades to `resolveStream()` (`VISIONOS` + `youtubei.js` `IOS` race) |
| Video stream transient error | `OfficialMvPlayer` retries once with `?refresh=1` restoring `audio.currentTime`; otherwise hides video cleanly behind album art |
| No official MV found | Returns `{ videoId: null, available: false }`; player stays cleanly on Art/Motion mode |
| Unknown `/api/*` route | Returns JSON `404` (never HTML shell) |

---

## 10. Design System

- **Core styles:** `web/src/styles/system.css`, `tokens.css`, `glass.css`, `lyrics.css`.
- **Layout:** Tight `2px` gaps and `6px` pane radii across Sidebar, Main Page, and Side Panel.
- **Sidebar:** Slim `h-9 rounded-[6px]` borderless nav items with subtle translucent hover/active fills (`bg-white/[0.06]` / `bg-white/[0.11]`).
- **Search:** Transparent liquid-glass overlay (`bg-black/50 backdrop-blur-[32px] backdrop-saturate-[2]`) matching the Command Palette, with a glass `X` clear button.
- **Typography:** `'MC SF Pro Display'` / `'Inter Variable'` across UI and lyrics.

---

## 11. Testing

```bash
bun run build      # TypeScript check + production bundle into dist/
bun run test       # Unit & contract suites (no browser required)
bun run test:e2e   # Playwright smoke suite against live server
```

| Suite | Coverage |
| :--- | :--- |
| `tests/match.test.mjs` | Recording identity, version/twin refusals, duration bounds, scripts/romaji, and `pickBestMusicVideo` official MV rules |
| `tests/search.test.mjs` | YouTube Music search parser, filter normalization, and continuation tokens |
| `tests/browse-kind.test.mjs` | Artist, album, and playlist route classification |
| `tests/lyrics.test.mjs` | TTML/LRC/karaoke parsers, Indic grapheme integrity, scoring, and background upgrade hunt |
| `tests/boot.test.mjs` | Initial bundle size budget (`<= 115 KB` brotli) and cache headers |
| `tests/e2e.mjs` | Live server boot, Home feed population, Search route, and zero `pageerror`s |

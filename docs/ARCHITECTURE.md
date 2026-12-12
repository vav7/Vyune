# VYUNE — System Architecture

Architectural blueprint of **VYUNE**, detailing client-server data flow, real-time media streaming, audio-video synchronization, GPU-blurred ambient backdrops, and official catalog resolution.

---

## Table of Contents
1. [High-Level Architecture](#1-high-level-architecture)
2. [Frontend Architecture](#2-frontend-architecture)
   - [Reactive State & Store Topology](#21-reactive-state--store-topology)
   - [3-Mode Player & Cinematic Stage](#22-3-mode-player--cinematic-stage)
   - [Audio-Video Micro-Drift Synchronization](#23-audio-video-micro-drift-synchronization)
   - [Liquid Glass & GPU-Blurred Ambient Backdrop](#24-liquid-glass--gpu-blurred-ambient-backdrop)
3. [Backend Architecture](#3-backend-architecture)
   - [Hono & Bun Runtime Core](#31-hono--bun-runtime-core)
   - [Studio Audio Race & Fallback Cascade](#32-studio-audio-race--fallback-cascade)
   - [Universal Official MV Resolver](#33-universal-official-mv-resolver)
   - [RFC 7233 Byte-Range Video & Audio Proxies](#34-rfc-7233-byte-range-video--audio-proxies)
   - [Multi-Tier Synced Lyrics Pipeline](#35-multi-tier-synced-lyrics-pipeline)
4. [Data & Stream Flows](#4-data--stream-flows)
   - [Playback Lifecycle Flow](#41-playback-lifecycle-flow)
   - [Official Music Video Resolution & Streaming Flow](#42-official-music-video-resolution--streaming-flow)
5. [Performance & Hardware Budgets](#5-performance--hardware-budgets)
6. [Resiliency & Fallback Model](#6-resiliency--fallback-model)

---

## 1. High-Level Architecture

VYUNE operates as an integrated single-process architecture powered by **Bun** and **Hono** serving a code-split **SolidJS** reactive single-page application.

```mermaid
flowchart TB
  subgraph Client["Client (Browser / PWA)"]
    DOM["DOM & Compositor"]
    STORE["SolidJS Reactive Stores<br/>playerStore · artModeStore · lyrics"]
    AUDIO["HTML5 Audio Engine"]
    MV["OfficialMvPlayer (HTML5 Video)"]
    HLS["AppleMotionArtwork (hls.js)"]
    BG["AppBackground & ImageFrost Backdrop"]
    AM["AmLyricsView / LyricsPanel"]
  end

  subgraph Server["Server (Bun + Hono)"]
    API["API Routes (/api/*)"]
    CACHE[("TTLCache + AsyncResolver (SWR)<br/>data/cache/*.json")]
    STREAM["/api/stream<br/>JioSaavn 320kbps + VISIONOS/IOS Race"]
    MV_RESOLVE["Official MV Resolver<br/>/next OMV + YTM Videos + getBasicInfo"]
    VPROXY["/api/video/:id (videoStream.js)<br/>IOS Fast-Start + ytdl 5.2.2 (2MB Range)"]
    MPROXY["/api/media & /api/img (proxy.js)<br/>Whole-Track Audio RAM LRU Cache"]
    LYRICS["10+ Provider Lyrics Engine"]
  end

  subgraph Upstreams["Upstream Services"]
    YT_API[("YouTube Music / InnerTube")]
    SAAVN[("JioSaavn 320kbps API")]
    APPLE[("Apple Music Catalog & Motion HLS")]
    LYRIC_PROVIDERS[("Lyrics Providers (AMLL · lrc.red · LRCLIB · etc.)")]
    GOOGLE_VIDEO[("Google Video CDNs")]
  end

  DOM <--> STORE
  STORE --> AUDIO
  STORE --> MV
  STORE --> HLS
  STORE --> BG
  STORE --> AM

  AUDIO -->|"GET /api/stream & /api/media"| MPROXY
  MV -->|"GET /api/mv/resolve & /api/video/:id"| VPROXY
  API --> STREAM
  API --> MV_RESOLVE
  API --> LYRICS
  API <--> CACHE

  STREAM --> SAAVN
  STREAM --> YT_API
  MV_RESOLVE --> YT_API
  VPROXY --> GOOGLE_VIDEO
  MPROXY --> GOOGLE_VIDEO
  MPROXY --> SAAVN
  LYRICS --> LYRIC_PROVIDERS
  API --> APPLE
```

---

## 2. Frontend Architecture

### 2.1 Reactive State & Store Topology
The user interface is powered by fine-grained reactivity using **SolidJS**:
- **`playerStore` (`web/src/store/player.ts`)**: Tracks queue index, playback status (`playing`, `loading`, `paused`), current track identity, duration, volume, and fullscreen state.
- **`artModeStore` (`web/src/store/artMode.ts`)**: Controls the active presentation mode (`'art' | 'motion' | 'mv'`):
  - `'art'` (Default): Square `1:1` high-resolution album artwork with one-line kinetic lyric preview.
  - `'motion'`: Apple Music live animated artwork (`AppleMotionArtwork` + `hls.js`) replacing static covers when available.
  - `'mv'`: Continuous `16:9` widescreen playback of the resolved official music video (`OfficialMvPlayer`).
- **`useArtworkColor` & `useSongTint` / `usePageTint`**: Asynchronous dominant color extraction that drives CSS ambient variables (`--amb1`, `--amb2`) and `ImageFrost` dimming without blocking render.

---

### 2.2 3-Mode Player & Cinematic Stage

The Full-Screen Player adapts its stage geometry and media layers based on the active mode (`FullScreenPlayer.tsx`):

```mermaid
flowchart LR
  subgraph Modes["artModeStore.mode"]
    ART["art (Static Artwork)"]
    MOTION["motion (Apple Visualizer)"]
    MV["mv (Official Video)"]
  end

  subgraph Stage["Cinematic Stage Geometry"]
    SQUARE["1:1 Aspect Ratio (Square)<br/>Album Art or HLS Motion Clip"]
    WIDE["16:9 Aspect Ratio (Widescreen)<br/>OfficialMvPlayer (/api/video/:id)"]
  end

  ART --> SQUARE
  MOTION --> SQUARE
  MV -->|"settled() && !playerStore.loading"| WIDE
```

`OfficialMvPlayer` mounts only after audio playback has settled (`settled() && !playerStore.loading`) so MV resolution and video buffering never compete with active audio startup.

---

### 2.3 Audio-Video Micro-Drift Synchronization

`OfficialMvPlayer.tsx` decouples the master `HTML5 Audio` clock from the `HTML5 Video` element and synchronizes on `play`, `pause`, `seeked`, and `timeupdate` events:

```mermaid
sequenceDiagram
  participant A as HTML5 Audio (Master Clock)
  participant S as syncToAudio (OfficialMvPlayer)
  participant V as HTML5 Video Element

  loop On play / seeked / timeupdate
    A->>S: audio.currentTime (target)
    V->>S: video.currentTime (cur)
    Note over S: diff = target - cur, drift = |diff|
    alt forceSeek or (drift > 1.2s and cooldown > 2.5s)
      S->>V: video.playbackRate = 1, video.currentTime = target
    else drift > 0.2s
      S->>V: video.playbackRate = diff > 0 ? 1.03 : 0.97
    else In sync (drift <= 0.2s)
      S->>V: video.playbackRate = 1.00
    end
  end
```

Using a gentle `±3%` `playbackRate` nudge (`0.97–1.03`) for `0.2s–1.2s` drift avoids re-buffering seek loops across `2 MB` Range chunks, while hard seeks are cooldown-guarded (`2.5s`) and only triggered on user seeks or large desyncs (`> 1.2s`).

---

### 2.4 Liquid Glass & GPU-Blurred Ambient Backdrop

- **`AppBackground.tsx`**: Renders a single-layer poster-derived ambient wash (`--amb1` / `--amb2`) across the shell without stacked radial/linear gradient banding.
- **`ArtworkBackdrop.tsx` & `ImageFrost.tsx`**: Uses a tiny `120px` artwork `<img>` promoted to its own GPU layer with a half-float CSS blur filter and dynamic dark veil (`0.42`–`0.56` dim based on luminance), eliminating 8-bit `<canvas>` contour banding and heavy backdrop-blur overhead in MV mode.

---

## 3. Backend Architecture

### 3.1 Hono & Bun Runtime Core
- **Engine**: Single-process Bun runtime (`server/index.js`) executing the Hono router (Node.js 20+ supported via `dev:node`).
- **Serving Strategy**: `/api/*` routes are handled natively; non-API paths are served from `dist/` via `server/static.js` with pre-compressed brotli/gzip assets, `ETag`, and `immutable` cache headers for `/assets/*`.

---

### 3.2 Studio Audio Race & Fallback Cascade

`GET /api/stream` enforces **strict studio / Audio Track Video (ATV) matching** so lyrics stay synced to the studio master rather than MV intros/outros:

```mermaid
flowchart TD
  REQ["GET /api/stream"] --> RACE{"t=0 Parallel Studio Race"}
  RACE -->|"JioSaavn 320kbps"| SV["findSaavnMatch (match.js)"]
  RACE -->|"YouTube VISIONOS /player"| VIS["resolveFastAudio (cached visitorData)"]

  SV -->|"Valid studio match"| OK["Return { url, proxy: /api/media, source }"]
  VIS -->|"!isVideoCut (- Topic / ATV)"| OK
  VIS -->|"isVideoCut (OMV / MV)"| REJECT["Reject MV cut; wait for studio"]

  RACE -->|"Both miss / rejected"| FALLBACK["yt.searchSongs (ATV studio) → resolveStream()"]
  FALLBACK -->|"Promise.any: VISIONOS direct + youtubei.js IOS"| OK
  FALLBACK -->|"None"| ERR["404 Stream Not Available"]
```

- `resolveFastAudio` inspects `videoDetails` inside the `/player` response (`0 ms` extra overhead) to flag `isVideoCut` and invalidates cached `visitorData` automatically on `LOGIN_REQUIRED`.
- `resolveStream` in `server/yt.js` races `VISIONOS` direct and `youtubei.js` `IOS` in parallel via `Promise.any`.

---

### 3.3 Universal Official MV Resolver

`GET /api/mv/resolve` (`resolveMusicVideo` in `server/yt.js`) uses a **3-tier resolution pipeline**:

1. **Tier 0 (`/next` Counterpart)**: Queries `YTMUSIC /next` with `songVideoId` in parallel and reads `playlistPanelVideoWrapperRenderer -> counterpart -> counterpartRenderer -> playlistPanelVideoRenderer` (`MUSIC_VIDEO_TYPE_OMV`).
2. **Tier 1 (`YTMUSIC` Videos Filter)**: Queries `YTMUSIC /search` with `params: EgWKAQIQAWoKEAMQBBAJEAoQBQ%3D%3D`, strictly preferring `MUSIC_VIDEO_TYPE_OMV` and dropping `MUSIC_VIDEO_TYPE_UGC`.
3. **Tier 2 (Official YouTube Search + `getBasicInfo` Verification)**: Queries official MV terms and verifies candidates in parallel via `yt.getBasicInfo`:
   - **`isOfficialChannel()`**: Trusts Official Artist Channels (`is_verified_artist`), exact `<artist>vevo` / `<artist>atvevo` / `<artist>onvevo`, and major Indian & global labels — blocking `- Topic`, fan, lyrics, and spoofed VEVO channels.
   - **`BANNED_RE`**: Rejects `Live`, `Lyric`, `Audio`, `Montage`, `Recap`, `Highlights`, `BTS`, `Cover`, `Remix`, `Teaser`, `Trailer`, `Sped Up`, and `Slowed`.
   - **`sequelNumbers()`**: Strips artist names and sequel-numbered album tokens before comparing song numbers, supporting both film-cut MVs and extended cinematic intros/outros (`max(60, 0.45×)` to `min(720, 1.65× + 110)`).
   - Verified candidates are ranked by authority, exactness, and `log10(view_count)`.

---

### 3.4 RFC 7233 Byte-Range Video & Audio Proxies

- **Video Proxy (`GET /api/video/:id` in `server/videoStream.js`)**:
  1. **1080p H.264 Preference**: Filters formats to `480p <= height <= 1080p`, preferring `avc1`/`h264` MP4 and avoiding `av01` (AV1).
  2. **IOS Fast-Start + Background `ytdl` Pre-Warm**: Resolves an immediate `IOS` `/player` direct stream for instant startup, while scheduling a background `@distube/ytdl-core` `5.2.2` warmup (`2.5s` delay) so long videos hand off silently if `IOS` hits a mid-stream `403` (~16–18 MB gate).
  3. **512 KB `moov` Header Cache & Parallel Chunking**: Caches the initial `512 KB` slice (`headerCache`, up to 24 entries) for `0 ms` `moov` atom probes, fetches parallel `512 KB` sub-chunks (`fetchParallelRange`), and clamps every upstream `Range` request to `<= 2 MB` (`HTTP 206`) with `AbortSignal` teardown.
- **Audio & Image Proxy (`GET /api/media` & `GET /api/img` in `server/proxy.js`)**:
  - Strict host allowlist (`googlevideo.com`, `saavncdn.com`, `youtube.com` for media; `ytimg`, `saavncdn`, `mzstatic`, `googleusercontent`, `ggpht`, `dzcdn`, `coverartarchive` for images).
  - `/api/media` includes a **whole-track audio RAM LRU cache** (`MAX_CACHED_AUDIO_TRACKS = 16`, `<= 16 MB` per track, `2h` TTL) for `0 ms` seeking and zero mid-song stalls, plus `AbortSignal` cleanup.

---

### 3.5 Multi-Tier Synced Lyrics Pipeline

Lyrics are resolved across 10+ specialized providers racing concurrently (`server/lyrics/engine.js`) with strict recording identity verification (`verify.js`):

```mermaid
flowchart LR
  REQ[Song Metadata & ISRC] --> RACE{"Concurrent Race<br/>(10+ Providers)"}
  RACE --> AMLL[AMLL Word TTML]
  RACE --> LRCRED[lrc.red Apple Timings]
  RACE --> BINI[BiniLyrics ISRC Timings]
  RACE --> BETTER[BetterLyrics / SimpMusic]
  RACE --> NETEASE[NetEase YRC Word Timing]
  RACE --> KUGOU[KuGou KRC Word Timing]
  RACE --> UNISON[Unison / LRCLIB / YTM]

  RACE --> TIER{Tier Priority}
  TIER -->|Tier 1| WORD[Word-Synced Karaoke TTML]
  TIER -->|Tier 2| LINE[Line-Synced LRC]
  TIER -->|Tier 3| EST[Estimated / Plain]
```

- **Progressive Upgrade**: If a line-synced sheet resolves first, it is served immediately with `upgrading: true` (`12s` cache TTL) while the server continues hunting for a word-synced sheet in the background.

---

## 4. Data & Stream Flows

### 4.1 Playback Lifecycle Flow

```mermaid
sequenceDiagram
  autonumber
  actor User
  participant UI as SolidJS UI
  participant Store as playerStore
  participant Audio as HTML5 Audio
  participant Server as Hono /api/stream
  participant Upstreams as JioSaavn & YouTube (VISIONOS/IOS)

  User->>UI: Clicks track to play
  UI->>Store: play(track)
  Note over Store: Abort previous audio immediately
  Store->>Server: GET /api/stream?id=...&title=...&artist=...
  Server->>Upstreams: t=0 Race (JioSaavn 320kbps vs VISIONOS ATV)
  Upstreams-->>Server: Studio stream URL resolved
  Server-->>Store: { proxy: "/api/media?url=...", mime: "audio/mp4", source }
  Store->>Audio: Set proxy URL and start playback
  Audio-->>User: Instant Studio Audio Playback
  Note over Store: On 'playing' event: prefetch next track & mount MV if active
```

---

### 4.2 Official Music Video Resolution & Streaming Flow

```mermaid
sequenceDiagram
  autonumber
  actor User
  participant UI as FullScreenPlayer (MV Mode)
  participant API as /api/mv/resolve
  participant VProxy as /api/video/:id
  participant YT as InnerTube & ytdl 5.2.2

  User->>UI: Selects "MV" Mode Pill
  UI->>API: GET /api/mv/resolve?id=...&title=...&artist=...
  API->>YT: Tier 0 /next OMV → Tier 1 YTM Videos → Tier 2 getBasicInfo
  API-->>UI: { videoId, title, thumbnail }
  UI->>VProxy: GET /api/video/:id (Range: bytes=0-)
  Note over VProxy: IOS fast-start + 512KB moov cache<br/>Background ytdl 5.2.2 pre-warm
  VProxy-->>UI: HTTP 206 Partial Content (<= 2MB Range chunks)
  UI-->>User: 16:9 1080p Video Synced via playbackRate (0.97–1.03)
```

---

## 5. Performance & Hardware Budgets

| Metric | Target Budget | Mechanism |
| :--- | :--- | :--- |
| **Initial JS Payload** | `<= 115 KB` (brotli) | Code-split SolidJS bundle verified by `tests/boot.test.mjs` |
| **Cold Studio Audio** | `< 1000ms` | `t=0` race between JioSaavn 320 kbps & YouTube `VISIONOS` |
| **Warm Seek / Replay** | `0 ms` | Whole-track audio RAM LRU cache (`16` tracks, `<= 16 MB`) in `/api/media` |
| **Video Startup & Seek** | `0 ms` `moov` probe | `512 KB` `headerCache` + `IOS` fast-start + `<= 2 MB` Range cap |
| **Video Decoding Profile** | Hardware H.264 1080p | `480p–1080p` `avc1`/`h264` preferred, `av01` avoided |
| **Audio-Video Drift** | `<= 0.2s` | `0.97–1.03` `playbackRate` nudge (`0.2–1.2s`); `2.5s` hard-seek cooldown (`> 1.2s`) |

---

## 6. Resiliency & Fallback Model

```
Audio Resolution Cascade:
  1. Direct JioSaavn ID (if source=saavn or non-11-char ID)
     └── Else t=0 Race: JioSaavn 320kbps Match  <==>  YouTube VISIONOS /player (!isVideoCut)
         └── Both Miss/Rejected ──► 2. YouTube Music Studio Search (ATV)
             └── 3. resolveStream(): Promise.any(VISIONOS direct, youtubei.js IOS)
                 └── Failure ──► 4. Explicit 404 (stream_unavailable)

Video Stream Cascade (/api/video/:id):
  1. Cached 512KB moov header slice (for initial Range probes)
     └── 2. IOS /player direct stream (fast-start, <= 16MB gate)
         └── Mid-stream 403 / Miss ──► 3. Pre-warmed @distube/ytdl-core 5.2.2 (parallel 512KB sub-chunks / ytdl.download)
             └── Failure ──► 4. Single ?refresh=1 retry in OfficialMvPlayer; else stay on Art/Motion
```

# VYUNE — Feel Every Frequency

<p align="center">
  <strong>Apple-grade liquid glass music streaming client with instant studio audio, unified HD synced lyrics, Apple Music motion artwork, and an official-only music video stage.</strong>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Runtime-Bun-black?style=for-the-badge&logo=bun" alt="Bun" />
  <img src="https://img.shields.io/badge/Frontend-SolidJS-2c4f7c?style=for-the-badge&logo=solid" alt="SolidJS" />
  <img src="https://img.shields.io/badge/Styles-Tailwind%20v4-38bdf8?style=for-the-badge&logo=tailwindcss" alt="Tailwind CSS v4" />
  <img src="https://img.shields.io/badge/Audio-JioSaavn%20%7C%20InnerTube-fa2d4f?style=for-the-badge" alt="Audio Engine" />
  <img src="https://img.shields.io/badge/License-GPLv3-emerald?style=for-the-badge" alt="License: GPLv3" />
</p>

---

## Highlights

### ⚡ Instant Studio Audio Engine
- **Zero-Wait Studio Race**: `/api/stream` concurrently races **JioSaavn 320 kbps AAC** (verified via `match.js` featured/multi-artist rules) against **YouTube `VISIONOS`** (`/player` with cached `visitorData`).
- **Strict Studio / ATV Enforcement**: Inspects `videoDetails` inside the `/player` response (`0 ms` extra latency) to reject MV/video cuts (`isVideoCut`) so lyrics always stay synced to the studio master, with automatic **`YTDL_PO`** (`@distube/ytdl-core` PO-token provider) backup.
- **Immediate Track Handoff & Deferred MV Load**: Aborts previous audio immediately on track change, and defers MV resolution and next-track prefetching until audio begins playing (`settled() && !playerStore.loading`).

### 🎬 3-Mode Full-Screen Player (`Art` · `Motion` · `MV`)
- **Art Mode**: Crisp 1:1 album poster with poster-derived ambient wash (`AppBackground`) and one-line kinetic lyric preview.
- **Motion Mode**: Apple Music Motion Artwork (`appleart.js` + `hls.js`) seamlessly replacing static covers when available.
- **Official MV Mode**: Expands smoothly into a 16:9 widescreen stage (`OfficialMvPlayer.tsx`) using `playbackRate` micro-sync (`0.97–1.03` for `0.2–1.2s` drift, cooldown-guarded hard seeks above `1.2s`) and position-preserving error recovery.
- **Chunked Range Video Proxy**: `server/videoStream.js` resolves up to `1080p` H.264 MP4 via `ytdl.getInfo` and streams via `ytdl.download` in bounded `<= 2 MB` RFC 7233 Range chunks with `AbortSignal` teardown.

### 🧠 Universal Official Music Video Resolver
- **3-Tier Resolution Pipeline**:
  1. Parallel `/next` `counterpartRenderer` lookup (`MUSIC_VIDEO_TYPE_OMV`).
  2. `YTMUSIC /search` with the Videos filter (`params: EgWKAQIQAWoKEAMQBBAJEAoQBQ%3D%3D`), strictly preferring `MUSIC_VIDEO_TYPE_OMV` and skipping `MUSIC_VIDEO_TYPE_UGC`.
  3. Official YouTube search verified in parallel via `yt.getBasicInfo` and ranked by relevance + `log10(view_count)`.
- **Strict Channel & Content Guards**:
  - `isOfficialChannel()` trusts Official Artist Channels (`is_verified_artist`), exact `<artist>vevo` / `<artist>atvevo` / `<artist>onvevo`, and major Indian & global labels — blocking `- Topic`, fan, lyrics, and spoofed VEVO channels.
  - `BANNED_RE` rejects `Live`, `Lyric`, `Audio`, `Montage`, `BTS`, `Cover`, `Remix`, `Teaser`, `Trailer`, `Sped Up`, and `Slowed`.
  - Artist-aware `sequelNumbers()` prevents artist numbers and sequel-numbered albums from causing false rejections, while supporting both film-cut MVs and extended cinematic intros/outros (`max(60, 0.45×)` to `min(720, 1.65× + 110)`).

### 🎤 Unified HD Synced Lyrics Engine
- **10+ Provider Concurrent Race**: Queries *AMLL, lrc.red, BiniLyrics, BetterLyrics, SimpMusic, NetEase, KuGou, Unison, LRCLIB*, and *YouTube Music* with progressive upgrade from line-synced to word-synced TTML/karaoke sheets.
- **Consistent Apple-Grade Typography**: Enforces `750` weight `'MC SF Pro Display'` / `'Inter Variable'` glyphs with `0.55` inactive opacity across every provider (including Shadow DOM `<am-lyrics>` and Art mode's one-line preview), plus a `-10s` to `+10s` timing offset control.

### 🌍 Global Home & Liquid Glass Shell
- **Global Home Feed**: Combines Apple Music Charts & New Releases (`apple_al:` album routes), global YouTube Music playlists (`curated.js`, `globalcharts.js`), and region-filtered Global Hits, Mood & Moments, and Workout/Focus shelves.
- **Liquid Glass UI**: 3-pane layout (`2px` / `6px` crisp radii), borderless `6px` sidebar navigation, transparent liquid-glass Search overlay (`backdrop-blur-[32px]`), and unified single-layer poster-derived ambient tinting.

---

## System Architecture

```mermaid
flowchart TB
  subgraph Client["Client (Browser / PWA)"]
    UI["SolidJS Router & Views"]
    STORE["Solid Stores (player · artMode · lyrics)"]
    AUDIO["HTML5 Audio Engine"]
    MV["OfficialMvPlayer (HTML5 Video + micro-sync)"]
    HLS["AppleMotionArtwork (hls.js)"]
    BG["AppBackground (poster-derived ambient wash)"]
  end

  subgraph Server["Server (Bun + Hono)"]
    API["API Routes (/api/*)"]
    CACHE[("TTLCache + AsyncResolver (SWR)")]
    STREAM["/api/stream<br/>JioSaavn 320kbps + VISIONOS ATV + YTDL_PO"]
    MV_RESOLVE["Official MV Resolver<br/>/next OMV + YTM Videos Filter + getBasicInfo"]
    VPROXY["/api/video/:id<br/>ytdl.download (2MB RFC 7233 Range)"]
    LYRICS["10+ Provider Lyrics Engine"]
    APPLE["Apple Music Charts, Banners & Motion"]
  end

  subgraph Upstreams["Upstreams"]
    YT[("YouTube / InnerTube")]
    SAAVN[("JioSaavn API")]
    AP_API[("Apple Music Catalog & Pages")]
    LY_API[("Lyrics Providers")]
  end

  UI <--> STORE
  STORE --> AUDIO
  STORE --> MV
  STORE --> HLS
  UI --> BG

  AUDIO -->|"/api/stream & /api/media"| API
  MV -->|"/api/mv/resolve & /api/video/:id"| API
  API <--> CACHE
  API --> STREAM
  API --> MV_RESOLVE
  API --> VPROXY
  API --> LYRICS
  API --> APPLE

  STREAM --> SAAVN
  STREAM --> YT
  MV_RESOLVE --> YT
  VPROXY --> YT
  APPLE --> AP_API
  LYRICS --> LY_API
```

> **Deep Dive**: See **[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)** and **[docs/SYSTEM_DESIGN.md](docs/SYSTEM_DESIGN.md)** for full request flows, caching budgets, and failure handling.

---

## Quick Start

### Prerequisites
- [Bun](https://bun.sh/) (`>= 1.2`) or Node.js (`>= 20`)

### Installation & Launch

```bash
# 1. Install dependencies (root + web workspace)
bun install

# 2. Typecheck and build the SolidJS frontend into dist/
bun run build

# 3. Start the production server on http://localhost:3000
bun start
```

### Development Mode

```bash
# Watch server (auto-reloads backend)
bun run dev

# Or run frontend dev server independently
bun run dev:web
```

### Running Tests

```bash
# Unit & contract suites (match, search, browse-kind, lyrics, boot)
bun run test

# Playwright E2E smoke suite against a live server
bun run test:e2e
```

---

## Environment Variables

| Variable | Description | Default |
| :--- | :--- | :--- |
| `PORT` | HTTP server port | `3000` |
| `APPLE_STOREFRONT` | Apple Music catalog storefront for charts & new releases | `us` |
| `YT_LOCATION` | InnerTube region code | `US` |
| `YT_PO_TOKEN_PROVIDER_URL` | Optional BgUtils-compatible PO token provider URL | `undefined` |
| `YT_PO_TOKEN` | Optional static YouTube Proof-of-Origin token | `undefined` |
| `YT_COOKIE` | Optional YouTube session cookie | `undefined` |
| `LYRICS_DEBUG` | Verbose lyrics engine logging (`1` to enable) | `undefined` |

---

## Keyboard Shortcuts

| Key | Action |
| :--- | :--- |
| <kbd>Space</kbd> / <kbd>K</kbd> | Toggle Play / Pause |
| <kbd>J</kbd> / <kbd>←</kbd> | Seek backward 5 seconds |
| <kbd>L</kbd> / <kbd>→</kbd> | Seek forward 5 seconds |
| <kbd>↑</kbd> / <kbd>↓</kbd> | Volume ±5% |
| <kbd>M</kbd> | Toggle Mute |
| <kbd>F</kbd> | Toggle Full-Screen Player |
| <kbd>Ctrl</kbd>/<kbd>⌘</kbd> + <kbd>K</kbd> | Open Quick Actions / Command Palette |
| <kbd>Esc</kbd> | Dismiss Full-Screen Player or Dialogs |

---

## Project Structure

```text
vyune/
├── server/                      # Bun + Hono backend
│   ├── index.js                 # Routes, /api/home, /api/stream, /api/mv/resolve, /api/video/:id
│   ├── yt.js                    # InnerTube search/browse, VISIONOS audio & Official MV Resolver
│   ├── videoStream.js           # ytdl.getInfo + ytdl.download (<=2MB Range video proxy) + YTDL_PO audio
│   ├── saavn.js / feeds.js      # JioSaavn 320 kbps search, matching & playlist feeds
│   ├── appleart.js              # Apple Music charts, albums, artist banners & motion HLS
│   ├── curated.js / globalcharts.js  # Global Home shelves & billboard/global top tracks
│   ├── match.js / identify.js   # Strict recording identity & metadata matcher
│   ├── proxy.js / cache.js      # Same-origin media/image proxy & SWR TTL caches
│   └── lyrics/                  # 10+ provider concurrent lyrics engine & TTML/LRC/karaoke parsers
├── web/                         # SolidJS + Tailwind v4 SPA
│   ├── src/components/music/    # OfficialMvPlayer, AppleMotionArtwork, HomeHero, ShelfView, TrackList
│   ├── src/components/search/   # SearchBar (liquid glass clear button & pill)
│   ├── src/pages/               # HomePage, BrowsePage, SearchPage, AlbumPage, ArtistPage, PlaylistPage
│   ├── src/shell/               # FullScreenPlayer, Sidebar, PlayerBar, LyricsPanel, AmLyricsView
│   ├── src/store/               # player.ts, artMode.ts, lyrics.ts, ui.ts
│   └── src/styles/              # tokens.css, system.css, glass.css, lyrics.css
├── docs/                        # ARCHITECTURE.md & SYSTEM_DESIGN.md
└── tests/                       # match, search, browse-kind, lyrics, boot & e2e smoke tests
```

---

## Credits & Acknowledgements

- **Lyrics Rendering**: Powered by [am-lyrics](https://github.com/uimaxbai/am-lyrics) (MPL-2.0).
- **Typography**: [Inter Variable](https://rsms.me/inter/) by Rasmus Andersson (OFL) & SF Display metrics.
- **YouTube InnerTube & Streams**: Powered by [YouTube.js](https://github.com/LuanRT/YouTube.js) and [@distube/ytdl-core](https://github.com/distubejs/ytdl-core).

---

## License

Distributed under the [GNU General Public License v3.0 or later](LICENSE).

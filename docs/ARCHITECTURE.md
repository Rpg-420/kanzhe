# Architecture

> Status: plan v1 (bootstrap). Written before any line of production code —
> reviewed against the lessons of the Jamio platform (harmoniq) where the same
> problem space was built once already.

## 1. Monorepo layout

```
mymusic/
├── apps/
│   ├── web/          # Next.js 15 PWA — the main player (RTL-first, bilingual)
│   ├── api/          # Fastify + Prisma + PostgreSQL — the server
│   ├── mobile/       # Expo / React Native — Android + iOS
│   └── desktop/      # Tauri shell (wraps the web player for Win/macOS/Linux)
├── packages/
│   ├── core/         # shared types + api-client (single contract for all apps)
│   ├── ui/           # shared design system (tokens, RTL-aware components)
│   └── sourcer/      # pluggable music-source layers (crawlers, chart feeds)
├── docs/
├── docker-compose.yml        # dev: postgres + api + web
├── docker-compose.remote.yml # prod: self-hosting recipe
└── turbo.json
```

**Rule:** every app consumes the server through `packages/core`'s typed client.
No app talks to Prisma directly except `apps/api`.

## 2. Server core models (v0)

```
Track        (id, title, artistName, albumTitle, coverUrl, streamUrl, bitrate,
              duration, source, sourceUrl, sourceId UNIQUE, hasLyrics, lyrics)
Artist       (id, name, slug UNIQUE, avatarUrl, bio?, deezerId?, spotifyId?)
Album        (id, title, artistId, coverUrl, year?)
Playlist     (id, ownerId, title, description, isPublic, coverUrl)
PlaylistItem (playlistId, trackId, position)
Source       (id, kind, config JSONB, enabled, health/log)  ← the plugin root
DownloadTask (identity (normalizedTitle,type), status, attempts)  ← archive-first fallback
User / Session / Like / PlayEvent / Follow (listening + social v2)
DeviceSync   (userId, deviceId, lastKnownPosition per track, queue snapshot)
```

## 3. The source-sourcer plugin system

`packages/sourcer` defines one interface; everything else implements it:

```ts
export interface MusicSource {
  key: string;                       // 'radiojavan' | 'nex1music' | 'deezer-chart' | ...
  kind: 'catalog' | 'chart' | 'metadata';
  discover(opts): AsyncIterable<TrackDiscovery>;   // metadata only
  resolveStream(ref): Promise<string | null>;      // must be verified (HTTP 2xx/206) before use
}
```

**Non-negotiable rules (learned the hard way):**

1. **Archive-first playback** — a track becomes a real, playable row only after
   its stream URL passes a live probe (HTTP 2xx/206 on a Range request).
   Discovery sources that cannot resolve audio (Deezer chart, YouTube search)
   feed the **DownloadTask** pipeline instead of the catalogue — no 30-second
   preview rows, no dead URLs, no fabricated anything.
2. Every source writes a **run ledger** (source, status, counts, samples) so the
   admin dashboard shows live state, never silence.
3. Never probe from the API's request path — sources run as background jobs with
   per-source rate limits, backoff, and byte budgets.

### Measured playbook (see SOURCE-EXTRACTION-PLAYBOOK.md for the full matrix)

- ✅ `api.deezer.com` (charts/playlists) — open metadata, no key
- ✅ `itunes.apple.com` search + RSS — open, incl. real podcast enclosure MP3s
- ✅ `play.radiojavan.com` pages + `host2.rjmedia-content.app` deterministic
  320 kbps pattern (HTTP 206 verified)
- ❌ Piped mesh (502) and YouTube innerTube player endpoints (PO-token
  attestation blocks datacenter IPs) — YouTube audio needs a token bridge,
  a residential relay, or device-side extraction; documented, not faked
- ❌ `api-v2.soundcloud.com` (401 without client_id)

## 4. Playback stack

- Web: native `HTMLAudioElement` with **gapless** via Web Audio scheduling,
  MediaSession API (lockscreen controls), offline via Service Worker + Cache
  Storage for pinned tracks/playlists.
- HLS only where a source provides it; plain progressive MP3/AAC first.
- Mobile/desktop: same gapless loop; offline cache in app storage.
- **All clients play through `packages/core`'s PlayerEngine** so queue logic,
  shuffle, repeat, crossfade and resume-position are written once and are
  byte-identical across devices.

## 5. Cross-device sync model

- Streaming-first (playback URLs resolved at play time, never downloaded to our
  servers) → keeps the server light and the legality story simple.
- Account-based: `DeviceSync` holds queue + position per device; PlayEvents feed
  RecentlyPlayed/insights; playlists sync instantly (server-authoritative).
- Pinned-offline lists are per-device by design (storage is local).

## 6. Frontend principles

- **RTL-first layouts that mirror** (navigation, player, gestures), Persian
  typography (Vazirmatn), with English as an equal locale — not a bolt-on.
- Dark-first design; the player is the product's hero surface (full-screen
  synced lyrics, mini-player, queue panel).
- Honest analytics dashboards for the self-hoster (no fake numbers — every
  metric comes from a real table; absence is shown as a state, not hidden).

## 7. Deployment

- Dev: `docker compose up` (postgres + api + web with hot reload).
- Prod: `docker compose -f docker-compose.remote.yml up` behind Caddy (auto-TLS);
  media stays at its original hosts; the server is the sync + discovery brain.
- GitHub Actions: typecheck + lint + test on PR; docker publish on tag.

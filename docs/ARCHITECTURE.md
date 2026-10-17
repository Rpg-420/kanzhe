# Architecture

> **Status:** the v1 *plan* (written before the first line of code) with
> implementation notes added 2026-10-16. Where plan and code differ, the note
> says so — the live schema (`apps/api/prisma/schema.prisma`) and the routes
> (`apps/api/src/*`) are the source of truth.
>
> Reviewed against the lessons of the Jamio platform (harmoniq) where the same
> problem space was built once already.

## 1. Monorepo layout

```
mymusic/
├── apps/
│   ├── web/          # Next.js 15 PWA — the main player (RTL-first, bilingual)
│   ├── api/          # Fastify + Prisma + PostgreSQL — the server (hosts sourcer/)
│   ├── mobile/       # Expo / React Native — Android + iOS
│   └── desktop/      # Tauri v2 shell (wraps the web player for Win/macOS/Linux)
├── packages/
│   ├── core/         # shared types, formatters, PlayerEngine, i18n contract
│   ├── sourcer/      # source registry + pure HTML/URL parsers (no DB, no HTTP)
│   ├── ui/           # shared style tokens + primitives (React is a peer)
│   └── (planned)     # a typed api-client shared by web/mobile/desktop
├── docs/
├── docker-compose.yml        # dev: postgres + migrate + api + web
├── docker-compose.remote.yml # prod: + Caddy (auto-TLS), only 80/443 published
├── deploy/Caddyfile
└── turbo.json
```

**Rule:** every app consumes the server through the shared contract in
`packages/core` (the typed api-client belongs here but is **planned** — today
clients call `fetch` directly). No app talks to Prisma directly except
`apps/api`.

## 2. Server core models

> The **v0 sketch** below is kept for context. The live schema is
> `apps/api/prisma/schema.prisma`; it differs where noted: `DeviceSync` is keyed
> by `userId` only (per-device keys are planned), `SourceConfig` (key + enabled)
> replaced the `Source` table, `DownloadTask` carries
> `(title, artist, source, status, streamUrl?, attempts, nextAttemptAt,
> sourceTried, trackId?, fulfilledAt?)` rather than a normalized identity, and
> three models were added since: `ApiKey`, `Webhook`, `Config`, and three more
> again: `AuditLog`, `WebhookDelivery`, `ScheduledJob`, `TrackVariant`.

```
Track        (id, title, artistName, albumTitle, coverUrl, streamUrl, bitrate,
              duration, source, sourceUrl, sourceId UNIQUE, hasLyrics, lyrics)
Artist       (id, name, slug UNIQUE, avatarUrl, bio?, deezerId?, spotifyId?)
Album        (id, title, artistId, coverUrl, year?)
Playlist     (id, ownerId, title, description, isPublic, coverUrl, isAuto, autoKind, updatedAt)  ← manual or auto-curated
PlaylistItem (playlistId, trackId, position)
TrackVariant (trackId, url, bitrate, format, source)  ← quality ladder
Source       (id, kind, config JSONB, enabled, health/log)  ← the plugin root
DownloadTask (title, artist, kind, source, externalId, status, streamUrl?,
              attempts, nextAttemptAt, sourceTried, trackId?, fulfilledAt?)  ← archive-first
User / Session / Like / PlayEvent / Follow (listening + social v2)
Profile / ProfileLike / ProfilePlay (family profiles — per-profile taste)
DeviceSync   (userId keyed — per-device keys still planned; position/queue snapshot)
ApiKey       (userId, name, prefix, keyHash sha256, scopes[], revokedAt)  ← bot auth
Webhook      (url, secret?, events[], enabled, lastStatus, lastDeliveryAt)  ← ingest events
WebhookDelivery (webhookId, event, payload, status, attempts, responseStatus?,
              error?, nextAttemptAt?, deliveredAt?)  ← retry/DLQ log
Config       (key, value)  ← runtime feature flags
AuditLog     (actorId?, actorEmail?, action, targetType?, targetId?, before?, after?, meta?)
ScheduledJob (name, type, payload?, intervalMinutes, enabled, nextRunAt?, lastStatus?)  ← in-proc scheduler
```

### Admin & automation surface (server modules)

One concern per file, all wired in `server.ts`:

- `acl.ts` — the role×module×action matrix + `requirePermission`; the single
  place admin authorization is decided. `GET /api/v1/admin/acl` exposes it.
- `audit.ts` — `recordAudit`/`auditFromReq` (best-effort: an audit failure never
  fails the mutation) + the viewer and CSV export routes.
- `webhooks.ts` — outbound POSTs with an HMAC signature; every attempt is a
  `WebhookDelivery` row, so failures form a retryable dead-letter queue.
- `retry.ts` — shared exponential backoff for the download queue + webhooks.
- `jobs.ts` — the scheduled-job registry/executor (`source.run`, `backup`,
  `playlist.generate`).
- `playlists-auto.ts` — auto-curated Weekly/Monthly Top from real PlayEvents.
- `duplicates.ts` — skeleton-based duplicate clusters + audited merge.
- `variants.ts` — the quality ladder (probe-gated `TrackVariant` add/promote/delete).
- `profiles.ts` — family profiles: the set, the default-profile bootstrap, and
  profile-scoped likes/history; recording a play also writes the global PlayEvent.
- `backup.ts` — dependency-free JSON snapshots of the content/account tables.
- `scheduler.ts` — one unref'd interval (60s) that runs the webhook retry sweep,
  the download auto-fulfil watcher, any due scheduled jobs, and (at most hourly)
  the audit-retention prune. `JAMIO_SCHEDULER=0` disables it.

## 3. The source-sourcer plugin system

`apps/api/src/sourcer` defines the plugins today (`SourceDef` + `SOURCES` +
`runSource`, with a run ledger); extracting them into a `packages/sourcer`
package is planned. The intended interface:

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

- Web: native `HTMLAudioElement` with next-track **preloading** for near-gapless
  transitions, MediaSession API (lockscreen controls), offline via Service Worker
  + Cache Storage for pinned tracks/playlists, playback speed with pitch
  preservation, and a full-screen Now Playing view. Sample-accurate gapless
  (Web Audio scheduling), crossfade and an equalizer remain **planned**: they
  require routing the element through an `AudioContext` (`MediaElementSource`),
  which silences cross-origin streams whose hosts omit CORS headers — so they
  ship behind a same-origin media proxy or CORS-enabled sources.
- HLS only where a source provides it; plain progressive MP3/AAC first.
- Mobile/desktop: same behaviour; offline cache in app storage.
- `packages/core`'s **PlayerEngine** (queue/shuffle/repeat/position, snapshot +
  restore, with tests) is shipped; the web player still drives its own `<audio>`
  and will migrate onto the engine. Cross-device resume rides on `DeviceSync`.

## 5. Cross-device sync model

- Streaming-first (playback URLs resolved at play time, never downloaded to our
  servers) → keeps the server light and the legality story simple.
- Account-based: `DeviceSync` holds queue + position per device; PlayEvents feed
  RecentlyPlayed/insights; playlists sync instantly (server-authoritative).
- Pinned-offline lists are per-device by design (storage is local).

## 6. Frontend principles

- **RTL-first layouts that mirror** (navigation, player, gestures), Persian
  typography (Vazirmatn), with English as an equal locale — not a bolt-on. The
  web app's `app/i18n.tsx` `LocaleProvider` owns the active locale (persisted,
  with a live `<html lang dir>` update) and exposes a bound `t()`; the shared
  dictionary and the `fa/en` contract live in `packages/core`.
- Dark-first design; the player is the product's hero surface (full-screen
  synced lyrics, mini-player, queue panel).
- Honest analytics dashboards for the self-hoster (no fake numbers — every
  metric comes from a real table; absence is shown as a state, not hidden).

## 7. Deployment

- Dev: `docker compose up` (postgres + `migrate` + api + web).
- Prod: `docker-compose.remote.yml` + `deploy/Caddyfile` — only Caddy (80/443) is
  published; it terminates TLS for `$DOMAIN` and serves the web app at `/` with
  the API under `/api/*` (and `/docs`). Media stays at its original hosts; the
  server is the sync + discovery brain.
- GitHub Actions: typecheck + test on PR (`.github/workflows/ci.yml`); tag-driven
  release workflow (`.github/workflows/release.yml`). Docker image publishing is
  planned.

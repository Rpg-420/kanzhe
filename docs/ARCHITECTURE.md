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
│   ├── core/         # types, formatters, PlayerEngine, i18n, typed api-client
│   ├── sourcer/      # source registry + pure HTML/URL parsers (no DB, no HTTP)
│   └── ui/           # shared style tokens + primitives (React is a peer)
├── docs/
├── docker-compose.yml        # dev: postgres + migrate + api + web
├── docker-compose.remote.yml # prod: + Caddy (auto-TLS), only 80/443 published
├── deploy/Caddyfile
└── turbo.json
```

**Rule:** every app consumes the server through the shared contract in
`packages/core`. Its typed client (`packages/core/src/api-client.ts`,
`createApiClient({ getToken })`) is what `apps/web` uses (`apps/web/app/api.ts`);
the mobile/desktop shells still call `fetch` directly and should move to it. No
app talks to Prisma directly except `apps/api`.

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
DeviceSync   (userId keyed — per-device keys still planned; track + full queue snapshot)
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

`apps/api/src/sourcer` runs the plugins: the registry and the pure HTML/URL
parsers live in `packages/sourcer` (imported by `apps/api` as
`@jamiomusic/sourcer`), while `apps/api/src/sourcer` keeps the side effects —
the probe gate, the run ledger, download fulfilment, webhook dispatch. The
contract is deliberately split across those two layers:

```ts
// packages/sourcer — shared, pure: no DB, no HTTP, no side effects
export interface SourceDef {
  key: string;                  // 'radiojavan' | 'nex1music' | 'tehranmusic' | ...
  label: string;
  baseUrl: string;
  listUrl: string;
  strategy: 'inline' | 'posts'; // MP3s on one listing page, or one song per post
  postLinkFilter?: RegExp;      // same-origin filter for post URLs
}
// SOURCES: SourceDef[] plus pure parsers: safeDecode, stripQuality, songKey,
// bitrateOf, splitArtistTitle, extractMp3s, extractPostLinks, guessFormat,
// pickBestVariant, parseRadioJavanPost, ogImage, rjStream — and a pure
// CircuitBreaker / CircuitBreakerRegistry state machine (see below).
```
```ts
// apps/api/src/sourcer — side effects, one IngestJob ledger row per run
export async function runSource(key: string, limit = 20): Promise<SourceRunResult>;
export async function persist(o: {
  title: string; artist: string; streamUrl: string; source: string; /* +cover, bitrate, sourceUrl, sourceId */
}): Promise<boolean>; // probe first, then upsert by the real identity (title, artistName)
```

There is **no** `MusicSource` interface with `discover()`/`resolveStream()` —
that was the pre-implementation sketch. An `AsyncIterable` discovery ABI is a
possible **v2 plan**, not shipped code; the shipped ABI is `SourceDef` + the
pure parsers + `runSource`/`persist` above.

**Non-negotiable rules (learned the hard way):**

1. **Archive-first playback** — a track becomes a real, playable row only after
   its stream URL passes a live probe (HTTP 2xx/206 on a Range request). The
   only wired discovery sources are the **Deezer chart**
   (`fetchDeezerChart`, `GET /api/v1/discover/tracks`) and **iTunes podcast
   search** (`searchItunesPodcasts`, `GET /api/v1/discover/podcasts`); both emit
   `DownloadTask` rows, never `Track` rows — no 30-second preview rows, no dead
   URLs, no fabricated anything. **YouTube, SoundCloud and Piped are
   exploratory only** — documented in `SOURCE-EXTRACTION-PLAYBOOK.md` and the
   measured playbook below, *not* wired as discovery sources.
2. Every source writes a **run ledger** (source, status, counts, samples) so the
   admin dashboard shows live state, never silence.
3. **Source runs are background jobs, not hidden work in a read path** — a run
   (`runSource`) is triggered by the admin "run now" button or the in-process
   scheduler, fetches with a **20 s timeout** and a **5-hop redirect cap** (each
   hop re-checked for SSRF), and is guarded by **one circuit breaker per source
   with a cooldown**: 3 consecutive failures open the circuit for 60 s, after
   which a single half-open probe decides recovery (admin view/reset at
   `GET/POST /api/v1/admin/sources/breakers*`). The rate-limit/throttle board
   (`GET /api/v1/admin/source-health`) is a **read-only metric** derived entirely
   from the `IngestJob` ledger — a source that never ran shows zero counts, and
   nothing is estimated or retried on a read. The probe gate *does* also run
   **synchronously inside write routes**: the two quality-ladder admin writes
   (add variant + promote variant), the admin track-edit write, and
   `POST /api/v1/tracks/import-url` — deliberate exceptions bounded by the same
   SSRF/timeout guard, not background crawling.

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

- `packages/core`'s **PlayerEngine** is the single source of truth for queue
  order, shuffle/repeat, transport state, position and snapshot/restore. The web
  app mounts **exactly one** `HTMLAudioElement`, owned by `PlayerProvider`
  (`apps/web/app/player.tsx`), wrapped around the whole layout; pages and
  `PlayerDock` drive it through `usePlayer()` instead of rendering their own
  audio. Internal navigation uses `next/link`, so playback survives route
  changes.
- Web: MediaSession API (lockscreen controls), playback speed with pitch
  preservation, per-track quality override, and in-queue editing
  (`playAt`/`move`/`removeAt`). Two `<audio>` decks (`apps/web/app/player.tsx`)
  make the handover gapless: the standby deck is **preloaded** 20s before the
  end (`PRELOAD_SECONDS`) and takes over without re-fetching, with a
  **crossfade** of 0/2/4/6/8/12s
  (default off). A **3-band equaliser** (low 140 Hz / mid 1.1 kHz / high 5.2 kHz,
  ±12 dB, flat/bass/vocal/bright presets) lives in `apps/web/app/audio-graph.ts`
  and is driven by the sound panel (`sound-panel.tsx`); sample-accurate gapless
  via Web Audio scheduling is still roadmap. All of the Web Audio work needs the
  element routed through an `AudioContext` (`MediaElementSource`), which silences
  cross-origin streams whose hosts omit CORS headers — so it engages only behind
  a same-origin media proxy or CORS-enabled sources.
- Offline: pinning caches the **absolute** stream URL (not the relative one) in
  the `jm-media` Cache, downloaded with CORS and, if the host refuses CORS,
  stored as an opaque `no-cors` response. The Service Worker
  (`apps/web/public/sw.js`) answers `Range` requests from the cached body with a
  sliced `206`, so the audio element can seek offline. Shell assets are
  cache-first; catalogue endpoints (`/tracks`, `/rails`,
  `/playlists/discover`) are network-first with an offline cache fallback; every
  other `/api/` call stays network-only.
- HLS only where a source provides it; plain progressive MP3/AAC first.
- Mobile/desktop: same behaviour; offline cache in app storage.

## 5. Cross-device sync model

- Streaming-first (playback URLs resolved at play time, never downloaded to our
  servers) → keeps the server light and the legality story simple.
- Account-based: `DeviceSync` holds the **full queue** (up to 100 ids), current
  track, position, shuffle/repeat and play state per device; PlayEvents feed
  RecentlyPlayed/insights; playlists sync instantly (server-authoritative).
- `PlayerProvider` pulls the snapshot **once per session** — and never over a
  queue the page has already set — then pushes debounced (800 ms) and every 10 s.
  Restoring a session does not record a play event.
- Pinned-offline lists are per-device by design (storage is local).

## 6. Frontend principles

- **RTL-first layouts that mirror** (navigation, player, gestures), Persian
  typography (Vazirmatn), with English as an equal locale — not a bolt-on.
  See "i18n contract" below.
- Dark-first design; the player is the product's hero surface (full-screen
  synced lyrics, mini-player, queue panel).
- Honest analytics dashboards for the self-hoster (no fake numbers — every
  metric comes from a real table; absence is shown as a state, not hidden).

### i18n contract

- **Dictionary:** `packages/core/src/messages.ts`. The fa catalog is the source
  of truth — `MessageKey` is derived from it, en is typed as
  `Record<MessageKey, string>`, and tests assert placeholder parity
  (`{name}`, `{n}`) in both directions. Add a string to fa first, then en.
- **Formatting:** `packages/core/src/i18n.ts` owns `t(locale, key, params)` and
  `formatNumber`/`formatDate`/`formatDateTime`/`formatDuration`. Digits and
  calendars come from `Intl` (Persian digits + Jalali for fa, Latin + Gregorian
  for en) — pages never call `toLocaleString` ad hoc.
- **Web wiring:** `apps/web/app/i18n.tsx` mounts a `LocaleProvider` in the root
  layout. It restores `localStorage['jm_locale']` after hydration (SSR always
  renders Persian), keeps `<html lang dir>` in sync, and exposes `useLocale()`:
  `locale`, `setLocale`, `toggle`, `t`, `num`, `date`, `dateTime`, `dir`.
  `LocaleToggle` and the translated `SkipLink` live here too; every page header
  includes the toggle so a visitor can switch from anywhere.
- **Scope:** catalog strings cover UI chrome and page copy. Catalogue data
  (track/artist/playlist titles, descriptions, source labels, profile names)
  is shown exactly as stored — it is content, not interface. Static SSR
  metadata (`layout.tsx`, `manifest.ts`) is fa-first by design.
- **Accessibility floor (WCAG 2.1 AA):** labelled icon-only controls and
  inputs, `aria-pressed`/`aria-expanded`, `role="status"`/`"alert"`, modal
  dialogs with focus management and Escape, landmark roles, `scope="col"` table
  headers, skip-link, visible focus rings and `prefers-reduced-motion`. Run
  axe-core against each new surface in both locales (see ROADMAP Sprint 3).

## 7. Deployment

- Dev: `docker compose up` (postgres + `migrate` + api + web).
- Schema: committed Prisma migrations (`apps/api/prisma/migrations/`) applied by
  `migrate deploy`; `scripts/migrate.ts` baselines databases created before the
  migration history existed.
- Prod: `docker-compose.remote.yml` + `deploy/Caddyfile` — only Caddy (80/443) is
  published; it terminates TLS for `$DOMAIN` and serves the web app at `/` with
  the API under `/api/*`. **`/docs` is deliberately not proxied in production**
  (reach Swagger through an SSH tunnel); Caddy adds the basic security headers.
  Media stays at its original hosts; local archive files live in `./media`
  (mounted read-only into the API). Quarantine and backups are named volumes.
- Trust boundary: `TRUST_PROXY=1` only when behind Caddy (needed for per-client
  auth rate limiting), `CORS_ORIGINS` lists the web origin(s) allowed to call the
  API, and `ADMIN_BOOTSTRAP_EMAIL` pins the owner account.
- GitHub Actions: `npm ci` + typecheck + test + monorepo build + Docker image
  builds (`.github/workflows/ci.yml`); tag-driven release workflow
  (`.github/workflows/release.yml`). Docker image publishing is planned.

---

## لایهٔ ذخیره‌سازی رسانه (فاز ۱–۵ طرح ذخیره‌سازی)

- مدل داده: `MediaObject` (sha256 یکتا، `sizeBytes BIGINT`) و `MediaReplica` (backend/bucket/key یکتا، PENDING→UPLOADING→READY|FAILED|RETIRED)؛ `Track.mediaObjectId` و `TrackVariant.mediaObjectId` nullable. `url` در DB ذخیره نمی‌شود و از key+base ساخته می‌شود.
- درایورها در `apps/api/src/storage/`: `local`، `ftp-hot`، `s3` (Master/Arvan)، `uploadam`، `mock` با قرارداد مشترک `put/head/delete/publicUrl/healthy/verify`.
- سرو: `storage/serve.ts` + مسیرهای ۳۰۲ در `stream.ts` (`/stream/:id`، `/stream/:id/variant/:vid`، `/media/:slug`؛ `download=1` مستثنی) و `publicTrack` (`playbackUrl`/بازنویسی کاور). serializer از snapshot تنظیمات `mediaRouting` استفاده می‌کند که در `config.ts` نگه داشته می‌شود.
- خط لوله: `ingest.ts` (sha→MediaObject+replica PENDING) → `worker.ts` (claim/lease→put→verify→READY) → `archive.ts` (archive-on-play از کش resolver) → `migrate.ts` + `scripts/storage-migrate.mjs` (مهاجرت idempotent با manifest/AdminOperation/نردبان بیتریت در `ladder.ts`).
- سیاست دیسک: `policy.ts` (پاک‌سازی `.part`/`.measure-*` قدیمی، `diskStatus`)؛ `eviction.ts` پلنر غیرفعال working-set بر اساس `PlayEvent`.
- پایش: مدل `BandwidthSample` + هوک `onResponse` (با `MEDIA_BANDWIDTH_METER`)؛ ادمین `storage/*` + `storagePlan` در `system-health`.
- بکاپ/بازیابی: `scripts/offsite-backup.mjs` (لوکال/`s3://`)، `cold-crypto.mjs` (KZCOLD1 چانکی)، `cold-copy.mjs` (upload.am ×۳ + manifest + resume)، `recovery-kit.mjs` (کیت آروان)، `docs/RECOVERY-RUNBOOK-FA.md`.


# Roadmap

> Bootstrap written 2026-10-15. Audited against the code 2026-10-16 — checkboxes
> below now reflect what actually runs, not what was planned.
>
> Legend: `[x]` shipped · `[scaffold]` skeleton committed, not wired end-to-end ·
> `[ ]` not started.

## Phase 0 — Bootstrap ✅ DONE

- [x] Repo, docs, license (AGPL-3.0), backlog
- [x] Monorepo skeleton — **npm workspaces** with `apps/web`,
      `apps/api`, `apps/mobile`, `apps/desktop`, `packages/core`; health endpoint;
      **Turborepo** installed for optional task running (`npx turbo run typecheck`),
      while CI uses the npm scripts directly
- [x] CI — typecheck + tests (`.github/workflows/ci.yml`); tag-driven release
      workflow (`.github/workflows/release.yml`); `turbo.json` is present for
      optional task running (`npx turbo run build`), CI uses npm directly
- [x] Docker compose: postgres + `migrate` + api + web, with Dockerfiles
      (`apps/api/Dockerfile`, `apps/web/Dockerfile`); plus a production
      `docker-compose.remote.yml` (only Caddy published, auto-TLS, single origin —
      see `deploy/Caddyfile`)

## Phase 1 — v1 MVP (playable end-to-end) ✅ CORE DONE (2026-10-15)

- [x] Auth (email+password → hashed sessions), Users
- [x] Track/Artist + import local MP3 folder (filename convention **and** ID3 tags
      via `music-metadata`)
- [x] Player (web): play/pause/prev/next/seek, shuffle, repeat, 15s skip, sleep
      timer, playback speed (0.75×–2×), full-screen Now Playing, drag-reorder queue
- [x] Playlists (create/add), Likes, Recently played
- [x] Persian search — **DB-side** over an indexed `searchText` column (folded
      title+artist + Latin respelling + consonant skeleton, trigram GIN index);
      rebuilt with `scripts/backfill-search-text.ts`
- [x] PWA manifest + service worker + pin-to-offline
- [x] Source plugins via `sourcer/`: RadioJavan ✅ (6/6 live), TehranMusic,
      Nex1Music (12/15 live), Mifa, ir-music — each with run-ledger + admin panel
- [x] Admin dashboard: sources health + run-now + users + import-* + ledger +
      editable tracks (stats/analytics next)

## Phase 2 — Multi-device

- [x] `packages/core` PlayerEngine — framework-agnostic queue/shuffle/repeat/position
      state machine with tests (`packages/core/src/player-engine.ts`); web still
      drives its own `<audio>` but shares the type contract
- [x] Workspace packages grow real seams — `@jamiomusic/sourcer` (source
      registry + pure HTML/URL parsers, no DB/HTTP) and `@jamiomusic/ui` (style
      tokens + primitives, React as a peer), each with its own test suite; the
      API and the web app consume them instead of local copies
- [x] DeviceSync — `DeviceSync` model + `GET/PUT /api/v1/sync`; the web player
      resumes the last session on login and pushes state (on transport change + every 10s)
- [scaffold] Mobile app (`apps/mobile`) — real login + auth'd playback + next, no
      baked-in IP; full parity with the web player still pending
- [scaffold] Desktop (Tauri v2) — real `src-tauri` crate + config + placeholder
      icons; `tauri dev/build` needs the Rust toolchain and is untested here;
      downloads/quality selector pending
- [x] Lyrics v1: LRCLIB fetch + cached + player pane; full-screen synced view
      (big cover + live lyric line) now shipped
- [x] Chart ingestion wherever a real file can be resolved: Deezer charts +
      iTunes podcast search land in a `DownloadTask` queue
      (`GET /api/v1/discover/*`, admin `POST /api/v1/admin/downloads/*`); a task
      only becomes a playable `Track` after an admin attaches a real stream and
      `probeStream` accepts it — discovery never fabricates a track
- [x] Download-task automation — `attempts` + exponential `nextAttemptAt` +
      `POST /api/v1/admin/downloads/:id/retry`, and a post-run auto-fulfil watcher
      that closes PENDING tasks the archive now satisfies (title+artist), firing
      the `download.fulfilled` webhook
- [x] Personal Wrapped — `GET /api/v1/me/wrapped` aggregates a year of real
      PlayEvents (totals, top tracks/artists/sources, hourly histogram); web page
      at `/wrapped`

## Phase 3 — Community & polish

- [x] Listen Together rooms — REST + WebSocket hub; every REST mutation and WS
      action broadcasts a fresh room snapshot
- [x] Source registry — public `GET /api/v1/sources` plus DB-backed
      enable/disable (`SourceConfig` + `/api/v1/admin/source-config`); installing
      third-party *code* stays in-repo (`sourcer/`) by design, not remote
- [x] Public API docs — OpenAPI via `@fastify/swagger`, Swagger UI at `/docs`
- [x] Bot API keys — `/api/v1/admin/api-keys` (shown once, sha256-hashed,
      revocable); `x-api-key` authenticates as the owner with the reduced role
      `bot`. Ingest **webhooks** — `/api/v1/admin/webhooks`, HMAC-signed
      fire-and-forget POSTs on `ingest.completed` / `download.fulfilled`
- [x] Runtime config flags — `GET /api/v1/config` (public) and
      `/api/v1/admin/config`; `registrationEnabled` gates `/auth/register`
- [x] **Per-module ACL** — `acl.ts` role×module×action matrix
      (`superadmin/editor/moderator/viewer`), every admin route gated via
      `requirePermission`, `GET /api/v1/admin/acl` exposes the matrix; the admin
      panel shapes its sections + write controls from it
- [x] **Admin audit log** — `AuditLog` on every admin mutation (actor + before/
      after JSON), in-panel viewer, `GET /api/v1/admin/audit/export` (CSV), and a
      **retention policy** (`auditRetentionDays` window, prune-now, hourly sweep)
- [x] **Webhook delivery log + retry/DLQ** — `WebhookDelivery` per attempt;
      failed deliveries keep `attempts`/`nextAttemptAt`/error in a dead-letter
      queue, with per-row retry, a retry-due sweep and a background retry sweep
- [x] **Scheduled jobs + backups** — `ScheduledJob` manager (`source.run`,
      `backup`, `playlist.generate`) driven by an in-process scheduler tick; JSON
      backups of the content+account tables created/listed/downloaded from the panel
- [x] **Auto-curated playlists** — `playlist.generate` aggregates real PlayEvents
      (7/30d) into one upserted public `Playlist` per kind, surfaced on the home
      page via the public `GET /api/v1/playlists/discover` rail
- [x] **Duplicate merge approval queue** — `/api/v1/admin/duplicates` clusters
      tracks by consonant skeleton; merge re-points plays/likes/playlist/room
      references to a chosen canonical track and is audited (`track.merge`)
- [x] **Playlist porting** — `POST /api/v1/playlists/import` paste-a-list that
      fuzzy-matches each line against the archive (unknowns returned, never faked)
- [x] **Quality ladder** — `TrackVariant` keeps every probe-gated stream a source
      or admin resolves; `GET /api/v1/tracks/:id/variants` (public) + admin
      add/promote/delete, with a player quality picker
- [x] **Family profiles** — `Profile`/`ProfileLike`/`ProfilePlay`; one account holds
      up to 6 profiles, each with its own likes + play history (recording a profile
      play also writes the global PlayEvent); `/api/v1/profiles*`, the default
      profile is created lazily, `scripts/backfill-profiles.ts` seeds existing
      accounts, and the web player + profile page switch the active profile
- [x] Telegram bot: `/start`, `/search`, `/now` + hourly release radar
      (`apps/api/scripts/telegram-bot.ts`)
- [x] GitHub publication: CONTRIBUTING, CODE OF CONDUCT, SECURITY, LICENSE, CI
      (typecheck + test), tag-driven release workflow, issue + PR templates
- [partial] i18n + a11y — shared `packages/core/src/i18n.ts` (locale/dir/messages)
      **wired end-to-end**: a web `LocaleProvider` (persisted FA/EN toggle, live
      `<html lang dir>`), chrome labels switch live, skip-link, focus-visible
      rings, landmarks and `prefers-reduced-motion`; page-body copy is still
      Persian-only and a full WCAG 2.1 AA audit is still open

## Locked decisions (owner, 2026-10-15)

- Brand: **Jamio Music / جامیو موزیک**
- License: **AGPL-3.0**
- Default locale: **fa-IR, RTL-first** (English secondary)
- Design system: see docs/UI-UX.md (Vazirmatn/Estedad, FarsiUI kit, unslop gate, lahne-man tone rules)
- Full admin + automation surface is v1, not an afterthought (see docs/ADMIN.md)

## Operational notes (added 2026-10-16)

- Search is a **cache column**: after changing `apps/api/src/lib/search-core.ts`,
  run `npx tsx scripts/backfill-search-text.ts` (from `apps/api`) to rebuild
  `Track.searchText`.
- Applying the schema (new dev DB or after pulling the `searchText` change):
  `npx prisma db push` from `apps/api`, or `docker compose up` (the `migrate`
  service runs `db push` before the API starts).
- Admin delete is a **restorable quarantine**: the row is written to
  `apps/api/.quarantine/<id>.json` before removal and can be restored from the
  admin panel.
- Live smoke test (needs a running API + DB, cleans up after itself):
  `npx tsx scripts/smoke-live.ts` from `apps/api`
  (`SMOKE_API=http://localhost:4010/api/v1` to point elsewhere). It covers API
  keys, webhooks (+ DLQ/retry), config flags, ACL, download retry/auto-fulfil,
  audit (incl. CSV export), backups and scheduled jobs, and Wrapped.
- The in-process scheduler runs every 60s (webhook retries, download auto-fulfil,
  due jobs); disable with `JAMIO_SCHEDULER=0`, retune with `JAMIO_SCHEDULER_MS`.
- JSON backups are written to `apps/api/backups/` (git-ignored) and downloaded
  from the panel by a superadmin.
- Remote deploy: copy `docker-compose.remote.yml` + `deploy/Caddyfile`, set
  `DOMAIN` and `POSTGRES_PASSWORD` in a sibling `.env`, then
  `docker compose -f docker-compose.remote.yml up -d --build`. Only Caddy is
  published; the API is served under `/api/*` (+ `/docs`) on the same origin.

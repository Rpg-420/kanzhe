# Roadmap

> Bootstrap written 2026-10-15. Audited against the code 2026-10-16 — checkboxes
> below now reflect what actually runs, not what was planned.
>
> Legend: `[x]` shipped · `[scaffold]` skeleton committed, not wired end-to-end ·
> `[ ]` not started.

> **Canonical unit/integration test count:** **722 tests** in the latest verified
> full green run (core 148, sourcer 47, ui 3, api 510, desktop 14). Playwright
> E2E specs are a separate suite (**13 passing**) and are not included in this
> total. The per-sprint "Verified" notes below captured the count at the moment
> each phase shipped; CI remains authoritative for green status.
> [CHANGELOG.md](../CHANGELOG.md) is the authoritative, dated verification record.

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
      API imports `@jamiomusic/sourcer` directly, while the web app consumes it
      **only through the API** (the web imports only `@jamiomusic/ui`)
- [x] DeviceSync — `DeviceSync` model + `GET/PUT /api/v1/sync`; the web player
      resumes the last session on login and pushes state (on transport change + every 10s)
- [x] Mobile app (`apps/mobile`) — real login + auth'd playback, prev/next,
      ±15s seek and progress, no baked-in IP; the session token persists in
      `expo-secure-store` and is validated on launch. Queue actions, profiles,
      rooms, offline pins/catalog, an explicit offline-first mode, visible action
      queue and conflict list are wired. Only full airplane-mode browsing and
      native lockscreen parity are still partial.
- [x] Desktop (Tauri v2) — real `src-tauri` crate + config; `frontendDist`
      bundles a server-address screen (not a developer's localhost), the shell has
      a CSP, a generated music-note icon set, native menubar, system tray, OS
      media keys, native folder import and a quality-cycling menu item.
      `cargo check` now runs locally and passes; downloads remain manual.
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

## Phase 3 — Community & polish ✅ DONE (2026-11-06)

- [x] Listen Together rooms — REST + WebSocket hub; every REST mutation and WS
      action broadcasts a fresh room snapshot, and **room chat** ships over the
      same socket (`{type:"chat"}` → `{type:"message"}`) with REST fallback
- [x] **Public profiles + follows + activity feed** — `/u/[id]` (public
      playlists, opt-in activity, follow button) and `/feed` (public playlists
      and opt-in likes/plays from followed users)
- [x] **Collaborative playlists** — roles (owner/editor/viewer), owner-managed
      invite codes with join-by-code, and self-leave; all managed from `/profile`
- [x] Source registry — public `GET /api/v1/sources` plus DB-backed
      enable/disable (`SourceConfig` + `/api/v1/admin/source-config`); installing
      third-party *code* stays in-repo (`sourcer/`) by design, not remote
- [x] Public API docs — OpenAPI via `@fastify/swagger`, Swagger UI at `/docs`
- [x] Bot API keys — `/api/v1/admin/api-keys` (shown once, sha256-hashed,
      revocable, optionally expiring); `x-api-key` authenticates as the reduced
      role `bot` **and is constrained by the key's own scopes** (`module`,
      `module:read|write`, `read|write`, `*`) — storing scopes without checking
      them made every key a superadmin key. Ingest **webhooks** —
      `/api/v1/admin/webhooks`, HMAC-signed (`sha256=<hex>`) fire-and-forget POSTs
      on `ingest.completed` / `download.fulfilled`, with a secret-rotation route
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
      tracks by consonant skeleton; a transactional merge re-points
      plays/likes/playlist/room **and profile likes/history, track variants and
      download tasks** to a chosen canonical track, supports a `dryRun` preview,
      and is audited (`track.merge`) only when it actually ran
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
- [x] **i18n + a11y** — the shared catalog lives in
      `packages/core/src/messages.ts` (fa is the source of truth for
      `MessageKey`; en must mirror it, placeholder parity enforced by tests) and
      every user-facing string in the web app now comes from it: home, artist,
      wrapped, profile, room, admin and the track editor. A web `LocaleProvider`
      persists the FA/EN choice, keeps `<html lang dir>` live, and hands pages
      bound `t`/`num`/`date`/`dateTime`; a `LocaleToggle` sits on every page
      header and a translated skip-link leads the tab order. WCAG 2.1 AA
      audited with axe-core — see Sprint 3. Stored catalogue data (track/artist/
      playlist titles, source names) intentionally keeps its original language

## Sprint 1 — Production readiness ✅ DONE (2026-10-28)

- [x] **Docker images actually build** — both Dockerfiles copy every workspace
      manifest, use `npm ci`, run as the non-root `node` user, and declare
      `tsx`/`prisma`/`@prisma/client` as runtime deps; CI now runs `npm ci`,
      `npm run build` and `docker build` for both images
- [x] **Versioned Prisma migrations** — `20261028000000_init` baseline +
      `scripts/migrate.ts` (baselines old `db push` databases), compose uses
      `migrate deploy`
- [x] **Auth hardening** — async scrypt (no event-loop blocking), rate limits on
      login/register, `POST /api/v1/auth/logout` + expired-session pruning, and
      `ADMIN_BOOTSTRAP_EMAIL` replaces the silent first-user-superadmin rule
- [x] **Network hardening** — CORS allowlist (`CORS_ORIGINS`), opt-in
      `TRUST_PROXY`, SSRF guard on webhook URLs and stream probes (incl. every
      redirect hop), quarantine path-traversal check, webhook secrets masked in
      API responses, CSV formula-injection guard
- [x] **Deploy surface** — production Caddy no longer publishes `/docs`;
      security headers; persistent quarantine/backup volumes and a `./media`
      mount for local imports; healthchecks + `init` in compose
- [x] WebSocket room auth moved out of the URL (first-message `{type:"auth"}`)

**Verified on 2026-10-28:** `npm run typecheck` (now covers
`apps/api/scripts`), `npm test` and `npm run build` are green;
the committed migration SQL is byte-identical to
`prisma migrate diff --from-empty --to-schema-datamodel`; the Next standalone
bundle (with `outputFileTracingRoot` pinned to the monorepo root) starts and
serves `200`, and the API's production `start` command answers
`/api/v1/health` with `200`. `docker build` and `migrate deploy` against a live
Postgres were **not** exercised here — the Docker daemon was unavailable on the
dev machine; CI's `docker` job builds both images on every push.

## Sprint 2 — Playback core ✅ DONE (2026-10-28)

- [x] **One global player** — `apps/web/app/player.tsx` mounts a
      `PlayerProvider` (client) inside the root layout, wrapping a single hidden
      `<audio>`; `PlayerEngine` stays the source of truth for queue order,
      shuffle/repeat, position and snapshots. The home, artist and room pages no
      longer own an `<audio>` element
- [x] **Transport that survives navigation** — a `PlayerDock` renders on every
      page except `/` (full player) and `/room` (room transport); internal links
      now use `next/link`, so moving between pages keeps the same media element
      playing. Playing a track in any list queues the whole list and starts at
      the clicked row (`setQueue` now honours `startIndex`)
- [x] **Engine queue editing** — `playAt`, `move`, `removeAt` on `PlayerEngine`
      (with tests); the home queue panel jumps, reorders (drag + ↑/↓) and
      removes through the shared engine
- [x] **Honest play accounting** — a PlayEvent is recorded once per real track
      change, with the active family profile; resuming a DeviceSync session no
      longer fabricates a play, and the artist/room pages no longer fire their
      own `/plays` calls
- [x] **DeviceSync carries the full queue** — the snapshot stores up to 100
      queue ids; `GET /api/v1/tracks?ids=…` hydrates them in one batched request
      (order preserved, max 100 ids); a pull never overrides a queue the page
      has already set
- [x] **Real offline** — pins are stored as absolute stream URLs (legacy bare
      paths migrate on load) and cached by the service worker; the SW answers
      `Range` requests by slicing the pinned file (206 + `Content-Range`), keeps
      `jm-media`/`jm-api` across deploys, caches the public catalogue
      network-first, and falls back to the cached shell for navigations
- [x] **Room transport on the shared player** — room queue maps to
      `PlayerTrack`, the front item plays for every member, a natural end asks
      the server to advance (`onEnded` claim) instead of guessing locally, and
      leaving the room stops playback. Fixed the WS snapshot shape
      (`{type:"room"}` lacked `inRoom`) and body-less room POSTs that Fastify
      rejected for an empty JSON body

**Verified on 2026-10-28 (live API + Postgres, headless Chromium):**
`npm run typecheck` (all workspaces), `npm test` and
`next build` are green. Browser run: clicking a row deep in the list played
that row; playback continued across a home → artist navigation with exactly one
`<audio>`; offline pinning stored the absolute URL in `jm-media` and a simulated
`Range: bytes=100-199` returned `206` with `100` bytes from the cached file;
DeviceSync restored track + position after a reload while a freshly queued
queue was left alone; the room front track played, "بعدی" emptied the shared
queue and stopped playback, and a natural end called `POST /rooms/next` exactly
once. Full airplane-mode playback and the mobile/desktop shells were **not**
exercised here.

## Sprint 3 — Bilingual UI + accessibility ✅ DONE (2026-10-28)

- [x] **Every page speaks both locales** — the fa catalog in
      `packages/core/src/messages.ts` is the source of truth and the en catalog
      mirrors it (`MessageKey` is derived from fa, so a missing en key or a
      mismatched `{placeholder}` set fails typecheck/tests). Home, artist,
      wrapped, profile, room, admin and the track editor render only catalog
      strings; the last hardcoded Persian page bodies are gone
- [x] **One locale source of truth in the web app** — `LocaleProvider`
      (`apps/web/app/i18n.tsx`) persists `jm_locale`, restores the choice after
      hydration, updates `<html lang dir>` live, and exposes `t`, `num`, `date`,
      `dateTime` and `dir`; pages never format digits or dates by hand. Dates
      follow `Intl` (Jalali for fa, `en-US` for en) and numbers switch between
      Persian and Latin digits
- [x] **The switch is reachable everywhere** — `LocaleToggle` ships in the home
      header and on the artist, wrapped, profile (including the signed-out
      state), room (including the signed-out state) and admin headers, with a
      fallback style so new pages can't ship an invisible control
- [x] **Accessibility pass** — icon-only buttons and form fields carry
      `aria-label`s, toggles expose `aria-pressed`/`aria-expanded`, toasts use
      `role="status"`/`role="alert"`, dialogs `role="dialog"` +
      `aria-modal` + autofocus + Escape, landmark roles (`search`, `region`,
      chart `img`), `scope="col"` table headers, a translated skip-link, visible
      `focus-visible` rings and `prefers-reduced-motion` handling
- [x] Fixed during the pass: fa back links now point `→` in RTL, English plurals
      read "1 member"/"1× played" instead of "1 members"/"1 plays", and the
      MediaSession album falls back to the localized app name

**Verified on 2026-10-28 (production `next build` + `next start` on :3100 with
the live API):** web `tsc`, the full `npm run typecheck`, `npm test` and `next build` are green. In Chromium the FA/EN
toggle flipped `<html lang dir>` between `fa-IR/rtl` and `en-US/ltr` on every
page, persisted across reloads, and swapped digits + Jalali/en-US dates
together; the signed-in pages (profile, room, admin) and their signed-out
states were checked with a throwaway superadmin account, deleted afterwards.
axe-core 4.10.3 (`wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa`) reported **0
violations** on `/`, `/profile`, `/wrapped`, `/room` and `/admin` in both
locales (the only entries left in axe's "incomplete" bucket were
`color-contrast` and, on admin, `th-has-data-cells` — checks axe cannot decide
consistently from the DOM alone). Airplane-mode playback, the mobile/desktop
shells and a Docker build were **not** exercised here.

## Phase 4 — radio, portability, loudness, scrobbling ✅ DONE (2026-11-17)

- [x] **Radio mode** — `GET /api/v1/tracks/:id/radio?limit=20`; similarity from
      the row itself (artist by id *or* name, identical folded corpus, shared
      consonant skeleton), same-source only as a tie-break, bounded read and a
      shuffle inside relevance tiers. Web: a radio button on every row, playlist
      row, dock and now-playing bar that queues `[seed, …similar]`.
- [x] **Whole-library export** — `GET /api/v1/me/export` (account, profiles,
      playlists+items, likes, newest 5000 plays) as a JSON attachment, and an
      "export my library" button in the profile page. No hashes, tokens, invite
      codes or stream/source URLs.
- [x] **Loudness normalisation** — `Track.gainDb`/`peak` in the public payload,
      admin `PATCH /admin/tracks/:id/gain` (audited + validated) plus
      `POST /admin/tracks/:id/measure-loudness` (ffmpeg EBU R128, optional
      binary, import-root/SSRF-guarded input), and the web player trims through
      its Web Audio chain using `10^(dB/20)` clamped so `peak × factor ≤ 0.99`,
      behind a persisted preference (default on). A null gain is honest
      "not measured", never a guess.
- [x] **Last.fm scrobbling** — opt-in per user: `auth.getToken` →
      `auth.getSession` handshake, a `Scrobble` queue drained by the scheduler
      with lease + exponential backoff and `api_sig` signing, first-attempt
      dead-lettering for `ignored` plays, and no session key in any response or
      backup. The whole surface returns `configured:false` (and `/start` a clear
      `503`) when the operator has not set `LASTFM_API_KEY`/`_SHARED_SECRET`.
- [x] **Persian voice search** — `SpeechRecognition` with `lang="fa-IR"`, hidden
      when unsupported, feeding the existing live search.
- [x] **Accent from cover art** — pure histogram + WCAG-AA contrast check applied
      as a scoped `--jm-cover-accent`, silent fallback for missing/tainted covers.
- [x] **`npm run status`** — `docs/STATUS.md` is generated from the tree
      (workspaces, test files, every route, migrations, env vars, i18n parity).

**Verified on 2026-11-17:** `npm run typecheck`, `npm run lint` and `next build`
clean; `npm test` with a live Postgres and four consecutive API runs are green. Live probes: radio
returned the seeded same-artist siblings with `gainDb`/`peak` and no
`sourceUrl`; `/me/export` → `200` + attachment (and `401` signed out);
`/me/lastfm` → `configured:true` with `/start` surfacing Last.fm's rejection as a
clean `502`; headless Chromium queued B and C from a radio click and resolved
`#1e88e5` from the cover. Not exercised: audible normalisation, the Last.fm
linked state (needs a real key) and the tainted-cover fallback.

## Phase 5 — waveform, dedupe, routing, rate-limit board ✅ DONE (2026-11-17)

- [x] **Waveform seek bar** — `GET /tracks/:id/waveform` (200 bins, ffmpeg EBU-free
      PCM decode, cached on `Track.waveform`), drawn behind the accessible range
      input in the home transport and the dock, with a silent fallback.
- [x] **Import dedupe by duration** — duplicate clusters now need compatible
      durations (both known, within `max(6 s, 4 %)`), anchored per sub-cluster so
      a chain of slightly-different lengths cannot collapse distinct takes.
- [x] **Media routing** — `Config.mediaRouting { mode, hosts }` + admin editor.
      `proxy` (default) keeps everything on `/stream/:id`; `direct` hands out CDN
      URLs except for the listed hosts, and a failed direct load is retried once
      through the gateway (a CDN without CORS cannot feed the audio graph).
- [x] **Source rate-limit board** — `GET /admin/source-health` from the ingest
      ledger only (24 h runs/failures/throttles + last throttle, `—` when a source
      never ran), rendered as a second table on `/admin/sources`.

**Verified on 2026-11-17:** typecheck, lint and `next build` clean; `npm test` (with Postgres + ffmpeg) on three consecutive runs, nothing
skipped; a real tone produced 200 bins and a 0.06 s cached read; the routing
PATCH rejected `CDN.Example.com`/`https://x/y` with `400`; headless Chromium
proved proxy-mode playback through `/api/v1/stream/<id>` and the direct-mode
gateway fallback. Not exercised: `prefers-reduced-motion`, a throttled source.

## Phase 6 — timed comments, rule-built playlists ✅ DONE (2026-11-17)

- [x] **Timed comments** — `TrackComment` + `GET/POST/DELETE
      /tracks/:id/comments` (public list windowed and capped, `atSeconds` clamped
      to the track duration, per-user rate limit, author-or-moderator delete) and
      a timeline on `/track/[id]` whose `mm:ss` chips seek the shared player.
- [x] **Auto-playlist rule builder** — `PlaylistRule` with a strict rule schema
      (unknown keys are rejected; a rule with no filter and no sort is refused),
      transactional rewrite of one stable public `isAuto` playlist, admin
      CRUD + run-now under `/admin/playlist-rules`, a `/admin/rules` panel, and a
      scheduler sweep (daily >20 h, weekly >6 days, 5 per tick).

**Verified on 2026-11-17:** typecheck, lint and `next build` clean; `npm test` with a real Postgres and two consecutive API runs are green. Headless Chromium proved the comment timeline
(chip → seek to 42 s, then to 100 s), posting through the UI, the signed-out
state, and the whole rule lifecycle including the server's 409. Not exercised:
deleting a comment through the UI (API-tested) and the per-user 429 path.

## Phase 7 — adaptive bitrate, OLED, queue from chat ✅ DONE (2026-11-17)

- [x] **Adaptive bitrate** — pure `pickVariant()` over `navigator.connection`
      (`slow-2g`/`2g` → lowest, `3g` → middle, `4g`/absent → highest,
      `saveData` → lowest), variants cached per track, re-picked on `change`, a
      pinned tier always wins, and the position survives the switch.
- [x] **OLED theme** — `theme: default | oled` in the audio prefs, applied as
      `data-theme` on `<html>` with a pre-paint restore and a pure-black token
      block; layout untouched.
- [x] **Queue from chat** — Telegram `/link <jamk_…>`, `/unlink`,
      `/queue <query>` appending to the account's DeviceSync queue, plus a
      session-authed `/api/v1/me/telegram` mirror; search folding now lives in one
      shared helper used by the API, the import and the bot.

**Verified on 2026-11-17:** typecheck and lint clean; `npm test` with a real Postgres and three consecutive API runs are green. Headless Chromium proved every adaptive rung
(3g→middle, 4g→highest, saveData→lowest, no API→highest, pinned tier wins, live
`change` re-pick) and the OLED toggle (`--bg #000000`, survives reload
pre-paint, 12 element rects identical). Not exercised: position across a real
downgrade and the bot's Persian replies (script long-polls Telegram).

## Locked decisions (owner, 2026-10-15)

- Brand: **Kanzhe Radio / کانژه**
- License: **AGPL-3.0**
- Default locale: **fa-IR, RTL-first** (English secondary)
- Design system: see docs/UI-UX.md (Vazirmatn, `packages/ui` tokens; FarsiUI evaluated/not adopted — Tailwind mismatch; unslop detector + lahne-man skill vendored with `npm run lint:design` / `lint:tone`)
- Full admin + automation surface is v1, not an afterthought (see docs/ADMIN.md)

## Operational notes (added 2026-10-16)

- Search is a **cache column**: after changing `apps/api/src/lib/search-core.ts`,
  run `npx tsx scripts/backfill-search-text.ts` (from `apps/api`) to rebuild
  `Track.searchText`.
- Applying the schema: the schema is versioned with committed migrations
  (`apps/api/prisma/migrations/`). Run `npx prisma migrate deploy` from
  `apps/api`, use `npx prisma migrate dev` after changing the schema, or just
  `docker compose up` — the `migrate` service runs `migrate deploy` and
  baselines a database created with the earlier `db push` builds first.
- Admin delete is a **restorable quarantine**: the row is written to
  `apps/api/.quarantine/<id>.json` before removal and can be restored from the
  admin panel.
- Live smoke test (needs a running API + DB, cleans up after itself):
  `npx tsx scripts/smoke-live.ts` from `apps/api`
  (`SMOKE_API=http://localhost:4010/api/v1` to point elsewhere). It covers API
  keys, config flags, ACL, download retry/auto-fulfil, audit (incl. CSV export),
  backups and scheduled jobs, and Wrapped. The webhook, DLQ and probe-gated
  variant sections need a **publicly routable** callback target — the API's SSRF
  guard rejects loopback/private URLs — so on a local run they print `SKIP` with
  the reason instead of failing.
- The in-process scheduler runs every 60s (webhook retries, download auto-fulfil,
  due jobs); disable with `JAMIO_SCHEDULER=0`, retune with `JAMIO_SCHEDULER_MS`.
- JSON backups are written to `apps/api/backups/` (git-ignored) and downloaded
  from the panel with the `backup:read` permission (`superadmin` by default). With `JAMIO_BACKUP_KEY` set they are encrypted
  with AES-256-GCM; without a key, `passwordHash` is stripped and the snapshot is
  marked `restorable: false` (reset passwords after restoring). Sessions, API-key
  hashes and plaintext webhook secrets are never included. Restore with
  `npm run restore --workspace apps/api -- <backup.json>`; it is additive and
  skips rows that already exist.
- Remote deploy: copy `docker-compose.remote.yml` + `deploy/Caddyfile`, set
  `DOMAIN` and `POSTGRES_PASSWORD` in a sibling `.env`, then
  `docker compose -f docker-compose.remote.yml up -d --build`. Only Caddy is
  published; the API is served under `/api/*` on the same origin. Swagger UI is
  **not** proxied in production (the route exists in the API but Caddy does not
  expose `/docs`).

## Hardening pass — 2026-11-01

A full audit of the code (not the docs) drove this pass. The headings below are
the concrete changes; anything that was only claimed before is now either real
or explicitly marked as not exercised.

- **SSRF guard** — IPv6 is parsed into its eight groups, so `::ffff:7f00:1`,
  `::ffff:127.0.0.1`, NAT64 (`64:ff9b::/96`), 6to4, Teredo, unique-local,
  link-local and documentation/benchmark ranges are all rejected; redirect hops
  are re-checked. Tests cover every textual spelling.
- **Media ranges** — an inverted range (`bytes=500-100`) now returns `416`
  instead of the rest of the file; the chunk cap and suffix handling are tested.
- **Local import** — reads only inside `JAMIO_IMPORT_DIR` (default `./imports`),
  with containment checks, async `readdir`, a 500-file cap, a 500 MB per-file
  cap and a 512 KB cover cap. It is no longer an arbitrary-filesystem reader.
- **Webhooks** — signatures use `sha256=<hex>` (the documented format), and
  `POST /api/v1/admin/webhooks/:id/rotate-secret` rotates a leaked secret.
- **Backups** — encrypted with AES-256-GCM when `JAMIO_BACKUP_KEY` is set;
  otherwise `passwordHash` is stripped and the file is marked `restorable: false`.
- **API keys** — scopes are sanitized, enforced through `scopesAllow`, and keys
  can expire (`expiresAt`); a bot key is constrained by its own scopes, never by
  the owner's role.
- **Database** — new indexes (`Like.trackId`, `PlayEvent(userId, playedAt)`), a
  partial unique index for one default profile per account, `ApiKey.expiresAt`
  and `RoomQueueItem.startedAt`; migration
  `20261101000000_hardening`. The migration is applied from scratch in CI.
- **Duplicate merge** — one transaction, transfers profile likes/history, track
  variants and download tasks as well as plays/likes/playlists/rooms, supports
  `dryRun`, and the admin UI previews the counts and asks for confirmation.
- **Sourcer** — upserts by the real identity (`title, artistName`), falls back on
  slug collisions, isolates per-item failures and refuses a second concurrent run
  of the same source.
- **Scheduler** — `pg_try_advisory_xact_lock` excludes a second replica from the
  same tick, the transaction timeout is raised so a long source/backup sweep is
  not aborted mid-run (which used to release the lock early), and the
  audit-prune clock advances only after a successful prune.
- **Player** — turning shuffle off keeps the current track; a listen is recorded
  from the deck's `playing` event (a failed stream never counts); switching
  quality keeps the position.
- **Rooms** — the WebSocket reconnects with exponential backoff (and stops on
  4401), REST polls every 5s as a fallback, leaving closes the socket, empty
  channels are dropped, `startedAt` lets a late joiner seek mid-track, and the
  hourly sweep deletes rooms that have had no members for 24h.
- **Web UI** — real like/unlike and follow/unfollow with optimistic rollback,
  nav links to `/room` and `/profile`, a canonical `/track/[id]` share page,
  CSP + security headers, and a service worker that streams range slices instead
  of buffering a whole pinned track.
- **Mobile** — the missing `index.js` entry point and `src/config.ts` exist,
  the token persists in `expo-secure-store` and is validated on launch, and the
  player gained prev/next, ±15s seek, a progress bar and duration display.
- **Desktop** — `frontendDist` points at a bundled server-address screen instead
  of a developer's `localhost`; the shell has a real CSP and the bundlers get
  generated `icon.ico` / `icon.icns`.
- **CI** — lint/typecheck/test/build plus a Postgres service job that runs
  `prisma validate` and `prisma migrate deploy` from an empty database.

**Verified on 2026-11-01:** `npm run typecheck`, `npm test` and `npm run build` are green. A live Postgres
16 container also ran `prisma migrate deploy` from an empty database, the
duplicate-default-profile branch, encrypted backup creation, additive restore
(encrypted and plaintext), profile like/unlike, room `startedAt`, scoped/expired
API keys, webhook rotation, and import-dir containment. Still **not** exercised
here: the full Docker image build, the Tauri build and the mobile app.

## Quick wins — 2026-11-03

Low-risk surface improvements on top of the hardened v1. Every number and
suggestion comes from the same tables/endpoint the player already uses.

- **Admin analytics** — `GET /api/v1/admin/analytics` (gated by the new
  `analytics` ACL module) aggregates real counts, 7/30-day windows, active users,
  top tracks/artists, source mix and a filled 14-day play series. The panel
  renders stat cards, a CSS bar chart, both leaderboards and the source mix.
- **Live search** — the home search box asks `/tracks?q=` while typing (debounced,
  stale responses ignored), offers a keyboard-navigable suggestion list with
  cover/duration, plays a suggestion in the shared player, and still submits the
  full search.
- **Command palette** — `Ctrl/Cmd+K` (or the header trigger) opens a dialog that
  filters pages locally and searches tracks remotely, with arrow/Enter/Escape
  handling and `aria-activedescendant`.
- **Share cards** — `/track/[id]` gained a server `generateMetadata` layout and a
  dynamic `opengraph-image` (bundled Vazirmatn TTF, inlined cover) plus a
  copy-link action, so shared links preview with the real track.
- **Browser tests** — Playwright smoke suite (`e2e/smoke.spec.ts`,
  `npm run test:e2e`) covers the palette navigation and live-suggestion playback;
  CI installs Chromium and runs it, uploading the report on failure.
- **CSP dev fix** — the security policy now adds `'unsafe-eval'` only outside
  production; without it Next's dev overlay blocked hydration, which the new
  E2E suite exposed.
- **Now-playing bar** — the home transport wraps its controls and keeps a
  200px minimum for the title instead of collapsing it to zero width on desktop.

**Verified on 2026-11-03:** `npm run typecheck`, `npm test`,
`npm run build` and `npx playwright test` (2/2) are green.

## Social layer & admin polish — 2026-11-06

- **Social API** — `UserFollow`, `PlaylistMember`, `RoomMessage`, opt-in
  `showActivity`, and playlist `inviteCode`/`inviteRole`; public profile +
  activity feed endpoints (`apps/api/src/users.ts`) and shared
  `playlist-access.ts` role checks.
- **Public profile & feed** — `/u/[id]` and `/feed`, with follow/unfollow and
  opt-in activity; reachable from the home and profile headers.
- **Collaborative playlists** — invite codes, editor/viewer roles,
  join-by-code and self-leave from `/profile`, and a shareable
  `/playlist/[id]` page (play-all, owner invite controls); invite codes stay
  owner-only.
- **Room chat** — WS `chat` frames with a per-socket budget, REST fallback,
  500-char cap, deduped last-100 history, and own-message alignment.
- **Admin panel** — grouped sidebar shell fed by one module registry, a
  needs-attention rollup on the overview, dead-letter scheduled-job view,
  per-hook webhook event subscriptions, `releaseRadarEnabled` flag, follow
  counts in analytics/users, and user role changes + force-logout (audited,
  with self-demotion/last-superadmin guards).
- **E2E determinism** — Playwright blocks the service worker so `page.route`
  stubs intercept `/api/v1/*` instead of hitting the real API.

**Verified on 2026-11-06:** `npm run typecheck`, `npm test` (the admin
role-change lockout guards are unit-tested), `npm run build` and
`npx playwright test` (3/3, including the public playlist page) are green.
Docker, Tauri and a live-Postgres run of the new migrations remain
unexercised here.

---

## Phase 4 — Audio Engineering & Playback Fidelity (Audiophile Tier) ✅ IN PROGRESS

- [x] **WebAudio DSP Engine** — 10-band graphic equalizer (32Hz–16kHz), bass boost, and presets (Rock, Pop, Acoustic, Bass Boost, Vocal, Flat) in `apps/web` (`audio-graph.ts`, `sound-panel.tsx`, `prefs.ts`) with persistent storage and spatial crossfeed virtualization.
- [x] **Seamless Playback** — Gapless audio pre-buffering (dual-deck crossfade engine: configurable fade-in/fade-out and exact gapless handover in `apps/web/app/player.tsx`).
- [ ] **Desktop Audiophile Engine (WASAPI Exclusive / CoreAudio)** — not implemented yet: `apps/desktop/src-tauri/src/main.rs` exposes `AudioEngineCapabilities` but reports `backend: "WebView HTML audio (system mixer)"`, `bit_perfect: false`, `exclusive_mode_supported: false`.
- [x] **Dynamic ReplayGain & EBU R128 Normalization** — Server-side loudness scanning during track ingest (`ffmpeg` r128 filter in `lib/loudness-scan.ts`) and client-side target gain normalisation.

## Phase 5 — Multi-Source Content Aggregation & Resilient Crawlers ✅ IN PROGRESS

- [x] **JioSaavn Keyless Source Integration** — Added `@jamiomusic/sourcer` provider for JioSaavn API providing high-bitrate (320kbps AAC/MP4) audio streams and rich 500x500 album art, plus one-click ingestion via `POST /api/v1/discover/import`.
- [x] **Keyless Deezer API Integration** — Direct REST integration for track/album/artist discovery and preview metadata lookup via `GET /api/v1/discover/search`.
- [x] **Stream Health Patrol & Auto-Repair** — `GET/POST /api/v1/admin/stream-health` actively probes library streams and automatically searches and re-links dead tracks using live 320kbps JioSaavn streams.
- [x] **Headless Media Resolver (`yt-dlp` Worker)** — Secure SSRF-safe `yt-dlp` worker (`apps/api/src/ytdlp-worker.ts`) and `POST /api/v1/admin/downloads/resolve-url` with probe-gated catalog persistence for YouTube / YouTube Music / SoundCloud links.
- [ ] **Intelligent Crawler Proxy Pool & Rate Limiter** — Resilient anti-blocking layer for RadioJavan and Persian crawlers with automatic circuit breakers and rotating headers.

## Phase 6 — Universal Lyrics & Karaoke Teleprompter Engine ✅ IN PROGRESS

- [x] **Multi-Tier Lyrics Cascade** — Hierarchical lyrics resolver: Primary `LRCLIB` direct get (`.lrc`) → Fallback 1 `LRCLIB` title+artist search → Fallback 2 `lyrics.ovh` (plain text fallback) in `apps/api/src/metadata-enrichment.ts`.
- [x] **Embedded ID3 Lyrics Ingestion** — Automatic extraction of `USLT` and `SYLT` frames from local imported files using `music-metadata` into `track.syncedLyrics`.
- [ ] **Syllable-Level Karaoke Syncing** — Sub-second word-by-word animation highlighting in `NowPlayingModal` and Web Player with pitch tracking.

## Phase 7 — Smart Social & Collaborative Music Experience ✅ IN PROGRESS

- [x] **Party Mode / Collaborative Queue Voting & Live Reactions** — Democratic queue voting with real-time upvotes (`type: "vote"`), live floating emoji reactions (`type: "react"`), and host seek synchronization (`type: "sync_seek"`) in `rooms-ws.ts` and `apps/web/app/room/page.tsx`.
- [x] **Live DJ Automix Planner** — Camelot Wheel harmonic key matching and transition recommendations (`packages/core/src/dj-transition.ts`).
- [x] **Blend 50-50 Playlist Generator** — Shared listening taste analysis (`computeTasteMatch`), 50-50 interleaved collaborative playlist generation (`POST /api/v1/playlists/blend`), and in-profile UI (`apps/web/app/u/[id]/page.tsx`).
- [x] **Dynamic User Wrapped Story Canvas** — Yearly listening recap with client-side 9:16 HTML5 Canvas Story Card generator (`apps/web/app/wrapped/StoryCanvas.tsx`).

## Phase 8 — Artist & Creator Studio ✅ IN PROGRESS

- [ ] **Verified Artist Portal** — Artist claim workflow, bio/social links editing, custom banner management, and official badge verification.
- [x] **Creator Retention & Engagement Insights** — `GET /api/v1/admin/analytics/retention` computing 24-hour prime-time listening distribution, Like-to-Play engagement ratios, and artist follower leaderboards (`apps/web/app/admin/analytics/page.tsx`).
- [ ] **High-Res Master & Stem Uploader** — Multi-file uploader for lossless FLAC tracks and separated stems (vocals, drums, bass, instruments).

## Phase 9 — Mobile & Desktop Native Evolution ✅ IN PROGRESS

- [x] **Car Mode High-Contrast Surface** — Minimal high-contrast OLED Car Mode player with giant transport controls (80–105px), ±15s skip, and Screen WakeLock API integration (`apps/web/app/car/page.tsx`).
- [ ] **CarPlay & Android Auto Surface** — Native template implementation for auto dashboards adhering to safe-driving templates (from `docs/PLATFORM-ROADMAP.md`).
- [ ] **Offline-First Encrypted Vault** — Local encrypted SQLite/File caching for offline tracks with automatic integrity re-verification on reconnection.
- [x] **Floating Document PiP Mini-Player** — Always-on-top `documentPictureInPicture` floating mini-player (`apps/web/app/components/MiniPlayerButton.tsx`) with live metadata and transport controls.

## Phase 10 — Advanced AI & Music Discovery ✅ IN PROGRESS

- [x] **Persian Natural Language Search & AI DJ** — Semantic intent parsing (`parsePromptIntent`), automated prompt-to-playlist generation (`POST /api/v1/ai/prompt-playlist`), and conversational Persian AI DJ speech intros (`GET /api/v1/ai/dj-intro`) surfaced via interactive `AiMixStudio` on the web home page.
- [ ] **Vector Search & Embedding Recommendations** — PostgreSQL `pgvector` integration for similarity indexing based on acoustic features and listening embeddings.
- [ ] **Mood & Activity Clustering** — Auto-generated smart playlists (Focus, Workout, Chill, Late Night) dynamically clustered by tempo, valence, and energy.

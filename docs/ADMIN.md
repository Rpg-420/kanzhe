# Admin Panel & Automation Surface

Persian-first admin. Principle carried from the Kanzhe platform: **anything the
system does automatically must be visible, understandable, editable and
overridable in the admin panel** — and every dashboard number must trace to a
real table.

> **Status (2026-11-06):** this document describes the *target* admin surface.
> **Shipped today:** a grouped admin **shell + module registry** with anchor deep
> links and a needs-attention rollup, sources health + manual run +
> enable/disable, users list with **role changes + force-logout**, editable
> tracks, restorable quarantine, the discovery→`DownloadTask` queue
> (with attempts/backoff + retry and an auto-fulfil watcher), bot **API keys**,
> ingest **webhooks** (with a delivery log, retry/DLQ, a background retry sweep
> and per-hook event subscriptions), runtime **config flags** (incl.
> `releaseRadarEnabled`), an admin **audit log** (who/what/before-after JSON +
> in-panel viewer + CSV export), **per-module ACL**, **JSON backups**, a
> **scheduled-jobs manager** (source runs + backups + auto-playlists),
> **auto-curated playlists**
> (Weekly/Monthly Top from real plays), a **duplicate merge approval queue**, and
> **playlist porting** (paste a list). The community surface behind it —
> public profiles, user follows/feed, collaborative playlists and room chat —
> is also live. Everything else below is roadmap, not implemented yet.
>
> **First admin (2026-10-28):** set `ADMIN_BOOTSTRAP_EMAIL` to the owner's email
> before the first registration — only that account becomes `superadmin`. With
> it unset, the first registrant wins (a local-dev convenience, a takeover risk
> on a public server). The production Caddy config does **not** publish `/docs`;
> reach Swagger via an SSH tunnel.
>
> **Hardening (2026-11):** JSON backups are exercised end-to-end (encrypt →
> decrypt → restore-idempotent) by a DB-gated integration test that runs in the
> CI `migrations` job and self-skips elsewhere; the production CSP ships
> **report-only** until its rules are browser-validated. Full list in
> [`CHANGELOG.md`](../CHANGELOG.md).
>
> **API-key trust boundary:** an `x-api-key` authenticates as the key owner with
> role `bot`, so it can never reach an admin route. Scope gates the admin modules;
> personal-data routes require a session or an explicit personal scope:
> `personal:read` for reads and `personal:write` for **all mutations** (the old
> contract accepted a read key for writes; that is closed). A narrow
> `tracks:read` key cannot read a private playlist or its invite code.
>
> **Telegram link:** the bot's `/linktoken` command sends a single-use, 10-minute
> chat. The web panel redeems it at `POST /api/v1/me/telegram/linktoken` with
> only `{ token }` (the chat id is embedded in the signed token); the older
> `/me/telegram/link` also accepts a chat id plus the same token. A bare chat id
> is not proof of ownership and is refused with 403. One-use is enforced by a
> unique `TelegramLinkToken` row (survives an API restart), not a local Set.

## 0. Shipped vs target (quick map)

| Shipped now | Target (roadmap) |
|---|---|
| Sources health + run-now + enable/disable | — |
| **Per-module ACL** (roles × modules × read/write) | Impersonation, ACL override table |
| Users list (superadmin) + **role change** + **force-logout** | Tier, ban/mute, device list |
| Editable tracks (title/artist/cover/feature) | Re-probe stream |
| **Quality ladder** (`TrackVariant`: probe-gated add/promote/delete, player picker) + **auto-populated variants from crawlers** (every resolved stream is recorded via `recordVariant` in `persist`) | — |
| **Duplicate detection + merge approval queue** (skeleton clusters, audited merge) | Bulk/auto merge |
| **Playlist porting** (paste a list → fuzzy-match the archive) | Import from Spotify/YouTube URLs |
| Delete → restorable quarantine | Reason field + bulk restore |
| Discovery → DownloadTask queue + probe-gated promote; attempts/backoff + retry; auto-fulfil watcher | Auto-downloading crawlers, low-confidence approval queue |
| Bot API keys (hashed/revocable) | — |
| Ingest webhooks + **delivery log, retry/DLQ, retry sweep, per-event subscriptions** | — |
| Runtime config flags (registration, release radar, …) | Full flag catalogue + per-domain routing |
| **Audit log** (who/what/before-after + viewer + **CSV export**) | Retention policy |
| Source registry + run ledger | — |
| **Scheduled-jobs manager** (source.run, backup, playlist.generate) + run-now/toggle | Dead-letter view for failed runs |
| **JSON backups** (create/list/download) | Scheduled `pg_dump` + retention |
| **Auto-playlists** (Weekly/Monthly Top from real plays) + public discover rail | Per-user Daily Mix generators |

## 1. Admin roles & audit

- Roles: `superadmin` · `editor` (content) · `moderator` (reports/comments) ·
  `viewer` (dashboards only). **Per-module ACL is shipped**: `acl.ts` holds a
  single role×module×action matrix, every admin route asks for the module it
  touches (`requirePermission`), and `GET /api/v1/admin/acl` exposes the matrix
  plus the caller's effective permissions (the panel shapes itself from it).
  `users` and `backup` are the two modules no built-in role holds except
  `superadmin`; an API key reaches them only by naming `users:read` /
  `backup:read` (the coarse `read` grant skips these sensitive modules). `bot`/`user`
  reach nothing.
  **Per-user management** now covers role changes and force-logout
  (`PATCH /api/v1/admin/users/:id`, `POST /api/v1/admin/users/:id/force-logout`):
  self-demotion, demoting the last superadmin, and non-allow-listed roles are
  rejected, both actions are audited, and force-logout revokes every session.
  Impersonation, ban/mute and devices remain roadmap.
- **Audit log** on every admin mutation (who, what, before/after JSON) with an
  in-panel viewer, **CSV export** and a **retention policy** shipped
  (`AuditLog` model + `GET /api/v1/admin/audit*`; `auditRetentionDays` window,
  prune-now, and an hourly scheduler sweep).
- Support **impersonation** (superadmin sees a user's POV, flagged loudly) and
  per-user management: tier, ban/mute, force-logout, device list.
- Secrets/config via a config panel (env-file secrets never echoed back — masked
  values only). **API keys** for bots/integrations are shipped: created in the
  panel, shown once, stored sha256-hashed, revocable; a key acts as its owner
  with the reduced role `bot`, so it can never reach an admin route.

## 2. Content management — every entity is editable

| Entity | Admin surface |
|---|---|
| Tracks | full editor (title/artist/album/cover/quality/url), **duplicate merge approval queue** (`GET/POST /api/v1/admin/duplicates*` — skeleton clusters, audited merge), re-probe stream, feature/unfeature, delete → quarantine (restorable) |
| Artists | alias management (فارسی/لاتین), bio editor, photo, merge into canonical artist; **[scaffold/roadmap]** discography re-crawl button (stubbed, not wired end-to-end) |
| Playlists | platform playlists are admin-owned objects: reorder via drag, cover, share links, schedule publish/unpublish |
| Quality/URLs | **quality ladder shipped** — every resolved stream kept as a probe-gated `TrackVariant` (`/api/v1/tracks/:id/variants` public, admin add/promote/delete), player quality picker; "re-verify all" job still roadmap |
| Podcasts | shows/episodes moderation, re-feed now button |

Blacklist/Quarantine (learned from Kanzhe): deleted media goes to a restorable
quarantine with a reason — nothing hard-deleted by accident.

## 3. Automation (the "هرچی خودکارتر بهتر" layer)

- **Auto-curated playlists** — scheduled jobs build/update: Daily Mix (from
  PlayEvents per user), Weekly Top (from chart feeds), mood/genre playlists
  (from tags) — each generated playlist is a normal admin-overridable playlist.
- **Auto artist pages** — a scheduled enricher fills bio/photo/top-tracks/
  related artists for artists missing data; low-confidence merges go to an
  **approval queue** (human confirms), high-confidence ones publish silently.
- **Auto gap-filling** — ✅ DownloadTask pipeline: chart songs missing from the
  archive become tracked tasks; the admin sees per task the attempt count, the
  next attempt (exponential backoff), the sources tried and why it failed, with
  a retry button. 🌙 Auto-downloading crawlers (finding the stream) remain future work.
- **Release radar** — followed artists' new releases fan out notifications
  (in-app, email, Telegram) on a schedule.
- **SEO auto-pages** — public artist/playlist landing pages + sitemaps
  regenerating on content change.
- **Cache warming** — stream URLs of new Top-listed tracks verified and warmed
  right after ingestion.
- **Scheduled jobs manager UI** — ✅ the panel lists every job with its type,
  interval, last run/status, a **run-now** button, an enable/disable toggle and
  delete; the in-process scheduler (tick 60s, `KANZHE_SCHEDULER=0` to disable)
  runs due jobs. Three executors ship: `source.run` (`{key, limit}`), `backup`
  and `playlist.generate`. 🌙 A dead-letter view for failed runs is still roadmap.
- **Auto-playlists** — ✅ `playlist.generate` (button in the panel or a scheduled
  job) aggregates **real** `PlayEvent`s over 7/30 days into one upserted, public,
  admin-editable `Playlist` per kind (`isAuto`+`autoKind`): an empty window means
  no playlist, never a fabricated chart. The home page lists them via the public
  `GET /api/v1/playlists/discover` rail. 🌙 Per-user Daily Mix generators are
  still roadmap.
- **Config flags panel** — ✅ feature toggles changeable without redeploy
  (currently `registrationEnabled`, which gates `/auth/register`); 🌙 the full
  catalogue (ads, public playlists, gateway routing per domain).
- **Backups** — ✅ create/list/download a self-contained JSON snapshot of the
  content + account tables from the panel (`POST/GET /api/v1/admin/backups`,
  gated by the `backup:read` permission — `superadmin` by default, or an API key
  explicitly scoped `backup:read`; files land in `./backups/`). It omits sessions, API-key
  hashes and webhook secrets so a backup can't leak credentials, but keeps
  password hashes so it is restorable. 🌙 Scheduled `pg_dump` + retention for
  self-hosters is still roadmap (a `backup` scheduled job covers the JSON case).
- **Auto-fulfil watchers** — ✅ every time a source run lands a new file, open
  DownloadTasks matching it (title+artist, case-insensitive) are fulfilled
  automatically and linked to the archived track; the run also fires the
  `download.fulfilled` webhook. 🌙 Notify the requester when there is one.
  Fulfilment needs zero human touch unless the confidence is low.
- **Per-user notes for editors** — internal-only admin notes on an artist/track
  ("cover missing — source page broken") so multiple editors can cooperate.
- **Dump/import tooling** — full JSON export & re-import of the catalogue
  (tracks/artists/playlists/relations) for migrations and safety nets.

## 4. User profile & community

- ✅ Public profile (`/u/[id]`): display name, follower/following counts, public
  playlists, and opt-in likes/plays (`showActivity`). Follow users from the
  profile; the bell/notifications centre still reads release-radar events.
  Avatar, pinned playlist and per-section privacy toggles remain roadmap.
- ✅ Follow (artists + users) and a follower **activity feed** (`/feed`).
- ✅ Collaborative playlists: owner/editor/viewer roles, invite codes created and
  revoked by the owner, join-by-code, self-leave from the profile page, and a
  shareable `/playlist/[id]` page with play-all and owner invite controls.
- ✅ Listen-together **room chat**: WS `chat` frames with a per-socket budget and
  REST fallback, 500-char cap, last-100 deduped history.
- ✅ Listening insights (personal Wrapped) — computed from real PlayEvents only.

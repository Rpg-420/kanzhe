# Admin Panel & Automation Surface

Persian-first admin. Principle carried from the Jamio platform: **anything the
system does automatically must be visible, understandable, editable and
overridable in the admin panel** — and every dashboard number must trace to a
real table.

> **Status (2026-10-16):** this document describes the *target* admin surface.
> **Shipped today:** sources health + manual run + enable/disable, users list,
> editable tracks, restorable quarantine, the discovery→`DownloadTask` queue
> (with attempts/backoff + retry and an auto-fulfil watcher), bot **API keys**,
> ingest **webhooks**, runtime **config flags**, and an admin **audit log**
> (who/what/before-after JSON + in-panel viewer).
> Everything else below is roadmap, not implemented yet.

## 0. Shipped vs target (quick map)

| Shipped now | Target (roadmap) |
|---|---|
| Sources health + run-now + enable/disable | Per-module ACL, impersonation |
| Users list (superadmin) | Per-user management (tier, ban/mute, force-logout, devices) |
| Editable tracks (title/artist/cover/feature) | Merge duplicates, re-probe stream, quality ladder |
| Delete → restorable quarantine | Reason field + bulk restore |
| Discovery → DownloadTask queue + probe-gated promote; attempts/backoff + retry; auto-fulfil watcher | Auto-downloading crawlers, low-confidence approval queue |
| Bot API keys (hashed/revocable) + ingest webhooks | Webhook retry/DLQ, per-event subscriptions UI |
| Runtime config flags (registration, …) | Full flag catalogue + per-domain routing |
| **Audit log** (who/what/before-after + viewer) | Export, retention policy |
| Source registry + run ledger | Scheduled-jobs UI, backups, auto-playlists |

## 1. Admin roles & audit

- Roles: `superadmin` · `editor` (content) · `moderator` (reports/comments) ·
  `viewer` (dashboards only) — fine-grained per-module ACL later.
- **Audit log** on every admin mutation (who, what, before/after JSON) with an
  in-panel viewer **shipped** (`AuditLog` model + `GET /api/v1/admin/audit`);
  export and a retention policy are still roadmap.
- Support **impersonation** (superadmin sees a user's POV, flagged loudly) and
  per-user management: tier, ban/mute, force-logout, device list.
- Secrets/config via a config panel (env-file secrets never echoed back — masked
  values only). **API keys** for bots/integrations are shipped: created in the
  panel, shown once, stored sha256-hashed, revocable; a key acts as its owner
  with the reduced role `bot`, so it can never reach an admin route.

## 2. Content management — every entity is editable

| Entity | Admin surface |
|---|---|
| Tracks | full editor (title/artist/album/cover/quality/url), merge duplicates, re-probe stream, feature/unfeature, delete → quarantine (restorable) |
| Artists | alias management (فارسی/لاتین), bio editor, photo, discography re-crawl button, merge into canonical artist |
| Playlists | platform playlists are admin-owned objects: reorder via drag, cover, share links, schedule publish/unpublish |
| Quality/URLs | per-track quality ladder view + "re-verify all" job |
| Podcasts | shows/episodes moderation, re-feed now button |

Blacklist/Quarantine (learned from Jamio): deleted media goes to a restorable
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
- **Scheduled jobs manager UI** — every cron/job listed with: schedule, last
  run, live ledger line, **run-now** button, enable/disable toggle, and a
  dead-letter view for failed runs.
- **Config flags panel** — ✅ feature toggles changeable without redeploy
  (currently `registrationEnabled`, which gates `/auth/register`); 🌙 the full
  catalogue (ads, public playlists, gateway routing per domain).
- **Backups** — scheduled `pg_dump` + download link in panel (self-hosters set
  their own retention).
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

- Public profile: avatar, display name, public playlists, top artists/tracks, pinned playlist; privacy toggles per section.
- Follow (artists + users), notifications center, reading the same events the
  release radar produces.
- Listening insights (personal Wrapped) — computed from real PlayEvents only.

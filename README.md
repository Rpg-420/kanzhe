# Kanzhe Radio 🎵  /  کانژه

<div dir="rtl">

**پلیر موزیک حرفه‌ای — وب + اندروید + iOS + دسکتاپ، در یک مونوریپو**

پخش موسیقی فارسی و بینالمللی از آرشیو شخصی و منابعی که خودت تعریف میکنی، با رابط کاربری دوزبانه (RTL-first)، همگامسازی بین دیوایسها، متن ترانهي همزمان، و حالت آفلاین. بدون تبلیغات، بدون پیشنمایشهای فیک — فقط فایلهای واقعی.

</div>

A professional, self-hostable, multi-source music player — **web, mobile & desktop from one monorepo**. Persian-first (RTL) with full English support. Plays from your own archive or any source you attach via the pluggable source system. Real files only: no fake previews, no dead links.

> ✅ **Status: working v1 — Phases 3–7 done** (Phase 0–2 core shipped earlier).
> Auth → catalogue → real playback → admin → sources run end-to-end. Since the
> MVP we have added Phase 3's Listen Together rooms, public profiles/follows/feed,
> collaborative playlists, source registry, OpenAPI docs, bot API keys, ingest
> webhooks with retry/DLQ, per-module ACL, audit trail, jobs + backups,
> auto-curated playlists, duplicate merge and the quality ladder; Phase 4's
> radio, whole-library export, loudness normalisation and Last.fm scrobbling;
> Phase 5's waveform seek, import dedupe, media routing and source rate-limit
> board; Phase 6's timed comments and rule-built playlists; and Phase 7's
> adaptive bitrate, OLED theme and Telegram queue-from-chat. There is a
> production compose + Caddy recipe.
>
> **Honest caveats:** the mobile client is a full player in its own right (shared
> `PlayerEngine`, lock-screen media session, adaptive stream quality, data-saver,
> offline actions, podcast resume) and streams verified end-to-end on a real
> device; the desktop shell wraps the web player with a native menubar/tray
> transport; chart → file fulfilment is manual by design. See
> [docs/ROADMAP.md](docs/ROADMAP.md) for the audited phase status,
> [docs/API-VERSIONING.md](docs/API-VERSIONING.md) for the v1 compatibility
> contract and deprecation policy,
> [docs/PLATFORM-ROADMAP.md](docs/PLATFORM-ROADMAP.md) for the separate
> widget/CarPlay/Reels products,
> [CHANGELOG.md](CHANGELOG.md) for the dated verification record, and
> [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the technical plan.
>
> **Brand:** Kanzhe Radio / کانژه · **Primary language:** Persian, RTL-first · **License:** AGPL-3.0

---

## Quick Start & Deployment (v1.0)

### 1. Local Development
```bash
cp .env.example .env
npm install
npx prisma migrate deploy --schema apps/api/prisma/schema.prisma
npm run dev:api   # API on http://localhost:4001
npm run dev:web   # Web on http://localhost:3100
```
The very first registered user automatically receives the `superadmin` role (unless `ADMIN_BOOTSTRAP_EMAIL` is set in `.env`).

### 2. Self-Host (One-Line Linux / Docker + Caddy)
```bash
bash scripts/install.sh
```
Or manually with Docker Compose:
```bash
cp .env.example .env
docker compose up -d --build
```

### 3. Free Cloud Deploy (Vercel + Managed Postgres / API)
1. Deploy the API (`apps/api`) + PostgreSQL on any free-tier backend host (Render / Railway / Neon / Fly.io).
2. Import this repository into **Vercel** (`vercel.json` is preconfigured for `apps/web`).
3. Set `NEXT_PUBLIC_API_URL` and `NEXT_PUBLIC_WEB_URL` in Vercel Environment Variables and deploy.

---

## Why another music player?

<div dir="rtl">

اکثر پلیرها دو انتهای ماجرا را خراب میکنند: یا **کتابخانهشان وابسته به یک سرور مرکزی است** (وقتی رفت، همهچیز رفت) یا **متادیتا بدون فایل واقعی** (دنباله از پیشنمایشهای ۳۰ ثانیهای و لینکهای مرده). Kanzhe Radio از روز اول با دو اصل ساخته میشود:

1. **آرشیو-اول (Archive-first)** — پخش فقط از فایلهایی که واقعاً در دسترس هستند؛ کشف منابع (چارتها، پلیلیستها، خوانندهها) فقط بهعنوان لایهی کشف عمل میکند و در صورت نبود فایل، درخواست دانلود/تیمار میشود.
2. **Self-host + multi-device** — سرور را خودت روی VPS/Docker بالا میآوری؛ کلاینتها (وب، موبایل، دسکتاپ) به آن وصل میشوند و وضعیت پخش، پلیلیستها و کتابخانه بین آنها همگام میشود.

</div>

Most players fail at one of two ends: either your library is locked to a central service that dies (taking everything with it), or you get metadata without real files (trail of 30-second previews and dead links). Kanzhe Radio is built on two principles from day one:

1. **Archive-first** — playback only from files that actually exist; discovery sources (charts, playlists, artists) are a *discovery layer* and fall back to a download-request pipeline instead of dead rows.
2. **Self-host + multi-device** — the server is yours (VPS/Docker); web, mobile and desktop clients sync playback state, playlists, and library across devices.

## Stack

| Layer | Choice | Why |
|---|---|---|
| Monorepo | npm workspaces (+ optional Turborepo) | one repo, typed packages, shared lockfile |
| Web | Next.js 15 (App Router) + PWA | installs like an app, works offline |
| API | Fastify + Prisma + PostgreSQL | typed end-to-end, battle-tested queries |
| Mobile | Expo / React Native | one codebase → Android + iOS |
| Desktop | Tauri (web shell) | tiny binary, macOS/Win/Linux |
| Shared | `packages/core` (types, formatters, PlayerEngine, i18n) | contract between everything |
| Sources | `packages/sourcer` (source registry + pure HTML/URL parsers) | one source ABI, no DB/HTTP; the API imports it directly, the web consumes it **only through the API** (never imports it) |
| UI kit | `packages/ui` (design tokens + primitives, React as a peer) | one visual language across player and admin |

## Getting started

```bash
npm install
npx prisma generate --schema apps/api/prisma/schema.prisma   # @prisma/client ships no client until this runs

# A) everything in Docker — Postgres (:5438), the migrator, api (:4001), web (:3000)
docker compose up --build

# B) …or run the app processes locally against the compose database:
docker compose up -d postgres              # Postgres only, published on :5438
cp apps/api/.env.example apps/api/.env     # DATABASE_URL already points at :5438
(cd apps/api && npx prisma migrate deploy) # applies apps/api/prisma/migrations
npm run dev:api                            # http://localhost:4001
npm run dev:web                            # http://localhost:3100

# C) …or with no Docker at all: put any PostgreSQL ≥ 16 URL in
#    apps/api/.env as DATABASE_URL, then:
(cd apps/api && npx prisma migrate deploy)
npm run dev:api

# Don't mix A with B/C — both publish the API on :4001, and the web app on :3000
# under Docker (the Next standalone image sets PORT=3000) versus :3100 for `next dev`.

# quality gates
npm run typecheck
npm test
```

Before exposing an instance to the internet, set `ADMIN_BOOTSTRAP_EMAIL` to the
owner's email (in `apps/api/.env` or the compose environment): only that account
becomes `superadmin`. Without it the **first** registrant wins — fine on
localhost, a takeover risk on a public server.

After changing the Persian search normaliser
(`apps/api/src/lib/search-core.ts`), rebuild the indexed corpus:

```bash
cd apps/api && npx tsx scripts/backfill-search-text.ts
```

## Developer API examples

[`examples/`](examples/README.md) has small, runnable clients for the public
HTTP API — **curl**, **Node (`fetch`)** and **Python (`urllib`)** — each showing
track search, track detail and playlist creation with an `x-api-key` header.
Playlist writes need a key with the **`personal:write`** scope (`personal:read`
is for read-only endpoints only); the full reference is the Swagger UI below.

## Docs

- **API reference** — live Swagger UI at `http://localhost:4001/docs`
  (OpenAPI JSON at `/docs/json`)
- [examples/README.md](examples/README.md) — runnable `x-api-key` examples
  (curl, Node, Python): search, track detail, create playlist
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — full technical architecture
- [docs/FEATURES.md](docs/FEATURES.md) — feature set & priorities
- [docs/IDEAS-BACKLOG.md](docs/IDEAS-BACKLOG.md) — long-term ideas backlog
- [docs/ROADMAP.md](docs/ROADMAP.md) — phases & milestones
- [docs/SOURCE-EXTRACTION-PLAYBOOK.md](docs/SOURCE-EXTRACTION-PLAYBOOK.md) —
  the hard-won playbook for attaching music sources (what works, what is dead,
  and the measured patterns). Adapted from the Kanzhe platform's internal
  encyclopedia.
- [docs/ADMIN.md](docs/ADMIN.md) — admin panel & automation surface
- [docs/UI-UX.md](docs/UI-UX.md) — design system (Persian-first, anti-slop, fonts, tone)
- [docs/CONTRIBUTING.md](docs/CONTRIBUTING.md)

## License

<div dir="rtl">

این پروژه **متنباز** است و در گیتهاب منتشر میشود. لایسنس (تصمیم نهایی): **AGPL-3.0** (اگر کسی نسخهی هاستشده بسازد و بهبود دهد، مجبور است کد را هم منتشر کند — ضد «پیشاکسی» شدن کار ما). اگر مجوز آزادتر (مثل MIT) را ترجیح میدهی، فقط فایل LICENSE را عوض کن.

</div>

This project will be open source. License (decided): **AGPL-3.0** (network copyleft —
anyone hosting an improved fork must publish their source). Swap `LICENSE` if you
prefer a permissive model. © 2026 the project owner.

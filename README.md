# Jamio Music 🎵  /  جامیو موزیک

<div dir="rtl">

**پلیر موزیک حرفهای — وب + اندروید + iOS + دسکتاپ، در یک مونوریپو**

پخش موسیقی فارسی و بینالمللی از آرشیو شخصی و منابعی که خودت تعریف میکنی، با رابط کاربری دوزبانه (RTL-first)، همگامسازی بین دیوایسها، متن ترانهي همزمان، و حالت آفلاین. بدون تبلیغات، بدون پیشنمایشهای فیک — فقط فایلهای واقعی.

</div>

A professional, self-hostable, multi-source music player — **web, mobile & desktop from one monorepo**. Persian-first (RTL) with full English support. Plays from your own archive or any source you attach via the pluggable source system. Real files only: no fake previews, no dead links.

> 🚧 **Status: working v1.** Auth → catalogue → real playback → admin → sources
> run end-to-end; Phase 2 (PlayerEngine + DeviceSync) and most of Phase 3
> (Listen Together rooms, Telegram bot, source registry, API docs, the
> discovery→download queue with auto-fulfil + retry, bot API keys, ingest
> webhooks, runtime config flags, Personal Wrapped) are shipped, along with a
> production compose + Caddy recipe. Mobile/desktop are scaffolds and the
> chart→file downloader is manual by design. See
> [docs/ROADMAP.md](docs/ROADMAP.md) for the audited phase status and
> [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the technical plan.
>
> **Brand:** Jamio Music / جامیو موزیک · **Primary language:** Persian, RTL-first · **License:** AGPL-3.0

---

## Why another music player?

<div dir="rtl">

اکثر پلیرها دو انتهای ماجرا را خراب میکنند: یا **کتابخانهشان وابسته به یک سرور مرکزی است** (وقتی رفت، همهچیز رفت) یا **متادیتا بدون فایل واقعی** (دنباله از پیشنمایشهای ۳۰ ثانیهای و لینکهای مرده). Jamio Music از روز اول با دو اصل ساخته میشود:

1. **آرشیو-اول (Archive-first)** — پخش فقط از فایلهایی که واقعاً در دسترس هستند؛ کشف منابع (چارتها، پلیلیستها، خوانندهها) فقط بهعنوان لایهی کشف عمل میکند و در صورت نبود فایل، درخواست دانلود/تیمار میشود.
2. **Self-host + multi-device** — سرور را خودت روی VPS/Docker بالا میآوری؛ کلاینتها (وب، موبایل، دسکتاپ) به آن وصل میشوند و وضعیت پخش، پلیلیستها و کتابخانه بین آنها همگام میشود.

</div>

Most players fail at one of two ends: either your library is locked to a central service that dies (taking everything with it), or you get metadata without real files (trail of 30-second previews and dead links). Jamio Music is built on two principles from day one:

1. **Archive-first** — playback only from files that actually exist; discovery sources (charts, playlists, artists) are a *discovery layer* and fall back to a download-request pipeline instead of dead rows.
2. **Self-host + multi-device** — the server is yours (VPS/Docker); web, mobile and desktop clients sync playback state, playlists, and library across devices.

## Planned stack

| Layer | Choice | Why |
|---|---|---|
| Monorepo | npm workspaces (+ optional Turborepo) | one repo, typed packages, shared lockfile |
| Web | Next.js 15 (App Router) + PWA | installs like an app, works offline |
| API | Fastify + Prisma + PostgreSQL | typed end-to-end, battle-tested queries |
| Mobile | Expo / React Native | one codebase → Android + iOS |
| Desktop | Tauri (web shell) | tiny binary, macOS/Win/Linux |
| Shared | `packages/core` (types, formatters, PlayerEngine, i18n) | contract between everything |

## Getting started

```bash
npm install

# 1) bring up Postgres + api + web (applies the Prisma schema for you)
docker compose up --build

# …or run the pieces locally against your own Postgres:
cp apps/api/.env.example apps/api/.env      # then set DATABASE_URL
(cd apps/api && npx prisma migrate deploy)  # applies apps/api/prisma/migrations
npm run dev:api                             # http://localhost:4001
npm run dev:web                             # http://localhost:3100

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

## Docs

- **API reference** — live Swagger UI at `http://localhost:4001/docs`
  (OpenAPI JSON at `/docs/json`)
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — full technical architecture
- [docs/FEATURES.md](docs/FEATURES.md) — feature set & priorities
- [docs/IDEAS-BACKLOG.md](docs/IDEAS-BACKLOG.md) — long-term ideas backlog
- [docs/ROADMAP.md](docs/ROADMAP.md) — phases & milestones
- [docs/SOURCE-EXTRACTION-PLAYBOOK.md](docs/SOURCE-EXTRACTION-PLAYBOOK.md) —
  the hard-won playbook for attaching music sources (what works, what is dead,
  and the measured patterns). Adapted from the Jamio platform's internal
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

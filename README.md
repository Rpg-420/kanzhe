# Jamio Music 🎵  /  جامیو موزیک

<div dir="rtl">

**پلیر موزیک حرفهای — وب + اندروید + iOS + دسکتاپ، در یک مونوریپو**

پخش موسیقی فارسی و بینالمللی از آرشیو شخصی و منابعی که خودت تعریف میکنی، با درمی آیی دوزبانه (RTL-first)، همگامسازی بین دیوایسها، متن ترانهي همزمان، و حالت آفلاین. بدون تبلیغات، بدون پیشنمایشهای فیک — فقط فایلهای واقعی.

</div>

A professional, self-hostable, multi-source music player — **web, mobile & desktop from one monorepo**. Persian-first (RTL) with full English support. Plays from your own archive or any source you attach via the pluggable source system. Real files only: no fake previews, no dead links.

> 🚧 **Status: bootstrap phase.** — Brand: **Jamio Music / جامیو موزیک** · Primary language: **Persian, RTL-first** · License: **AGPL-3.0** This repository is at its starting point. See
> [docs/ROADMAP.md](docs/ROADMAP.md) for where this is going and
> [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the technical plan.

---

## Why another music player?

<div dir="rtl">

اکثر پلیرها دو انتهای ماجرا را خراب میکنند: یا **فیедияتشان وابسته به یک سرور مرکزی است** (وقتی رفت، همهچیز رفت) یا **متادیتا بدون فایل واقعی** (دنباله از پیشنمایشهای ۳۰ ثانیهای و لینکهای مرده). Jamio Music از روز اول با دو اصل ساخته میشود:

1. **آرشیو-اول (Archive-first)** — پخش فقط از فایلهایی که واقعاً در دسترس هستند؛ کشف منابع (چارتها، پلیلیستها، خوانندهها) فقط بهعنوان لایهی کشف عمل میکند و در صورت نبود فایل، درخواست دانلود/تیمار میشود.
2. **Self-host + multi-device** — سرور را خودت روی VPS/Docker بالا میآوری؛ کلاینتها (وب، موبایل، دسکتاپ) به آن وصل میشوند و وضعیت پخش، پلیلیستها و کتابخانه بین آنها همگام میسود.

</div>

Most players fail at one of two ends: either your library is locked to a central service that dies (taking everything with it), or you get metadata without real files (trail of 30-second previews and dead links). Jamio Music is built on two principles from day one:

1. **Archive-first** — playback only from files that actually exist; discovery sources (charts, playlists, artists) are a *discovery layer* and fall back to a download-request pipeline instead of dead rows.
2. **Self-host + multi-device** — the server is yours (VPS/Docker); web, mobile and desktop clients sync playback state, playlists, and library across devices.

## Planned stack

| Layer | Choice | Why |
|---|---|---|
| Monorepo | pnpm + Turborepo | one repo, typed packages, parallel builds |
| Web | Next.js 15 (App Router) + Tailwind + PWA | installs like an app, works offline |
| API | Fastify + Prisma + PostgreSQL | typed end-to-end, battle-tested migrations |
| Mobile | Expo / React Native | one codebase → Android + iOS |
| Desktop | Tauri (web shell) | tiny binary, macOS/Win/Linux |
| Shared | `packages/core` (types, api-client) | contract between everything |

## Docs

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

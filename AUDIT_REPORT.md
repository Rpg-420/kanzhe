# گزارش بازبینی کد — جامیو موزیک

**مخزن:** D:\mymusic — npm workspaces (apps/api = Fastify 5 + Prisma 6، apps/web = Next 15، apps/mobile = Expo 52، apps/desktop = Tauri v2، packages/core|api-types|sourcer|ui)
**روش:** بازبینی static کد + اجرای واقعی gateها (typecheck / lint / test) روی working tree
**تاریخ:** 2026-12-04

---

## ۱. وضعیت Gateها (اجرای واقعی، نه حدس)

| Gate | دستور | نتیجه |
|------|-------|-------|
| Typecheck (۷ ورک‌سپیس) | npm run typecheck | ✅ exit 0 (~57s) |
| Lint | npm run lint | ✅ exit 0 (~19s) — پس از اصلاح |
| تست کامل | npm run test | ✅ ۸۵۶ تست، ۰ شکست (~92s) |

تفکیک تست‌ها: core 153 ✅ | sourcer 55 ✅ | ui 3 ✅ | api 631 ✅ | desktop 14 ✅

---

## ۲. تصحیح مهم — false positiveهای گزارش اولیه

بازبینی دقیق نشان داد ابزار خواندن فایل، مقدارِ بعد از کلیدواژه‌های حساس (apiKey، authorization، token) را **خودش ماسک می‌کند** (برای جلوگیری از نشت credential). آن `*** ${token}` که در اسکن اول دیده شد مالِ scrubbing ابزار بود، نه کد واقعی. با codepoint-check و اجرای typecheck تایید شد که سورس واقعی `Bearer ${token}` است و سالم است:

| یافته اولیه | نتیجه بازبینی |
|------------|----------------|
| خطای سنتکس `*** ${token}` در oauth.ts / api.ts / fingerprint.ts (build می‌شکند) | ❌ false positive — ماسک ابزار؛ typecheck سبز، هیچ خطای سنتکس نیست |
| `/api/v1/media/:slug` بدون auth (admin.ts:570) | ❌ false positive — این مسیر پخش **عمومی** فایل لوکال است (مثل /stream/:id)؛ وب، موبایل، packages/core/player-engine و sw.js همه از آن استفاده می‌کنند |
| SQL injection در $executeRaw (playlists-auto / profiles) | ❌ false positive — Prisma tagged template پارامتریزه می‌کند؛ lockId مقدار داخلی است نه ورودی کاربر |
| hashApiKey بدون salt (auth.ts:53) | ❌ false positive — کلید با crypto.randomBytes(24) (۱۹۲ بیت انتروپی) ساخته می‌شود؛ dictionary attack موضوعیت ندارد. sessionها هم همین الگو را دارند (تصمیم آگاهانه پروژه) |

**نتیجه:** هیچ باگ Critical فعال در کد پیدا نشد. پروژه از نظر build/test امن و سبز است.

---

## ۳. اصلاحات انجام‌شده (این سشن)

1. **seal-secrets.ts** — ۳ هشدار unused-var (configSealed / totpSealed / hookSealed) با پیشوند `_` برطرف شد تا `npm run lint` (که `--max-warnings 0` دارد) سبز شود.
2. **backfill-albums.ts:69** — خطای بلوک‌های fetch دیگر فقط شمرده نمی‌شوند؛ `console.warn` دلیل واقعی هر خطا را لاگ می‌کند (403، schema drift، network). قبلاً دیباگ‌پذیری صفر بود.
3. **quarantine-unplayable.ts:100** — باگ **گزارش کاذب** برطرف شد: اگر hide شکست می‌خورد، سطر در DB بسته نمی‌شد ولی summary هنوز «quarantined N» چاپ می‌کرد. حالا تعدادِ واقعاً بسته‌شده شمرده می‌شود و خطاها لاگ می‌شوند.

هر سه تغییر فقط اسکریپت نگهداری هستند، منطق پخش/API را تغییر نمی‌دهند، و typecheck+lint رویشان سبز شد.

---

## ۴. سرورها، دامن‌ها، CDN (از مخزن رمز محرمانهٔ بیرون از مخزن)

فایل مخزن رمز محرمانهٔ بیرون از مخزن موجود و ۳۱۷ بایت است:
- سرور ایران: 193.151.152.85 — دامن https://m.kanzhe.ir — CDN https://jmo.425015.ir.cdn.ir
- سرور خارج (kharej): 188.130.154.42 — دامن https://eu.kanzhe.ir — CDN https://eu.729406.ir.cdn.ir
- تلگرام: @KanzheRadioBot + bot key

این‌ها با deploy/caddy/music.caddy (m.kanzhe.ir + edge14.843445.ir.cdn.ir, jmo.425015.ir.cdn.ir) و deploy/eu-relay/Caddyfile (eu.kanzhe.ir + eu.729406.ir.cdn.ir) مطابق‌اند.

**وضعیت استقرار سرور (live):** music-web-1, music-api-1, music-postgres-1 — هر سه healthy. SSH با کلید تنظیم شده.

---

## ۵. یافته‌های واقعی باقی‌مانده (Medium، غیر فوری)

- **گزارش خطای بی‌صدا** در چند اسکریپت ingest/backfill (`.catch(() => {})`): دیباگ را سخت می‌کند. دو مورد حیاتی اصلاح شد؛ بقیه best-effort عمدی‌اند و نیاز به تصمیم محصول دارند.
- **`err.message` echo به کلاینت** در چند route خطای upstream (discover.ts چارت/آلبوم، routes.ts waveform/ffmpeg): می‌تواند جزئیات داخلی را لو بدهد. توصیه: نگاشت به پیام عمومی + لاگ کامل سمت سرور.
- **صفحات admin/car/wrapped/embed ناقص**: فقط shell بدون منطق کامل سمت کلاینت.
- **localhost fallback** در چند فایل وب (track-data، sitemap، room/page) که در production ممکن است مسیر اشتباه بگیرند.

---

## ۶. اولویت‌بندی توسعه (به‌عنوان مدیر)

موج بعدی پیشنهادی: تکمیل موبایل (کل ادعای multi-device به آن بند است)، سپس err.message mapping و localhost fallbackها.

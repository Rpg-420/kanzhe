# گزارش بازبینی کامل پروژه — Jamio Music / Kanzhe Radio

**تاریخ:** ۲۰۲۶-۱۲-۱۷
**مخزن:** `/media/ahmad/Data/mymusic` (branch `redesign/design-system-foundation`)
**روش:** خواندن کد به‌صورت بخش‌بندی‌شده (۱۰ بازبین موازی + بازبینی مستقیم زیرساخت/دسکتاپ/اسکریپت‌ها/اتاق‌ها) + اجرای واقعی gateها.
**نکته دربارهٔ diff:** `git status` ۲۱۳ فایل تغییریافته نشان می‌دهد، اما `git diff --ignore-cr-at-eol` خالی است: همهٔ تفاوت‌ها فقط CRLF/LF است و محتوا با HEAD یکی است.

---

## ۱. وضعیت واقعی gateها (اجراشده در همین بازبینی)

| Gate | دستور | نتیجه |
|---|---|---|
| Typecheck (۸ ورک‌اسپیس) | `npm run typecheck` | ✅ exit 0 |
| Lint | `npm run lint` | ✅ exit 0 |
| Build | `npm run build` | ✅ exit 0 (Next build کامل؛ First Load JS 103kB) |
| تست (بدون DB) | `npm run test` | ✅ exit 0 — ۸۶۹ تست، ۷۹۵ pass، ۰ fail، ۷۴ skip |
| تست API با DB واقعی | `DATABASE_URL=... npm run test --workspace apps/api` | ✅ exit 0 — ۶۳۸/۶۳۸ pass، ۰ skip |
| Cargo check دسکتاپ | `cargo check --manifest-path apps/desktop/src-tauri/Cargo.toml` | ✅ exit 0 |
| طراحی: کلاس‌ها | `node scripts/check-classes.mjs` | ✅ ۲۰۳ کلاس `jm-*`، همه تعریف‌شده (AGENTS.md هنوز عدد قدیمی ۱۵۹ را می‌گوید) |
| طراحی: unslop | `node scripts/unslop-audit.mjs` | ❌ ۴۹ یافته (شامل قرمزها) → `npm run lint:design` exit 1 |
| لحن فارسی | `npm run lint:tone` | ✅ exit 0 |
| هم‌ترازی توکن‌ها | `npm run tokens:check` | ✅ exit 0 |
| Generator وضعیت | `npm run status` | ✅ بدون diff |
| E2E (Playwright) | `npm run test:e2e` | ⏭ اجرا نشد (نیازمند dev server؛ در CI هست) |

تفکیک تست‌ها: core ۱۵۹، sourcer ۵۵، ui ۳، api ۶۳۸ (با DB کامل)، desktop ۱۴.
برای اجرای تست‌های DB-دار، ۱۳ مایگریشن اعما‌ل‌نشده روی دیتابیس تست محلی `jamio` اعمال شد (`prisma migrate deploy`) و سپس کل ۶۳۸ تست سبز شد.
پوشش ۴۹ یافتهٔ unslop شامل ruleهای H-1 (خط تیرهٔ بلند در کامنت/متن)، J-5 (اندازه‌های غیراستاندارد فونت در `admin.css`)، E-3/E-8 (سایه‌های هارد‌کد) و B-7/B-8a/I-1a (رنگ‌های هارد‌کد و DOM). CI هم `lint:design` و هم `lint:tone` را اجرا نمی‌کند، پس این‌ها می‌توانند قرمز بمانند بدون این‌که کسی بفهمد.

---

## ۲. پوشش و محدودیت روش

- **بخش‌های خوانده‌شده:** کل `packages/*`، کل `apps/api/src/**` + `prisma/schema.prisma` + مایگریشن‌ها، کل `apps/web/app/**` (پوسته، صفحات عمومی، ادمین، CSS)، کل `apps/mobile/src/**` + کانفیگ اندروید، کل `apps/desktop/**`، `e2e/**`، `scripts/**`، `apps/api/scripts/**`، CI، Docker، deploy، `.env.example`، `docs/STATUS.md`.
- **نکتهٔ صداقتی:** به‌جز منطق هر ماژول، همهٔ فایل‌های تست خط‌به‌خط خوانده نشدند؛ تست‌ها بیشتر در حد فهرست/نمونه بررسی شدند. فایل‌های SQL همهٔ مایگریشن‌ها هم تک‌تک خوانده نشد (فقط schema و نام/تعداد).
- یافته‌های نشان‌دار «✅ تأیید مستقیم» را خودم در کد یا با اجرای واقعی چک کرده‌ام. بقیه خروجی بازبین‌های مستقل است و با `file:line` آمده تا قابل راستی‌آزمایی باشد.

---

## ۳. یافته‌های بحرانی P0

1. **✅ دور زدن ۲FA بدون step-up از طریق `POST /me/totp/setup`** — `apps/api/src/account.ts:200-219`
   این مسیر بدون بررسی رمز/کد فعلی، `totpSecret` را بازنویسی و `totpEnabled` را `false` می‌کند. هر سشن دزدیده‌شده (یا API key با `personal:write`) در یک درخواست ۲FA را خاموش می‌کند؛ دقیقاً همان چیزی که `DELETE /me/totp` با `requireStepUp` جلویش را می‌گیرد. راه‌حل: در صورت `totpEnabled` بودن، اول `requireStepUp` بگیرید یا `totpEnabled` را تا موفقیت `/confirm` روی سکرت جدید `true` نگه دارید و هرگز `false` نکنید.
2. **✅ XSS بازتابی در صفحهٔ ویجت تلگرام** — `apps/api/src/oauth.ts:642-647, 682-683`
   `redirect=/</script><script>…` از شرط «با `/` شروع شود» رد می‌شود و `JSON.stringify` کاراکتر `<` را اسکیپ نمی‌کند، پس تگ script را می‌بندد. بدون احراز هویت. راه‌حل: رد `< > " '` و کاراکترهای کنترلی در `redirect` و جایگزینی `<` با `\u003c`.
3. **✅ Open redirect با بک‌اسلش (`/\evil.com`) که توکن سشن را لو می‌دهد** — `apps/api/src/oauth.ts:278` و `:646`
   شرط `startsWith('/') && !startsWith('//')` الگوی `/\evil.com` را می‌پذیرد؛ مرورگر `\` را `/` می‌بیند و `Location: https://evil.com/?token=…` می‌سازد. برای GitHub، Google و ویجت تلگرام قابل استفاده است. راه‌حل: `new URL(val, origin)` و بررسی `origin` یا رد `\` و کاراکترهای کنترلی.
4. **✅ crash کل پروسهٔ API روی استریم Range-sliced** — `apps/api/src/stream.ts:309-349`
   در شاخه‌ای که پاسخ ۲۰۰ با `Range` بریده می‌شود، بدنه با `Readable.from(async function* …)` ساخته می‌شود و `body.pipe(guard.stream)` هیچ `error` handler روی `body` ندارد. `source.destroy()` (در `onFatal` یا قطع کلاینت) باعث reject شدن generator و emit شدن `error` بی‌گیرنده روی `body` می‌شود → uncaughtException. هر کلاینتی با `Range` و upstream ۲۰۰ (مثل مسیر Audius) می‌تواند API را از راه دور بکشد. راه‌حل: `body.on('error', onFatal)` یا `stream.pipeline(body, guard.stream, cb)`.
5. **✅ صفحهٔ کارائوکه برای همیشه در «در حال بارگذاری» ترجمه گیر می‌کند** — `apps/web/app/karaoke/page.tsx:349, 420`
   `selectedIdRef = useRef(selectedId)` ساخته می‌شود و هرگز به‌روزرسانی نمی‌شود؛ پس `selectedIdRef.current !== reqId` همیشه true است و `setTranslations`/`setLoadingTrans(false)` هیچ‌وقت اجرا نمی‌شود. راه‌حل: `selectedIdRef.current = selectedId` (یا همگام‌سازی در effect) و پاک کردن `loadingTrans` در `finally`.

---

## ۴. یافته‌های P1 (به تفکیک زیرسیستم)

### ۴.۱ API — احراز هویت، حساب، امنیت
- **✅ ورود GitHub می‌تواند هر حساب موجود با همان ایمیل را برباید (pre-hijack)** — `apps/api/src/oauth.ts:347-372`؛ `User` ستون `githubId` ندارد. ثبت‌نام ایمیل را تأیید نمی‌کند، پس مهاجم با ثبت `victim@email` و رمز خودش، بعداً وقتی قربانی با GitHub وارد شود داخل حساب مهاجم می‌افتد و مهاجم رمز را نگه می‌دارد. مسیر Google دقیقاً همین را رد می‌کند (`oauth.ts:573-582`). راه‌حل: تقلید قانون گوگل + افزودن `githubId` و تطبیق بر اساس id.
- **✅ step-up در API اجباری است ولی کلاینت وب هیچ‌وقت نمی‌فرستد** — `apps/api/src/account.ts:244`, `apps/api/src/account-delete.ts:129`, `apps/web/app/profile/security/page.tsx:155, 212`
  `disableTotp` با `api.del('/me/totp')` بدون body و حذف حساب با `{confirm}` بدون `password/code` ارسال می‌شود؛ `requireStepUp` (`step-up.ts`) فقط `body.password` یا `body.code` را می‌پذیرد → همیشه 403. یعنی غیرفعال‌کردن ۲FA و حذف حساب از داخل محصول عملاً مرده است. راه‌حل: فرم دریافت رمز/کد در UI و پاسخ `{ stepUpRequired: true }` از API.
- **مدل `googleId` با ایمیل متفاوت باز هم وارد حساب می‌شود** — `oauth.ts:583`: اگر `byEmail.googleId` ست باشد ولی با `profile.id` فرق کند، بدون خطا وارد حساب لینک‌شده به هویت گوگل دیگر می‌شود؛ باید 409 باشد.
- **`PATCH /admin/auth-settings` بدون audit** — `oauth.ts:457-491`: تغییر client secretها و توکن ربات هیچ رکورد audit نمی‌سازد.
- **برایگ‌کردن وجود حساب با اختلاف زمان در forgot password** — `password-reset.ts:122-158`: مسیر کاربر موجود چند ثانیه (DB + تلگرام تا ۵s + audit) طول می‌کشد و ایمیل ناموجود فوری جواب می‌دهد. راه‌حل: پاسخ فوری و ارسال asynchronous.
- **pepper بازنشانی رمز می‌تواند خالی شود** — `password-reset.ts:57-59`: `TELEGRAM_BOT_TOKEN || JAMIO_BACKUP_KEY || ''`؛ اگر ربات فقط در پنل ادمین (DB) باشد یا هر دو env پاک شوند، هش کد ۶ رقمی می‌شود `sha256(code)` خالی از pepper. راه‌حل: مشتق‌گیری از `JAMIO_SECRET_KEY` یا secret پایدار.
- **`reset-channel` نام ربات را از env می‌خواند ولی توکن را از DB** — `password-reset.ts:246-248`؛ اگر ربات از پنل تنظیم شده باشد آدرس `@JamioMusicBot` اشتباه برمی‌گردد.
- **فیلتر قرنطینه در سطوح کاربر عمومی رد می‌شود** — `users.ts:173-185, 228-237, 376-409`: `/users/:id/...` و `/users/:id/radio` بدون `hiddenFromPublic` و حتی با `streamUrl` ترک‌های قرنطینه را برمی‌گردانند.
- **retention روزهای بی‌مرز** — `audit.ts:13-20, 144`: `1e20` روز → `Invalid Date` → ۵۰۰.
- **رقابت (race) روی آخرین superadmin در حذف حساب** — `account-delete.ts:137-145` (read-then-delete بدون قفل؛ الگوی مشابه در admin.ts هم باید چک شود).
- **کش replay ویجت تلگرام process-local است** — `oauth.ts:271, 751-762`: پس از restart یا در رپلیکای دیگر قابل replay است (پنجره ۲۴ساعته).
- **نبود rate limit اختصاصی روی TOTP/step-up و قابلیت استفادهٔ چندبارهٔ کد** — `account.ts:222-249`, `totp.ts:149-173`: `verifyTotp` پنجره ±1 دارد و کد را سه بار می‌پذیرد؛ `lastTotpStep` نداریم.
- **Host header به‌عنوان origin وقتی `CORS_ORIGINS` خالی است** — `lib/origin.ts:55-62`: در production هم Host معتبر برای `redirect_uri`/لینک‌های export استفاده می‌شود؛ باید `PUBLIC_ORIGIN` اجباری باشد یا fallback canonical.
- **دیده‌شدن dedupe هنرمند در بیش از ۱۰۰۰ ردیف** — `lib/artist-match.ts:64-69`: اسکن `take: 1000` بدون ترتیب.

### ۴.۲ API — کاتالوگ، جست‌وجو، پلی‌لیست
- **✅ نشت قرنطینه در export پلی‌لیست** — `apps/api/src/routes.ts:1689-1694`: `playlist.items.map(...)` بدون فیلتر `hiddenFromPublic`؛ M3U/JSON برای پلی‌لیست عمومی عنوان/artist/streamUrl ترک مخفی را می‌دهد.
- **صفحه‌بندی جست‌وجو نتایج arm فونتیک را در صفحهٔ ۲ حذف می‌کند** — `routes.ts:440-458`: widening فازی فقط وقتی `skip === 0` و `rows.length === 0` است؛ صفحهٔ ۲ خالی برمی‌گردد.
- **جریان yt-dlp بدون سقف روی مسیر عمومی** — `discover.ts:672-681, 1573-1593`: `/discover/search?source=youtube` و preview بدون semaphore `claimYtSlot` (فقط yt-stream دارد).
- **نشت ترک مخفی در recommendations** — `recommendations.ts:53-57, 79-80, 105-106`: `hydrate` و seed فیلتر ندارند.
- **پاک‌شدن پلی‌لیست چارت روی خطا/تکرار** — `charts.ts:107-121`: `deleteMany` + `createMany` بیرون تراکنش و بدون `skipDuplicates`؛ خطای P2002 پلی‌لیست را خالی می‌گذارد.
- **پلی‌لیست‌های rule-ساخته قرنطینه را نمی‌بینند** — `playlist-rules.ts:139-142`: `hiddenFromPublic: false` اضافه نمی‌شود؛ ردیف مخفی سهم `limit` را می‌خورد.
- **پیش‌نمایش discover ترک مخفی را لو می‌دهد** — `routes.ts:1256-1260`: `items.take: 6` بدون فیلتر و `_count.items` هم شامل مخفی‌هاست.
- **سازگاری داده‌های چارت/ژانر: نبود `searchFold`** — `charts.ts:150-168`, `genre-refresh.ts:170-187`.
- **رتبهٔ trending گم می‌شود** — `routes.ts:95-106, 131`: `findMany({ in })` بدون `orderBy`.
- **چرخش featured می‌تواند empty بدهد** — `routes.ts:689-695, 759`.
- **queue hydration تکرارها را جمع می‌کند** — `routes.ts:390-397` (`new Set`).
- **PATCH پلی‌لیست `inviteCode` را به API keyها برمی‌گرداند** — `routes.ts:1362-1363`.
- **ترتیب Continue rail از دست می‌رود** — `routes.ts:1089-1093`.
- **آمار `byHour` با UTC و سقف ۵۰۰۰ رویداد** — `routes.ts:995-1010, 1035-1036`: `EXTRACT(HOUR)` بدون `AT TIME ZONE 'Asia/Tehran'`.
- **suggestion بدون `orderBy`** — `routes.ts:472-478` برخلاف کامنت خودش.
- **import-by-URL بدون schema و برگشت ردیف خام** — `routes.ts:561-635` (شامل `sourceUrl`, `searchText`, `sourceId`).
- **race روی position آیتم پلی‌لیست و افزودن ترک مخفی** — `routes.ts:1616-1621`.
- **import متنی پلی‌لیست: خطوط تکراری گم می‌شوند و ۲۰۰ کوئری سریال** — `routes.ts:1572-1581`.
- **برچسب اشتباه Audius به‌عنوان `jiosaavn`** — `discover.ts:293-302, 499-508`.
- **dedupe `sourceId` در batch import مرده است** — `discover.ts:1901-1907` (`Date.now()` همیشه در شناسه) و `/import-channel` پیشوند `yt-` می‌سازد در حالی که prefix تابع `youtube` است (`1149`).
- **import پلی‌لیست کاربر غیراتمیک و ناهماهنگی artistName** — `discover.ts:2682-2734`؛ نوشتن مستقیم در `ytSearchIdCache/ytStreamCache` دور زدن سقف ۵۰۰ (`2746-2747`).
- **import آلبوم/هنرمند: خطای جزئی، افشای `err.message`، و کارِ سنگین داخل request** — `discover.ts:929, 953-1003, 1047-1108` (`generateSmartCatalogPlaylists()` در ۴ مسیر await می‌شود).
- **مسیرهای legacy لیریکس/کاور ادمین از پیاده‌سازی امن‌تر دور می‌زنند** — `discover.ts:1191-1212, 2781-2804` (بدون چرخش `lyricsCheckedAt`، بدون فیلتر hidden، ذخیره URL خام iTunes).
- **SSRF/خطای مدیریت‌نشده در `catalogue-health`** — `catalogue-health.ts:125-138, 105-110` (`fetch` خام به جای `safeFetch`).
- **فیلتر source در playlist-rules با حساسیت حروف تطبیق نمی‌کند** — `playlist-rules.ts:85-88, 142` (lowercase در rule در برابر `DEEZER`/`JIOSAAVN` در DB).
- **`minPlays` با ترتیب `trackId` برش می‌خورد** — `playlist-rules.ts:187-200`.
- **تجزیهٔ credit برای «و» فارسی و `A x B` کار نمی‌کند** — `credits.ts:17, 21, 39-41` (`\b` فقط ASCII است و `/` در `SPLIT_RE` نیست).
- **پلی‌لیست‌های هوشمند فقط ۵۰۰ ترک جدید را نمونه‌گیری می‌کنند** — `playlists-auto.ts:110-115`.
- **`ai-engine` بدون فیلتر visibility/stream و بدون rate limit** — `ai-engine.ts:242-258`.
- **`catalog-live` عدد سال را epoch ms می‌فهمد** — `catalog-live.ts:64-68` (`since=2026` → ۱۹۷۰).
- **شمارش ترک‌های مخفی در فهرست هنرمندان** — `routes.ts:793-815, 820-837`.

### ۴.۳ API — پخش، رسانه، پادکست، لیریکس، رادیو
- **✅ ترک‌های قرنطینه‌شده هنوز از `/stream/:trackId` پخش می‌شوند** — `stream.ts:370-374` (`findUnique` بدون `hiddenFromPublic`)؛ همچنین `radio.ts:141-145` seed مخفی و `podcast-playback.ts:212-227`.
- **ادغام ترک‌ها مراجع را بدون انتقال حذف می‌کند (از دست رفتن داده)** — `duplicates.ts:223-277`: `TrackArtist` (cascade)، `TrackComment` (cascade)، `Scrobble` (cascade)، `PodcastEpisode` (SetNull) و `DeviceSync.trackId` (بدون FK، یتیم می‌ماند) منتقل نمی‌شوند.
- **یک secret خراب/کلید چرخیده کل صف اسکرابل Last.fm را قفل می‌کند** — `lastfm.ts:206-253` (خط ۲۲۷): `openSecret(link.sessionKey)` بیرون try است؛ ردیف lease شده و `attempts` بالا نمی‌رود → هر flush روی همان ردیف abort می‌شود.
- **کش صدای stream با تغییر URL باطل نمی‌شود و با `audio/mpeg` اشتباه Serve می‌شود** — `stream.ts:423-429, 447-452`, `audio-cache.ts:110-157, 165-206`, `variants.ts:55`: کلید `stream:<id>:<quality>` به URL وابسته نیست؛ promote/repair فایل قدیمی را سرو می‌کند و m4a/flac/ogg به‌عنوان mp3 برمی‌گردد.
- **پروکسی کاور بدون احراز هویت، بدون سهمیه و با بافر کامل پاسخ relay** — `covers.ts:69-79, 144, 230-244`: هر فراخوانی یک فایل تا ۴MB در `COVER_DIR` می‌سازد و هیچ prune ندارد؛ `fetchCoverViaRelay` از `safeFetch`/بودجهٔ بایت دور می‌زند.
- **import RSS هر فیدِ redirectدار را رد می‌کند و روی بدنهٔ بزرگ ۵۰۰ می‌دهد** — `podcasts.ts:461-475` (`redirect: 'manual'` + `res.text()` بدون catch `ResponseTooLargeError`).
- **مسیر stream پادکست HEAD را فعال می‌کند و gate `streamCheckedAt` را ندارد** — `podcast-playback.ts:194-202` (`exposeHeadRoute: false` ندارد).
- **retry از طریق relay خطای SSRF را می‌بلعد** — `stream.ts:252-257` (`UnsafeUrlError` هم retry می‌شود و relay در شبکهٔ خودش DNS را حل می‌کند).
- **`Content-Range: bytes 0-/*` نامعتبر وقتی total معلوم نیست** — `stream.ts:345`.
- **کش warm بدنهٔ غیرصوتی و بدون URL guard را می‌پذیرد** — `audio-cache.ts:179-198`.
- **فیلتر عنوان‌های زبالهٔ فارسی مرده است («دانلود»)** — `live-radio.ts:77` (`\b` بعد از حرف فارسی با فاصله match نمی‌شود).
- **کوئری‌های رادیو/داشبورد کل ردیف Track را بار می‌کنند (شامل waveform/lyrics)** — `live-radio.ts:141-145, 194-196`.
- **جزئیات عمومی پادکست ردیف خام show را برمی‌گرداند (شامل externalId=URL فیدِ خصوصی)** — `podcasts.ts:368-389`.
- **backfill لیریکس ردیف‌های تلاش‌نشده را مهر می‌زند و `recentMisses` نامحدود است** — `lyrics-backfill.ts:46-57, 83-89`.
- **`dryRun` نامعتبر یک merge واقعی انجام می‌دهد و approval را روی ۴۰۴ می‌سوزاند** — `duplicates.ts:299, 306, 331-338`.
- **سهمیهٔ کارائوکه race دارد و فایل‌های `.bin` یتیم sweep نمی‌شوند** — `karaoke.ts:234-241, 310-326`.
- **ناهماهنگی prefix پاترول و drift متادیتای ترمیم** — `stream-patrol.ts:48, 149-163` (`/media/` در پاترول سالم ولی `stream.ts:397, 413` آن را ۴۰۳ می‌دهد).
- **نسخهٔ ETag/فرمت کاور** — `covers.ts:270-271, 41-48` (۳۰۴ بدون ETag؛ avif به‌عنوان jpg).

### ۴.۴ API — ادمین، عملیات، کراولر، بکاپ، ربات
- **✅ inline query ربات با کوئری خالی ترک‌های مخفی را برمی‌گرداند** — `apps/api/src/telegram.ts:538-551`: `where: q ? { hiddenFromPublic: false, … } : undefined`.
- **بکاپ رمزنگاری‌شده می‌تواند dump رمزهای plaintext جا بگذارد و crash/hang کند** — `backup.ts:320-339`: pipeline بدون error handler؛ `plainPath` (که `passwordHash` دارد) فقط در مسیر موفق حذف می‌شود و مجوز ۰۶۰۰ ندارد.
- **کوکی اپراتور روی هر hop ریدایرکت (حتی cross-origin) فرستاده می‌شود** — `sourcer/fetch-html.ts:42-45, 137`: `cookieHeaders()` به همهٔ درخواست‌های حلقه اضافه می‌شود؛ نشت کوکی سشن به میزبان دیگر در صورت open redirect.
- **نشت listener در `writeChunk` بکاپ** — `backup.ts:184-189` (هر ردیف یک `once('error')` اضافه می‌کند).
- **restore کل فایل را در حافظه می‌خواند و `replace` جدول‌های خارج از پشتیبان را با cascade پاک می‌کند** — `backup.ts:418-422, 486-490`.
- **bulk-delete approval را قبل از fs می‌سوزاند و plan با preview یکی نیست** — `bulk.ts:386-421, 446-459`, `admin.ts:985-992`.
- **`searchFold`/`hiddenFromPublic` در مسیرهای نوشتن ادمین به‌روز نمی‌شود** — `admin.ts:500, 519-539, 743-748, 805-809, 828-832, 1264-1272, 94-124`.
- **auto-fix-metadata می‌تواند عنوان را خالی کند و وسط batch با ۵۰۰ بایستد** — `admin.ts:1244-1275`.
- **artist lookup قبل از normalization ساخته می‌شود (هنرمند تکراری)** — `sourcer/index.ts:157-193`.
- **`linkChat` ربات، chat متعلق به کاربر دیگر را با کلید جدید بازنویس می‌کند** — `telegram.ts:296-309` در برابر گارد `linkUserChat` (`317-322`).
- **کلید ماهانهٔ recap با UTC ساخته می‌شود ولی caller start محلی می‌دهد** — `telegram-recap.ts:96-99, 112-114, 133` + `recap-push.ts:38-40, 53` → در تایم‌زون تهران recap تقریباً خالی/اشتباه است.
- **آرشیو: total بدون فیلتر q و grouping سه‌ستونی متفاوت** — `archive.ts:156-166, 186`؛ و `limit/offset` اعشاری → ۵۰۰ در `archive.ts:26-27, 142-143`.
- **آنالیتیکس: روز UTC در برابر کلید محلی و `byHour` UTC؛ Cartesian join روی likes×plays** — `analytics.ts:85-91, 154-159, 160-173`.
- **درخواست‌های ادمین طولانی بدون سقف زمانی** — `admin-ops.ts:102-115 (۴۰×۷۵s), 278-313`, `admin.ts:443-563 (تا ۵۰۰ ردیف)`.
- **اجرای چارت بدون clamp `limit` و بدون audit** — `jobs.ts:297-308`.
- **قفل scheduler قبل از sweep آزاد می‌شود؛ digest می‌تواند دوبار ارسال شود** — `scheduler.ts:236-241` + `maintenance.ts:50-73`.
- **صف warm نامحدود** — `warm-queue.ts:28-31, 55-64`.
- **تختهٔ source-health سه کوئری سریال به ازای هر منبع** — `source-health.ts:158-165`.
- **کد مرده/تست ضعیف** — `telegram.ts:70-72`, `monitor.ts:74, 85`, `sourcer/fetch-html.ts:27`; تست گارد ادمین فقط `requirePermission(` را substring چک می‌کند (`admin-route-guard.test.ts:18, 45-46, 81-91`) و کلاس تست وب‌هوک/کراولرها خالی است.

### ۴.۵ API — اتاق‌ها، اجتماعی، کامنت‌ها + Prisma (بازبینی مستقیم من)
- **✅ ناهماهنگی `/rooms/state` (REST) با snapshot وب‌سوکت و گم‌شدن `voted`** — `rooms.ts:170-183` در برابر `rooms-ws.ts:250-262, 342-360`: REST آیتم اول را بر اساس `position` می‌گیرد و بقیه را vote-sort می‌کند؛ WS کل صف را با `compareQueuePriority` (vote-first) مرتب می‌کند. WS فیلد `voted` را ندارد در حالی که UI رنگ دکمهٔ رأی را از `q.voted` می‌گیرد (`apps/web/app/room/page.tsx:510`) → بعد از هر push وضعیت رأی پاک به نظر می‌رسد.
- **✅ نشت حافظهٔ نقشهٔ رأی اتاق‌ها** — `rooms-ws.ts:44-46, 63-72`: رأی‌ها فقط در `advanceRoomQueue` حذف می‌شوند؛ بستن اتاق (`rooms.ts:427-445`)، prune (`rooms.ts:31-42`)، kick (`rooms.ts:401`) و حذف در `handleHostDeparture` (`rooms.ts:306`) `queueVotes` را پاک نمی‌کنند.
- **افزودن ترک مخفی از REST اتاق** — `rooms.ts:240-262` (`track.findUnique`) در برابر WS که `hiddenFromPublic: false` را چک می‌کند (`rooms-ws.ts:480`).
- **DELETE واکنش‌های پلی‌لیست، شمارش پلی‌لیست خصوصی/ناموجود را لو می‌دهد** — `reactions.ts:77-86` بدون `visiblePlaylist`.
- **سقف/rate limit برای صف اتاق** — `rooms.ts:240` و `rooms-ws.ts:478-486` بدون سقف طول صف؛ `/rooms/queue` و `/rooms/next` و `/rooms/leave` rate limit ندارند.
- **recap: claim گیرکرده، recap عمومی به‌جای شخصی، سقف ۵۰۰ لینک و ارسال سریال** — `recap-push.ts:83-116`.
- **ناهماهنگی پنجرهٔ ماه در `recap-routes.ts:14-21` (UTC در برابر محلی)**.
- **`/notifications` ترک مخفی را نشان می‌دهد و اعتبارهای TrackArtist را از دست می‌دهد** — `social.ts:64-70`.
- **سوئیچ پروفایل پیش‌فرض بدون قفل؛ PATCH خالی؛ P2002** — `profiles.ts:124-152, 173-183`.
- **ایمیل/اعلان: PUT `/sync` `trackId` را بدون اعتبارسنجی وجود می‌پذیرد** — `social.ts:105-125`؛ `queueIds` بدون بررسی id.
- **پیام‌های خطای انگلیسی در ماژول‌های فارسی‌محور** — `comments.ts`, `reactions.ts`, `rooms.ts` (مثلاً `'Track not found.'`, `'Invalid cursor.'`, `'room missing'`) و ۴۰۱ به‌جای ۴۰۳ برای کلید بدون scope.

**اسکیما و مایگریشن‌ها:**
- کامنت‌های `PLAINTEXT AT REST` برای `User.totpSecret` (`schema.prisma:29-33`)، `Webhook.secret` (`737-744`) و `LastfmLink.sessionKey` (`823-829`) دیگر غلط‌اند: کد با `sealSecret` رمزنگاری می‌کند (`account.ts:209`, `webhooks.ts:295`, `lastfm.ts:316`). باید به‌روزرسانی شوند.
- `RoomMember.userId @unique` (`schema.prisma:409`) یعنی هر کاربر یک اتاق همیشگی دارد؛ join اتاق دیگر کاربر را بی‌صدا از اتاق قبلی بیرون می‌کند (مستند شده ولی در سطح API گمراه‌کننده است).
- نبود ایندکس روی `Room.updatedAt` با وجود sweep بر اساس آن (`pruneEmptyRooms`).
- `Track @@unique([title, artistName])` حساس به حروف/فاصله/ZWNJ است و dedupe کاملاً به fold سطح برنامه وابسته است.
- `DeviceSync.trackId` بدون FK و بدون پاک‌سازی در ادغام ترک.

### ۴.۶ وب — پوسته، پلیر، CSS، کامپوننت‌ها
- **✅ دکمهٔ «بستن پخش‌کننده» `window.stop()` را صدا می‌زند** — `apps/web/app/home-view.tsx:1158`: `stop` از `usePlayer()` گرفته نشده و به `window.stop()` گلوبال تبدیل می‌شود؛ منابع صفحه را قطع می‌کند به‌جای توقف پلیر.
- **صدای gapless بعد از از دست دادن ownership بین تب‌ها ادامه دارد** — `player.tsx:1877-1890` (فقط دو deck را stop می‌کند، voiceهای gapless را نه).
- **نوار پلیر موبایل زیر bottom nav پنهان می‌شود** — `globals.css:1522-1537, 1027, 257-270`: `.jm-player` با `bottom: 8px; z-index: 20` و `.jm-mobile-nav` با `z-index: 40`؛ قاعدهٔ آفست موبایل هنوز کلاس‌های قدیمی `.jm-nowplaying/.jm-dock` را هدف می‌گیرد.
- **دیالوگ ورود focus trap/Escape ندارد** — `home-view.tsx:893-894` (`useDialog` فقط برای now-playing و lyrics وصل است).
- **وضعیت auth هدر بعد از login/logout کهنه می‌ماند** — `components/SiteHeader.tsx:132-154, 402-421`: رویداد `jm-auth-changed` را گوش نمی‌دهد.
- **Space سراسری روی دکمه‌های فوکوس‌شده و دیالوگ‌های باز hijack می‌کند** — `player.tsx:2125-2161`.
- **پین آفلاین مسیر routing را در نظر نمی‌گیرد** — `home-view.tsx:495`, `player.tsx:652-664` در برابر `sourceFor` که از CDN/direct استفاده می‌کند.
- **آپدیت service worker وسط پخش reload می‌کند** — `layout.tsx:166`, `public/sw.js:55-72`.
- **انتقال بین تب‌ها فقط play/pause/seek را sync می‌کند** — `player.tsx:1929-1941, 2012-2013, 2042-2066`.
- **seek وقتی gapless paused است گم می‌شود** — `player.tsx:1249-1271, 1732-1756`.
- **دو سیستم تم متضاد هم را غیرفعال می‌کنند** — `layout.tsx:121`, `player.tsx:1688-1692`, `sound-panel.tsx:108-115`, `home-view.tsx:721-732`, `WebThemePicker.tsx:36-44`.
- **رنگ‌های هارد‌کد/rgba/Segoe UI در چندین کامپوننت** و **ایموجی/گلیف جای آیکن** و **تارگت‌های لمسی زیر ۴۴px** (لیست کامل در بخش P2 پایین).
- **جزئیات:** `.jm-player` در روت‌های بدون transport ظاهر می‌شود؛ `SiteHeader:317` هر دو شاخهٔ ternary `/profile`؛ `<RadioButton style={{display:'none'}} />` در `home-view.tsx:1108`؛ `player-dock`/fullscreen بدون `useDialog`؛ `radio-button.tsx:47` روی `tracks` ناموجود throw می‌کند؛ `AiMixStudio` خطاها را می‌خورد؛ `sitemap.ts:33-45` سقف ۱۰۰۰ ترک؛ `next.config.mjs:37` پورت پیش‌فرض ۴۰۰۱ در برابر ۴۰۰۰ در `sitemap.ts:6`؛ JSON-LD بدون nonce؛ fetch واریانت‌ها بدون cancellation/stale guard (`home-view.tsx:439-445`).

### ۴.۷ وب — صفحات عمومی
- **سال‌های Wrapped از سال انتخاب‌شده ساخته می‌شوند و به سال جاری برنمی‌گردند** — `wrapped/page.tsx:80`.
- **سرعت پخش پادکست (مثلاً 1.5x) به کل موسیقی نشت می‌کند** — `podcasts/page.tsx:69` (بدون reset در unmount).
- **صفحهٔ آفلاین پادکست خطای قدیمی «id لازم است» و ریسک hydration mismatch** — `podcasts/offline/page.tsx:69, 85` (`useState(() => readPins())` از localStorage در render).
- **صفحهٔ نمایش پادکست خطا را با «قسمتی نیست» یکی می‌کند** — `podcasts/[id]/page.tsx:78-88, 190-196`; و کلیک اپیزود در `/podcasts` حالت خالی کاذب می‌زند (`podcasts/page.tsx:92-104, 220`).
- **صفحهٔ پروفایل بدون loading/error و ۸ درخواست سریال؛ توکن منقضی گیت را رد می‌کند** — `profile/page.tsx:109-138`.
- **متن لیریکس کارائوکه ترک در حال پخش را دنبال می‌کند نه ترک انتخاب‌شده** — `karaoke/page.tsx:567-571, 647`.
- **SSRF/DoS در opengraph-imageها** — `artist/[slug]/opengraph-image.tsx:47`, `playlist/[id]/opengraph-image.tsx:51`, `track/[id]/opengraph-image.tsx:49`: fetch از URL داخل DB بدون allowlist/تایم‌اوت و buffer قبل از سقف ۴MB.
- **مهم‌های دیگر:** Car mode با ایموجی و برچسب‌های «۱۵- ثانیه»؛ Wake Lock بعد از برگشت به تب بازگرفته نمی‌شود (`car/page.tsx:22-40`)؛ کلاس `jm-karaoke-lyric-line-active` تعریف‌نشده (`karaoke/page.tsx:607`؛ این مورد در `check-classes` نادیده گرفته می‌شود چون در template string با `${` است)؛ تایمر ضبط کارائوکه هرگز فعال نمی‌شود (`karaoke/parts.tsx:116`)؛ کاتالوگ کارائوکه فقط ۱۰۰ ترک اول (`karaoke/page.tsx:98`)؛ خطای افزودن ترک پلی‌لیست به‌صورت «نتیجه‌ای نیست» نمایش (`playlist/[id]/page.tsx:252-258`)؛ undo در جای اشتباه درج می‌کند و خطاها را گزارش نمی‌کند؛ دکمه‌های ≤۲۴px (`↑/↓/✕`)؛ دیجیت‌های لاتین در پادکست/رادیو؛ `toLocaleString` خام؛ لینک‌های پلی‌لیست در feed مرده‌اند (`feed/page.tsx:96-102`)؛ OG/متادیتای انگلیسی؛ صفحهٔ install به CDN نامرتبط سی‌ودو بیت لینک می‌دهد (`install/page.tsx:50-51`)؛ مودال Wrapped دیالوگ واقعی نیست و `revokeObjectURL` فوری است (`StoryCanvas.tsx:190-200`؛ در کامنت بازبین `revokeObjectURL` گفته شده بود)؛ `profile/security` حالت session گیر «در حال بارگذاری» (`sections.tsx:141-142`، `page.tsx:90-102`)؛ `u/[id]` «عضویت» بدون تاریخ (`u/[id]/page.tsx:169, 176-184`)؛ پروفایل: import پلی‌لیست لیست را reload نمی‌کند، نقش خام انگلیسی، `unfollow/makeDefault` خطا را نادیده می‌گیرند؛ flash وضعیت ورود در چند صفحه؛ نبود skeleton/loading.tsx در اکثر روت‌ها؛ خطاهای ثانویهٔ خاموش.

### ۴.۸ وب — پنل ادمین
- **✅ دکمهٔ اسکن لینک‌های خراب همیشه ۴۰۴ می‌دهد** — `apps/web/app/admin/page.tsx:202` از `api.post` استفاده می‌کند ولی مسیر `GET` است (`apps/api/src/discover.ts:2757`).
- **دکمه‌های Health با مجوز اشتباه** — `admin/page.tsx:196-218`: بر پایهٔ `canRead('analytics')` نمایش داده می‌شوند ولی broken-links نیاز به `sources:read` و enrich-covers نیاز به `sources:write` دارد.
- **ایجاد/ایمپورت/اتچ پادکست بعد از موفقیت throw می‌کند** — `admin/podcasts/page.tsx:109, 127, 157, 178`: `e.currentTarget.reset()` بعد از `await` (currentTarget نال می‌شود) → رکورد ساخته شده ولی جدول refresh نمی‌شود و اپراتور دوباره می‌سازد.
- **ذخیرهٔ webhook بدون ویرایش، رویدادها را پاک می‌کند** — `admin/webhooks/page.tsx:188`: `webhookEvents[w.id] ?? ''` ارسال می‌شود → `events: []`.
- **دکمهٔ «بازخوانی» برندینگ بی‌اثر است** — `admin/settings/page.tsx:99-101, 271`.
- **مهم‌های دیگر:** پیام موفقیت bulk edit فوراً با `findTracks` پاک می‌شود (`tracks/page.tsx:265-266`); فرم import-url و `EnrichPanel` زیر `canIngest` نمایش داده می‌شوند ولی `tracks:write` لازم دارند; دکمه‌های crawler بدون مجوز write; روت مخفی `/admin/metrics` عنوان/بردکرامب اشتباه (`modules.ts:49`, `AdminShell.tsx:153, 172-173`); آیکون اشتراکی `IconDisc` برای settings/flags; توست‌ها همیشه dot سبز (حتی خطا); مودال/دراور بدون focus trap و Esc; `Kpi` با `<a href>` (reload کامل); loading متنی به‌جای skeleton; صفحهٔ artists روی `offline/forbidden/notfound` خالی; دوباره‌ارسال API key/jobs/sources/config بدون busy; تداخل دو ویرایشگر تنظیمات موبایل با fallbackهای متفاوت (`config/page.tsx:275-296, 555-586`); confirm اشتباه برای retention purge; کنتراست/توکن‌های نادرست (`sources/page.tsx:466`، `downloads/page.tsx:159`، `backups:198`، `admin.css:498/519/711`); `uppercase/letter-spacing` روی فارسی در `admin.css:88-91`; ایموجی‌ها؛ تارگت ۳۶/۳۰px; لیست‌های بدون صفحه‌بندی; کپی/زبان خام (`PENDING`, `approvalId`, `KB`, `Reset circuit`)؛ TrackEditor state کهنه بعد از refetch و `releaseYear` بدون اعتبارسنجی (`Number → NaN`)؛ بازکردن صفحه برای کاربر بدون مجوزها با «همه‌چیز مرتب است» و KPIهای بدون دسترسی.

### ۴.۹ پکیج‌های مشترک
- **✅ کنتراست برچسب روی accent در تم روشن زیر AA است** — `packages/design-tokens/src/colors.ts:88-123, 129-136, 141-143` و توضیح خود فایل: `#ffffff` روی `lightAccent`های `#0d9488` = ۳٫۷۴:۱ و `#059669` = ۳٫۷۷:۱ (سنجیده‌شد با محاسبهٔ دستی WCAG) در حالی که `onAccent` تیرهٔ خود پالت‌ها (`#032219`) قابل قبول است. `rnColors` هم `onAccent` را برای light از پالت می‌گیرد و با وب ناهماهنگ است (`rn-adapter.ts:23-40`).
- **توابع تاریخ/شمسی به تایم‌زون میزبان وابسته‌اند نه `Asia/Tehran`** — `packages/core/src/i18n.ts:70-77, 100-108`, `jalali.ts:129-132, 154-157` → مرز روز UTC/تهران و hydration mismatch؛ rule §3 سند UI مخالف است.
- **تایم‌اوت api-client بدنهٔ پاسخ را پوشش نمی‌دهد** — `packages/core/src/api-client.ts:113-145`: تایمر بعد از `fetch` resolve پاک می‌شود و `res.text()` بدون تایم‌اوت است.
- **decode دوگانهٔ HTML در sourcer** — `packages/sourcer/src/index.ts:381, 396, 405-406`.
- **`parseJioSaavnItem` می‌تواند رشتهٔ `"undefined"` بدهد و کیفیت «آخرین» را کورکورانه برمی‌دارد** — `sourcer/src/index.ts:528-546`.
- **`stripQuality` کلمات نسخه مثل `(Live)`/`(Remix)` را پاک می‌کند و `songKey` را یکی می‌کند** — `sourcer/src/index.ts:138-144`.
- **attributeها entity را decode نمی‌کنند** — `sourcer/src/index.ts:177-182, 202-221`.
- **`parseDeezerItem` بدون `preview` ردیف غیرقابل‌پخش می‌سازد و مدت ۳۰s را کامل نشان می‌دهد** — `sourcer/src/index.ts:593-606`.
- **`splitArtistTitle(songKey(...))` عنوان/هنرمند lowercase ذخیره می‌کند** — `sourcer/src/index.ts:143-144, 157-162` + `apps/api/src/sourcer/index.ts:588, 638`.
- **تخلف توکن‌های UI از قوانین RTL/فارسی** — `packages/ui/src/tokens.ts:25, 26, 35, 53, 70, 96, 103` (`letterSpacing: '-0.02em'`, radius 22, paddingهای 22/13/5) و `components.tsx:31-44, 78` (بدون hover/focus-visible).
- **`formatNumber` به‌طور پیش‌فرض grouping ندارد و `num()` در وب هم گروه‌بندی نمی‌کند** — `packages/core/src/i18n.ts:57-66, 90-97`, `apps/web/app/i18n.tsx:52, 104` → ۱۲۳۴۵ به‌جای ۱۲٬۳۴۵ (قانون §3).
- **خط تیرهٔ بلند/گلیف/انگلیسی/رشتهٔ خراب در کاتالوگ پیام** — `packages/core/src/messages.ts:70, 148, 224, 291` (۴۸ ورودی فارسی دارای `—`، `'sample-بهمsample'`، `(paste list)` و `✓`).
- **`api-types` قدیمی و ناقص است** — `packages/api-types/src/index.ts:1-8`: برای `/albums`, `/albums/detail`, `/radio/stations`, `/wrapped` و ادمین‌ها نوعی ندارد.
- **`rnColors()` از `accentFor` استفاده نمی‌کند** — `design-tokens/src/rn-adapter.ts:23-40`.
- **jalali روز/ماه نامعتبر را rollover می‌کند و `formatJalali` گارد Date نامعتبر ندارد** — `packages/core/src/jalali.ts:135-148, 163-168`.
- **`buildUrl` اگر مسیر `?` داشته باشد و params هم بدهیم `??` می‌سازد** — `packages/core/src/api-client.ts:52-62`.
- **`PlayerEngine`: متدهای تکراری `move`/`moveQueue` و `startIndex` غیرعدد** — `player-engine.ts:117-125, 153-174, 212-233`.
- **`dj-transition`: نبود گذار قطری Camelot و NaN/فید بلندتر از ترک** — `packages/core/src/dj-transition.ts:24-45, 54-66`.

### ۴.۱۰ موبایل (Expo/RN)
- **✅ deep linkهای share/shortcut با scheme ثبت‌شده نمی‌خوانند** — `apps/mobile/src/features/navigation/useDeepLinks.ts:27-44`: الگوی `jamiomusic://track/...` را می‌گیرد ولی `app.json:7-10` و Manifest فقط `kanzhe`/`kanzhe.radio` را ثبت کرده‌اند؛ در نتیجه لینک‌های `kanzhe://track/...` (از `NowPlayingModal.tsx:986`, `ShareCardModal.tsx:50`) هیچ‌وقت باز نمی‌شوند. `shortcuts.xml` هم `jamiomusic://` دارد که با فیلتر ثبت‌نشده هم‌خوان نیست.
- **ورود گوگل هرگز به اپ برنمی‌گردد** — `AuthScreen.tsx:484` `redirect=kanzhe://auth` می‌فرستد ولی `safeClientRedirect` در API فقط `jamiomusic://`، `/` و originهای وب را می‌پذیرد (`apps/api/src/oauth.ts:273-292`).
- **کنش‌های آفلاین مهمان، کاربر وارد‌شده را لاگ‌اوت می‌کنند** — `offline-actions.ts:502-516, 543-548` + `useOfflineSync.ts:152`: rows با `userId:null` در بازپخش ۴۰۱ می‌گیرند → `authRequired` → `requestReauth()` سشن را پاک می‌کند.
- **تایم‌اوت ۴ ثانیه‌ای cold start، سشن معتبر را دور می‌ریزد و صف را مسموم می‌کند** — `useAuthSession.ts:197-211` (فقط ۴۰۱ واقعی باید logout کند).
- **پیش‌نمایش آنلاین Discover قابل پخش نیست** — `ExploreScreen.tsx:335-347` + `config.ts:145-147` (rewrite هر URL خارجی به `/api/v1/stream/preview-...` که ۴۰۴ می‌دهد).
- **مودال Now Playing در هر ثانیه کل درخت ۱۵۰۰ خطی را rerender می‌کند حتی وقتی بسته است** — `NowPlayingModal.tsx:168-169`, `App.tsx:853`.
- **مهم‌های P2:** replay آفلاین فقط با foreground یا `online` وب (که در RN رخ نمی‌دهد) — `useOfflineSync.ts:214-230`; `BrandSplash` با هر render والد ری‌استارت (`BrandSplash.tsx:93-102`); DeviceSync debounce PUT را می‌اندازد (`useDeviceSync.ts:27-38`); pull-to-refresh همیشه موفقیت می‌گوید; دانلود آفلاین خطاها را نمی‌شمارد; History chip با کوئری قبلی جست‌وجو می‌کند (`ExploreScreen.tsx:451-456`); retry خطای صوتی همان deck خراب را adopt می‌کند (`usePlayback.ts:557-560`, `nativeAudio.ts:289-294`); Auto-DJ با `repeat:'all'` پیش‌فرض هرگز اجرا نمی‌شود (`useAutoDj.ts:21`, `App.tsx:163`); kid-PIN race/فقط UI (`kid-lock.ts:49-51`); `useAdminCapabilities` هر writer را admin می‌داند (`useAdminCapabilities.ts:17-28`); `UpdateBanner` تم را دنبال نمی‌کند; دیجیت لاتین و `#ffffff22` در DetailSheets; متن‌های فارسی هارد‌کد در حالت انگلیسی; تارگت‌های ۲۳/۲۶/۳۷px و دکمه‌های بدون label; نبود reduced-motion; `ScrollView` بدون virtualization در `LibraryScreen.tsx:320` و `likedIds.includes` در loop; درخواست‌ها بدون timeout (logout اول منتظر شبکه می‌ماند `useAuthSession.ts:284-306`); پاک‌نشدن کش‌ها/تاریخچه هنگام logout (نشتی بین اکانت‌ها); `direct-downloads.ts:52-55` مسیر ناموجود برمی‌گرداند.

### ۴.۱۱ دسکتاپ (Tauri) — بازبینی مستقیم من
- **دو نام برند در یک اپ:** `tauri.conf.json` محصول را «Kanzhe Radio» و پنجره را «جامیو موزیک» و `dist/index.html` هم «جامیو موزیک» می‌گوید؛ `identifier` هم `ir.jamiomusic.desktop` است.
- **`set_discord_presence` عملاً کار نمی‌کند/ناپایدار است** — `src-tauri/src/main.rs:298-357`: هر فراخوانی یک thread و سوکت جدید باز می‌کند، بلافاصله می‌بندد (Discord RPC نیاز به اتصال پایدار و خواندن READY قبل از SET_ACTIVITY دارد)، `nonce` ثابت است و هیچ clear-on-stop ندارد. هیچ origin-check هم ندارد برخلاف دو دستور دیگر.
- **`get_audio_capabilities` ادعای `bit_perfect: true` و «WASAPI Exclusive / CoreAudio Bit-Perfect» دارد** — `main.rs:280-293` — اما هیچ backend صوتی بومی در شل وجود ندارد؛ فقط اطلاعات نمایشی/گمراه‌کننده است (اگر UI به آن تکیه کند، ادعای جعلی است).
- **تست ضد‌drift پسوندهای صوتی، drift را تشخیص نمی‌دهد** — `apps/desktop/scripts/audio-extensions.test.ts:18-26`: فهرست مورد انتظار را داخل خود تست دارد و `apps/api/src/admin.ts` را نمی‌خواند؛ فقط دو ثابت محلی را با هم مقایسه می‌کند.
- **تِرِی بدون `.icon(...)`** — `main.rs:369-373`: چون بستن پنجره `CloseRequested` را به hide تبدیل می‌کند، اگر آیکن tray روی پلتفرمی blank/نامرئی باشد (به‌خصوص لینوکس/ویندوز بدون icon صریح) کاربر پنجره را گم می‌کند. باید روی هر سه سیستم تست شود و آیکن صریح (`app.default_window_icon()`) ست شود.
- **`withGlobalTauri: true`** — `tauri.conf.json`: `window.__TAURI__` را به محتوای remote هم تزریق می‌کند؛ ACL فقط local است (خوب) و دو دستور import گارد origin دارند (خوب)، ولی `set_discord_presence` و `get_audio_capabilities` گارد ندارند.
- **import پوشه در بیلد packaged عملاً غیرقابل استفاده است:** `desktop-import.tsx` دکمه را روی هر صفحهٔ با `__TAURI_INTERNALS__` نشان می‌دهد (یعنی روی web میزبان هم)، ولی `authorize_import_origin` فقط `tauri://`/`localhost:3100` را می‌پذیرد → در اپ packaged کاربر دکمه را می‌بیند و با خطای «فقط از صفحه محلی» می‌خورد. یا دکمه را مخفی کنید یا مسیر امن برای اپ میزبان تعریف کنید (توضیح README درست است ولی UX ناقص است).
- **تفاوت نام env بین API و شل:** API هر دو `JAMIO_IMPORT_DIR` و `JAMIO_IMPORT_ROOT` را می‌خواند (`lib/media-input.ts:31`)، ولی شل فقط `JAMIO_IMPORT_ROOT` را (`main.rs:213`)؛ `docker-compose.prod.yml:48`, `remote.yml:69`, `.env.example` و `docs/DEPLOYMENT-FA.md` نام `JAMIO_IMPORT_DIR` را مستند کرده‌اند و README دسکتاپ می‌گوید «هر دو عمداً یک متغیر مشترک دارند». یک نام را استاندارد کنید (پیشنهاد: هر دو جا هر دو نام پذیرفته شود).
- **`dist/index.html`:** رنگ‌های هارد‌کد و inline style دارد (برای صفحهٔ مستقل قابل قبول است اما با توکن‌های برند drift می‌کند)، هیچ هشدار امنیتی برای `http://` نمی‌دهد و هیچ sanity check اتصال (timeout/بازگشت به ویرایش) ندارد؛ اگر سرور جواب ندهد کاربر صفحهٔ سفید می‌بیند و باید از منو آدرس را عوض کند.
- **نبود `tauri-plugin-single-instance`:** اجرای دوبارهٔ اپ دو پنجره/دو آیکن tray و دو صدای پخش می‌سازد.
- **دکمه‌های منو/ترِی:** `نمایش پنجره`، پخش، بعدی، قبلی، تغییر کیفیت، خروج کاملاً با تست‌های contract پوشش داده شده‌اند (نکتهٔ مثبت).
- **CSP و capabilities:** محدود و مستند و تست‌شده‌اند (نکتهٔ مثبت).

### ۴.۱۲ زیرساخت، اسکریپت‌ها، CI، Docker، e2e — بازبینی مستقیم من
- **✅ اسکریپت install یک‌خطی با `curl | bash` خواندن `read` را می‌شکند** — `scripts/install.sh:21-29`: وقتی اسکریپت از stdin پایپ می‌شود، `read` خط بعدی خود اسکریپت را می‌خواند، نه ورودی کاربر. باید `exec < /dev/tty` یا نصب را از فایل اجرا کرد. (همچنین `install.sh` متغیرهای integrations را نمی‌نویسد.)
- **✅ پشتیبان‌گیری روزانه failure را موفق گزارش می‌کند** — `scripts/backup-db.sh:8`: بدون `set -o pipefail` و `PIPESTATUS`، اگر `docker exec pg_dump` شکست بخورد `gzip` موفق می‌شود و فایل ناقص/خالی با پیام `ok` ذخیره می‌شود.
- **✅ `lint:design` قرمز است و CI اجرا نمی‌کند** — `npm run lint:design` با ۴۹ یافته exit 1 می‌دهد (از جمله قرمزهای `AdminShell.tsx:338,345`, `ImageFallback.tsx:25`, `AiMixStudio.tsx:315`) و `.github/workflows/ci.yml` هیچ‌کدام از `lint:design`/`lint:tone` را اجرا نمی‌کند؛ AGENTS.md هم 「check:classes باید ۱۵۹ کلاس را چاپ کند」 می‌گوید ولی واقعیت ۲۰۳ است.
- **`docker-compose.remote.yml` خیلی از تنظیمات را به کانتینر API نمی‌رساند** — `docker-compose.remote.yml:60-80`: فقط DATABASE_URL, PORT, CORS_ORIGINS, TRUST_PROXY, ADMIN_BOOTSTRAP_EMAIL, JAMIO_IMPORT_DIR, JAMIO_BACKUP_KEY. `TELEGRAM_BOT_TOKEN`, `JAMIO_SECRET_KEY` (رمزنگاری at-rest)، OAuth secrets، `STREAM_CDN_URL`/`EU_RELAY_*`, `APP_RELEASE_FILE`, `BULK_CONFIRM_SECRET` از `.env` forward نمی‌شوند؛ نصب self-hosted بخشی از قابلیت‌ها را بی‌صدا خاموش می‌کند (مقایسه با `docker-compose.prod.yml:35-60`).
- **`deploy.sh` اشکالات:** rollback فقط سورس را برمی‌گرداند و DB مایگریشن‌شده را برنمی‌گرداند (drift نسخه)؛ IP پیش‌فرض سرور و مسیرها هارد‌کد شده‌اند (`scripts/deploy.sh:14`, `rollback.sh:8`, `release-mobile.mjs:52`, `deploy-prod.ps1:2`)؛ `jamio-deploy.tar.gz` (۱٫۲MB) در git ترک شده و با هر deploy تغییر می‌کند؛ `deploy-prod.ps1` نسخهٔ قدیمی‌تر و بدون بکاپ/rollback است و ایمیج migrate را rebuild نمی‌کند.
- **`release-mobile.mjs`:** `new URL('..', import.meta.url).pathname` در مسیرهای دارای فاصله/کاراکتر غیرASCII روی ویندوز درست کار نمی‌کند (باید `fileURLToPath`)؛ `versionCode` از `app.json` بدون افزایش خودکار؛ `release.json` ترک‌شده در ریپو کهنه است (۱۰۲/۰٫۹٫۲۹ در برابر ۱۰۷/۰٫۹٫۳۴)؛ آپلود AAB هش‌چک نمی‌شود؛ خروجی `app.json` و `build.gradle` ناهماهنگ است: `app.json:30` `android.package = ir.jamiomusic.mobile` ولی `build.gradle:117` `applicationId = ir.kanzhe.app` (prebuild آیندهٔ Expo هویت اپ نصب‌شده را عوض می‌کند و آپدیت‌ها را می‌شکند)؛ `namespace` و MainActivity هم `ir.jamiomusic.mobile` است (و `e2e-playback.sh` درست به همین اشاره می‌کند).
- **`release.yml`:** فقط `npm install` + typecheck + test، بدون lint/build/artifact و با `gh release create --generate-notes` (ریلیز خالی از فایل).
- **`release-mobile.yml`:** Node 20 در حالی که `engines.node` پروژه `>=22` است.
- **CI gaps:** e2e stub job بدون DB/API اجرا می‌شود (فقط stub)؛ `tokens:check` و `status` هست ولی `lint:design`/`lint:tone`/`check:classes` نه؛ `release.yml` از `npm install` (نه `ci`) استفاده می‌کند.
- **`scripts/status.mjs` در تشخیص envvar استفاده‌نشده غلط اعلام می‌کند:** `JAMIO_SECRET_KEY`، `SMOKE_ALLOW_LIVE`، `SMOKE_ALLOW_AUDIT_PURGE` و `JAMIO_STREAM_FORMAT` را «unused» می‌زند در حالی که خوانده می‌شوند (الگو فقط `process.env.NAME` را می‌بیند و `env.JAMIO_SECRET_KEY` پارامتری را نه). `docs/STATUS.md` تولیدشده گمراه‌کننده است.
- **`backup.sh`:** فایل‌های `.sha256` هرگز prune نمی‌شوند؛ `KEEP` فقط روی db اعمال می‌شود.
- **`deploy/Caddyfile`:** CSP فقط Report-Only است (مستند) و `deploy/caddy/music.caddy` نسخهٔ production قدیمی با دامنه‌های hardcode و بدون CSP است؛ دو نسخهٔ Caddy drift می‌کنند.
- **`docker-compose.yml` (dev):** `web` با `NEXT_PUBLIC_API_URL=http://localhost:4001` بیلد می‌شود که از ماشین دیگری روی شبکه قابل استفاده نیست (برای dev روی همان ماشین ok است).
- **e2e:** پوشش تست‌ها خوب است (smoke, hero, features, catalog-admin, hydration, routes, live, auth-2fa) ولی `playwright.config.ts` در حالت stub، dev server را با `NEXT_PUBLIC_API_URL=http://localhost:4001` بالا می‌آورد و auto-detect live روی پورت‌های ۴۹۹۹/۳۱۰۰ است؛ در نبود سرویس‌ها suite بی‌صدا skip می‌شود (در CI live جداگانه با DB اجرا می‌شود).
- **باینری‌های بزرگ:** `JAMIO-redesigned.apk` و `JAMIO-redesigned-debug.apk` (هر کدام ۱۳۹MB) در ریشهٔ ریپو و untracked هستند؛ بهتر است از ریشه پاک/به artifact منتقل شوند.

---

## ۵. یافته‌های P2 فشرده (به تفکیک)

**API/داده**
- `searchFold` در مسیرهای چارت/ژانر/ادمین/بازیابی قرنطینه ساخته نمی‌شود (فقط `sourcer/index.ts:202`).
- `routes.ts` در چند مسیر (trending `95-106`, featured `689-695`, continue `1089-1093`, artists `793-837`, discover count `1255-1260`) فیلتر hidden/orderBy ندارد.
- `covers.ts` ETag/AVIF؛ `covers.ts` صرفه‌جویی AVIF.
- `duplicates.ts` `dryRun` با `asBool` پارس شود و approval بعد از result مصرف شود.
- `karaoke.ts` سهمیه race و فایل‌های bin؛ `audio-cache.ts` content-type؛ `podcasts.ts` redirect و ResponseTooLargeError؛ `podcast-playback.ts` HEAD.
- `stream-patrol.ts` ناهماهنگی LOCAL_PREFIXES؛ `lyrics-backfill.ts` مهر ردیف‌های تلاش‌نشده و نقشهٔ misses نامحدود.
- `records`: `/me/totp/confirm` و سایر مسیرهای حساس rate limit اختصاصی ندارند؛ `verifyTotp` پنجره ±1 بدون ردیابی آخرین step.
- `oauth.ts:583` googleId متفاوت؛ `oauth.ts:457-491` نبود audit؛ `password-reset` timing/pepper/username.
- `profile` PATCH خالی و default switch lock؛ `/sync` trackId نامعتبر؛ `/notifications` بدون hidden؛ `/comments` English errors و ۴۰۱/۴۰۳.
- `recap-routes.ts` UTC در برابر محلی؛ `social`/`users` hidden track.
- `telegram-crawler`/webhooks delivery/signature/lease/attempt تست ندارند؛ `admin-route-guard.test.ts` فقط substring چک می‌کند.

**وب**
- خطاهای ثانویهٔ خاموش و نبود skeleton/loading.tsx در اکثر روت‌ها (فقط `/podcasts` دارد).
- ایموجی/گلیف به‌جای آیکن در `command-palette`, `track-queue-menu`, `MiniPlayerButton`, `home-view`, `AiMixStudio`, `voice-search`, `sound-panel`.
- تارگت‌های زیر ۴۴px در `globals.css:1146-1150, 1535, 1223`, `home-view:1305, 1389-1391`, `voice-search:154-163`, `MiniPlayerButton:85-93`.
- رنگ‌های هارد‌کد/rgba و `Segoe UI` در `BrandingProvider`, `home-view:877`, `AiMixStudio:190,316`, `MiniPlayerButton:61-91`, `command-palette:326,339`, `player-dock:377`, `waveform-seek:72`, `live-updates:79`, `search-box:264`, `track-queue-menu:124`, `DiscoverShelves:147`, `confirm-dialog:68`, `IosInstallBanner:42`, `global-error:29-48`.
- `toLocaleString('fa-IR')`/دیجیت لاتین/رشته‌های هارد‌کد در `DiscoverShelves`, `SiteHeader`, `SiteFooter`, `player-dock`, `home-view`, `pulse-heart`, `AiMixStudio`.
- جهت فلش‌ها در RTL (`DiscoverShelves:96` →، `home-view:1480` → در برابر `1573,1631` ←)، `car` برچسب‌های «۱۵- ثانیه» و ایموجی، `car` Wake Lock.
- `player-hooks.ts:48-63` رندر هر ثانیه در sleep timer؛ `SiteHeader:317` ternary تکراری؛ `radio-button.tsx:47` throw؛ `sitemap` سقف ۱۰۰۰؛ `layout.tsx:122-138` JSON-LD بدون nonce؛ `home-view:439-445` fetch بدون cancel.
- کارائوکه: `jm-karaoke-lyric-line-active` تعریف‌نشده (`karaoke/page.tsx:607`)، تایمر ضبط (`karaoke/parts.tsx:116`)، کاتالوگ ۱۰۰ ترک، `offsetTop` بدون `position: relative`، کپی/دیجیت لاتین.
- پلی‌لیست: خطای add به‌جای no-results، undo در انتهای لیست، دکمه‌های ۲۴px، `addResults` پاک نمی‌شود.
- پادکست: دیجیت لاتین `{rate}×` و `clock()`، نمایش source خام، `publishedAt` در جزئیات نیست، `loading.tsx` فقط اینجاست.
- OG/metadata انگلیسی (`artist/[slug]/layout.tsx:14`, `track/[id]/layout.tsx:14`, `playlist/[id]/layout.tsx:22-24`, `album/opengraph-image.tsx:41-55`).
- install: لینک ۳۲بیتی به CDN دیگر، `id="main"` ندارد؛ Wrapped: modal غیراستاندارد و revoke فوری؛ u/[id]: تاریخ عضویت نمایش داده نمی‌شود و CTA `→`؛ profile: reload بعد از import، role خام، هشدارهای خطای نادیده؛ feed: پلی‌لیست‌ها link نیستند و `trackCount` لاتین؛ radio: `toLocaleString` و empty-state در خطا.
- embed: بدون onError/loading، دکمه ۳۰px، locale هارد‌کد `'fa'`.

**ادمین**
- `tracks/page.tsx:265-266` پیام موفقیت پاک می‌شود؛ `tracks/page.tsx:323-332` فرم‌های زیر `canIngest`؛ `sources/page.tsx:756-760, 1068-1074` دکمه‌های بدون write؛ `sources:102-106` فراخوانی genres بدون allowed؛ `modules.ts:49` عنوان metrics؛ `AdminShell:29-51` آیکون‌ها؛ `AdminShell:301-308` توست سبز؛ focus/Esc؛ `admin-ui.tsx:184` `<a>`؛ `admin-ui.tsx:94-101` loading متنی؛ `artists/page.tsx:230-233` فقط error؛ busy guard نبود در keys/jobs/sources/config؛ `config/page.tsx:275-296, 555-586` fallbackهای متضاد؛ `settings/page.tsx:289-291` خطا مخفی؛ confirm اشتباه `config/page.tsx:227`؛ typo `«direction»` (`370`); رنگ/توکن `sources:466`, `downloads:159`, `backups:198`, `admin.css:498,519,529,711`; `admin.css:88-91` uppercase/tracking فارسی؛ ایموجی‌ها؛ تارگت‌ها؛ لیست‌های بدون صفحه‌بندی (`comments`, `podcasts`, `metrics`)؛ کپی خام (`PENDING`, `approvalId`, `KB`, `Reset circuit`, `Circuit:`)؛ TrackEditor state کهنه و `releaseYear` NaN؛ `tracks:312-317` export scope؛ داشبورد کاربر بدون مجوز.

**پکیج‌ها**
- `design-tokens`: `onAccent` (تأییدشده)؛ `rnColors` بدون `accentFor`؛ متغیرهای `--space-*`/`--text-*`/`--dur-*`/`--z-*` تولید می‌شوند ولی در CSS وب مصرف نمی‌شوند.
- `core`: `formatNumber` بدون grouping؛ i18n زمان‌بند؛ `api-client` timeout body و `buildUrl ?`؛ jalali validation؛ PlayerEngine تکراری/NaN؛ `dj-transition`؛ `messages.ts` ۴۸ `—` و رشته‌های خراب؛ تست‌های design-tokens/api-types/ui خالی.
- `sourcer`: decode دوگانه، `"undefined"`، stripQuality، attribute entity، deezer بدون preview، lowercase title.

**موبایل**
- (لیست P2 در بخش ۴.۱۰ کامل آمده): connectivity replay، splash، deviceSync، pull-to-refresh، offline download، history chip، retry صوتی، Auto-DJ، kid lock، admin probe، UpdateBanner، RTL/دیجیت/رنگ، i18n ناقص، ۴۴px، reduced motion، virtualization، timeout، نشتی کش‌ها بین اکانت‌ها، `direct-downloads`، `assetBundlePatterns: **/*` (حجم APK)، SetupScreen فقط ادمین.

---

## ۶. ایده‌ها و پیشنهادها (به تفکیک بخش)

### ۶.۱ امنیت و حساب (اولویت بالا)
1. **استانداردسازی step-up** (M): قرارداد `{ stepUpRequired: true }` در API و یک دیالوگ مشترک در وب/موبایل برای رمز/کد؛ به‌علاوه rate limit و ردیابی `lastTotpStep` در `totp.ts`.
2. **یک helper مشترک `safeRedirect`** با تست برای `//`, `/\`, `%5c`, `</script>` و originهای مجاز (S).
3. **یک helper نوشتن secret** (seal + upsert + cache invalidation + audit) برای auth settings و هر مسیر آینده (S).
4. **بازبینی سیاست معافیت API keyها از step-up** (M): کلید `personal:write` در حال حاضر می‌تواند ۲FA را بردارد یا حساب را حذف کند؛ برای عمل‌های تخریبی حداقل سشن اخیر بخواهید.
5. **تست route-سطح برای account/oauth/step-up** (S): این کلاس باگ‌ها فقط با تست endpoint دیده می‌شوند.
6. **محدودکردن replay ویجت تلگرام** با جدول/غیر‌نوشون DB و TTL (S/M).

### ۶.۲ داده و کاتالوگ
7. **یک `VISIBLE_TRACK_WHERE`/repository** و تست قرارداد «ترک مخفی در هیچ مسیر عمومی نیست» برای export، discover، recommendations، rules، stream، artists، users، telegram (M) — بالاترین ارزش به‌دلیل تکرارِ همین نشتی در ۱۰ جا.
8. **helper اتمیک جایگزینی آیتم‌های پلی‌لیست** با advisory lock + dedupe + `createMany(skipDuplicates)` برای charts/rules/auto/blend (S).
9. **helper مشترک `trackCreateData()`** برای `searchText`+`searchFold`+slug/identity (S).
10. **ادغام ترک‌ها کامل** (trackArtist/comments/scrobble/podcastEpisode/deviceSync) + تست merge (M).
11. **جست‌وجوی mode-stable** با شمارش strict یا ذخیرهٔ mode در کش (M) و رتبه‌بندی در SQL با `pg_trgm`.
12. **یک semaphore مشترک yt-dlp** برای search/resolve/preview/import با سقف عمومی و ادمین جدا (S).
13. **backfillها به‌صورت job** (`POST /admin/catalogue/action` → ۲۰۲ + job id) و استفادهٔ همه‌جا از مهرهای چرخش (M).
14. **تجزیه‌گر credit با Unicode-aware separators** + تست جدولی (S).
15. **نرمال‌سازی تایم‌زون** با یک `monthKeyInZone`/`hourInTehran` مشترک و تست `TZ=Asia/Tehran` (S).

### ۶.۳ پخش و رسانه
16. **باطل‌سازی کش stream بر اساس URL hash + sidecar content-type** (M).
17. **یک قانون egress**: همهٔ fetchهای خارجی `safeFetch` + بودجهٔ بایت (relay، warm cache، covers، catalogue-health) + تست/grep gate (M).
18. **سهمیه و prune برای مخزن کاور** + احراز هویت/allowlist پروکسی کاور (S).
19. **جداسازی خطا به ازای هر ردیف** در sweepهای پس‌زمینه (lastfm، stream-patrol، lyrics) با dead-letter (M).
20. **پارس RSS با XML streaming و پیروی ریدایرکت** (M).
21. **هماهنگ‌کردن `probeStream` با مسیر واقعی stream** (range/hops) (S).

### ۶.۴ وب
22. **یک hook برای تم/پالت** و حذف سه نویسندهٔ پراکنده + مهاجرت `jm_audio.theme` (M).
23. **یک hook `useAuth`** با گوش‌دادن به `jm-auth-changed`/storage و اشتراک `/auth/me` بین هدر و صفحات (S/M).
24. **skeleton/loading.tsx برای همهٔ روت‌های عمومی** با `RouteLoading` (S/M).
25. **گیت طراحی در CI**: hex/rgba بیرون globals.css، ایموجی در tsx، `left/right` فیزیکی، `check:classes` (S/M) — الان `lint:design` روی همین درخت قرمز است.
26. **سیستم کپی/تست فارسی**: انتقال رشته‌های هارد‌کد به `messages.ts` + استفادهٔ `num()`/`formatNumber` با grouping + دیالوگ مشترک.
27. **یکپارچگی cross-tab** با گسترش `PlaybackCommand` و خاموش‌کردن voiceهای gapless در `onLost` (M).
28. **مخفی‌کردن/غیرفعال‌کردن بازیابی import در اپ packaged** یا مسیر امن برای آن (S).
29. **تست‌های واحد برای پوسته**: playback-owner، use-dialog، waveform-cache، مسیر close-player (که `window.stop()` را می‌گرفت) (M).
30. **OG image از مسیر پروکسی همان‌مبدا** و سقف بایت (M).

### ۶.۵ ادمین
31. **کامپوننت `<Can module action>`** مبتنی بر `acl.mine` به‌جای چک‌های دستی تا ناهماهنگی دکمه/مجوز تکرار نشود (S).
32. **hook `useAction`** با busy/error/tone برای حذف ۳۰ بلوک try/retry و جلوگیری از double-submit (S).
33. **`useDialog` برای palette/دراور/دیالوگ‌ها** و یک `confirm()` مشترک با متن فارسی (S).
34. **حذف تکرار settings/config** با یک کامپوننت `MobileAppForm`/`AnnouncementForm` (M).
35. **صفحه‌بندی سمت سرور** برای comments/podcasts/metrics/quarantine و debounce جست‌وجوی هنرمندان (M).
36. **sklearn?** نه: **پیوند KPI با `next/link`**, skeletonها, `ResourceMessage` برای خوانش‌های ثانویه (S).

### ۶.۶ موبایل
37. **یک URL router + تست قرارداد deep link** (`kanzhe://`, `kanzhe.radio`, `jamiomusic://`) (M).
38. **helper fetch مشترک با timeout/retry/خطای قابل‌نمایش** و جایگزینی ~۲۰ `.catch(() => {})` (M).
39. **subscriptionهای ثانیه‌ای را visible-aware کنید** و `NowPlayingModal` را تکه‌تکه memo کنید (S).
40. **اتصال `jamioConnection` بومی به replay آفلاین + replay بعد از لاگین** (S).
41. **یک `Touchable`/`IconButton` با حداقل ۴۴px و label اجباری + `useReducedMotion`** (S/M).
42. **نشان دادن تاریخ جلالی در آمار** با helperهای `@jamiomusic/core` (S).
43. **SetupScreen برای همهٔ کاربران** با «تست اتصال» تا URL خراب قابل بازیابی باشد (S).
44. **کش‌ها/تاریخچه را به userId گره بزنید یا در logout پاک کنید** (S).

### ۶.۷ زیرساخت/CI/دسکتاپ
45. **اجرای `lint:design`/`lint:tone` در CI** و به‌روزرسانی AGENTS.md (عدد ۲۰۳) (S).
46. **رفع `install.sh`** (`exec < /dev/tty` یا اجرای فایل) و `backup-db.sh` (`set -o pipefail` + `PIPESTATUS[0]`) (S).
47. **forward کردن کل envهای API در `docker-compose.remote.yml`** (S) و یکی کردن دو فایل Caddy (S).
48. **rollback بکاپ DB قبل از مایگریشن**: اگر deploy بعد از migrate شکست خورد، dump را هم برگردان یا migration را سازگار با نسخهٔ قبل بنویس (M).
49. **دسکتاپ:** آیکن tray صریح، single-instance، اصلاح Discord RPC (اتصال پایدار/READY/clear)، حذف یا واقعی‌کردن `get_audio_capabilities`، گارد origin برای دستورها، یکسان‌سازی برند/نام env، همگام‌کردن `app.json android.package` با `applicationId` (M).
50. **CI:** اجرای `cargo clippy`؛ تست `audio-extensions` که واقعاً `admin.ts` را بخواند؛ پاک‌کردن APKهای ۱۳۹MB از ریشه و `jamio-deploy.tar.gz` از git (S/M).

---

## ۷. ترتیب پیشنهادی کار (شماره‌دار)

1. **P0ها، همین امروز:** `account.ts` TOTP setup، `stream.ts` crash، `oauth.ts` XSS + open redirect، `karaoke` loading loop، `home-view` `window.stop()`.
2. **دور بعد (۱ روز):** GitHub OAuth pre-hijack + googleId mismatch، step-up در UI ⇄ API، hidden-track leaks (`stream`, `recommendations`, `export`, `notifications`, `users`, `telegram inline`)، `duplicates.mergeTracks`، `lastfm` decrypt، `admin` broken-links POST⇄GET، `podcasts` form reset، `webhooks` events wipe، `recap` تایم‌زون/claim، backup plaintext/pipe error.
3. **یک هفته:** یک helper امن visibility، helper تراکنش پلی‌لیست، semaphore yt-dlp، تعمیر `lint:design` و CI، `install.sh`/`backup-db.sh`، `docker-compose.remote` env، deep-link موبایل و `kanzhe://auth`، gapless ownership، `player` mobile nav overlap، کنتراست تم روشن، `Asia/Tehran` در core، timeout body در api-client.
4. **بعدی:** پاکسازی P2ها (تم یکپارچه، i18n، skeletonها، دسترسی‌پذیری، ذخیره‌های موبایل، تست‌ها، مستندات و ایده‌های بخش ۶).

---

## ۸. آنچه در این بازبینی اجرا نشد / محدودیت‌ها
- `npm run test:e2e` و `npx playwright test` اجرا نشد (نیاز به dev server / stack زنده دارد؛ در CI هست).
- روی دسکتاپ واقعی (Tauri runtime) اجرا نشد؛ فقط `cargo check` و تست‌های contract/unit سبز شدند. رفتار tray/Discord/import روی ویندوز/لینوکس نیاز به تست دستی دارد.
- تست اندروید روی دستگاه واقعی انجام نشد (فقط خواندن کد و کانفیگ؛ `e2e-playback.sh` نیاز به adb و APK نصب‌شده دارد).
- تست‌های DB واقعی روی دیتابیس محلی `jamio` اجرا و سبز شدند (پس از اعمال ۱۳ مایگریشن).
- در این بازبینی هیچ فایلی در کد تغییر داده نشد؛ تنها خروجی این سند است. باینری‌های ریشه، `jamio-deploy.tar.gz` ترک‌شده و `release.json` کهنه فقط گزارش شده‌اند.

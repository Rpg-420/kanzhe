# ممیزی کانژه — ۲۰۲۶-۱۲-۱۸

> وضعیت: گزارش تلفیقی این دور ممیزی؛ شامل شواهد اجرایی و بازبینی ایستا. پوشش کامل خط‌به‌خط تمام پروژه به دست نیامد؛ موارد باقی‌مانده در CSV همراه مشخص‌اند.

## دامنه و روش

مخزن محلی `/media/ahmad/Data/mymusic`، شاخهٔ `redesign/design-system-foundation`، مبنای کامیت `ccc8ee9`، همراه با تمام تغییرات فعلی ذخیره‌نشده بررسی شده است. در آغاز ۴۲ فایل تغییرکرده و یک فایل جدید ثبت‌نشده وجود داشت. تغییرها واقعی‌اند و صرفاً تفاوت پایان‌خط نیستند. موجودی ماشینی ۸۶۴ فایل و ۱۶۰٬۳۷۶ خط متنی دارد؛ این عدد شامل lockfile، مستندات و ابزارهای ثالث هم هست و **تعداد خطوط بازبینی دستی نیست**.

بررسی شامل اجرای محلی کنترل‌ها، دیتابیس آزمایشی مستقل، بررسی فقط‌خواندنی دو سرور، دامنه‌ها، وضعیت GitHub Actions، صفحات عمومی سایت در Chromium و بررسی ایستای بخش‌های محصول است. به سرویس عملیاتی تغییر داده نشده، دیپلوی و کامیت انجام نشده، رمز یا توکن در این گزارش درج نشده است.

## نتیجهٔ کنترل‌های واقعی

| کنترل | نتیجه و محدودیت |
|---|---|
| `npm run typecheck` | شکست، خروجی ۲؛ خطای پنل ادمین مانع رسیدن زنجیره به موبایل است |
| `npm run build` | شکست، خروجی ۱؛ همان خطای تایپ پنل ادمین |
| Typecheck مستقل موبایل | موفق |
| `npm run lint` | موفق |
| `lint:design` و `check:classes` | موفق |
| `tokens:check` و `lint:tone` | موفق |
| `npm test` بدون DATABASE_URL | ۹۱۳ آزمون: ۸۳۹ موفق، ۷۴ اجرا‌نشده، بدون شکست |
| `npm test` با دیتابیس مستقل | ۹۱۳ موفق، بدون شکست و بدون اجرا‌نشده |
| آزمون‌های API با دیتابیس | ۶۸۲ موفق، بدون اجرا‌نشده |
| مهاجرت از دیتابیس خالی | هر ۳۲ مهاجرت موفق؛ `prisma migrate diff --exit-code` بدون اختلاف |
| Playwright شبیه‌سازی‌شده | ۳۶ موفق، ۴ اجرا‌نشده؛ اثبات سلامت API واقعی نیست |
| Playwright زنده در حالت توسعه | ورود دومرحله‌ای موفق؛ سناریوی ثبت‌نام/پلی‌لیست هنگام بازکردن ورود شکست خورد، تکرار مستقل نیز همان شکست را داشت |
| تست زنده روی بیلد Production فعلی | به علت شکست بیلد قابل اجرا نبود |
| `cargo check` | موفق؛ فقط کامپایل/بررسی Rust، نه آزمون دستی تمام سیستم‌عامل‌ها |
| تازگی `docs/STATUS.md` | ناموفق؛ شمار کلیدهای هر زبان در فایل ۱۰۸۵، در کاتالوگ فعلی ۱۴۲۵ است |
| `bash -n` اسکریپت‌های شل | موفق |
| `git diff --check` با CRLF مجاز | موفق |
| Smoke سایت Production | ۵ کنترل مهمان موفق؛ ۳ کنترل نیازمند حساب ادمین اجرا نشد. عبارت پایانی اسکریپت «8/8» نباید به معنی اجرای هر هشت مورد تعبیر شود |

توزیع آزمون‌های ریشه با دیتابیس: Core برابر ۱۵۹، Sourcer برابر ۵۵، UI برابر ۳، API برابر ۶۸۲ و Desktop برابر ۱۴. موفقیت این آزمون‌ها جایگزین آزمون E2E پخش واقعی، iOS یا Android بیلد فعلی نیست.

## یافته‌های مستقیم و اولویت اقدام

### REL-01 — P1: نسخهٔ فعلی سایت قابل بیلد نیست

- **شاهد:** `apps/web/app/admin/config/page.tsx:665`؛ مقدار `relayRes.data.status` از نوع `number | null` به پارامتر ترجمه با قرارداد `string | number` داده می‌شود.
- **اثر:** هم TypeScript ریشه و هم Production build شکست می‌خورند؛ نسخهٔ فعلی بدون اصلاح قابل انتشار استاندارد نیست.
- **تأیید:** اجرای واقعی هر دو فرمان؛ لاگ‌های `typecheck.log` و `build.log`.
- **اصلاح پیشنهادی:** مدیریت صریح حالت null با مقدار یا متن مناسب و هماهنگ‌کردن قرارداد پاسخ Relay با نمایش رابط؛ سپس اجرای مجدد کل زنجیره، نه صرفاً لینت.

### MED-01 — P1: کاورهای محلیِ موردارجاع در دیتابیس به‌طور گسترده مفقودند

- **شاهد عملیاتی:** از ۳۶٬۳۱۶ ردیف عمومی با کاور محلی، ۳۰٬۵۸۷ ردیف فایل موجود ندارند؛ ۸۴٫۲۲٪ از این زیرمجموعه. از ۲۱٬۰۷۴ آدرس متمایز موردارجاع، ۱۵٬۸۱۰ آدرس فایل ندارند. تعداد فایل‌های پوشهٔ کاور ۵۳۵۴ است.
- **مرورگر:** ۸۴ منبع خطادار متمایز در پیمایش ثبت شد که همه آدرس کاور محلی بودند؛ در صفحهٔ آلبوم‌ها ۴۱ و پادکست‌ها ۳۳ درخواست کاور با ۴۰۴ مواجه شد.
- **شاهد کد:** `apps/api/src/covers.ts:193` آدرس محلی را بدون بررسی وجود فایل بازمی‌گرداند؛ `covers.ts:254-275` پاک‌سازی را با زمان فایل و بدون درنظرگرفتن ارجاع دیتابیس انجام می‌دهد؛ `covers.ts:333-356` برای فایل مفقود ۴۰۴ می‌دهد.
- **بازتولید امن:** در پوشهٔ موقت، پاک‌سازی فایل قدیمی را حذف کرد، سپس `resolveAndMirrorCover` همان آدرس حذف‌شده را بازگرداند.
- **تفکیک قطعیت:** مفقودی فایل‌ها و رفتار فعلی کد قطعی‌اند؛ ثابت نشده که تمام مفقودی تاریخی فقط از پاک‌سازی ناشی شده باشد.
- **اصلاح پیشنهادی:** تفکیک «دارایی مرجع» از Cache قابل حذف؛ نگهداری مبدأ قابل بازیابی، کنترل وجود فایل، صف ترمیم و پایش یکپارچگی DB/Filesystem. برای پاک‌سازی، فقط فایل بدون ارجاع یا قابل بازسازی حذف شود.

### OPS-01 — P1: ورود مستقیم root با رمز روی هر دو سرور فعال است

- **تأیید فقط‌خواندنی:** `sshd -T` روی هر دو میزبان، `permitrootlogin yes` و `passwordauthentication yes` نشان داد.
- **ارجاع میزبان اصلی:** `/etc/ssh/sshd_config:54` و `/etc/ssh/sshd_config.d/50-cloud-init.conf:1`.
- **ارجاع میزبان Relay:** `/etc/ssh/sshd_config:33,57` و فایل cloud-init خط ۱.
- **اثر:** سطح ریسک ورود مدیریتی در اینترنت بیشتر از نیاز است؛ این یافته اثبات نفوذ یا ضعیف‌بودن رمز نیست.
- **اقدام:** ابتدا حساب مدیریتی غیرroot با کلید و مسیر بازیابی آزموده‌شده ایجاد شود؛ سپس ورود رمزی و root محدود شود. بدون آزمون نشست دوم، تغییر SSH خطر قفل‌شدن دارد.

### SEC-01 — P1: فایل اطلاعات اتصال بیش از نیاز قابل خواندن است

- فایل معرفی‌شدهٔ اطلاعات اتصال روی سیستم محلی مجوز `0755` دارد؛ گروه و سایر کاربران محلی امکان خواندن آن را دارند.
- هیچ رمز یا توکنی در خروجی ممیزی منتشر نشد. این مجوز اثبات دسترسی مهاجم نیست.
- پیشنهاد: انتقال اسرار به Secret Manager/Keyring، مجوز حداقلی مالک، جداسازی دسترسی GitHub از ورود سرورها، تاریخ انقضا و توکن کم‌اختیار. در صورت احتمال خوانده‌شدن قبلی، چرخش اسرار با برنامه انجام شود؛ تغییر مجوز به‌تنهایی دسترسی گذشته را خنثی نمی‌کند.

### QA-01 — P2: سناریوی ورود سریع در محیط توسعه ناپایدار/ناموفق است

- **اجرا:** `e2e/live.spec.ts:65` از طریق `e2e/helpers.ts:11-12` پس از کلیک دکمهٔ هدر منتظر `#auth-heading` می‌ماند؛ دو بار در محیط توسعهٔ فعلی ظاهر نشد.
- **مرز مشکوک:** `apps/web/app/components/SiteHeader.tsx:366` رویداد یک‌باره صادر می‌کند؛ شنوندهٔ Home در `apps/web/app/home-view.tsx:621-633` پس از Mount متصل می‌شود.
- **حد قطعیت:** شکست آزمون قطعی است؛ فرضیهٔ رقابت زمان Hydration هنوز به‌عنوان علت نهایی اثبات نشده است. Smoke با تأخیر روی همان محیط و سایت منتشرشده فرم ورود را باز کرد؛ بنابراین ادعای «ورود Production همیشه خراب است» نادرست خواهد بود.
- پیشنهاد: کانال بازکردن ورود با state پایدار/Context یا درخواست قابل بازیابی؛ آزمون ورود بلافاصله پس از قابل‌کلیک‌شدن هدر و پس از ناوبری.

### QA-02 — P2: سند وضعیت از تغییرات جدید عقب است

- `docs/STATUS.md:18-19` و بخش کاتالوگ زبان‌ها تعداد ۱۰۸۵ را دارد، در حالی که تولید امن روی درخت فعلی ۱۴۲۵ برای هر زبان گزارش کرد.
- در CI کنترل تازگی وجود دارد؛ بنابراین این مورد «نبود کنترل CI» نیست، بلکه شکست قابل پیش‌بینی همان کنترل روی تغییرات فعلی است.
- بازتولید به فایل Scratch هدایت شد و سند کاربر تغییر نکرد.

### DEP-01 — نیازمند اولویت‌بندی امنیتی: هشدارهای وابستگی

اجرای `npm audit --omit=dev` خروجی ۱ و ۵۲ ورودی بستهٔ آسیب‌پذیر گزارش کرد: ۳۸ Moderate، ۱۲ High و ۲ Critical. این **۵۲ باگ قابل بهره‌برداری تأییدشدهٔ کانژه نیست**؛ زنجیره‌های Expo/CLI/Build هم در dependencyهای Production طبقه‌بندی شده‌اند و هشدارهای تکراری/انتقالی وجود دارد.

موارد نیازمند تفکیک زودهنگام: `ws` در لایهٔ WebSocket، `@fastify/static` از طریق Swagger UI، Next نصب‌شدهٔ `15.5.28` و زنجیرهٔ ابزارهای Expo/React Native. اصلاح با `npm audit fix --force` بدون بررسی سازگاری توصیه نمی‌شود؛ ارتقای major چارچوب‌ها نیازمند تست native و قراردادهای فعلی است.

## وضعیت سرویس عملیاتی و نقاط مثبت تأییدشده

- API، Web و PostgreSQL سرور اصلی Healthy و شمار Restart فعلی صفر بود. API/Web فقط روی Loopback منتشرند و پورت PostgreSQL عمومی نیست.
- UFW روی هر دو میزبان فعال است. پورت Tinyproxy در Relay با قاعدهٔ فایروال به IPv4 سرور اصلی محدود بود؛ صرف Listen روی `0.0.0.0` دلیل Open Proxy عمومی نیست.
- دامنهٔ اصلی، دامنهٔ قدیمی و Relay پاسخ می‌دهند. Aliasهای CDN به میزبان Edge هدایت می‌شوند. دامنهٔ قدیمی خودکار به برند جدید هدایت نمی‌شود؛ دربارهٔ سیاست canonical/SEO تصمیم روشن لازم است.
- Health و Readiness عمومی پاسخ ۲۰۰ و DB سالم داشتند. هدرهای nonce-based CSP، HSTS و جلوگیری از Frame روی دامنهٔ اصلی دیده شد.
- پخش نمونه با `Range: bytes=0-1023` از دامنهٔ اصلی و CDN پاسخ ۲۰۶، `audio/mpeg` و Content-Range درست داشت؛ این فقط نمونه است، نه تأیید همهٔ ۳۷٬۵۴۹ ترک.
- هش فایل‌های منتخب `home-view.tsx`، `covers.ts` و `server.ts` روی میزبان و محلی برابر بود؛ این به معنی برابر بودن تمام درخت استقرار با Working Tree نیست.
- آخرین CI روی Main برای `ccc8ee9` موفق و انتشار دسکتاپ `desktop-v0.1.0` دارای AppImage، DMG و MSI بود. این اجراها تغییرات ذخیره‌نشدهٔ فعلی را تأیید نمی‌کنند.
- نسخهٔ نصب‌شده روی گوشی متصل `ir.kanzhe.app` برابر `0.9.36` با Code برابر ۱۰۹ است؛ از Working Tree فعلی دوباره ساخته نشده، پس مدرک سلامت تغییرات فعلی محسوب نمی‌شود.

## پشتیبان‌گیری و بازیابی

پشتیبان وجود دارد: SQL فشرده و آرشیو Source در میزبان و Snapshotهای JSON برنامه در Volume مجزا. کلید رمزگذاری Snapshot برنامه در کانتینر مقدار دارد؛ بنابراین ادعای «تمام Backupها بدون رمز هستند» نادرست است.

در عین حال، اسکریپت SQL روزانهٔ مشاهده‌شده نسخهٔ gzip روی همان میزبان می‌نویسد؛ در همان اسکریپت رمزگذاری و کپی Offsite مشاهده نشد. وجود نسخهٔ Offsite بیرون از دامنهٔ دسترسی این ممیزی تأیید نشده است. پیشنهاد: Backup رمزگذاری‌شدهٔ خارج میزبان، Restore Drill دوره‌ای روی DB و Assetها، RPO/RTO صریح و هشدار شکست بکاپ. فایل‌های تصویر و صوت و تنظیمات موردنیاز رمزگشایی هم باید در برنامهٔ بازیابی باشند، نه فقط جداول.

## کنترل‌های امنیتی که در پروب‌ها درست عمل کردند

ورودی‌های IPv4 کوتاه/هشت‌هشتی/عددی، IPv6 نگاشت‌شده، NAT64 داخلی، `localhost.`، مقصد Metadata و پروتکل file توسط Guard رد شدند. Redirect داخلی هم رد شد. Origin جعل‌شده در حالت Production وارد URL خروجی نشد. محدودیت اندازهٔ پاسخ، جریان بالادستی را لغو کرد. فایل مجاز داخل Import Root پذیرفته و مسیر بیرونی، traversal و symlink بیرون‌رونده رد شد. این پروب‌ها جایگزین تست نفوذ جامع نیستند اما از گزارش مثبت کاذب روی همین مسیرها جلوگیری می‌کنند.

## محدودیت‌های اجرایی

- Android SDK محلی موجود نبود؛ بیلد Kotlin/APK از Working Tree فعلی اجرا نشد. Typecheck موبایل موفق است، اما معادل کامپایل Android نیست.
- iOS و تجربهٔ واقعی دستگاه‌های Apple آزمایش نشده‌اند.
- روی گوشی کاربر نصب، خروج از حساب، حذف داده یا آزمون مخرب انجام نشد. مشاهدهٔ MediaSession خالی به‌تنهایی باگ پخش نیست.
- پنل ادمین Production با حساب واقعی وارد نشده؛ آزمون‌های مجوز و بررسی کد با تجربهٔ ادمین واقعی متفاوت‌اند.
- یک Timeout مربوط به انتظار `networkidle` صفحهٔ اصلی مشاهده شد، در حالی که محتوای صفحه بارگذاری و Smoke مستقل موفق بود؛ آن Timeout به‌تنهایی «خرابی سایت» گزارش نمی‌شود.
- تصاویر صفحات ذخیره شدند؛ وجود اسکرین‌شات به معنی بازبینی بصری کامل همهٔ حالت‌های طراحی نیست.
- کلاینت‌های آزمایشی و سرورهای محلی پس از اجرا متوقف شدند؛ پورت‌های ۳۱۰۰ و ۴۹۹۹ آزاد شدند. وضعیت فایل‌های مخزن پس از پاک‌سازی دقیقاً با ابتدا یکسان بود.


## یافته‌های تکمیلی — امنیت، بازیابی و چرخهٔ عمر

### راهنمای خواندن

- **P1:** پیش از انتشار بعدی یا پیش از اتکا به قابلیت مربوط اصلاح شود؛ ممکن است محرک یا پیش‌شرط مشخص داشته باشد.
- **P2:** نقص واقعی محدودتر، خطر یکپارچگی/تجربهٔ کاربر یا نقص عملیاتی؛ پس از موارد فوری رفع شود.
- **اجرایی:** روی کد واقعی با دادهٔ ساختگی، محیط محلی یا دیتابیس مستقل بازتولید شد. این برچسب لزوماً به معنی بهره‌برداری روی Production نیست.
- **ایستا:** مسیر کد و قراردادها خوانده و در موارد P1 توسط ممیز اصلی دوباره نمونه‌برداری شد؛ اجرای کامل سناریو انجام نشده است.
- **مشروط:** اثر فقط در پیکربندی/وضعیت توصیف‌شده رخ می‌دهد؛ نباید به تمام کاربران یا استقرار فعلی تعمیم داده شود.

موارد تکراری گزارش‌های تخصصی در بخش فارسی ادغام شده‌اند؛ مثلاً نقص ترتیب Restore و خرابی کاورها چند بار شمرده نشده‌اند. شدت بالا به معنی اثبات نفوذ نیست. هیچ P0 قطعی در این ممیزی اثبات نشد؛ این عبارت تضمین نبود آسیب‌پذیری بحرانی نیست.

## امنیت API و حساب کاربری

| شناسه / شدت | ایراد، محرک و اثر | شاهد و وضعیت | مسیر اصلاح |
|---|---|---|---|
| AUTH-01 / P1 | پاسخ ناشناس پروفایل عمومی، `inviteCode` و `inviteRole` پلی‌لیست را همراه تمام Scalarها برمی‌گرداند. برای پلی‌لیست عمومیِ دارای دعوت Editor، بازدیدکننده می‌تواند کد را بردارد و از مسیر Join دسترسی ویرایش بگیرد. | `apps/api/src/users.ts:183-211`، `routes.ts:1543-1560`؛ **اجرایی با Fixture HTTP**: پاسخ ۲۰۰ و وجود دعوت تأیید شد؛ پذیرش نقش در مسیر Join خوانده شد. | DTO عمومی با Select صریح، حذف تمام فیلدهای دعوت از پاسخ‌های عمومی، آزمون ماتریس مشاهده/عضویت/ویرایش. |
| AUTH-02 / P1 | ورود Telegram برای کاربر دارای TOTP نشست صادر می‌کند بدون درخواست عامل محلی؛ Google/GitHub هم مستقیماً Session می‌سازند. | `oauth.ts:496-500,762-767,902-938`؛ **Telegram با ورودی امضاشدهٔ ساختگی بازتولید شد**، بقیه ایستا. وابسته به فعال‌بودن Provider و حساب متصل؛ شکستن امضای Provider مطرح نیست. | خط لولهٔ مشترک احراز هویت پس از Primary Auth، Challenge و ثبت سطح اطمینان عامل‌ها در Session. |
| AUTH-03 / P1 | شروع تعویض TOTP، Secret فعال را پیش از تأیید Secret جدید بازنویسی می‌کند؛ بستن فرایند می‌تواند Authenticator قبلی را از کار بیندازد. | `account.ts:209-226`؛ **ایستا، بازخوانی مستقیم**. | Pending Secret با انقضا و Swap اتمی فقط پس از تأیید؛ حفظ Secret فعال تا آن لحظه. |
| AUTH-04 / P1 | کلید API دارای `personal:write` از Step-up حذف TOTP معاف است. همین سطح اعتماد برای حذف دائمی حساب نیز بیش از حد وسیع است. | `account.ts:266-279`، `account-delete.ts:121-133`؛ **حذف TOTP با کلید بدون رمز/کد بازتولید شد**؛ حذف حساب اجرا نشد. | تنظیمات امنیتی و Erasure فقط با نشست تعاملی و عامل اخیر یا Scope بسیار محدود و پرقدرتِ جدا؛ نه مجوز عمومی نوشتن شخصی. |
| AUTH-05 / P1 | Logger پیش‌فرض Fastify کنار Logger سفارشی فعال است و Query حاوی OAuth Code/Token را بدون Redaction ثبت می‌کند. | `server.ts:122-128`، `observability.ts:104-127`؛ **اجرایی**: Logger پیش‌فرض مقادیر ساختگی را ثبت کرد، Logger سفارشی نکرد. اسرار واقعی نمایش داده نشدند. | غیرفعال‌کردن Log درخواست پیش‌فرض یا Serializer مشترک Sanitized؛ تست تمام Sinkها و سیاست دسترسی/نگهداری Log. |
| AUTH-06 / P1 مشروط | ثبت‌نام عمومی به هرکس ایمیل برابر `ADMIN_BOOTSTRAP_EMAIL` بدهد نقش Superadmin می‌دهد، بدون اثبات مالکیت ایمیل. | `routes.ts:178-219`؛ **ایستا**؛ فقط اگر ایمیل پیکربندی‌شده هنوز ثبت نشده یا دوباره آزاد شده باشد. ادعای قابل‌تصاحب‌بودن حساب فعلی سرور نیست. | Bootstrap یک‌بارمصرف اپراتوری/CLI یا Secret مستقل، حذف اعطای نقش ممتاز از ثبت‌نام عمومی. |
| AUTH-07 / P2 | کلید فقط‌خواندنی `tracks:read` می‌تواند Logout-all و Handoff شخصی را بخواند/بنویسد؛ چند مسیر خودکاربر هم Scope شخصی صریح ندارند. | `routes.ts:343-347,1895-1935` و `users.ts:212,224,239,277,311`؛ **Logout-all/Handoff اجرایی**، سایر موارد ایستا. | ماتریس Session/API-key و Guard مرکزی personal:read/write؛ کلید غیرشخصی در مسیر عمومی مانند ناشناس رفتار کند. |
| AUTH-08 / P2 | یک کد TOTP برای Login چند بار پذیرفته می‌شود؛ Step-up/Confirm هم مصرف اتمی ندارند و بعضی خطاهای ذخیره‌سازی نادیده گرفته می‌شوند. | `routes.ts:266`، `step-up.ts:67-77`، `account.ts:246-261`؛ **دو Login با همان کد، هر دو موفق**؛ Race ایستا. | Claim اتمی Time-step با شرط نسخه/Secret، Fail-closed و مصرف مشترک در تمام مسیرهای Factor. |
| AUTH-09 / P2 | اعتبار Reset Token بیرون Transaction بررسی و سپس رمز عوض می‌شود؛ مصرف Token و ابطال نشست/کلید با تغییر رمز اتمی نیست. | `password-reset.ts:224-258`؛ **ایستا**. درخواست‌های موازی می‌توانند رمز جدیدتر را بازنویسی یا ابطال ناقص ایجاد کنند. | Claim شرطی Token و تغییر رمز/ابطال اعتبارنامه در Transaction واحد؛ محدودیت تلاش اتمی. |
| AUTH-10 / P2 | Quarantine/Restore یا Undo فقط ردیف Track را برمی‌گرداند، نه روابط Cascadeشده یا روابط منتقل‌شدهٔ Merge. | `admin.ts:1009,1032-1041,1091`، `bulk.ts:461-479`، `duplicates.ts:241-308`؛ **ایستا**. | Soft-delete یا Journal رابطه‌ای برای Undo واقعی؛ تا آن زمان متن «فقط بازگردانی ردیف آهنگ» و هشدار صریح آثار غیرقابل‌بازگشت. |

**پیشنهاد امنیتی فراتر از باگ‌های بالا:** OAuth State فعلی امضا/انقضا دارد، اما اتصال به مرورگر آغازکننده و PKCE/Exchange Code یک‌بارمصرف باید تکمیل شود (`oauth.ts:96-139,380-416`). قرار دادن Bearer بلندعمر در Redirect URL و Callback سفارشی موبایل ریسک افشا/تزریق نشست دارد؛ پیشنهاد، کد کوتاه‌عمر متصل به تراکنش ورود است، نه حذف مکانیزم فعلی بدون جایگزین.

## بازیابی داده، استقرار و زنجیرهٔ انتشار

| شناسه / شدت | یافته و اثر | شاهد / قطعیت | اصلاح |
|---|---|---|---|
| REC-01 / P1 | لیست Restore، `TrackArtist` را قبل از `Track` درج می‌کند؛ بکاپ دارای Credit روی مقصد خالی شکست می‌خورد. CLI نیز ممکن است کاربران/هنرمندان درج‌شدهٔ قبلی را نیمه‌کاره باقی بگذارد. | `backup.ts:42-48,534-543`، `prisma/schema.prisma:125-129`، `scripts/restore-backup.ts:70-79`؛ **اجرای واقعی تابع Restore روی DB آزمایشی** با `P2003 / TrackArtist_trackId_fkey` شکست خورد؛ Transaction API برگشت و ردیف Fixture باقی نماند. | ترتیب Topological والد پیش از فرزند؛ مسیر CLI تراکنشی؛ Restore کاملِ واقعی با همهٔ روابط روی مقصد خالی. سبز بودن Migration معادل Restore سالم نیست. |
| REC-02 / P1 | بکاپ Secret مربوط به TOTP را حذف می‌کند ولی `totpEnabled` را نگه می‌دارد؛ پس از Restore حساب رمزدار ممکن است نتواند هیچ کد قابل‌قبولی ارائه کند. | `backup.ts:220-228,551-560`، `routes.ts:261-267`؛ **Sanitizer اجرایی**، Login ایستا. | سیاست بازیابی امن عامل دوم و Re-enrollment، با State سازگار؛ به‌صورت خاموش حساب را قفل یا بدون عامل وارد نکنید. |
| DEP-02 / P1 | Rollback دیتابیس Dump معمولی را داخل DB پرشده وارد می‌کند؛ با Conflictها و Schema/Migration جدید مقابله نمی‌کند و در Deploy خطاها سرکوب می‌شوند. | `scripts/deploy.sh:84,96-101`، `scripts/rollback.sh:39-41`؛ **ایستا، بازخوانی مستقیم**؛ Production Restore اجرا نشد. | توقف نوشتن، Restore آزمایش‌شده به DB تازه و Swap یا Clean Restore آگاهانه با `ON_ERROR_STOP`؛ اعتبارسنجی و گزارش شکست واقعی. |
| DEP-03 / P1 | Health-check دیپلوی با `grep -cv healthy`، عبارت `unhealthy` را سالم حساب می‌کند و نبود Container هم ممکن است به صفر خطا برسد؛ بعد Imageهای قبلی Prune می‌شوند. | `scripts/deploy.sh:114-124`؛ **Probe مصنوعی Shell** و خواندن مستقیم. | Inspect صریح هر دو Container موردانتظار، Running و Health دقیق، سپس HTTP Readiness؛ حفظ Known-goodها. |
| DEP-04 / P1 | آرشیو Deploy فقط API/Web/Packages را می‌برد ولی Dockerfileها Manifest موبایل/دسکتاپ را COPY می‌کنند؛ میزبان تازه Build نمی‌شود، میزبان قدیمی ممکن است فایل مانده مصرف کند. | `scripts/deploy.sh:60-66`، `scripts/deploy-prod.ps1:22`، `apps/api/Dockerfile:29-32`، `apps/web/Dockerfile:6-9`؛ **ایستا**. | Artifact کامل و قابل‌آزمون در دایرکتوری خالی یا Image Immutable؛ شکست قطعی پس از اتمام Retry آپلود، Checksum و Upload مسیر یکتا. |
| DATA-01 / P1 | اسکریپت قدیمی Dedupe خطاهای انتقال رابطه را می‌بلعد و بعد Duplicate را حذف می‌کند؛ Likes/History/Credit/Podcast Link می‌توانند از دست بروند. | `apps/api/scripts/dedupe-tracks.ts:43-64`؛ **ایستا**؛ با مسیر Merge API که بهتر پیاده شده یکی نیست. | بازنشسته‌کردن CLI یا استفاده از Helper تراکنشی واحد برای همهٔ روابط و Coalesce تعارض؛ Dry-run پیش‌فرض. |
| CICD-01 / P1 | Release Notes ورودی Dispatch مستقیماً داخل متن Bash قرار می‌گیرد؛ Quote/Substitution می‌تواند کد Shell در Job دارای Secrets شود. | `.github/workflows/release-mobile.yml:82-83`؛ **ایستا**؛ نیازمند امکان Dispatch مجاز است، نه حملهٔ ناشناس PR. | انتقال از Environment Variable و Expansion نقل‌قول‌شده، محیط Release محافظت‌شده و دسترسی حداقلی. |
| CICD-02 / P1 | بیشتر شاخه‌های DB-backed تست‌ها در CI اجرا نمی‌شوند: Quality بدون DATABASE_URL و Job مهاجرت فقط Integration محدود و `http.test.ts` را اجرا می‌کند. | `.github/workflows/ci.yml:59-60,199-202` و `apps/api/package.json:1`؛ **تطبیق مستقیم**. | اجرای کل API Suite با DB مهاجرت‌شده و Fail روی Skip غیرمنتظره؛ نگه‌داشتن Lane بدون DB به‌صورت جدا. |
| CICD-03 / P2 | تست‌های مرورگر دارای `fixme` دائمی هستند؛ آزمون Service Worker Production در Lane فعلی Production انتخاب نمی‌شود و حالت Live اجباری نیز می‌تواند Skip شود. | `e2e/catalog-admin.spec.ts:42,86`، `features.spec.ts:24`، `hero.spec.ts:63-66`، `live.spec.ts:32-48`، `ci.yml:239`؛ **ایستا + Skipهای مشاهده‌شده**. | Fixtureهای واقعی، Lane سرویس‌ورکر روی Build تولید، Fail هنگام نبود Stack در حالت اجباری؛ تأیید ناشناس Share بدون Token مالک. |
| REL-02 / P2 | بررسی انتشار APK فقط وجود یک Signer را می‌بیند، نه هویت Signer موردانتظار؛ نسخهٔ app.json جای نسخهٔ داخل APK اعتماد می‌شود و فایل‌های Stable قبل از Metadata یکی‌یکی بازنویسی می‌شوند. | `scripts/release-mobile.mjs:93-120,146-193`، Workflow `:96-144`؛ **ایستا**. | Fingerprint/Package/Version پین‌شده، URL نسخه‌دار Immutable، Metadata اتمی، Verify بایت‌های Remote و حذف مسیر انتشار تکراری armv7/arm32. |
| OPS-02 / P2 | Dry-run اسکریپت Split Artists ممکن است Artist بسازد؛ Backup مقصد Absolute را غلط می‌سازد و پسوند Rotation رسانه غلط است؛ Rollback با Timestamp صریح متغیر Remote ندارد. | `split-artists.ts:38-41,83-85`، `scripts/backup.sh:20,29,42`، `rollback.sh:27-37`؛ **ایستا** و Probe امن خطای متغیر. | Planning واقعاً Read-only، مسیر مقصد صحیح و پسوند `.tar.gz`، پارامترهای Remote صریح/اعتبارسنجی‌شده. |
| OPS-03 / P2 | خطای موقت شبکه/۴۲۹/۵xx می‌تواند به Quarantine و سپس حذف سخت بدون تأیید تازهٔ ۴۰۴/۴۱۰ تبدیل شود؛ ابزار Repair کاور هم تمام HTTP Artها را بدون اثبات خرابی Tile می‌کند. | `quarantine-unplayable.ts:69-73,108-115`، `prune-dead-streams.ts:24-30,49-50`، `fill-missing-covers.ts:116-139`؛ **ایستا**. | تفکیک نامعلوم/موقت/قطعی، مشاهدات چندزمانه، Probe قبل حذف، حفظ Provenance و قرنطینهٔ برگشت‌پذیر. |
| OPS-04 / P2 | Long-poller تلگرام بعضی Queryها را بدون `hiddenFromPublic` می‌فرستد؛ مستندات و Recipeهای Deploy/Build در چند جا با کد ناسازگارند. | `apps/api/scripts/telegram-bot.ts:99-114,221-229`، `SECURITY.md:16-31`، `docs/android-distribution.md:42-47`، `docs/DEPLOYMENT-FA.md:191-196`؛ **ایستا**. | Predicate مشترک Visibility، مستندات اجراییِ تست‌شده و Secret Scanner واقعی؛ ادعای وجود Scanner فعلی درست نیست. |
| OPS-05 / P2 | `.dockerignore` پوشش فراگیر `.env.*`، Keystoreها و Volume/Media ندارد؛ COPY گسترده می‌تواند فایل ناخواسته را وارد Build Context کند. | `.dockerignore:19-21` و `apps/api/Dockerfile:45`؛ **ایستا، ریسک پیکربندی**؛ وجود Secret واقعی داخل Image تأیید نشده و برای بررسی هم فایل اسرار خوانده نشد. | Context حداقلی/Allowlist، الگوهای منع فایل حساس و بررسی Artifact؛ نه اتکا به Gitignore برای Docker. |

## رسانه، جست‌وجو، اتاق و فیچرهای بک‌اند

| شناسه / شدت | نقص و محرک | شاهد / تأیید | پیشنهاد مشخص |
|---|---|---|---|
| NET-01 / P1 | مسیر HLS یک URL Remote را به `ffmpeg -i` می‌دهد. Segment/Key/Redirect داخل Manifest از Guard جاوااسکریپت عبور نمی‌کنند. | `discover.ts:2225-2240,2436-2439`، `audio-cache.ts:107-125`؛ **ایستا، Sink مستقیم تأیید شد**؛ بهره‌برداری شبکه‌ای اجرا نشد. | دریافت و اعتبارسنجی همهٔ Manifest/Key/Segment با Transport امن یا Sandbox/Egress Restriction؛ شرط local-only Helper واقعاً enforce شود. |
| NET-02 / P1 مشروط | Relay میزبان اول را Allowlist می‌کند ولی `redirect:follow` دارد؛ مقصد Redirect و DNS/IP/Port بعدی بازبینی نمی‌شود. | `deploy/eu-relay/server.mjs:164-167,250-260`؛ **ایستا**؛ نیازمند ورودی مجاز قابل هدایت یا Credential Relay، نه Open Proxy اثبات‌شده. | Guard در هر Hop، IP Pinning، سقف Redirect/Port، صف محدود و لغو فرایند/Stream پس از قطع Client. |
| ROOM-01 / P1 | تغییر اتاق از REST عضویت را منتقل می‌کند، اما Socket ساکت قدیمی تا پیام ورودی بعدی در کانال قبلی می‌ماند و Broadcast می‌گیرد. | `rooms.ts:191-209,227-249`، `rooms-ws.ts:320-322,356-363,500-514`؛ **ایستا و بازخوانی مستقیم**. | Revoke/Rebind فوری Socket در هر تغییر عضویت و انتشار میان Replicaها؛ بررسی مجوز هنگام ارسال هم لازم است. |
| ROOM-02 / P1 | Socket فقط هنگام اتصال Session را معتبر می‌کند؛ انقضا/Logout/Revocation بعدی، Principal Cacheشده را از اعتبار نمی‌اندازد. | `rooms-ws.ts:459-466,500-523`؛ **ایستا**. | نگهداری Session Identity/Expiry، بازاعتبارسنجی و Revocation Fan-out؛ آزمون Transport بعد Logout. |
| ROOM-03 / P2 | رأی به آهنگ آینده می‌تواند آن را پیش از آهنگ در حال پخش بیاورد؛ Next سپس آهنگ اشتباه را Played کرده و قبلی را دوباره آغاز کند. | `rooms-ws.ts:273-291,405-414`؛ Comparator در Probe بازتولید، پیامد Advance ایستا. | جداکردن Active از Upcoming و رأی‌مرتب‌سازی فقط آینده. |
| ROOM-04 / P2 | رأی‌ها Process-local و Seek فقط Broadcast محلی است؛ Replicaهای متعدد می‌توانند صف/زمان متفاوت داشته باشند. | `rooms-ws.ts:41-74,278-291,345-352`، `room-bus.ts:38-43`؛ ایستا. | State مشترک تراکنشی و Eventهای Revisionدار vote/seek؛ وجود Bus چت به‌تنهایی کافی نیست. |
| ING-01 / P2 | شناسهٔ پست تلگرام فقط ۱۲ کاراکتر ابتدای Base64 کانال/پست است؛ پست‌های متفاوت یک کانال به یک ID تبدیل می‌شوند. | `telegram-crawler.ts:260`، `discover.ts:2020-2023`؛ **Parser واقعی دو پست را هم‌هویت کرد**. | Hash از کل Reference و مهاجرت سازگار شناسه‌های موجود؛ Fixture کانال بلند. |
| MED-02 / P2 | Parser کلید Resolution فقط فرم Query قدیمی را می‌فهمد، نه مسیرهای فعلی `/yt-stream/:id` و `/yt-search/:q`؛ Patrol/Measured Stream از واقعیت عقب می‌ماند. | `lib/resolution-key.ts:13-19`، `stream-patrol.ts:54-60,103-124`، `stream.ts:487-502,549`؛ **Helper برای فرم فعلی null برگرداند**. | Parser مشترک Legacy/Current و ثبت موفقیت مسیر Resolver در جریان مشترک. |
| POD-01 / P2 | RSS Import در مسیر API، URL را ذخیره می‌کند ولی Stamp صحت لازم برای Play را ایجاد نمی‌کند؛ Listing هم Attached Track را درست حساب نمی‌کند. | `podcasts.ts:416-417,459-466,547-559`، `podcast-playback.ts:201-205,226-235`؛ **ایستا**؛ ابزارهای اپراتوری بیرونی ممکن است بعضی داده‌ها را Stamp کنند. | Job Probe محدود، Predicate مشترک Listing/Playback و Reset صحت هنگام تغییر URL. |
| SEARCH-01 / P2 | Offset پیش از رتبه‌بندی Window اعمال می‌شود؛ جست‌وجوی آرشیو در صفحات هم‌پوشان می‌تواند قطعه تکرار یا حذف کند؛ Facetها هم Visibility یکسان ندارند. | `archive.ts:97-127`؛ ایستا. | Ranking در SQL پیش از Pagination یا Cursor پایدار روی نتیجهٔ رتبه‌دار؛ Predicate واحد فیلتر. |
| TG-01 / P2 | Parser فرمان‌های Link را می‌شناسد و UI دستور `/linktoken` می‌دهد، ولی Webhook فقط start/search را Dispatch می‌کند. | `telegram.ts:181,465-470,581-609`؛ ایستا. | Wiring Helperهای موجود در Dispatch همراه مالکیت Chat و تست کل گردش اتصال. |
| RECAP-01 / P2 | Recap ماه جاری در نخستین Tick فرستاده و با یک موفقیت ماه Delivered می‌شود؛ فعالیت بعدی و گیرندهٔ ناموفق جامی‌مانند. | `scheduler.ts:159`، `recap-push.ts:54-58,193-222`؛ ایستا. | ماه کامل قبلی، زمان‌بندی صریح، Delivery/Retry به‌ازای هر گیرنده و منبع تنظیمات Bot مشترک. |
| PERF-01 / P2 | Timeout پاسخ Preview، Slot را پس از ۷ ثانیه آزاد می‌کند ولی Child ممکن است تا ۴۰ ثانیه بماند؛ سقف اعلامی پردازش واقعی رعایت نمی‌شود. | `discover.ts:299-305,1677-1684,2202`، `ytdlp-worker.ts:242`؛ ایستا. | لغو و انتظار خاتمهٔ Child پیش از آزادکردن Capacity، صف محدود و پایش Process واقعی. |
| EXPORT-01 / P2 | خروجی‌هایی با بیان «همه‌چیز» Collectionها را سقف‌گذاری و بعضی Profile Likes/History را حذف می‌کنند بدون Continuation روشن. | `account.ts:30-36,297-352`، `library-export.ts:111-144`؛ ایستا. | Metadata کامل Truncation و Export صفحه‌ای/Streaming Snapshot-consistent. |

## سایت، پلیر وب، آفلاین و UI/UX

| شناسه / شدت | نقص و اثر | شاهد / وضعیت | اصلاح |
|---|---|---|---|
| WEB-01 / P1 | Logout هدر ابتدا Token را پاک می‌کند سپس درخواست Revoke می‌فرستد؛ API Client دیگر Bearer ندارد و نشست سرور زنده می‌ماند. | `SiteHeader.tsx:248-256`، `app/api.ts:10-14`، `routes.ts:274-279`؛ **ترتیب کد + Probe واقعی Client بدون Authorization**. | ارسال با اعتبارنامهٔ Captured و انتظار نتیجه با سیاست خطا؛ سپس حذف محلی و هماهنگی تب‌ها. |
| WEB-02 / P1 | Gapless Decode روی URL مستقیم/CDN خارجی، `authHeaders()` حساب را می‌فرستد. میزبان خارجی با CORS مجاز می‌تواند Token بگیرد؛ CORS نامجاز به‌جای افشا ممکن است Decode را بشکند. | `player.tsx:858-867`، `media-routing.ts:91-105`؛ **ایستا، بازخوانی مستقیم**. | Origin-scoped Auth Builder واحد برای هر Raw Fetch و Redirect؛ درخواست خارجی بدون اعتبارنامه. |
| WEB-03 / P1 | Dispose/Cancel هنگام انتظار مجوز میکروفن، Promise را بی‌اعتبار نمی‌کند؛ با تأیید دیرهنگام ضبط پس از خروج/لغو آغاز می‌شود. | `karaoke/recorder.ts:108-151,195-215`؛ **با getUserMedia/MediaRecorder ساختگی روی کلاس واقعی بازتولید شد**؛ میکروفن واقعی باز نشد. | Generation/Disposed Guard، توقف Trackهای پاسخ دیررس و حفاظت ادامهٔ startTake. |
| WEB-04 / P1 | Voice آیندهٔ Gapless بعد Pause/تعویض دستی لزوماً Cancel نمی‌شود و می‌تواند قطعهٔ قبلیِ برنامه‌ریزی‌شده را پخش کند. | `player.tsx:942-999,1247-1259`؛ **ایستا**؛ اجرای صوتی مرورگر انجام نشده. | Cancel/Invalidate در تمام انتقال‌ها، بررسی Predecessor/Successor/Queue Generation پیش از Promotion. |
| WEB-05 / P1 | Pin بلافاصله موفق نشان داده می‌شود حتی Worker Controller نباشد یا دانلود/Quota شکست بخورد؛ بعد Eviction هم Metadata موفق باقی می‌ماند. | `home-view.tsx:547-556`، `public/sw.js:108-132`؛ **ایستا، دو سمت پیام بازخوانی شد**. | Ack با Request ID، حالات دانلود/آماده/ناموفق، Reconcile Cache و اعلان Eviction. |
| WEB-06 / P1 | راه‌اندازی سرد آفلاین مسیر مطمئن Play دانلودها ندارد؛ دادهٔ API احرازشده Cache نمی‌شود، Snapshot ناشناس TTL دارد و فهرست Pinها کنترل Play ندارد. | `public/sw.js:26,209-243`، `home-view.tsx:1520-1531`، `profile/page.tsx:790-816`؛ ایستا. | Offline Library پایدار با DTO کامل و ردیف Playable مستقل از Catalogue آنلاین و Restore Queue. |
| WEB-07 / P1 | URL/Quality/Route دانلود با پخش می‌تواند فرق کند؛ بعضی URLهای مستقیم Pin می‌شوند ولی Handler هرگز از Cache آنها سرو نمی‌کند. | `album/page.tsx:72-76`، `player.tsx:655-668`، `public/sw.js:256-279`؛ ایستا. | Source Resolver مشترک Pin/Playback، کلید Canonical و نسخه‌بندی Quality، مهاجرت بدون حذف نسخهٔ قابل‌پخش قبل تأیید دانلود جدید. |
| WEB-08 / P2 | تب جدید Snapshot کامل صف نمی‌گیرد؛ پس‌گرفتن مالکیت ممکن است Deck بدون src ولی با Marker بارگذاری‌شده بگذارد؛ Stop/کیبورد بعضی تب‌های Follower به Owner Forward نمی‌شوند. | `player.tsx:1144-1147,1929-2000,2045-2061,2218-2232`؛ ایستا. | Handshake Snapshot، Park Helper واحد و Transport API مالکیت‌آگاه برای تمام کنترل‌ها. |
| WEB-09 / P2 | Clock/Schedule Gapless تغییر Playback Rate را درست محاسبه نمی‌کند؛ Sleep Timer با خروج از Home از بین می‌رود در حالی که صوت جهانی ادامه دارد. | `player.tsx:907-918,961-965,1309-1321`، `player-hooks.ts:44-62`، `home-view.tsx:492-496`؛ ایستا. | Clock با نرخ انباشته، Reschedule و Deadline در Provider جهانی. |
| WEB-10 / P2 | پاسخ Search قدیمی می‌تواند جدید را بازنویسی کند؛ لینک ادامه آرشیو Query را نمی‌برد؛ دکمهٔ تازه‌ها Pill را پاک می‌کند ولی Data Hookهای Client لزوماً Refetch نمی‌شوند. | `home-view.tsx:216-236,1545-1561,1689-1692`، `live-updates.tsx:54-60`؛ ایستا. | Latest-request-wins، انتقال Query و Invalidation مشترک Catalogue. |
| WEB-11 / P2 | سرعت در جزئیات پادکست فقط UI/Query را تغییر می‌دهد، نه `player.setRate`؛ خطای استریم در Dock خارج Home نمایش داده نمی‌شود. | `podcasts/[id]/page.tsx:69-96,149-154`، `player-dock.tsx:41-57,368`؛ ایستا. | اتصال کنترل به Player واحد و ناحیهٔ خطای Accessible در Shell با Retry. |
| WEB-12 / P2 | Sitemap URL مبتنی بر Slug می‌سازد ولی Metadata Loader فقط ID می‌خواند؛ صفحه قابل‌نمایش است اما Share/OG ناقص می‌شود. | `sitemap.ts:67-70`، `track/[id]/track-data.ts:26-35`، `track/[id]/page.tsx:69-72`؛ ایستا. | Resolver مشترک Slug/UUID در Server/Client. |
| WEB-13 / P2 | Chat متن ناموفق را پاک می‌کند و Leave شکست‌خورده را محلی موفق نشان می‌دهد؛ Undo کامنت دیگری، متن را به نام Moderator دوباره ایجاد می‌کند. | `room/page.tsx:292-324,486-493`، `track/[id]/comments.tsx:228-261`؛ ایستا. | Ack پیش از پاک‌کردن Draft، State صحیح خطا و Restore واقعی سمت سرور با حفظ هویت. |
| WEB-14 / P2 | Step-up رمز را Trim می‌کند؛ Theme Pickerهای هم‌زمان Palette قدیمی یکدیگر را بازنویسی می‌کنند؛ Shortcutهای Arrow و Focus Trapهای چند Modal با هم تداخل دارند. | `profile/security/page.tsx:53-58`، `WebThemePicker.tsx:87-111`، `player.tsx:2202-2226`، `use-dialog.ts:45-72`؛ ایستا. | حفظ دقیق رمز، Store واحد Theme و Modal Stack/Shortcut Scope. |
| WEB-15 / P2 | Range در Cache برای End بزرگ‌تر از فایل Clamp نمی‌شود و Header طول/بازه می‌تواند بیش از بایت واقعی باشد. | `public/sw.js:155-165,194-200`؛ ایستا. | RFC-compatible Range با اندازهٔ واقعی و آزمون Overshoot/Suffix/Unknown-length. |

### کمبودها و ایده‌های محصول برای وب

- **آفلاین واقعی به‌جای دکمهٔ جدید دانلود:** اول صحت WEB-05 تا WEB-07؛ سپس حجم اشغال، Progress، Cancel/Retry و قابل‌پخش‌بودن فایل‌های موجود. تخمین اولیهٔ مهندسی: چند روز به‌علاوه QA مرورگرها.
- **رادیو با معنای روشن:** صفحه `radio/page.tsx:40,126-130` مقدار `elapsedSeconds` را می‌گیرد ولی Tune-in آن را Seek نمی‌کند؛ Station بیشتر Snapshot صف است تا زمان مشترک زنده. یا نام‌گذاری دقیق‌تر یا زمان سرور/همگام‌سازی و Continuity واقعی.
- **مرور بی‌بن‌بست:** آلبوم‌های وب در `albums/page.tsx:32-34` سقف ۴۸ دارند؛ جست‌وجوی افزودن به اتاق به ۲۰ ردیف اولیه محدود است (`room/page.tsx:592-605`). Pagination و جست‌وجوی موجود API به UI وصل شود.
- **اکشن موبایلی مستقیم:** Play/Queue در بعضی ردیف‌های وب موبایل Desktop-only است (`archive/page.tsx:227-243`، `album/page.tsx:211-227`)؛ کاربر با ورود به Detail می‌تواند پخش کند، ولی مسیر کوتاه و قابل‌کشف لازم است.
- **AI Mix ذخیره‌شده با ترتیب تضمین‌شده:** API Batch مرتب و اتمی به‌جای Addهای هم‌زمان (`AiMixStudio.tsx:150-194`)؛ گزارش شکست جزئی همین حالا وجود دارد، نیاز اصلی ترتیب/Resumption است.
- **امتیاز کارائوکه صادقانه:** امتیاز فعلی از Cueهای Playhead آهنگ زمینه است، نه سنجش اجرای میکروفن (`karaoke/page.tsx:92-99,651-655`). آن را Telemetry زمان‌بندی بنامید یا تحلیل صوت Opt-in واقعی با سیاست حریم خصوصی بسازید.
- **طراحی و محتوا:** هماهنگی واژه‌های فارسی، حذف برند قدیمی از Story Export، Reduced-motion برای RAF/Smooth Scroll و تست واقعی Screen Reader/کیبورد. Theme/i18n/Focus Trap موجودند؛ پیشنهاد تکمیل آنهاست نه ساخت از صفر.

## پنل ادمین و پکیج‌های مشترک

| شناسه / شدت | نقص و اثر | شاهد / وضعیت | اصلاح |
|---|---|---|---|
| ADM-01 / P1 | ذخیرهٔ عنوان/سال/کاور می‌تواند Lyrics موجود را پاک کند: Editor از DTO عمومی بدون Lyrics Hydrate و مقدار خالی را همیشه null ارسال می‌کند. | `admin/tracks/page.tsx:224,229,449`، `admin/TrackEditor.tsx:29,78-87`، `apps/api/src/lib.ts:60-65`، `admin.ts:739-742`؛ **زنجیرهٔ قرارداد ایستا دوباره بررسی شد**. | DTO کامل و مجاز ویرایش یا Omit فیلد تا بارگذاری/ویرایش صریح؛ آزمون Metadata-only Save. |
| ADM-02 / P1 | عوض‌شدن Token از حساب A به B در تب دیگر، مسیر ثابت Resource را تغییر نمی‌دهد؛ هویت/ACL/دادهٔ A می‌ماند ولی درخواست جدید با Token B می‌رود. | `admin/admin-context.tsx:91-117`، `use-resource.ts:60-96`، `app/api.ts:10-14`؛ **ایستا**؛ نمایش ممتاز قدیمی/Account Confusion، نه Bypass اثبات‌شدهٔ ACL سرور. | Auth Generation در Key/Provider، پاک‌کردن Draft/One-time Secret و Refetch Principal-bound Data. |
| ADM-03 / P2 | Pagination و تعویض زبان Crawler بلافاصله پس از setState از Closure قبلی درخواست می‌فرستد. | `admin/sources/page.tsx:169-193,702-715,750-755,804-807`؛ ایستا. | ارسال پارامتر Immutable صریح Query/Page/Language و تست Payload کلیک‌ها. |
| ADM-04 / P2 | Approval ID با رفتن به صفحهٔ Approval/Reload گم می‌شود؛ طرح مخرب هم بعد از ۹۰ حرف بدون Expand بریده می‌شود. | `admin/tracks/page.tsx:113-114,281-301`، `duplicates/page.tsx:25,41-88`، `approvals/page.tsx:137-140`؛ ایستا. | لینک Resume بر اساس Plan سرور و نمایش کامل Targetها، Count و ID پیش از تأیید. |
| ADM-05 / P2 | Search هم‌پوشان نتیجه/Selection را ناسازگار می‌کند؛ Counter فقط Visibleها را نشان می‌دهد ولی Mutation کل Selected Set را می‌فرستد. | `admin/tracks/page.tsx:186,218-230,255-285`؛ ایستا. | Commit اتمی نتیجه/Selection و Latest-request-wins، بررسی Target نهایی. |
| ADM-06 / P2 | Settings پیش از موفقیت Hydration یا هنگام خطای Read قابل Save است؛ Default خالی می‌تواند تنظیم زنده را پاک کند. | `admin/settings/page.tsx:90-128,172-201,339-401`؛ ایستا. | Loaded/Dirty/Error State صریح، غیرفعال Save پیش از دریافت معتبر، Rollback تغییر خوش‌بینانه. |
| ADM-07 / P2 | Admin Fetchها Timeout ندارند؛ بعضی Importها با imported:0/failed یا Existing، پیام «ایجاد و تأیید شد» می‌دهند؛ فرم Job/Key پس از شکست پاک می‌شود. | `admin/admin-fetch.ts:29-49`، `sources/page.tsx:290-305,963-973`، `jobs/page.tsx:75-76`، `keys/page.tsx:42-47,81-82`؛ ایستا. | Transport محدود، Operation ID و نتیجهٔ Discriminated per-item؛ پاک‌سازی فرم فقط با موفقیت قطعی. |
| ADM-08 / P2 | ورودی‌های Settings نام قابل‌دسترس ندارند؛ Drawer بستهٔ موبایل هنوز Tab می‌گیرد؛ `<tr>` هنرمندان Flex شده است. | `settings/page.tsx:222-265,302-392`، `admin.css:509-523`، `AdminShell.tsx:200-264`، `artists/page.tsx:250`؛ ایستا؛ ادعای Screenshot/Screen Reader Test نیست. | Label/ID، Inert/Visibility و Focus Return، Table Layout واقعی و QA عرض کم. |
| CORE-01 / P2 | Reorder صف A,B,C به A,C,B، Next را همچنان B نگه می‌دارد. | `packages/core/src/player-engine.ts:153-174,333-337`؛ **روی کلاس واقعی بازتولید شد**؛ تست فعلی فقط ترتیب نمایشی را بررسی می‌کند. | ترتیب Sequential را پس از Move بازسازی و Current را با Identity حفظ کنید؛ Shuffle سیاست جدا. |
| CORE-02 / P2 | پاسخ HTML با HTTP 200 برای JSON API به `ok:true,data:null,error:null` تبدیل می‌شود. | `packages/core/src/api-client.ts:148-160` و `use-resource.ts:43-49,85-93`؛ **Client واقعی با Fetch Fixture بازتولید شد**. | Protocol/Decode Error مستقل از HTTP؛ تمایز ۲۰۴/بدنهٔ خالی مجاز از JSON خراب. |

**ایده‌های ادمین/طراحی مشترک:** DTO تولیدشده را از Users به Full Track Edit/Bulk/Approval گسترش دهید؛ ویرایشگرهای تکراری Config/Settings/Branding را بر مبنای Hydration/Dirty-aware مشترک کنید؛ Contrast مصرف واقعی Tokenها را در Light/Custom Brand تست کنید. Gate برابری Tokenها همین حالا موجود و موفق است، اما مصرف `--accent` به‌جای متن Semantic مناسب می‌تواند همچنان مشکل بسازد. عملیات طولانی Import/Restore باید Progress، Resume و نتیجهٔ هر آیتم داشته باشند، نه Spinner نامحدود.

## اپلیکیشن موبایل و دسکتاپ

> تمام یافته‌های این بخش، مگر تصریح خلاف، **ایستا** هستند. TypeScript/Cargo موفق، برابر با تأیید رفتار Android/iOS روی دستگاه نیست.

| شناسه / شدت | نقص و محرک | شاهد | اصلاح |
|---|---|---|---|
| MOB-01 / P1 | Refهای توقف صوت/Reset Position/پاک‌سازی پنل در App هرگز به تابع واقعی وصل نمی‌شوند؛ Logout ممکن است صوت Native و State خصوصی را باقی بگذارد. | `apps/mobile/App.tsx:138-141,199-208,531-563`، `src/usePlayback.ts:1108-1115`، `nativeAudio.ts:246-264`؛ جست‌وجوی سراسری Assignment و مسیر Teardown بازبینی شد. | Wiring صریح، توقف Native مستقل از وجود Deck، لغو Loadهای قبلی و Reset Queue روی عوض‌شدن حساب. |
| MOB-02 / P1 | Pin و Cache Cover هدر Bearer را بدون محدودیت Origin به آدرس رسانهٔ خارجی می‌فرستند؛ حتی Cache کاور می‌تواند خودکار اجرا شود. | `src/features/offline/useOfflineLibrary.ts:87,108`؛ برخلاف Guard درست پخش در `usePlayback.ts:442-445`. | Auth Builder مشترک Origin-scoped، دانلود بدون Token از CDN/External و تست Redirect/کاور مخرب. |
| MOB-03 / P1 | سرویس Media3 به‌صورت Exported، فرمان‌های Raw Intent پخش/توقف/Seek/Rate را می‌پذیرد؛ اعتماد `onConnect` این مسیر را پوشش نمی‌دهد. | `android/app/src/main/AndroidManifest.xml:55-62`، `KanzhePlaybackService.kt:143-176`؛ اپ دیگر می‌تواند Intent صریح بدهد، وابسته به وضعیت/محدودیت پلتفرم؛ Exploit دستگاه اجرا نشد. | مسیر Control خصوصی یا Session/Binder مجاز، اعتبارسنجی URI/Numeric و تست Instrumentation از UID دیگر. Export را بدون توجه به نیاز Media Browser کورکورانه حذف نکنید. |
| MOB-04 / P1 | سرویس Native فقط یک `MediaItem` دارد؛ صف/Next/Previous و ادامه پس از پایان آهنگ به JS وابسته است. زنده‌ماندن Service به‌تنهایی صف پس‌زمینه را تضمین نمی‌کند. | `KanzhePlaybackService.kt:87-118,220-233`، `nativeAudio.ts:174-205`، `usePlayback.ts:690-755`. | صف/Repeat/Order و End/Skip در Media3، Event Sync با JS و Snapshot بازیابی پس از Process Death. |
| MOB-05 / P1 | Pause سیستم/قطع هدفون به Engine JS کامل منعکس نمی‌شود؛ Watchdog پس از توقف Position، `playAsync` می‌زند و می‌تواند Pause عمدی را خنثی کند. | `nativeAudio.ts:178-205`، `usePlayback.ts:551-619,993-1033`؛ وضعیت واقعی Pause در Poll هست، اما Recovery علت توقف را تفکیک نمی‌کند. | همگام‌سازی Play Intent/Reason، تفکیک Stall از Remote/Noisy/Focus Pause و منع Auto-resume عمدی. |
| MOB-06 / P1 | تغییر Server یا Fallback خودکار Origin را عوض می‌کند ولی Token/Cache/Queued Mutation حساب را Namespace نمی‌کند. | `src/config.ts:57-91`، `App.tsx:626-631`، `useAuthSession.ts:156-169`. | Server Identity صریح، Namespace برحسب Canonical Origin و Account، Reauth و لغو کار قبلی؛ بدون انتقال خاموش Token به سرور دیگر. |
| MOB-07 / P1 | PIN والدین از Settings بدون دانستن PIN قبلی حذف یا عوض می‌شود؛ بعد انتخاب Profile بزرگسال ممکن می‌شود. | `SettingsModal.tsx:629-680`، `SocialProfileScreen.tsx:224-233,687-694`. | تأیید والد/کد قبلی برای تغییر امنیتی در Mutation API مشترک، نه صرفاً گیت انتخاب Profile. |
| MOB-08 / P1 | دانلود/Batch درحال‌اجرا با Logout/تعویض حساب Generation-guard نمی‌شود؛ Completion می‌تواند Manifest/فایل حساب قبلی را پس از Clear برگرداند. | `useOfflineLibrary.ts:62-98`، `direct-downloads.ts:20-68`، `playlistActions.ts:57-65`. | Transfer Owner + Origin/Account Generation، Cancel و Publish اتمی `.part` پس از کنترل مالکیت. |
| MOB-09 / P2 | شناسهٔ اپیزود دوبار `pod-` می‌گیرد و انتخاب اپیزود غیر اول به Index صفر می‌افتد؛ End Fallback نیز Repeat-one/off را نقض می‌کند. | `PodcastsScreen.tsx:141-144,219-228,300-314`، `App.tsx:720-730`، `usePlayback.ts:699-741`. | Identity واحد اپیزود؛ تست دومین آیتم و Repeat/Queue Exhaustion واقعی. |
| MOB-10 / P2 | Auto-DJ تنظیم خاموش‌بودن Endless Autoplay را نمی‌خواند و پاسخ دیررس می‌تواند به صف جدید اضافه شود. | `useAutoDj.ts:23-35`، `SettingsModal.tsx:441-455`. | اشتراک تنظیم، Queue Generation و لغو نتایج قدیمی. |
| MOB-11 / P2 | بعد Warmup طولانی Resolver و پیش از PLAY Native بررسی Cancellation نیست؛ Load قدیمی می‌تواند قطعه جدید را بپوشاند. | `usePlayback.ts:475-491,523`، `nativeAudio.ts:305-311`. | Recheck بعد هر Await، Request ID سمت سرویس و Serialize Handoff. |
| MOB-12 / P2 | Bridge Native Header احراز هویت ندارد، هرچند مسیر expo-av دارد؛ Stream محافظت‌شده می‌تواند شکست بخورد. | `usePlayback.ts:435-445,479-494`، `nativeAudio.ts:22-30,285-307`. | Header محدود به API Origin در Bridge/Media Source؛ نه Bearer عمومی به همهٔ URIها. |
| MOB-13 / P2 | Requestهای Playlist/Room متعلق به حساب قبلی می‌توانند پس از تعویض حساب State/Cache را برگردانند یا با ۴۰۱ قدیمی، حساب جدید را بیرون بیندازند. | `usePlaylists.ts:40-123`، `useRooms.ts:45-76,90-143`. | Account/Origin Generation، Abort و Guard تمام Updateها/RequestReauth. |
| MOB-14 / P2 | Replay آفلاین قفل ذخیره‌سازی را هنگام Fetch بی‌Timeout نگه می‌دارد؛ Enqueue و پاک‌کردن Credential در Logout می‌توانند نامحدود منتظر بمانند. | `offline-actions.ts:24-29,372-373,461-462,519-525`، `useAuthSession.ts:389-398`. | Network خارج Critical Section کوتاه، Timeout/Cancel و حذف فوری Credential مستقل از Replay. |
| MOB-15 / P2 | iOS هم Metadata/کد نسخهٔ Android را می‌خواند و APK پیشنهاد می‌دهد؛ کیفیت Cellular=128، Data Saver سراسری و Wi-Fi را هم محدود می‌کند و iOS Transport تشخیص کامل ندارد. | `useAppUpdate.ts:36-81`، `SettingsModal.tsx:162-176,747-756`، `settings-store.ts:58-73`، `network.ts:20,54-61`. | Update per-platform/Store Link؛ تفکیک Data Saver صریح از کیفیت هر شبکه، Bridge شبکه iOS. |
| MOB-16 / P2 | پسندیده‌ها Snapshot کامل برای Cold Offline ندارند؛ نمایششان به صفحهٔ Catalogue بارگذاری‌شده وابسته است. آلبوم/جست‌وجو هم انتهای غیرقابل‌دسترسی دارد. | `useAccountLikes.ts:35-60`، `LibraryScreen.tsx:254-255,282-295,844-855`، `ExploreScreen.tsx:301,659-704`. | Snapshot Trackهای پسندیده مستقل از Catalogue و Pagination واقعی Virtualized. |
| MOB-17 / P2 | Scrubber با Role قابل‌تنظیم معرفی می‌شود ولی Accessibility Action افزایش/کاهش ندارد؛ بعضی مسیر Offline-only هنوز Warmup/Prefetch می‌کنند. | `NowPlayingBar.tsx:230-250`، `NowPlayingModal.tsx:1460-1483`، `usePlayback.ts:423-429,620-655`. | Actionهای TalkBack/VoiceOver و Policy آفلاین واحد پیش از هر Network Work. |
| MOB-18 / P2 | در مسیر Fallback پخش، `MainActivity.onDestroy` ممکن است بدون `super.onDestroy()` برگردد و نقض Lifecycle/Crash بدهد. | `MainActivity.kt:59-64`؛ وابسته به Legacy Service، نه الزاماً مسیر عادی Media3. | همیشه Super، مدیریت بقای Playback داخل Service؛ تست Activity Recreation/Fallback. |
| DESK-01 / P2 | macOS میان‌بر Cmd نشان می‌دهد ولی Global Shortcut از CONTROL ثابت استفاده می‌کند؛ Worker دیسکورد پاسخ/Ping را نمی‌خواند و Queue/Write Timeout محدود ندارد. | `apps/desktop/src-tauri/src/main.rs:63-81,370-405,483-487`. | Mapping مشترک پلتفرمی میان‌برها، IPC Reader/Framing کامل و Channel محدود با Coalescing/Backoff. |

### ایده‌های اپلیکیشن و دسکتاپ

- **تست Native به‌جای اتکای صرف به TypeScript:** کنترل Lock-screen، قطع هدفون، Audio Focus، پایان چند قطعه با JS معلق، Swipe Task، Process Reclaim، Logout و Intent از UID خارجی. تست‌های Source-string فعلی Tauri مفیدند اما آزمون رفتاری نیستند.
- **یک قرارداد Account/Origin Generation برای همهٔ Asyncها:** دانلود، Replay، Load پخش، ورود Deep Link، Playlist و Room؛ این راه‌حل یک کلاس تکرارشونده از باگ‌هاست، نه چند Flag موضعی.
- **Sleep و Stop-after-track قابل‌اتکا:** Deadline در سرویس Native، نه Timer JS؛ UI فعلی موجود است اما تعلیق JS را پوشش نمی‌دهد.
- **یک مالک تنظیمات صوت:** مدل EQ Settings و پروفایل ابزار پلیر ادغام شود تا Load بعدی تنظیم تازه را ناخواسته بازنویسی نکند.
- **اشتراک فایل واقعی:** URI متنی جای Attachment با Grant دسترسی مناسب را نگیرد؛ Progress/Cancel/Retry و نام Collision-resistant برای Direct Download.
- **iOS Now Playing:** Actor/Queue واحد برای State، لغو Artwork قدیمی و پاک‌کردن تصویر Null/Local؛ نیازمند Xcode/Device Validation.
- **نصب و Release UX:** منشأ فایل، Package، Version، Hash و Signer موردانتظار بررسی و نمایش داده شوند؛ Android Installer خودش امضای Upgrade را enforce می‌کند و نباید گفته شود هیچ حفاظ امضایی وجود ندارد.

## نقشهٔ اصلاح پیشنهادی

این ترتیب، پیشنهاد است و هیچ موردی در این درخواست پیاده‌سازی نشده است:

1. **توقف Release از Working Tree فعلی:** REL-01 و تازگی STATUS را اصلاح؛ CI را روی همین تغییرها اجرا کنید.
2. **مهار اعتبارنامه و مجوز:** AUTH-01/02/04/05، WEB-01/02، MOB-02/03/06؛ سپس گردش TOTP/Reset/Scope و Socket Revocation.
3. **پیش از هر عملیات پرخطر، Restore را قابل‌اتکا کنید:** REC-01/02 و DEP-02/03/04؛ Dedupe قدیمی و Deleteهای نامطمئن اجرا نشوند تا ایمن‌سازی شوند.
4. **یکپارچگی دادهٔ محصول:** ADM-01، MED-01 و Repair کاورها، Queue CORE-01، Link/Resolver/RSS؛ پیش از تعمیر انبوه، Snapshot و Dry-run واقعی.
5. **حریم خصوصی و چرخهٔ عمر پخش:** WEB-03/04 و MOB-01/04/05/08/11؛ سپس آفلاین قابل‌استفاده و کنترل‌های نرخ/Repeat/Autoplay.
6. **قابلیت اعتماد اپراتوری:** DB Suite کامل در CI، Artifact Immutable، Secret Scan، Restore Drill، Offsite Age، Queue Saturation و Outcomeهای دقیق UI.
7. **تکمیل محصول و UX:** Pagination، اکشن موبایلی، Label/Keyboard/Screen Reader، i18n/RTL، کیفیت هر شبکه و Update مناسب هر پلتفرم.

### گیت پیشنهادی برای اعلام «آمادهٔ انتشار»

- بیلد و Typecheck همین Working Tree بدون Workaround و همهٔ کنترل‌های فعلی سبز باشند.
- تست‌های DB کامل بدون Skip غیرمنتظره؛ تست مجوز با Session و تمام Scopeهای API Key.
- Round-trip بکاپ واقعی به DB خالی شامل TrackArtist، Profile، 2FA و سناریوی شکست/بازگشت.
- E2E Production واقعی برای ورود/ثبت‌نام/۲FA، ویرایش بدون حذف Lyrics، Share ناشناس و Service Worker آفلاین.
- تست Native روی APK ساخته‌شده از همان Commit؛ iOS جدا، نه نتیجه‌گیری از Android یا TS.
- نمونهٔ Playback/Seek/Download روی Origin و CDN به‌علاوه تست خطا و قطع شبکه؛ سلامت همهٔ Catalogue با یک نمونه اثبات نمی‌شود.

## پوشش واقعی و فایل‌های تحویلی

**این گزارش ادعای «تمام ۸۶۴ فایل خط‌به‌خط بررسی شده‌اند» ندارد.** بخش‌های امنیت API و پنل ادمین/پکیج‌های مشترک پوشش کامل متنِ محدودهٔ سپرده‌شده را گزارش کرده‌اند؛ بخش عمومی وب، Native، تست‌های فیچر و مستندات تاریخی هنوز فایل‌های صرفاً فهرست‌شده/نمونه‌خوانی‌شده دارند. در CSV همراه برای هر فایل موجودی اولیه وضعیت دقیق درج شده؛ «خوانده‌نشده» به معنی «سالم» نیست.

- گزارش اصلی فارسی: `docs/AUDIT-2026-12-18-FULL.md`.
- جزئیات تخصصی و دفتر پوشش انگلیسی: `docs/audit-2026-12-18/REVIEW-DETAILS.md`؛ شواهد Static و اجرایی در هر بخش مشخص‌اند.
- فهرست ماشینی فایل‌ها و سطح پوشش: `docs/audit-2026-12-18/coverage.csv`.
- بستهٔ خصوصی شواهد شامل لاگ‌ها، پروب‌ها و گزارش‌ها به‌صورت فایل ZIP جدا تحویل می‌شود؛ برای انتشار عمومی گزارش امنیتی/زیرساخت ابتدا اطلاعات عملیاتی و زمان رفع را بازبینی کنید. رمز و توکن در هیچ‌کدام قرار داده نشده است.

**وضعیت تغییرات:** هیچ کد محصول، تنظیم سرور، دادهٔ عملیاتی، Commit یا Stage تغییر داده نشد. فقط مستندات ممیزی به مخزن اضافه شد. دیتابیس مستقل آزمایش از Production جداست؛ سرویس‌های موقت محلی متوقف شدند. فایل Cargo.lock که Cargo هنگام بررسی مرتب کرده بود به وضعیت قبلی بازگردانده شد.

### آمار پوششِ بدون دوباره‌شماری

از موجودی اولیهٔ 864 فایل: **519 فایل با پوشش کامل متنی گزارش‌شده**، 13 فایل نمونه‌خوانی/ناقص، 248 فایل فقط فهرست‌شده، 83 فایل Binary فهرست‌شده و 1 فایل کنارگذاشته‌شدهٔ مسدود وجود دارد. مجموع خطوط فایل‌های Full برابر 101352 است؛ این سنجه پوشش متن است نه تعداد خطوط تضمین‌شدهٔ بدون نقص. وضعیت هر فایل و ممیز مربوط در CSV آمده است.

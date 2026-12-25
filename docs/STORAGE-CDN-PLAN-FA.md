# برنامهٔ ذخیره‌سازی، پخش و CDN کانژه/جامیو

**تاریخ:** ۲۰۲۶-۱۲-۲۰
**وضعیت:** پیش‌نویس تصمیم‌گیری و تحویل به ایجنت پیاده‌سازی. هنوز هیچ کدی برای این طرح نوشته نشده است.
**مخزن:** `/media/ahmad/Data/mymusic`

---

## ۱. خلاصهٔ اجرایی

هدف این طرح، خارج کردن پخش و آرشیو صوت از دیسک سرور ایران و ساختن یک معماری سه‌لایه است:

1. **لایهٔ داغ (Hot):** هاست دانلود ۲۰۰ گیگابی‌بایتی پارس‌پک (SSD، ایران) + CDN.ir رایگان برای Range/پخش سریع مستقیم.
2. **لایهٔ مرجع/مام (Master):** فضای ابری S3 پارس‌پک (HDD، ایران) به‌عنوان نسخهٔ پایدار و قابل‌اتوماسیون + باکت رایگان ۵ گیگ آروان برای بکاپ دیتابیس/متادیتا/کاورهای سبک.
3. **لایهٔ سرد (Cold/DR):** سه اکانت upload.am (۱۰۰ + ۱۲۵ + ۱۰۰ = ۳۲۵ GiB مجموع) برای نسخه‌های رمزنگاری‌شده و خارج از سرور.

CDN.ir فقط برای مسیرهای **بدون Query String** و فایل‌های **تغییرناپذیر** استفاده می‌شود. سایت، API و هر endpoint دارای `?query` روی مبدأ `m.kanzhe.ir` می‌ماند.
هیچ پخش زنده‌ای مستقیماً از آبجکت استوریج پارس‌پک یا upload.am انجام نمی‌شود.

---

## ۲. وضعیت فعلی پروژه (مبنای تغییرات)

### آنچه امروز وجود دارد

- **API:** Fastify + Prisma + PostgreSQL در `apps/api`.
- **وب:** Next.js 15 در `apps/web` (RTL/فارسی، `apps/web/app/media-routing.ts`).
- **موبایل:** Expo/RN در `apps/mobile` (`apps/mobile/src/config.ts` و `usePlayback.ts`).
- **مدل صوت:**
  - `Track.streamUrl` یا آدرس upstream خارجی است، یا `/api/v1/media/<slug>` برای فایل لوکال، یا `/api/v1/discover/...` برای resolver.
  - `Track.sourceUrl` برای ایمپورت لوکال مسیر فایل داخل `KANZHE_IMPORT_DIR`/`KANZHE_IMPORT_ROOT` است.
  - `TrackVariant` برای نردبان کیفیت (`TrackVariant.url`) وجود دارد.
  - کاورها در `apps/api/src/covers.ts` به `.media/covers` (یا `KANZHE_COVER_DIR`) آینه می‌شوند و با `/api/v1/covers/<hash>.<ext>` سرو می‌شوند.
- **پخش:**
  - `apps/api/src/stream.ts`: مسیر `/api/v1/stream/:trackId` فایل لوکال را با Range سرو می‌کند، remote را با `safeFetch`/relay پروکسی می‌کند و برای resolverها hop داخلی دارد.
  - `Cache-Control` پیش‌فرض استریم remote: `public, max-age=3600` (برای فایل‌های لوکال هدر کش اختصاصی در `media-file.ts` نیست).
  - `apps/api/src/audio-cache.ts`: کش دیسک محلی با سقف `KANZHE_AUDIO_CACHE_MAX_MB=4096`.
  - `STREAM_CDN_URL` (در `apps/api/src/config.ts` و `/config`) فقط پایهٔ URL برای `/api/v1/stream/:id` است؛ نه URL مستقیم فایل.
  - `mediaRouting` فقط `mode: proxy|direct` و `hosts` را نگه می‌دارد.
- **پشتیبان‌گیری:**
  - `apps/api/src/backup.ts`: اسنپ‌شات JSON رمزنگاری‌شده از جداول.
  - `scripts/backup.sh`: `pg_dump` فشرده روی همان سرور.
  - `scripts/offsite-backup.mjs`: رمزنگاری AES-256-GCM + مانیفست + تأیید رمزگشایی، ولی مقصد فقط پوشهٔ لوکال/مانت است، نه S3.
- **EU relay:** `deploy/eu-relay/` با `EU_RELAY_URL`/`EU_RELAY_SECRET` برای yt-dlp، کاورها و upstreamهای مسدود.
- **بدون درایور S3 یا FTP:** هیچ کد ذخیره‌سازی object storage یا هاست دانلود هنوز وجود ندارد.

### وضعیت تأییدشدهٔ CDN.ir (سرویس `jmo`، شناسه `13354`)

- مبدأ: `https://m.kanzhe.ir`؛ آدرس: `https://jmo.425015.ir.cdn.ir`؛ پلن رایگان.
- چهار سرویس فعال رایگان: `cdn` (kanzhe.ir)، `dl` (dl2.kanzhe.ir)، `jmo` (m.kanzhe.ir)، `eu` (eu.kanzhe.ir).
- `jmo` با `302` به `edge12`/`edge14.425015.ir.cdn.ir` هدایت می‌شود.
- `/api/v1/health`، `/downloads/kanzhe-mobile.apk` و `/api/v1/stream/:id` با Range پاسخ ۲۰۶ می‌دهند و کش `Age` افزایش می‌یابد.
- کاورها با `Cache-Control: public, max-age=31536000, immutable` کش می‌شوند.
- CORS فقط برای Originهای مجاز در API (مثل `https://m.kanzhe.ir`) برمی‌گردد؛ `jmo...` و `edge...` هدر `Access-Control-Allow-Origin` نمی‌گیرند.
- **Query String در پلن رایگان حذف می‌شود** (`query_string_handling = DROP`). تست: `discover/search?q=baran` از CDN → ۴۰۰، مستقیم از مبدأ → ۲۰۰.
- Log/Push/Purge/Origin Shield و تنظیمات کش در پلن رایگان قفل است؛ TTL تابع `Cache-Control` مبدأ است.
- گزارش ترافیک و درآمدزایی در پنل رایگان ناقص/دیربه‌روز است؛ درآمد فعلاً نمادین است و نباید روی آن حساب کرد.

### ریسک‌های فوری شناسایی‌شده

1. **حذف Query در CDN:** هیچ URL دارای query نباید از CDN سرو شود. این شامل `?variant=` در `streamProxyUrl`، `?quality=`، جستجو و وبهوک‌هاست. اگر `?variant=v2` حذف شود، ممکن است نسخهٔ پیش‌فرض به‌جای variant سرو شود.
2. **CORS:** اگر سایت از دامنهٔ CDN یا دامنهٔ دیگری API را صدا بزند، باید در `CORS_ORIGINS` باشد؛ فایل‌های استاتیک هاست دانلود هم باید هدر CORS برای Originهای وب برگردانند.
3. **کش شدن پاسخ‌های خصوصی/احراز‌هویت‌شده:** باید تست شود که CDN پاسخ‌های API با `Authorization`/کوکی را عمومی کش نمی‌کند. تا اثبات نشدن، API خصوصی از CDN سرو نشود.
4. **نبود Purge:** چون کش قابل پاک‌کردن نیست، نام فایل‌های قابل‌کش باید محتوامحور/نسخه‌دار باشد (`<sha256>`)، هرگز فایل ثابت را با محتوای جدید بازنویسی نکنیم.
5. **پشتیبان نداشتن هاست دانلود:** طبق مستندات پارس‌پک، هاست دانلود نسخهٔ پشتیبان ندارد؛ کپی مرجع در S3/upload.am الزامی است.
6. **FTP-only بودن هاست دانلود:** آپلود فقط FTP/FTPS است، نه S3/API فایل؛ نیاز به worker، retry، فایل موقت + rename و محدودیت هم‌زمانی دارد.
7. **پهنای باند ۸۰۰GB:** نسبت حجم به پهنای باند ۱:۴ است، نه ۱:۱۰. این برای شروع کافی است ولی برای سرویس عمومی پرمصرف زود به سقف می‌خورد؛ خرید پهنای باند اضافه فقط بعد از دو ماه اندازه‌گیری و با محاسبهٔ هزینهٔ هر GB انجام شود. آپلود اولیهٔ ۲۰۰GB هم اگر جزو همین سهمیه باشد، ۲۵٪ ماه اول را می‌بلعد.
8. **سهمیه و نسبت ترافیک:** شرایط دقیق ۸۰۰GB (ماهانه/دوره‌ای، داخلی/خارجی، احتساب آپلود و CDN pull) و قیمت پهنای باند اضافه باید از پشتیبانی پارس‌پک کتبی گرفته شود.

---

## ۳. معماری هدف

```
                        مرورگر وب / اپ موبایل / دسکتاپ
                                      │
              ┌───────────────────────┼────────────────────────┐
              │                       │                        │
        API/دیتا و سایت          صوت آرشیوی (Hot)        صوت remote/resolver
              │                       │                        │
              ▼                       ▼                        ▼
      https://m.kanzhe.ir     CDN.ir رایگان (dl)        /api/v1/stream/:id
      (Fastify + Next)       dl.843445.ir.cdn.ir       (پروکسی/کش/CDN jmo)
              │                       │                        │
              │                       ▼                        ▼
              │               dl2.kanzhe.ir               سرور ایران + EU relay
              │            هاست دانلود پارس‌پک 200GB
              │                 (SSD، FTP-only)
              │
       ┌──────┴─────────────────────────────┐
       ▼                                    ▼
ParsPack Cloud Storage (S3)          ArvanCloud Object Storage (5GB)
HDD 100/200GB ایران                  بکاپ DB/JSON/متادیتا/کاور سبک
- Master آرشیو صوت و کاورها
- منبع بازسازی Hot
       │
       ▼
سه اکانت upload.am (100 + 125 + 100 GiB)
- کپی رمزنگاری‌شدهٔ سرد (AES-256-GCM)
- فقط DR، بدون پخش زنده؛ فایل‌ها < 5GiB
```

### قاعدهٔ مسیریابی

- **API، جستجو، auth، ادمین، وبهوک:** فقط `https://m.kanzhe.ir` (یا origin سرور). هرگز از CDN.
- **فایل صوتی آرشیوی (Hot):** URL مستقیم روی `dl.843445.ir.cdn.ir` (یا `dl2.kanzhe.ir` در صورت مشکل ۳۰۲/CORS). بدون query؛ نام فایل content-addressed و `immutable`.
- **ترک‌های remote/resolver (Spotify/YouTube/Audius/...):** همان `/api/v1/stream/:id` فعلی روی مبدأ؛ در صورت استفاده از CDN فقط برای پاسخ‌های کش‌پذیر و بدون query. نسخه‌ها/variantها نباید query داشته باشند یا باید از مسیر مستقیم Hot بروند.
- **کاورها:** در گام اول همان `/api/v1/covers/...` روی مبدأ/CDN موجود؛ نسخهٔ مرجع در آروان/پارس‌پک S3 نگهداری می‌شود. در صورت مهاجرت به دامنهٔ CDN، content-hash و immutable حفظ می‌شود.
- **فایل‌های APK/دانلود:** `/downloads/*` روی مبدأ/سرویس `dl` با نام نسخه‌دار.

---

## ۴. نقش سرویس‌ها و تصمیم‌های خرید

### ۴-۱. آنچه الان داری (یا در حال تهیه است)

| منبع | نقش در طرح | نکته |
|---|---|---|
| هاست دانلود ۲۰۰GB پارس‌پک | لایهٔ Hot پخش مستقیم | SSD، FTP-only، DirectAdmin، بدون بکاپ؛ **۸۰۰GB پهنای باند ماهانه** (تأیید شد ماهانه است؛ شرایط دقیق ترافیک/CDN pull را از پشتیبانی بگیر) |
| سه اکانت upload.am (100/125/100 GiB) | کپی سرد/DR | فقط فایل رمزنگاری‌شده؛ برای پخش استفاده نشود؛ API آن تست و تأیید شد؛ سقف هر فایل ۵GiB |
| ArvanCloud Object Storage 5GB رایگان | بکاپ DB/JSON، متادیتا، کاورهای کوچک | S3-compatible؛ فعلاً نیازی به شارژ نیست |
| CDN.ir رایگان (`jmo`, `dl`, ...) | CDN پخش/دانلود بدون query | فعلاً پلن پایه نخر |
| سرور ایران `m.kanzhe.ir` | API/Web/DB/هماهنگی | دیسک محلی را از صوت خالی نگه دار |
| EU relay | دسترسی به upstream و yt-dlp | برای پخش آرشیوی Hot استفاده نمی‌شود |

### ۴-۲. خرید پیشنهادی همین حالا

1. **هاست دانلود ۲۰۰GB پارس‌پک — ماهانه**
   - حدود **۴۰۳٬۲۰۰ تومان/ماه** (قبل از خرید در پنل تأیید کن؛ سالانه قبلاً حدود ۳٬۹۱۹٬۱۰۴ تومان اعلام شده).
   - **۸۰۰GB پهنای باند ماهانه** همراه آن است؛ فعلاً پهنای باند اضافه نخر (جزئیات در §۴-۷).
   - ماهانه بخر؛ بعد از تست FTP/CDN/CORS/Range و مصرف یک ماهه تصمیم سالانه بگیر.
2. **ParsPack Cloud Storage — HDD ایران — پیشنهاد جدی برای خرید**
   - قیمت طبق صفحهٔ رسمی پارس‌پک (۲۰۲۶-۱۲-۲۰):
     - **HDD ایران ۱۰۰GB:** ماهانه **۲۰۰٬۰۰۰ تومان**؛ سالانه **۱٬۹۴۴٬۰۰۰ تومان** (معادل ~۱۶۲٬۰۰۰/ماه).
     - **HDD ایران ۲۰۰GB:** ماهانه **۴۰۰٬۰۰۰ تومان**؛ سالانه **۳٬۸۸۸٬۰۰۰ تومان** (معادل ~۳۲۴٬۰۰۰/ماه).
     - SSD ایران ۱۰۰GB: ماهانه ۶۰۰٬۰۰۰ تومان (نخر؛ برای master/backup لازم نیست).
     - HDD اروپا هم ۱۰۰GB ماهانه ۲۰۰٬۰۰۰ تومان است ولی برای ترافیک داخلی ایران، ایران را انتخاب کن.
   - **توصیه:** اگر بودجه اجازه می‌دهد **HDD ایران ۱۰۰GB ماهانه** (۲۰۰هزار تومان) را الان بخر تا لایهٔ master، بکاپ DB/کاور و اتوماسیون S3 از روز اول درست باشد. اگر می‌خواهی از همان ابتدا کل ۲۰۰GB هاست دانلود را آینه کنی، ۲۰۰GB ماهانه (۴۰۰هزار تومان). بعد از یک ماه تست، سالانه بگیر (۱۹٪ ارزان‌تر).
   - **هرگز از این فضا برای پخش زنده استفاده نکن**؛ فقط master/backup/بازسازی.

### ۴-۳. خریدهایی که فعلاً لازم نیست

- **CDN.ir پایه:** ۹٬۰۰۰٬۰۰۰ ریال (۹۰۰٬۰۰۰ تومان)/ماه — فعلاً نخر. تا وقتی ترافیک واقعی و نیاز به Log/Purge مشخص نشده، رایگان کافی است. پلن پیشرفته ۹۰٬۰۰۰٬۰۰۰ ریال/ماه هم فعلاً بی‌معنی است.
- **SSD آبجکت استوریج پارس‌پک:** ۶۰۰٬۰۰۰ تومان/ماه برای ۱۰۰GB — برای master/backup توجیه ندارد.
- **سرور جدید:** نیازی نیست؛ EU relay و سرور ایران را داری.
- **اروپا آبجکت استوریج:** برای DR خارجی می‌توانی بعداً بررسی کنی، ولی upload.am فعلاً نقش کپی سرد خارجی را دارد.

### ۴-۴. آروان: چقدر شارژ کنم؟

- **فعلاً صفر.** ۵ گیگ رایگان برای بکاپ‌های رمزنگاری‌شدهٔ دیتابیس + JSON + متادیتا + بخشی از کاورها کافی است.
- ۵GB تقریباً چند ده هزار کاور ۱۰۰–۲۰۰ کیلوبایتی (حدود ۳–۴GB) یا سال‌ها بکاپ دیتابیس سبک را نگه می‌دارد.
- اگر مصرف از **۴GB** گذشت یا خواستی کاورها/آرشیو را کامل‌تر روی آروان ببری، اول **۵۰۰٬۰۰۰ تا ۱٬۰۰۰٬۰۰۰ تومان** کیف پول را شارژ کن و نرخ ذخیره‌سازی/ترافیک پنل را ببین. به‌محض این‌که فاکتور مصرف واقعی مشخص شد، شارژ را متناسب کن.
- **برای استریم صوت روی آروان حساب را شارژ نکن:** ترافیک خروجی صوت سریع هزینه‌ساز می‌شود و نقش آروان در این طرح فقط بکاپ/متادیتای سبک است.

### ۴-۵. جمع هزینهٔ پیشنهادی شروع

| مورد | دوره | هزینه |
|---|---|---|
| هاست دانلود ۲۰۰GB پارس‌پک | ماهانه | ~۴۰۳٬۲۰۰ تومان |
| فضای ابری HDD ایران ۱۰۰GB | ماهانه | ۲۰۰٬۰۰۰ تومان |
| آروان ۵GB | رایگان | ۰ |
| upload.am × ۳ | موجود | ۰ |
| CDN.ir | رایگان | ۰ |
| **جمع ماه اول** | | **~۶۰۳٬۲۰۰ تومان** |

اگر فعلاً فقط هاست دانلود را بگیری و آبجکت استوریج را یک ماه عقب بیندازی، شروع ~۴۰۳٬۲۰۰ تومان است؛ ولی توصیه من این است که آبجکت استوریج ۱۰۰GB را از همان اول بگیری تا از روز اول backup/restore واقعی داشته باشی. سالانه کردن بعد از تست یک‌ماهه.

### ۴-۶. Object Versioning: فعال شود یا نه؟

**تصمیم: برای باکت صوتی Hot/Master فعال نکن.**

دلیل:
- نام‌گذاری این طرح content-addressed است (`audio/<sha256>.<ext>`). هر فایل جدید یک کلید جدید دارد و هیچ‌وقت فایل قبلی را با همان نام بازنویسی نمی‌کنیم؛ پس Versioning برای صوت تقریباً هیچ چیز مفیدی اضافه نمی‌کند و فقط فضای باکت را چند برابر مصرف می‌کند.
- با Versioning، هر بازنویسی/حذف یک نسخهٔ قبلی نگه می‌دارد؛ روی باکت ۱۰۰/۲۰۰GB خیلی زود فضا پر می‌شود و هزینهٔ ذخیره‌سازی بالا می‌رود.
- Versioning جای بکاپ نیست: نسخه‌ها همان Provider/Account هستند؛ اگر حساب/باکت حذف یا compromised شود، نسخه‌ها هم در خطرند. کپی سرد در upload.am و مانیفست/hash نقش بکاپ واقعی را دارند.

**کجا ممکن است منطقی باشد؟**
- فقط یک باکت کوچک و حیاتی (مثلاً `meta`/`config`/آخرین DB dump) که همان کلید را عمداً بازنویسی می‌کند.
- در آن صورت هم باید Lifecycle برای حذف نسخه‌های غیرجاری بعد از ۷ تا ۳۰ روز تنظیم شود؛ اگر پارس‌پک Lifecycle را پشتیبانی نمی‌کند، Versioning را روشن نکن چون مصرف فضا بی‌سقف می‌شود.
- برای محافظت در برابر حذف تصادفی/باج‌افزار، ترکیب «Versioning + Object Lock (اگر پشتیبانی شود) + کپی offsite» بهتر از Versioning تنهاست.

**جایگزین پیشنهادی برای صوت:** کلید محتوامحور + مانیفست sha256 + کپی Master در S3 + کپی سرد رمزنگاری‌شده در upload.am. این همان ۳-۲-۱ backup است و به Versioning نیاز ندارد.

### ۴-۷. پهنای باند ۸۰۰GB و خرید اضافه

- ۲۰۰GB فضا با **۸۰۰GB پهنای باند ماهانه** (تأییدشده) یعنی نسبت **۱:۴**؛ برای شروع و تست کافی است، ولی برای آرشیو عمومی بزرگ و دانلود انبوه کافی نیست.
- برآورد سرانگشتی: با ۳۲۰kbps هر ساعت گوش دادن ≈ ۱۴۴MB؛ ۸۰۰GB ≈ ۵٬۵۰۰ ساعت گوش دادن در ماه (حدود ۱۸۰ ساعت در روز). با ۱۹۲kbps ≈ ۹٬۳۰۰ ساعت. با کش CDN، ظرفیت مؤثر بیشتر می‌شود، ولی اولین درخواست هر فایل در هر POP از مبدأ می‌آید.
- **الان پهنای باند اضافه نخر.** اول دو ماه مصرف واقعی را ببین (پنل هاست + گزارش CDN؛ توجه کن گزارش رایگان CDN فعلاً ناقص است). اگر دو ماه پیاپی مصرف از ۷۰–۸۰٪ گذشت، کوچک‌ترین بستهٔ اضافه را بخر و هزینهٔ هر GB را با ارتقای پلن مقایسه کن.
- آپلود اولیهٔ آرشیو (تا ۲۰۰GB) ممکن است بخش زیادی از سهمیهٔ ماه اول را مصرف کند؛ از پشتیبانی بپرس آیا آپلود FTP جزو ۸۰۰GB است و آیا برای مهاجرت اولیه تخفیف/ترافیک داخلی رایگان می‌دهد. اگر آپلود حساب می‌شود، مهاجرت را در دو مرحله (مثلاً ۵۰GB اول، سپس بقیه) انجام بده.
- برای کاهش مصرف: پیش‌فرض پخش را ۱۲۸/۱۹۲kbps کن، ۳۲۰ را فقط با انتخاب کاربر بده، دانلود کامل را محدود/احراز هویت‌شده کن، و روی `/audio/*` هدر `Cache-Control: public, max-age=31536000, immutable` بگذار تا CDN تا جای ممکن از کش سرو کند.
- سؤال‌های الزامی از پارس‌پک: ۸۰۰GB ماهانه است یا برای کل دوره؟ ترافیک داخلی/خارجی جدا؟ آپلود و CDN pull جزو آن است؟ قیمت هر GB اضافه و شرایط FUP چیست؟

---

## ۴-۸. وضعیت لحظه‌ای زیرساخت (بررسی ۲۰۲۶-۱۲-۲۰)

این بخش فقط واقعیت‌های غیرحساس را ثبت می‌کند؛ کلیدها و رمزها جای دیگری می‌مانند.

- `m.kanzhe.ir` و `eu.kanzhe.ir` پاسخ می‌دهند و `eu.729406.ir.cdn.ir` سالم است.
- **DNS دامنهٔ هاست دانلود درست است:** NSهای authoritative و هر سه رزولوور عمومی (`1.1.1.1`، `8.8.8.8`، `9.9.9.9`) اکنون برای `dl2.kanzhe.ir` مقدار `194.147.142.36` را با TTL 3600 برمی‌گردانند. اگر روی دستگاهی هنوز IP قدیم (`193.151.152.85`) دیده می‌شود، فقط کش DNS محلی/systemd-resolved است و باید flush شود یا با `dig @1.1.1.1 dl2.kanzhe.ir` تست شود. پینگ نگرفتن هم می‌تواند به دلیل فیلتر ICMP روی هاست باشد و دلیل بر بد بودن DNS نیست.
- **مشکل مسدودکنندهٔ Hot (سمت هاست، نه DNS):** روی هاست دانلود در مسیر FTP فقط دامنهٔ پیش‌فرض `pz26336.parspack.net` وجود دارد و پوشهٔ `domains/dl2.kanzhe.ir` ساخته نشده است. درخواست HTTP با Host `dl2.kanzhe.ir` به IP `194.147.142.36` پاسخ `403` می‌دهد، گواهی TLS فعلی دامنهٔ پیش‌فرض/منقضی `*.cloudydl.com` است و `https://dl.843445.ir.cdn.ir/` هنوز **502 Next Hop Connection Failed** می‌دهد.
- **آخرین بررسی (۲۰۲۶-۱۲-۲۰ شب):** DNS روی هر سه رزولوور عمومی به `194.147.142.36` رسیده است، ولی همچنان درخواست مستقیم HTTP/HTTPS با Host `dl2.kanzhe.ir` روی `194.147.142.36` پاسخ **403** می‌دهد، گواهی TLS همان گواهی منقضی `*.cloudydl.com` (تا ۲۰۲۳) است و `https://dl.843445.ir.cdn.ir/` هنوز **502 Next Hop Connection Failed** می‌دهد. پس مشکل DNS نیست و کاملاً سمت پنل هاست (افزودن دامنه + SSL) است.
- **اقدام لازم قبل از فاز ۲:** افزودن دامنهٔ `dl2.kanzhe.ir` در DirectAdmin/پارس‌پک (یا درخواست از پشتیبانی برای افزودن/تغییر دامنهٔ اصلی)، صدور SSL معتبر (Let's Encrypt)، سپس تست `https://dl2.kanzhe.ir/` و `https://dl.843445.ir.cdn.ir/` (Range/CORS/Age). تا آن زمان کد باید با درایور mock/local قابل توسعه و تست باشد.
- ورود FTP دامنهٔ هاست دانلود موفق است (ProFTPD) و FTPS صریح (PORT 21) پشتیبانی می‌شود؛ مسیر `public_html` به `domains/pz26336.parspack.net/public_html` لینک است.
- **ParsPack Cloud Storage — تأییدشده:** Endpoint `https://c388443.parspack.net`، نام باکت `c388443`؛ کلیدها معتبرند. تست واقعی `PUT`، `GET` امضاشده و `DELETE` موفق بود و `GET` عمومی `403` (باکت خصوصی) است. باکت خالی است. دسترسی **path-style** (`/c388443/<key>`) کار می‌کند؛ در تنظیمات S3 از endpoint بالا + bucket `c388443` + `forcePathStyle=true` استفاده شود. Region در تست هم با `us-east-1` و هم `ir-thr-at1` پذیرفته شد؛ `us-east-1` را پیش‌فرض بگذار. این endpoint یک endpoint سطح حساب است، نه دامنهٔ اختصاصی باکت، و نباید به آن ساب‌دامین وصل شود.
- **ArvanCloud S3 — تأییدشده:** باکت `kanzhe-meta-backup` در منطقهٔ ایران مرکز (`ir-thr-at1` / endpoint `https://s3.ir-central1.arvanstorage.ir`)؛ کلیدها معتبرند. تست واقعی `PUT`، `GET` امضاشده و `DELETE` موفق بود و `GET` عمومی `403` (خصوصی) است. باکت خالی است. آدرس موجود در `مخزن رمز محرمانهٔ بیرون از مخزن` به‌صورت virtual-hosted (`kanzhe-meta-backup.s3.ir-central1.arvanstorage.ir`) هم کار می‌کند، ولی برای SDK بهتر است `endpoint=https://s3.ir-central1.arvanstorage.ir` + `bucket=kanzhe-meta-backup` (و در صورت نیاز path-style) ثبت شود. CORS/دامنهٔ عمومی لازم نیست چون آپلود/بازیابی سرور-به-سرور است.
- **upload.am — تأییدشده:** هر سه کلید API در `مخزن رمز محرمانهٔ بیرون از مخزن` معتبرند و `GET /api/v1/me` و لیست فایل‌ها پاسخ می‌دهند:
  - `acc1`: ۱۰۰ GiB سهمیه، مصرف ۰.
  - `acc2`: ۱۲۵ GiB سهمیه، مصرف ۵ بایت (یک فایل تست کوچک موجود)، توکن‌ها ۲/۲ پر.
  - `acc3`: ۱۰۰ GiB سهمیه، مصرف ۰.
  - جمع: ۳۲۵ GiB. پلن Free هر سه: حداکثر حجم هر فایل **۵ GiB**، حداکثر ۱۰ آپلود هم‌زمان، فیلد `retention_days: 180` (باید معنی حذف خودکار یا محدودیت لینک بودنش از پشتیبانی تأیید شود).
  - API آن REST با `Authorization: Bearer <token>` و آپلود presigned S3 است: `POST /api/v1/upload/token` → `PUT` به `upload_url` → `POST /api/v1/upload/confirm` (برای فایل‌های بزرگ‌تر: `upload/multipart/create`، `sign-part`، `complete`). مستندات: `https://upload.am/docs/api`. این سرویس S3-compatible با دسترسی مستقیم باکت نیست؛ درایور Cold باید REST adapter باشد. فایل‌های بکاپ بزرگ‌تر از ۵GiB باید تکه‌تکه شوند و `sha256` در confirm ارسال شود.
- **تصمیم: هیچ‌کدام از دو S3 و upload.am دامنهٔ عمومی/ساب‌دامین اختصاصی نمی‌گیرند؛ همه خصوصی و سرور-به-سرور می‌مانند.**
## ۴-۹. ممیزی و پاک‌سازی دیسک سرور ایران (۲۰۲۶-۱۲-۲۰)

سرور ایران ۵۷GB فضای ریشه دارد (`/dev/mapper/ubuntu--vg-ubuntu--lv`)، حدود ۵۰GB پر و تنها ~۴GB آزاد است. **خود سایت/اپلیکیشن کوچک است** (کد حدود ۶۲۲MB و دیتابیس حدود ۳۲۳MB)؛ پرشدگی از بکاپ‌ها، ایمیج‌ها، کش و فایل‌های موقت است:

| منبع | حجم | توضیح |
|---|---:|---|
| `/music/backups` | ~۱۸GB | ۳۵ اسنپ‌شات `source-*.tgz` حدود ۴۹۷MB هرکدام + ۳۵ دامپ DB ~۱۲MB. `scripts/deploy.sh` هر دیپلوی یکی می‌سازد و هیچ‌وقت قدیمی‌ها را پاک نمی‌کرد؛ چون `apps/api/imports` (~۵۰۰MB) هم داخل tar می‌رفت. |
| `/var/lib/containerd` | ~۱۸GB | اسنپ‌شات‌ها/لایه‌های ایمیج‌های قدیمی (Docker با containerd snapshotter). |
| Docker build cache | ~۱۰GB | کش build که قابل پاک‌سازی است (`docker builder prune -af`). |
| `music_media_cache` volume | ~۶.۶GB | ۲۸٬۹۱۰ فایل کش صوت؛ پیش‌فرض compose روی prod ۶۱۴۴MB بود (باید ۱۰۲۴MB شود و آرشیو Hot اصلاً کش نشود). |
| Docker images | ~۱۸.۵GB | ۱۲ ایمیج شامل ۴ ست `kanzhe-known-good-*` (~۱۰.۸GB) و ایمیج‌های migrate/قدیمی. |
| `/music/downloads` | ~۵۷۸MB | فایل‌های APK/دانلود که باید به هاست دانلود/CDN منتقل شوند. |
| `/music/apps/api/imports` | ~۵۰۲MB | شامل ۴۴ پوشهٔ موقت `.measure-*`؛ باید پاک/به Hot منتقل شود. |
| `/music/releases` | ~۲۰۷MB | ۳۱ نسخهٔ staging قدیمی. |
| `/var/log` / journal | ~۳۱۰MB | journal حدود ۱۷۰MB. |
| `/swap.img` | ۲GB | swap؛ دست نزن. |

### پاک‌سازی امن پیشنهادی (بعد از تأیید کاربر)

1. **بکاپ‌ها:** فقط ۲–۳ استمپ آخر `source/db/manifest` را نگه دار (حدود ۱–۱.۵GB)؛ بقیه (~۱۶.۵GB) حذف یا قبل از حذف به S3/upload.am منتقل شود. `scripts/deploy.sh` اصلاح شد تا از این به بعد فقط ۳ استمپ آخر را نگه دارد و `apps/api/imports` را در tar نیاورد.
2. **Docker:** `docker builder prune -af` (کش build)؛ حذف ایمیج‌های known-good قدیمی‌تر و نگه‌داشتن جدیدترین (یا `docker image prune -a` اگر پنجرهٔ rollback لازم نیست)؛ ایمیج‌های در حال اجرا (`music-api`، `music-web`، `postgres`) و volume دیتابیس دست نخورند. **هرگز `docker volume prune` یا `docker system prune --volumes` اجرا نشود.**
3. **کش صوت:** volume `music_media_cache` (~۶.۶GB) پاک شود؛ سپس `KANZHE_AUDIO_CACHE_MAX_MB=1024` (در composeهای prod/remote اعمال شد) و در آینده کش فقط برای ترک‌های resolver/remote باشد نه آرشیو Hot.
4. **موقت‌ها:** پوشه‌های `.measure-*` قدیمی در `imports` (حدود ۵۰۰MB)، `releases` قدیمی، و `downloads` قدیمی پاک/منتقل شوند.
5. **لاگ‌ها:** `journalctl --vacuum-size=100M` و `apt-get clean` (~۵۰۰MB).

**نتیجهٔ پاک‌سازی انجام‌شده (۲۰۲۶-۱۲-۲۰ شب):** مصرف دیسک از **~۵۰GB / ۹۳٪** به **۲۰GB / ۳۷٪** رسید و حدود **۳۵GB** آزاد شد؛ سرویس‌ها (web/api/postgres) سالم و `readyz` ok هستند.

- بکاپ‌های `/music/backups`: فقط ۲ استمپ آخر `source` (~۵۰۰MB هرکدام) + ۵ دامپ DB آخر + ۲ manifest نگه داشته شد (مجموع ~۱.۱GB)؛ بقیه ~۱۷GB حذف شد.
- `docker builder prune -af`: ~۷.۳GB کش آزاد شد؛ کش فعال باقی‌مانده ~۳GB است و دست‌نخورده ماند.
- known-goodهای قدیمی حذف شدند و فقط ۲ استمپ آخر (چهار ایمیج) ماند؛ ۴ ایمیج/تگ قدیمی حذف شد.
- کش صوت `audio-cache` (~۴.۲GB) خالی شد؛ `covers` (~۲.۵GB) نگه داشته شد چون کاورهای واقعی سایت است و نباید پاک شود. سقف کش صوت در compose به ۱۰۲۴MB کاهش یافت.
- ۴۴ پوشهٔ موقت `.measure-*` در `imports` (~۵۰۲MB) پاک شد.
- `releases` از ۳۱ به ۳ نسخهٔ آخر کاهش یافت (~۱۸۰MB آزاد شد).
- فایل‌های قدیمی APK در `/music/downloads` (نسخه‌های ۰٫۱٫۵ تا ۰٫۹٫۳۸ و AAB) حذف شدند؛ فقط نسخهٔ جاری `0.9.39` (هم نام‌های نسخه‌دار `kanzhe-mobile-112-0.9.39-*.apk` که `release.json` به آن‌ها اشاره دارد و هم aliasهای `kanzhe-mobile*.apk`) و `release.json` ماندند (~۱۹۰MB).
- تارهای قدیمی `kanzhe-deploy-*` در `/root` (به‌جز آخرین استمپ) حذف شدند.
- ژورنال سیستم تا ۱۰۰MB خلوت شد و کش apt پاک شد.
- **نکتهٔ مهم:** در `/music/downloads` فایل‌های نسخه‌دار `kanzhe-mobile-112-0.9.39-arm64.apk`، `-v7a.apk` و `-universal.apk` باید حتماً بمانند چون `release.json` و لینک‌های دانلود سایت به همان نام‌ها اشاره می‌کنند؛ aliasهای بدون نسخه کافی نیستند.

سرور ایران فقط باید میزبان Next.js/Fastify/Postgres/Caddy باشد؛ آرشیو، کش، دانلود و بکاپ‌ها روی هاست دانلود/S3/upload.am بمانند. تغییرات `scripts/deploy.sh` و `docker-compose*.yml` در مخزن انجام شده ولی هنوز دیپلوی نشده‌اند؛ بعد از دیپلوی بعدی، نگهداری خودکار ۳ استمپ آخر فعال می‌شود.

**دربارهٔ پروژه‌های تستی:** این سرور production است و نباید پروژهٔ تستی روی آن اجرا شود. سرور اروپا هم فقط ۹.۴GB دیسک و ۱GB RAM دارد و مناسب تست نیست. برای ۱–۲ پروژهٔ تستی بعد از پاک‌سازی یا از سیستم محلی استفاده کن یا یک VPS تست کوچک جدا بگیر؛ اگر ناچار به استفاده از همین سرور هستی، فقط یکی‌یکی، با Docker compose جدا، سهمیهٔ دیسک سخت‌گیرانه و بدون ذخیرهٔ مدیا، و بعد از تست حذفش کن.

---

## ۵. اطلاعات و دسترسی‌هایی که باید برای پیاده‌سازی آماده کنی

این‌ها را در چت نگذار؛ در `.env` سرور یا فایل محرمانهٔ محلی بگذار و فقط نام متغیرها را به ایجنت بده.

### هاست دانلود پارس‌پک
- آدرس FTP/FTPS، پورت، نام کاربری، رمز
- دامنهٔ عمومی (مثلاً `dl2.kanzhe.ir`) و IP مقصد
- مسیر ریشهٔ آپلود (`public_html` یا مسیر اختصاصی)
- تأیید فعال بودن SSL (Let's Encrypt) روی دامنه
- خروجی پشتیبانی از: نسبت ۱:۱۰، ترافیک بین‌المللی، محدودیت تعداد فایل/اینود، سرعت آپلود از سرور ایران
- تنظیم `.htaccess` برای `Cache-Control: public, max-age=31536000, immutable` روی `/audio/`، هدر CORS برای `https://m.kanzhe.ir` (و دامنه‌های مجاز دیگر)، بستن ایندکس پوشه‌ها

### ParsPack Cloud Storage (S3)
- Endpoint/Region، نام باکت، Access Key، Secret Key
- Path-style یا virtual-hosted-style
- پشتیبانی از CORS/Public URL یا محدود به سرور ایران
- نام و پلن دقیق (HDD ایران ۱۰۰/۲۰۰GB)

### ArvanCloud Object Storage
- Endpoint/Region (معمولاً `ir-thr-at1`)، نام باکت، Access Key، Secret Key
- تنظیم CORS/دسترسی عمومی برای کاورها در صورت نیاز
- بررسی سهمیهٔ ۵GB و وضعیت ترافیک رایگان

### upload.am (×۳)
- روش دسترسی: REST API با توکن Bearer (تأییدشده)، آپلود presigned S3؛ endpoint پایه `https://upload.am/api/v1`
- توکن‌ها: `acc1` (100GiB)، `acc2` (125GiB)، `acc3` (100GiB) — همگی در `مخزن رمز محرمانهٔ بیرون از مخزن`
- محدودیت‌ها: حداکثر ۵GiB برای هر فایل (چانک‌بندی لازم است)، ۱۰ آپلود موازی، `retention_days=180` در پلن Free (از پشتیبانی تأیید شود)
- سیاست نگهداری/حذف فایل و پهنای باند دانلود/بازیابی را از پشتیبانی بپرس

### سرور ایران / CDN
- `.env` فعلی سرور (متغیرها بدون مقدار در چت): `CORS_ORIGINS`، `STREAM_CDN_URL`، `KANZHE_IMPORT_DIR`، `KANZHE_COVER_DIR`، `KANZHE_AUDIO_CACHE`، `KANZHE_BACKUP_KEY`، `KANZHE_OFFSITE_*`
- وضعیت فضای دیسک سرور و مسیر بکاپ
- در پنل CDN.ir: سرویس `dl` (origin `https://dl2.kanzhe.ir`) را با تست Range/CORS بررسی کنیم؛ اگر `dl` هنوز به هاست دانلود وصل نیست، DNS/SSL آن را تنظیم کن
- تصمیم دربارهٔ دامنهٔ نهایی پخش: `https://dl.843445.ir.cdn.ir` (با ۳۰۲ لبه) یا `https://dl2.kanzhe.ir` مستقیم (بعد از تست)

---

## ۶. نقشهٔ راه پیاده‌سازی

### فاز ۰ — تثبیت و رفع ریسک‌ها (اولویت اول، بدون خرید هم قابل شروع)

- [ ] تست امنیتی CDN: درخواست با `Authorization` به یک endpoint خصوصی از پشت `jmo/dl`؛ اطمینان از `private/no-store` یا عدم کش عمومی. تا نتیجه، هیچ API خصوصی از CDN سرو نشود.
- [ ] اطمینان از این‌که `STREAM_CDN_URL` / `mediaRouting` فقط روی مسیرهای بدون query اعمال می‌شود؛ مسیر variant را از query به path تغییر بده (`/api/v1/stream/:trackId/variant/:variantId`) یا آن را از CDN خارج کن.
- [ ] تست کامل سرویس `dl`: `GET`، `Range`، `206`، `Age`، CORS برای `https://m.kanzhe.ir`، رفتار ۳۰۲.
- [ ] افزودن هدر صریح `Cache-Control` و CORS برای پاسخ‌های قابل‌کش (کاور/استریم) و `private, no-store` برای پاسخ‌های احراز‌هویت‌شده/ادمین.
- [ ] پاک‌سازی `Cache-Control` و مسیر `/api/v1/stream/:id` از هر چیزی که با query نسخه‌بندی می‌شود؛ مستند کردن مسیرهای مجاز CDN.
- [ ] اسکریپت smoke تست CDN (`scripts/check-cdn.mjs`) که ۲۰۰/۲۰۶/CORS/کش/بدون query را چک کند و در CI اختیاری یا چک دستی اجرا شود.

**معیار پذیرش:** تست‌ها مستند شده، هیچ مسیر query-دار از CDN استفاده نمی‌کند، و تنظیمات CORS/کش برای مسیرهای مجاز مشخص است.

### فاز ۱ — لایهٔ ذخیره‌سازی و مدل داده

- [ ] نصب وابستگی‌ها در `apps/api`: یک کتابخانهٔ FTP (مثل `basic-ftp`) و `@aws-sdk/client-s3` (در صورت نبود، سبک‌ترین گزینه).
- [ ] ساخت ماژول `apps/api/src/storage/` با interface مشترک:
  - `put(localFile | stream, key, contentType)`، `head(key)`، `delete(key)`، `publicUrl(key)`، `healthy()`
  - درایور `local` (رفتار فعلی)، `ftp-download-host` (FTPS در صورت پشتیبانی، آپلود موقت + rename، retry)، `s3-parspack`، `s3-arvan` (می‌توانند یک درایور S3 با config جدا باشند).
- [ ] نام‌گذاری content-addressed برای فایل‌های تغییرناپذیر:
  - `audio/<sha256[0:2]>/<sha256>.<ext>`
  - `covers/<sha256>.<ext>` (در صورت مهاجرت)
  - `backups/<kind>/<timestamp>-<name>.enc`
- [ ] مدل دادهٔ پیشنهادی (با مایگریشن Prisma):
  - `StoredObject`: `id`, `key`, `sha256`, `sizeBytes`, `mimeType`, `kind` (`AUDIO`, `COVER`, `BACKUP`, `OTHER`), `backend` (`HOT_FTP`, `PARSPACK_S3`, `ARVAN_S3`, `LOCAL`), `bucket?`, `url?`, `trackId?`, `variantId?`, `status` (`PENDING`, `READY`, `FAILED`), `verifiedAt`, `createdAt`.
  - رابطهٔ اختیاری با `Track`/`TrackVariant`؛ `Track.streamUrl` و `TrackVariant.url` برای سازگاری عقب‌رو حفظ می‌شوند.
  - شاخص‌های یکتا روی `(backend, bucket, key)` و `sha256`.
- [ ] متغیرهای محیطی (نمونه، مستندسازی در `.env.example` با مقدار خالی):
  - `MEDIA_HOT_DRIVER=ftp`
  - `MEDIA_HOT_FTP_HOST`, `MEDIA_HOT_FTP_PORT`, `MEDIA_HOT_FTP_USER`, `MEDIA_HOT_FTP_PASS`, `MEDIA_HOT_FTP_SECURE`, `MEDIA_HOT_FTP_ROOT`
  - `MEDIA_HOT_PUBLIC_BASE=https://dl.843445.ir.cdn.ir`
  - `MEDIA_MASTER_DRIVER=s3`
  - `MEDIA_MASTER_S3_ENDPOINT`, `MEDIA_MASTER_S3_REGION`, `MEDIA_MASTER_S3_BUCKET`, `MEDIA_MASTER_S3_ACCESS_KEY`, `MEDIA_MASTER_S3_SECRET_KEY`, `MEDIA_MASTER_S3_FORCE_PATH_STYLE`
  - `ARVAN_S3_ENDPOINT`, `ARVAN_S3_REGION`, `ARVAN_S3_BUCKET`, `ARVAN_S3_ACCESS_KEY`, `ARVAN_S3_SECRET_KEY`
  - `MEDIA_PUBLIC_BASE` یا `STREAM_CDN_URL` (تفکیک نقش: CDN پروکسی API در برابر پایهٔ فایل Hot)
- [ ] مدیریت خطا و retry: هیچ آپلود ناتمامی به‌عنوان `READY` ثبت نشود؛ بعد از آپلود `HEAD`/checksum تأیید شود؛ کارهای ناموفق در صف قابل‌تکرار (`ScheduledJob`/`IngestJob`).

**معیار پذیرش:** تست‌های واحد برای نام‌گذاری، اعتبارسنجی env، و mock درایورها؛ یک آپلود واقعی آزمایشی روی FTP و S3 با تأیید checksum و URL قابل‌دسترس.

### فاز ۲ — خط لولهٔ Ingest و مهاجرت

- [ ] اتصال مسیرهای ingest (ایمپورت دایرکتوری، آپلود ادمین، resolver/دانلود، `persist`) به pipeline:
  1. دانلود/خواندن فایل در local staging
  2. probe/ffmpeg (مدت، بیت‌ریت، فرمت) و محاسبهٔ sha256
  3. آپلود به Hot FTP (`audio/<hash>`) و Master S3
  4. ثبت `StoredObject` و به‌روزرسانی `Track`/`TrackVariant`
  5. حذف یا نگهداری محدود فایل staging بر اساس سیاست دیسک
- [ ] اسکریپت مهاجرت `scripts/storage-migrate.mjs`:
  - اسکن رکوردهای `Track`/`TrackVariant` که فایل لوکال یا remote دارند
  - حالت `--dry-run`، `--limit`، `--concurrency`، `--verify`
  - آپلود idempotent (اگر sha/key موجود و verified بود، skip)
  - گزارش حجم، تعداد، خطاها، اختلاف checksum
- [ ] فایل‌های موجود در `.media`/import root سرور ایران را با اسکریپت بالا به Hot + Master منتقل کن (در حالت `--dry-run` اول).
- [ ] صف prefetch: `POST /api/v1/stream/:id/prefetch` در صورت وجود فایل Hot، فقط لینک/تأیید دسترسی است؛ دانلود مجدد remote را فقط برای ترک‌های resolver نگه دار. `audio-cache.ts` برای ترک‌های آرشیوی دیگر لازم نیست (اما برای remote حذف نشود).
- [ ] پاک‌سازی/کنترل دیسک: سقف `KANZHE_AUDIO_CACHE_MAX_MB`، حذف staging قدیمی، هشدار پر شدن دیسک.

**معیار پذیرش:** یک ترک نمونه از ingestion تا پخش با URL Hot روی CDN/dl کار کند؛ dry-run روی داده‌های واقعی گزارش درست بدهد؛ rerun باعث آپلود تکراری نشود.

### فاز ۳ — مسیر پخش در وب/موبایل/کور

- [ ] قرارداد عمومی: هر Track/Variant دارای `StoredObject` آماده، `playbackUrl` مستقیم (Hot/CDN) می‌گیرد؛ در غیر این صورت مسیر فعلی fallback است.
- [ ] `apps/api/src/config.ts` و `/api/v1/config`: انتشار `mediaBase`/`hotMediaBase` جدا از `streamCdnUrl`، یا شفاف‌سازی معنای فعلی؛ سازگاری عقب‌رو با کلاینت‌های قدیمی حفظ شود.
- [ ] `packages/core/src/stream-url.ts` و `apps/web/app/media-routing.ts`:
  - `resolveTrackSource` ابتدا URL مستقیم Hot را اگر موجود بود برگرداند
  - در حالت CDN هیچ query اضافه نشود
  - fallback روی خطای شبکه/۴۰۴ به `/api/v1/stream/:id`
- [ ] `apps/mobile/src/config.ts` و `usePlayback.ts`: همان منطق، با پشتیبانی از URL مستقیم، offline pinning و prefetch.
- [ ] پلیر وب: اطمینان از CORS برای `audio`/Web Audio (AudioContext بی‌آلودگی) — هدر `Access-Control-Allow-Origin` روی هاست دانلود/CDN برای Originهای مجاز تست شود.
- [ ] دسکتاپ (Tauri) از همان منطق وب استفاده می‌کند؛ تست URL و آفلاین.
- [ ] `docs/` و `docs/ARCHITECTURE.md` به‌روزرسانی شود.

**معیار پذیرش:** پخش یک ترک Hot در وب و موبایل با seeking عمل کند، در DevTools/Log هیچ درخواست query-دار به CDN نرود، پخش ترک resolver همچنان از مسیر فعلی کار کند، و قطع CDN به fallback سالم منجر شود.

### فاز ۴ — پشتیبان‌گیری و بازیابی فاجعه

- [ ] گسترش `scripts/offsite-backup.mjs`:
  - `--dest` علاوه بر مسیر، `s3://...` و درایور upload.am (اگر API دارد) را بپذیرد
  - هر بکاپ رمزنگاری‌شده (DB dump + JSON snapshot + مانیفست اشیای ذخیره‌سازی + کاورها) به آروان (Hot backup) و دست‌کم دو اکانت از سه اکانت upload.am (Cold A/B/C) برود؛ فایل‌های بزرگ‌تر از ۵GiB تکه‌تکه (chunk) شوند
  - مانیفست هر مقصد و بررسی `restore-status` (سن، hash، زمان بازیابی آزمایشی)
- [ ] کران/تایمر: بکاپ روزانهٔ DB/JSON به آروان؛ بکاپ هفتگی/ماهانهٔ آرشیو صوت به upload.am (یا افزایشی بر اساس مانیفست و sha256).
- [ ] اسکریپت بازیابی آزمایشی (`scripts/restore-drill.mjs` یا مرحله در runbook): یک بکاپ را روی مقصد موقت رمزگشایی و checksum/سلامت DB را تأیید کند؛ خروجی در `docs/` ثبت شود.
- [ ] کلیدها (`KANZHE_BACKUP_KEY`، `KANZHE_OFFSITE_KEY`، کلیدهای S3/FTP) فقط در `.env`/secret manager؛ در گیت و لاگ نباشد. چرخش/پشتیبان کلید مستند شود.
- [ ] بکاپ تنظیمات: محتوای `.env` رمزنگاری‌شده یا فهرست متغیرها/کلیدها جداگانه در جای امن (نه داخل بکاپ عمومی).

**معیار پذیرش:** حداقل یک چرخهٔ کامل backup → restore → hash/DB check روی محیط تست یا staging با موفقیت اجرا و مستند شود؛ بکاپ آرشیو/کاور در مقصد دوم قابل مشاهده باشد.

### فاز ۵ — پایش، ادمین و مستندسازی

- [ ] افزودن وضعیت ذخیره‌سازی به `system-health`/ادمین:
  - اتصال FTP/S3، فضای مصرفی هر لایه (اگر API سرویس اجازه دهد)، آخرین بکاپ، خطاهای اخیر
  - لینک/دکمهٔ اجرای manual sync/backup با مجوز مناسب
- [ ] متریک‌ها/لاگ بدون افشای secrets؛ audit برای عملیات ذخیره‌سازی.
- [ ] تست‌های خودکار:
  - واحد: روتینگ URL، نام‌گذاری key، جداسازی query از CDN
  - integration: درایور FTP/S3 در برابر mock یا سرویس واقعی با env (skip در نبود env)
  - smoke CDN: ۲۰۶ Range، CORS، کش، عدم query
- [ ] به‌روزرسانی `.env.example`، `docs/DEPLOYMENT-FA.md` و این سند با وضعیت نهایی.

---

## ۷. ریسک‌ها و قواعد سخت

1. **هرگز API/سایت را از پشت CDN رایگان سرو نکن** (به‌دلیل حذف query و نبود Purge/Log).
2. **هیچ URL قابل‌کش CDN نباید query داشته باشد**؛ variant/کیفیت/نسخه را در path یا مستقیماً روی Hot بده.
3. **نام فایل Hot/CDN باید بر اساس محتوا (`sha256`) باشد**؛ فایل ثابت را بازنویسی نکن.
4. **پخش زنده از آبجکت استوریج پارس‌پک یا upload.am ممنوع**؛ فقط هاست دانلود SSD (و در صورت نیاز در آینده CDN/سرور دیگر).
5. **هیچ فایلی فقط روی هاست دانلود نگه داشته نشود**؛ کپی Master در S3 و کپی سرد در upload.am.
6. **رمزنگاری قبل از خروج از سرور:** upload.am فقط داده‌های رمزنگاری‌شده با کلید محلی/سرور (AES-256-GCM) دریافت کند.
7. **محتوا و قوانین:** قوانین CDN.ir و پارس‌پک انتشار محتوای دارای حق نشر بدون مجوز را ممنوع کرده و می‌تواند به تعلیق سرویس منجر شود؛ مسئولیت محتوا و ریسک تعلیق باید در تصمیم‌های محصول لحاظ شود. تک‌نقطه‌ای کردن محتوا روی CDN یا هاست دانلود ریسک را بیشتر می‌کند.
8. **رازها:** هیچ کلیدی در پرامپت/چت/گیت/لاگ نوشته نشود؛ فقط نام متغیر و محل `.env`.
9. **سازگاری عقب‌رو:** `streamUrl`، `mediaRouting`، `STREAM_CDN_URL`، کلاینت‌های قدیمی موبایل/دسکتاپ نباید بشکنند. تغییرات مسیریابی باید fallback داشته باشند.
10. **تست‌های موجود:** قبل و بعد از هر فاز `npm run typecheck`، تست‌های مرتبط API/کور و `npm run lint:env`/`lint:secrets` اجرا شود. تغییرات UI از `docs/PERSIAN-UI-RULES.md` تبعیت کند.

---

## ۸. سؤالات باز برای پشتیبانی سرویس‌دهنده‌ها

- **پارس‌پک (هاست دانلود):**
  - سهمیهٔ ۱:۱۰ دقیقاً ماهانه است یا در طول دوره؟ ترافیک خارجی چقدر و چگونه محاسبه می‌شود؟
  - آیا FTPS پشتیبانی می‌شود؟ محدودیت تعداد فایل/اینود و حجم فایل تکی؟
  - آیا امکان هدر CORS و Cache-Control دلخواه با `.htaccess`/DirectAdmin هست؟
  - آیا IP خروجی سرور ایران برای whitelist یا دسترسی FTP محدودیت دارد؟
- **پارس‌پک (Cloud Storage):**
  - CORS و Public URL چگونه تنظیم می‌شود؟ هزینهٔ درخواست/ترافیک خروجی داخلی چیست؟
  - سازگاری کامل با AWS SDK v3 و path-style؟
- **CDN.ir:**
  - چرا گزارش ترافیک/درآمد با وجود درخواست‌های واقعی صفر/ناقص است؟ پلن رایگان مشمول درآمدزایی هست؟
  - تفاوت `topology_name = توزیع بین المللی` با متن پلن رایگان (داخلی) چیست؟
  - آیا Purge/Log در پلن رایگان واقعاً غیرفعال است؟ راه جایگزین برای به‌روزرسانی فایل؟
  - رفتار ۳۰۲ به `edge12/14` برای کلاینت‌های نیتیو/پلیرها و امکان استفاده مستقیم از دامنهٔ edge؟
- **آروان:** سهمیهٔ ۵GB شامل چه چیزی است (ذخیره‌سازی/ترافیک/درخواست)؟ قیمت واقعی بعد از سهمیه؟
- **upload.am:** آیا فیلد `retention_days=180` پلن رایگان به معنی حذف خودکار فایل‌ها بعد از ۱۸۰ روز است یا فقط سقف عمر لینک‌های اشتراکی؟ شرایط نگهداری بلندمدت آرشیو سرد و محدودیت پهنای باند دانلود/بازیابی؟

---

## ۹. فایل‌های مرتبط در مخزن

- `apps/api/src/stream.ts` — مسیر `/api/v1/stream/:trackId`، کش محلی، relay
- `apps/api/src/lib/media-file.ts` — سرو فایل لوکال با Range
- `apps/api/src/lib/media-input.ts` — IMPORT_ROOT و محدودیت مسیر
- `apps/api/src/audio-cache.ts` — کش دیسک صوت
- `apps/api/src/covers.ts` — آینه‌سازی کاورها
- `apps/api/src/config.ts` — `STREAM_CDN_URL` و payload `/config`
- `apps/api/src/lib/media-routing.ts` — `mediaRouting`
- `apps/api/src/backup.ts` / `scripts/offsite-backup.mjs` / `scripts/backup.sh` — بکاپ
- `apps/api/src/admin.ts` — ایمپورت دایرکتوری و `/api/v1/media/:slug`
- `apps/api/src/routes.ts` — prefetch استریم
- `apps/web/app/media-routing.ts` — انتخاب URL پخش وب
- `apps/mobile/src/config.ts` و `apps/mobile/src/usePlayback.ts` — مسیر پخش موبایل
- `packages/core/src/stream-url.ts` — ساخت URL استریم/variant
- `deploy/caddy/music.caddy` — روت‌های Caddy برای `m.kanzhe.ir` و دامنه‌های CDN
- `.env.example` — متغیرهای محیطی
- `docs/DEPLOYMENT-FA.md` — استقرار و بکاپ فعلی

---

## ۱۰. گزارش پیاده‌سازی فاز ۰ (۲۰۲۶-۱۲-۲۱)

### چه چیزی ساخته/تغییر داده شد

- **رفع باگ variant روی CDN (مسیر path-based):**
  - `packages/core/src/stream-url.ts` — `streamProxyPath` شناسهٔ variant را در path می‌گذارد (`/api/v1/stream/:trackId/variant/:variantId`) و دیگر هیچ query نمی‌سازد؛ فرم `?variant=` برای کلاینت‌های قدیمی فقط در سرور حفظ شد.
  - `apps/api/src/stream.ts` — مسیر جدید `GET /api/v1/stream/:trackId/variant/:variantId` با همان handler مشترک؛ `?variant=` و `?quality=` و `?download=1` مثل قبل کار می‌کنند و `?download=1` روی مسیر path هم پذیرفته است.
  - `apps/web/app/player.tsx` — `withoutVariant` هر دو شکل path و query را نرمال می‌کند تا انتخاب تطبیقی کیفیت، نشستن variant با تأخیر را با بارگذاری مجدد اشتباه نگیرد.
  - تست‌ها: `packages/core/src/stream-url.test.ts` (مسیر/variant/نبود query) و `apps/api/src/stream-variant.test.ts` (روت path، روت query، ۴۰۴ variant/ترک، انتخاب URL پیش‌فرض بدون variant). تست روت با DB واقعی اجرا و پاس شد (۵/۵).
- **`scripts/storage-inventory.mjs`** — فقط‌خواندنی: رکوردهای `streamUrl=/api/v1/media/*` یا `source=LOCAL_FILE` را از DB می‌خواند، فایل را زیر `KANZHE_IMPORT_DIR` (یا `apps/api/imports`) پیدا می‌کند، sha256 می‌گیرد، تکراری‌ها را بر اساس sha گروه می‌کند و گزارش متن/JSON (حجم، پسوند، inode/تعداد، headroom نسبت به سقف ۲۰۰GB) می‌دهد. مسیر خارج از روت (symlink escape) علامت می‌خورد. روی DB محلی فعلی ۰ رکورد LOCAL_FILE دارد (دادهٔ محلی همه resolver/خارجی است) و اسکریپت بدون خطا اجرا شد.
- **`scripts/storage-doctor.mjs`** — اسکلت ماتریس JSON بدون سکرت: اعتبارسنجی env گروه‌های `hot.ftp` / `master.s3` / `arvan.s3` / `cold.uploadam` / `global`، شکل URL، و وضعیت import root و فضای آزاد دیسک. probeهای واقعی FTPS/S3/upload.am در فاز ۱ به همین ماتریس اضافه می‌شوند. در نبود env همه‌چیز `skip` است و خروجی هیچ مقدار محرمانه‌ای ندارد.
- **`scripts/env-parity.mjs`** — دامنه به `scripts/` ریشه و `packages/` گسترش یافت، کامنت‌ها قبل از اسکن حذف می‌شوند تا متن توضیحی مثل `process.env.NEXT_PUBLIC_*` خطا ندهد. متغیرهای اسکریپت‌های انتشار/تولید (`API_URL`, `DEPLOY_HOST`, `DEPLOY_DIR`, `CDN_BASE`, `RELEASE_META_DIR`, `ANDROID_BUILD_TOOLS`) در `.env.example` مستند شدند. نتیجه: `env-parity OK — 75 used env vars`.
- **`scripts/secret-scan.mjs`** — حالا علاوه بر الگوهای قبلی: مقدار دهی literal به نام متغیرهای محرمانهٔ ذخیره‌سازی (`MEDIA_*_S3_*_KEY`, `MEDIA_HOT_FTP_PASS`, `MEDIA_COLD_UPLOADAM_TOKEN_ACC1..3`, `KANZHE_BACKUP_KEY`, `KANZHE_OFFSITE_KEY`)، URL دیتابیس با رمز inline روی هاست غیرمحلی، `Bearer` بلند، و URL سرویس‌های ذخیره‌سازی با credential inline. فایل `.env` ردیابی‌شده در گیت هم خطا می‌دهد (`.env.example` مستثنی است). نتیجه: `secret-scan OK — 863 tracked files`.
- **`scripts/storage-inventory.test.mjs`, `scripts/storage-doctor.test.mjs`, `scripts/secret-scan.test.mjs`, `scripts/env-parity.test.mjs`** — تست واحد بدون شبکه/DB و اجرای `npm run test:scripts`.
- **`package.json`** — اسکریپت‌های `storage:inventory`، `storage:doctor`، `test:scripts`.

### سیاست هدرهای کش در Caddy (vhost لبه)

این سیاست در `deploy/caddy/music.caddy` به‌صورت کامنت ثبت شده و با پل ۳۰۲ در فاز ۲ فعال می‌شود:

| مسیر | Cache-Control | یادداشت |
|---|---|---|
| پاسخ ۳۰۲ پل Hot | `no-store` (+ `Vary: Origin`) | CDN و مرورگر نباید خود ریدایرکت را کش کنند؛ مقصد روی Hot/CDN خودش immutable است |
| `/api/v1/stream/*`، `/api/v1/media/*`، `/api/v1/discover/*` | `private, no-store` | پاسخ خصوصی/داینامیک هرگز کش عمومی نشود |
| `/api/v1/health` | `no-store` | — |
| `/api/v1/covers/*` | `public, max-age=31536000, immutable` | محتوامحور (`<sha>`) |
| `/downloads/*` نسخه‌دار | `public, max-age=31536000, immutable` | نام فایل با نسخه عوض می‌شود، بازنویسی نشود |

اعمال این بلوک فقط روی vhost لبه (`edge14…` / `jmo…`) مجاز است، نه vhost مبدأ `m.kanzhe.ir` که دانلودها به `Content-Disposition` استریم API نیاز دارند.

### وضعیت baseline تست‌ها روی این ماشین (۲۰۲۶-۱۲-۲۱)

- `npm run typecheck` — ✅ بعد از `npm ci` و `prisma generate` (بعد از npm ci پکیج‌های پلتفرمی ویندوز و کلاینت prisma لازم است: `@esbuild/win32-x64`, `@next/swc-win32-x64-msvc`, `prisma generate`).
- `npm run lint:env` / `npm run lint:secrets` — ✅
- `npm run lint` — ✅ بعد از رفع import بلااستفاده.
- `npm test` (با Postgres محلی روی 5434 و `DATABASE_URL` صریح، پس از `prisma migrate deploy` روی DB محلی) — ✅ ۹۵۲ پاس، ۰ خطا (core 161 + api 726 + desktop 14 + sourcer/ui).
- نکتهٔ محیطی: DB محلی عقب‌تر از مایگریشن‌های WIP بود (`User.githubId` نداشت) و ۱۲۷ تست API خطای ۵۰۰ می‌دادند؛ بعد از `prisma migrate deploy` سبز شد. این تغییر فقط روی DB محلی بود، نه مخزن.
- `apps/api/src/stream-variant.test.ts` + `stream.test.ts` — ۱۰/۱۰ پاس؛ `packages/core/src/stream-url.test.ts` — ۹/۹ پاس؛ `npm run test:scripts` — همه پاس.

---

## ۱۱. گزارش پیاده‌سازی فاز ۱ و ۲ (۲۰۲۶-۱۲-۲۱)

### فاز ۱ — هستهٔ ذخیره‌سازی و مدل داده

- **وابستگی‌ها:** فقط در `apps/api`: `basic-ftp@^5.3.1` و `@aws-sdk/client-s3@^3.1194.0`.
- **مدل داده (مایگریشن `20261221000000_media_storage`):** جدول‌های `MediaObject` (sha256 یکتا، `sizeBytes BIGINT`، mime/kind/ext/bitrate/durationMs/sourceObjectId) و `MediaReplica` (backend/bucket/key یکتا، وضعیت PENDING|UPLOADING|READY|FAILED|RETIRED، attempts/nextAttemptAt/lastError/leaseUntil/verifiedAt). اتصال nullable با `onDelete: SetNull` به `Track.mediaObjectId` و `TrackVariant.mediaObjectId` + ایندکس. هیچ فیلد موجودی تغییر نکرد و ستون `url` ذخیره نمی‌شود.
- **`apps/api/src/storage/`:**
  - `types.ts` — قرارداد مشترک `put/head/delete/publicUrl/healthy/verify`، `StorageError(retryable)`، `assertSafeKey` (رد `..`، مسیر مطلق، کاراکتر غیرمجاز).
  - `keys.ts` — `audio/v1/<sha[0:2]>/<sha>.<ext>`، `covers/v1/<sha>.<ext>`، `backups/<kind>/<YYYYMMDDTHHMMSSZ>-<name>.enc`، `_kanzhe/manifest-<date>.json`، `uploadamFileName` (اسلش→`__`).
  - `env.ts` — `readStorageConfig` با پیش‌فرض خاموش (`local`)، اعتبارسنجی گروه‌های Hot/S3/upload.am، و `STORAGE_ENV_NAMES` به‌عنوان فهرست رسمی متغیرها (تست می‌کند همه در `.env.example` باشند). مقدار محرمانه هرگز در پیام خطا نیاید (تست شده).
  - `mock.ts` — درایور حافظه‌ای با تزریق خطا برای تست retry.
  - `local.ts` — نوشتن `.part-*` و rename اتمیک، idempotent بر اساس اندازه.
  - `ftp-hot.ts` — FTPS صریح (`secure: true`، پورت ۲۱)، بررسی گواهی به‌صورت پیش‌فرض (فقط با `MEDIA_HOT_FTP_ALLOW_SELF_SIGNED=true` می‌توان خاموش کرد)، semaphore ۱–۲ اتصال، retry/backoff، `SIZE` پس از آپلود، آپلود به `<key>.part-<rand>` در همان پوشه و `RNFR/RNTO`، بررسی وجود `root` با `cd` قبل از هر عملیات، حذف فایل موقت در خطا، `verify` با دانلود استریمی و sha256.
  - `s3.ts` — private S3 (پارس‌پک/آروان)، path-style پیش‌فرض، HeadBucket/put/head/get/delete، retry روی 5xx/429، `publicUrl` همیشه null.
  - `uploadam.ts` — REST v1 با Bearer: `upload/token → PUT → upload/confirm` برای ≤۸MB و `multipart/create|sign-part|complete → confirm` برای بزرگ‌تر (part 32MiB، حداقل ۵MiB)، ارسال `sha256` در confirm، lookup با `GET /files?q=…&all=1`، حذف با uuid، `healthy` = `GET /api/v1/me`.
  - `replicas.ts` — ماشین وضعیت: `ensureMediaObject`/`ensureReplica` idempotent، `claimReplica` با lease، `markReplicaReady` فقط از `UPLOADING` (آپلود ناتمام هرگز READY نمی‌شود)، `markReplicaFailed` با `nextAttemptAt`، `findReadyReplica`.
- **`scripts/storage-doctor.mjs` کامل شد:** علاوه بر ماتریس env، probeهای واقعی و کوچک با `--no-live` قابل خاموش‌کردن‌اند و در نبود env همه `skip` می‌شوند: FTPS `PWD/LIST/PUT 1KB/SIZE/RNFR-RNTO/REMOVE` در `.doctor/`، S3 `HeadBucket + put/get/delete`، upload.am `GET /api/v1/me`، و `HEAD` روی `MEDIA_HOT_PUBLIC_BASE` با هدر `Origin` (گزارش وجود/نبود ACAO). خروجی هیچ سکرت یا مقدار env را تکرار نمی‌کند.
- **تست‌ها:** `apps/api/src/storage/keys.test.ts` (۱۰ تست: کلیدها/env/نبود سکرت در خطا/مستندسازی env)، `drivers.test.ts` (۱۲ تست شامل قرارداد مشترک روی mock/local/fake-FTP/fake-S3/fake-upload.am، رد آپلود ناقص، retry، root ناموجود، multipart)، `replicas.test.ts` (۶ تست DB-محور)، `scripts/storage-doctor.test.mjs` (۹ تست شامل probeها با کلاینت تزریقی). `apps/api` typecheck سبز.

### فاز ۲ — پل ۳۰۲، playbackUrl و مصرف‌کننده‌های پنهان

- **سوییچ‌های runtime در `mediaRouting` (Config):** فیلدهای اختیاری `preferHot`، `variantToCdn`، `hotBase`، `directBase`، `coverBase` با اعتبارسنجی (`parseMediaRoutingExtras`)؛ در پاسخ `/config` فقط وقتی ست شده‌اند ظاهر می‌شوند (شکل قدیمی `{mode, hosts}` دست‌نخورده تا تست‌ها/کلاینت قدیمی نشکنند). `PATCH /api/v1/admin/config/media-routing` این‌ها را می‌پذیرد، فیلدهای نامذکور را حفظ می‌کند و audit می‌کند. پیش‌فرض `preferHot=false` است.
- **پل ۳۰۲:** `apps/api/src/storage/serve.ts` (`hotUrlForObject`): اگر `preferHot` روشن و یک replica با وضعیت `READY` روی `ftp-hot` باشد، پاسخ `302 Location: <base>/<key>` با `Cache-Control: no-store` و `Vary: Origin` و **بدون بایت صوت**:
  - `GET /api/v1/stream/:id`
  - `GET /api/v1/stream/:trackId/variant/:variantId` (مسیر path-based) و `?variant=` قدیمی و `?quality=128`
  - `GET /api/v1/media/:slug`
  - استثنا: `?download=1` همیشه روی مبدأ می‌ماند تا `Content-Disposition` حفظ شود.
  - در حالت‌های فلگ خاموش/نبود replica/`download=1` رفتار قبلی مو‌به‌مو حفظ شده (تست شده).
- **`playbackUrl` و کاور:** `TRACK_PUBLIC_SELECT` و دو روت جزئیات (`/tracks/:id`، `/tracks/by-slug/:slug`) آخرین replica `READY` روی `ftp-hot` را انتخاب می‌کنند؛ `publicTrack` قبل از حذف `mediaObject` (اضافه به `TRACK_SECRET_KEYS`) فیلد `playbackUrl` را از `hotBase + key` می‌سازد و `coverUrl` نسبی `/api/v1/covers/<file>` را به `<coverBase>/covers/v1/<file>` تغییر می‌دهد — فقط وقتی `preferHot` روشن است. `streamUrl` و `url` فعلی دست‌نخورده‌اند.
- **مصرف‌کننده‌های پنهان:** `POST /stream/:id/prefetch` برای ترک Hot `{ok:true, warmed:false, skipped:'hot'}` برمی‌گرداند (هیچ بایتی از مبدأ دانلود نمی‌شود)؛ `stream-patrol` ترک دارای Hot READY را healthy می‌شمارد و probe نمی‌کند؛ `probeStreamDetails` گزینهٔ `{headOnly:true}` گرفت (فقط HEAD برای Hot/CDN، بدون خواندن بایت) و مسیر پیش‌فرض همان بررسی بایت‌محور audio می‌ماند.
- **وب:** `RoutingConfig.preferHot` از `/config` خوانده می‌شود (`resolveTrackSource` ابتدا `pickDirectPlaybackUrl` در `packages/core` را امتحان می‌کند: فقط http(s)، بدون `?`، بدون variant/fallback)؛ سپس منطق فعلی. پین آفلاین با `{preferGateway:true}` همیشه روی gateway/same-origin می‌ماند (SW کش می‌کند). `withoutVariant` هر دو شکل query و path را نرمال می‌کند. `PlayerTrack` فیلد `playbackUrl` گرفت.
- **موبایل:** `trackStreamUrl` در `apps/mobile/src/config.ts` اگر `playbackUrl` معتبر (https بدون `?`) در payload باشد آن را ترجیح می‌دهد؛ resolver/preview/podcast مستثنی‌اند؛ payload قدیمی/بدون فیلد رفتار قبل را دارد. fallback خطای پخش (`/stream/:id`) دست‌نخورده است.
- **دسکتاپ Tauri:** فرانت‌اند همان وب را بارگذاری می‌کند، پس تغییر وب پس از بیلد بعدی اعمال می‌شود؛ CSP رابط desktop در فاز بعد باید `media-src` را برای دامنهٔ Hot/CDN باز کند (اقدام نسخهٔ بعدی، در گزارش آمده).
- **`scripts/check-cdn.mjs`:** تست فقط‌خواندنی Range/206/Content-Range/Accept-Ranges/Age/Vary، CORS + OPTIONS preflight، حساسیت به query، و عبور ۳۰۲ (`--redirect-path`). تست واحد: `scripts/check-cdn.test.mjs` (۴ تست).
- **تست واقعی روی زیرساخت فعلی (فقط‌خواندنی، ۲۰۲۶-۱۲-۲۱):**
  - `https://dl2.kanzhe.ir/` و `https://dl.843445.ir.cdn.ir/` اکنون هر دو **HTTP 206** با `Content-Range: bytes 0-1023/114976` می‌دهند (بلوکر قبلی ۴۰۳/گواهی منقضی رفع شده است).
  - اما: `Access-Control-Allow-Origin` برای `https://kanzhe.ir` **غایب** است (پخش cross-origin در وب/AudioGraph با CORS نیاز دارد)، هدر `Accept-Ranges` غایب است، `Vary` شامل `Origin` نیست، و `Age` روی CDN صفر است (کش سرد). این‌ها با `.htaccess` زیر و گرم‌شدن کش رفع می‌شوند.
- **تست DB-محور مسیر کامل:** `apps/api/src/storage-hot-bridge.test.ts` (۱۰ تست) با DB واقعی و فایل محلی واقعی: حالت خاموش (۲۰۰ محلی)، حالت روشن (۳۰۲ بی‌بدنه + no-store + Location دقیق، بدون هیچ بایتی از مبدأ)، `download=1` روی مبدأ، variant path و query، `/api/v1/media/:slug`، `playbackUrl`/`coverUrl` در `/tracks/:id`، حذف `mediaObject` از خروجی، no-op بودن prefetch و نبود query در Location.

### یادداشت بکاپ

`MediaObject`/`MediaReplica` در `BACKUP_EXCLUDED_MODELS` قرار گرفتند (تست invariant بکاپ این را الزامی کرد): `sizeBytes` از نوع `BIGINT` است و JSON snapshot نمی‌تواند آن را سریال کند؛ کلیدهای replica هم واقعیت‌های محتوامحور هستند که در فاز ۴ با manifest/inventory پشتیبان‌گیری و بازسازی می‌شوند. ردیف‌های `Track` همان `streamUrl`/`sourceUrl` خود را دارند، پس بازیابی بدون این دو جدول امروز هم پخش را نمی‌شکند.

### مشخصات `.htaccess` هاست دانلود (اقدام دستی کاربر)

مسیر docroot بعد از افزودن دامنه معمولاً `domains/dl2.kanzhe.ir/public_html` است؛ قبل از نوشتن با `PWD/LIST` در FTP تأیید شود. `.htaccess` نمونه:

```apache
Options -Indexes +FollowSymLinks
# فایل‌های موقت/مخفی و .htaccess هرگز سرو نشوند
<FilesMatch "(^\.|\.part$|\.tmp$|\.htaccess$|\.htpasswd$)">\n  Require all denied\n</FilesMatch>
# اجرای PHP در این زیردامنه لازم نیست؛ در صورت پشتیبانی هاست غیرفعال شود
<IfModule mod_php.c>
  php_flag engine off
</IfModule>
<IfModule mod_headers.c>
  # CORS برای Originهای مجاز وب/اپ (لیست را کامل کنید)
  SetEnvIf Origin "^https://(kanzhe\.ir|www\.kanzhe\.ir|m\.kanzhe\.ir)$" CORS_OK=$0
  Header always set Access-Control-Allow-Origin "%{CORS_OK}e" env=CORS_OK
  Header always set Access-Control-Allow-Methods "GET, HEAD, OPTIONS" env=CORS_OK
  Header always set Access-Control-Allow-Headers "Range, If-Range, Cache-Control" env=CORS_OK
  Header always set Access-Control-Expose-Headers "Content-Range, Content-Length, Accept-Ranges, ETag" env=CORS_OK
  Header always set Vary "Origin"
  Header always set Accept-Ranges "bytes"
  Header always set Timing-Allow-Origin "%{CORS_OK}e" env=CORS_OK
  # پاسخ پیش‌پرواز
  RewriteCond %{REQUEST_METHOD} OPTIONS
  RewriteRule ^(.*)$ $1 [R=204,L]
</IfModule>
<IfModule mod_expires.c>
  ExpiresActive On
  ExpiresByType audio/mpeg "access plus 1 year"
  ExpiresByType audio/mp4  "access plus 1 year"
  ExpiresByType audio/flac "access plus 1 year"
  ExpiresByType audio/ogg  "access plus 1 year"
  ExpiresByType audio/wav  "access plus 1 year"
  ExpiresByType image/jpeg "access plus 1 year"
  ExpiresByType image/png  "access plus 1 year"
  ExpiresByType image/webp "access plus 1 year"
</IfModule>
<IfModule mod_mime.c>
  AddType audio/mpeg .mp3
  AddType audio/mp4  .m4a
  AddType audio/flac .flac
  AddType audio/ogg  .ogg .oga .opus
  AddType audio/wav  .wav
  AddType image/webp .webp
</IfModule>
# robots
# robots.txt: User-agent: * \n Disallow: /
# health.txt خالی برای probe دسترس‌پذیری
```

نکته: اگر DirectAdmin از LiteSpeed استفاده کند سینتکس `Header/SetEnvIf` همان است ولی `RewriteRule ... [R=204,L]` را با پشتیبانی پشتیبانی هاست تست کنید؛ در غیر این صورت OPTIONS با ۴۰۵/۲۰۰ پاسخ می‌دهد و آن هم برای `<audio>` بی‌مسئله است (درخواست مدیا ساده است و پیش‌پرواز ندارد).

### دروازه‌های نهایی این دور (۲۰۲۶-۱۲-۲۱)

- `npm run typecheck` — ✅ هر ۸ workspace (از جمله `apps/web` و `apps/mobile`).
- `npm run lint` — ✅ (`eslint . --max-warnings 0`).
- `npm run lint:env` — ✅ ۷۵ متغیر مستند؛ `npm run lint:secrets` — ✅ ۸۶۳ فایل ردیابی‌شده.
- `npm run test:scripts` — ✅ ۲۵ تست (env-parity، secret-scan، storage-inventory، storage-doctor، check-cdn).
- `npm test` با DB محلی — ✅ **۱۰۰۱ تست پاس، ۰ خطا** (core 163 + sourcer 57 + ui 3 + api 764 + desktop 14). ۳۸ تست جدید API در این دور اضافه شد.
- `docs/STATUS.md` با `npm run status` بازتولید شد (۱۵۵ فایل تست، ۳۱۱ روت، ۳۶ مایگریشن، ۸۶ نام env).
- هیچ commit/push ای انجام نشد؛ WIP موجود دست‌نخورده است. (تغییرات فقط روی DB محلی: `prisma migrate deploy` برای مایگریشن‌های عقب‌افتادهٔ WIP + مایگریشن جدید.)

### اقدام‌های دستی باقی‌مانده برای روشن‌شدن Hot

1. افزودن `.htaccess` بالا (مخصوصاً CORS و `Accept-Ranges`) و قرار دادن یک `health.txt` در docroot دامنهٔ دانلود.
2. پر کردن متغیرهای `MEDIA_HOT_*` (و در صورت تمایل `MEDIA_MASTER_S3_*`/`MEDIA_MASTER_*`) در `.env` سرور (از `مخزن رمز محرمانهٔ بیرون از مخزن`؛ مقادیر هرگز در گیت/چت نه)، سپس `npm run storage:doctor` برای probe واقعی.
3. آپلود آزمایشی یک ابیکت با `storage:doctor` (یا اسکریپت مهاجرت فاز ۳) و سپس تست `check-cdn` روی همان مسیر.
4. روشن‌کردن `preferHot` از Config (`PATCH /api/v1/admin/config/media-routing` با `{"hosts":[], "preferHot":true, "hotBase":"https://dl.kanzhe.ir", "coverBase":"..."}`) — برگشت با یک PATCH `preferHot:false`.
5. CSP دسکتاپ/اپ برای دامنهٔ Hot/CDN در نسخهٔ بعدی بیلد شود.

---

## ۱۲. گزارش پیاده‌سازی فاز ۳ (Ingest، مهاجرت، نردبان بیت‌ریت، archive-on-play، سیاست دیسک)

### دامنهٔ Hot

دامنهٔ هاست دانلود به `https://dl.kanzhe.ir` تغییر داده شده (پیکربندی در هاست انجام شده و در انتظار NS/SSL است). در `.env` سرور `MEDIA_HOT_PUBLIC_BASE=https://dl.kanzhe.ir` قرار می‌گیرد؛ کد هیچ دامنه‌ای را هاردکد نمی‌کند و `check-cdn.mjs` پس از صدور گواهی باید روی همین دامنه ۲۰۶/CORS را تأیید کند.

### افزوده‌ها

- **`apps/api/src/storage/ingest.ts`** — `ingestAudioFile`: اعتبارسنجی پسوند صوتی، sha256 + اندازه، upsert `MediaObject`، ساخت replica با وضعیت `PENDING` برای Hot/Master (نام backend از خود درایور)، اتصال `Track.mediaObjectId` در صورت درخواست. هیچ آپلودی اینجا انجام نمی‌شود.
- **`apps/api/src/storage/worker.ts`** — `syncReplicaRow` و `runReplicaLoop`: claim با lease → `driver.put` → `driver.verify(size+sha256)` → `markReplicaReady`؛ خطا/verify ناموفق → `FAILED` با `nextAttemptAt` نمایی (۱ دقیقه تا ۱ ساعت)؛ backend ناموجود یا فایل منبع ناموجود → failure صریح (نه READY بی‌سروصدا). `resolveSourceForObject` فایل محلی ترک را از `sourceUrl` می‌یابد.
- **`apps/api/src/storage/registry.ts`** — ساخت/کش درایورها از `readStorageConfig`؛ ریشهٔ local با `MEDIA_LOCAL_ROOT` (پیش‌فرض `<IMPORT_DIR>/.media-store`).
- **`apps/api/src/storage/archive.ts` + hook در `stream.ts`** — archive-on-play: وقتی `audio-cache` فایلی را برای ترک resolver/remote آماده کرد (پس از warm دومین پخش یا سرو از کش)، همان بایت‌ها sha → `MediaObject` + replicaهای PENDING → worker → لینک `mediaObjectId`. در نبود backend (`MEDIA_HOT_*`/`MEDIA_MASTER_*`) کامل no-op است؛ `inFlight` از کار تکراری جلوگیری می‌کند و ترک‌های LOCAL_FILE را دست نمی‌زند (آن‌ها با مهاجرت می‌آیند).
- **`apps/api/src/storage/ladder.ts`** — `derivativePlan` (۱۲۸ و ۱۹۲ پیش‌فرض، هرگز بالاتر از بیت‌ریت مبدأ؛ ۳۲۰ فقط با `include320` و منبع بالاتر از ۳۲۰)، `pickPlaybackRung` (پیش‌فرض ۱۹۲؛ مهمان/data-saver → ۱۲۸؛ ۳۲۰ فقط با انتخاب صریح و موجود بودن)، `transcodeMp3` با ffmpeg (`libmp3lame`، نوشتن `.part` و rename، cleanup در خطا، timeout ده دقیقه). در مهاجرت با `--ladder`: اصل به Master/Cold، مشتق‌ها فقط به Hot، و `TrackVariant` با `url` روی Hot و `mediaObjectId` ساخته/به‌روزرسانی می‌شود.
- **`scripts/storage-migrate.mjs`** (لانچر نازک → `apps/api/src/storage/migrate-cli.ts` → موتور `migrate.ts`):
  - گزینه‌ها: `--dry-run`، `--verify`، `--limit`، `--concurrency`، `--batch`، `--source local|resolver`، `--to hot|master|both`، `--ladder`، `--include-320`، `--manifest <file>`، `--json`.
  - `dry-run` فقط شمارش/پلن است (هیچ نوشتنی در DB، هیچ آپلودی، بدون manifest).
  - اجرای واقعی: **مانیفست پیش از اولین آپلود** نوشته می‌شود؛ هر sha یک بار آپلود می‌شود (تکراری‌ها با یک promise مشترک به همان شیء لینک می‌شوند)؛ replicaهای `READY` آپلود مجدد نمی‌شوند؛ `--verify` آن‌ها را دوباره چک و در صورت mismatch به `FAILED` تنزل می‌دهد؛ پیشرفت در `AdminOperation` (`kind: storage.migrate`) ثبت می‌شود؛ خطاها بدون سکرت حداکثر ۲۰ مورد.
  - `--source resolver` فقط ردیف‌هایی را می‌گیرد که `StreamResolution` دارند و فایل کش‌شده‌شان (`audio-cache`) روی دیسک موجود است؛ بقیه در `uncached` شمرده می‌شوند.
- **`apps/api/src/storage/policy.ts` + جاب‌های جدید** — `pruneStaging` (حذف فایل‌های قدیمی `.part`/`.tmp`/`.measure-*` در ریشهٔ import و کش صوت) و `diskStatus` (آزاد/درصد مصرف با `statfs`، هشدار ≥۹۰٪). در `jobs.ts` دو نوع جاب اضافه شد: `storage.sync` (درین replica‌های due با `runReplicaLoop`) و `storage.cleanup` (پاک‌سازی staging + گزارش دیسک؛ دیسک کم = وضعیت FAILED). ساخت جاب‌ها از مسیر ادمین `POST /api/v1/admin/jobs` با `type: "storage.sync"` انجام می‌شود.
- **`apps/api/src/storage/eviction.ts`** — پلنر خالص eviction برای Hot بر اساس `PlayEvent` (پنجرهٔ working-set پیش‌فرض ۹۰ روز + تازه‌ها ۳۰ روز، اولویت حذف cold سپس کم‌ارزش‌ترین working-set تا رسیدن به سقف). عمداً **فعال نشده**؛ برای اجرای آزمایشی روی دادهٔ واقعی آماده است.

### تست‌های این فاز (همه با DB محلی و mock driver‌ها)

- `ladder.test.ts` (۴ تست): پلن نردبان، انتخاب rung، آرگومان‌های ffmpeg، transcode/rename/cleanup با runner جعلی.
- `policy.test.ts` (۲ تست): پاک‌سازی staging (فقط فایل‌های موقت قدیمی؛ مدیای واقعی و فایل تازه دست‌نخورده) و گزارش دیسک.
- `worker-archive.test.ts` (۵ تست DB): PUT→verify→READY و skip در اجرای دوم؛ backend خراب → FAILED با retry window و بدون READY؛ backend ناموجود/فایل ناپدیدشده → failure صریح؛ درین loop؛ archive-on-play برای ترک resolver از فایل کش + لینک ترک + idempotency و no-op در نبود backend.
- `migrate.test.ts` (۶ تست DB): dry-run بدون هیچ نوشتن؛ اجرای واقعی با dedupe (۳ ترک، ۲ شیء یکتا، ۴ آپلود)، manifest پیش از آپلود با وضعیت ready، لینک ۳ ترک؛ اجرای دوم با صفر آپلود (alreadyReady=4)؛ `--verify` با تشخیص corruption و تنزل replica؛ `--to master` فقط master؛ `--ladder` با transcode جعلی → دو variant (۱۲۸/۱۹۲) با URL روی `https://dl.kanzhe.ir` و فقط دو آپلود Hot.
- `eviction.test.ts` (۴ تست): working-set در بودجه، حذف cold، برش working-set در بودجهٔ تنگ، تجمیع PlayEvent.
- اجرای واقعی CLI: `node scripts/storage-migrate.mjs --dry-run --to hot` روی DB محلی (۰ ترک LOCAL_FILE) بدون خطا.

### نکتهٔ عملیاتی

- اجرای مهاجرت واقعی روی سرور نیازمند پر کردن `MEDIA_HOT_*` (و در صورت استفاده `MEDIA_MASTER_S3_*`) و تأیید شماست؛ تا آن زمان `--dry-run` کاملاً بی‌خطر است.
- `--ladder` نیازمند `MEDIA_HOT_PUBLIC_BASE` و باینری `ffmpeg` روی سرور است (`FFMPEG_PATH` برای مسیر دلخواه).

---

## ۱۳. گزارش پیاده‌سازی فاز ۴ (بکاپ، بازیابی و کپی سرد)

- **`scripts/offsite-backup.mjs`** — مقصد `s3://bucket/prefix` اضافه شد (Arvan/ParsPack) با کلیدهای `OFFSITE_S3_ENDPOINT/REGION/BUCKET/ACCESS_KEY/SECRET_KEY/FORCE_PATH_STYLE` (جدا از credentialهای آرشیو): رمزنگاری `KZOFFS1` + تأیید رمزگشایی/هش قبل از آپلود، `PutObject` + `HeadObject` تأیید وجود، مانیفست `manifest.json` در همان prefix (با `keep` و حذف قدیمی‌ها)، `--restore s3://…/<name>.enc` و `--status` روی S3 (async شد؛ تست قدیمی به‌روز و تست S3 با کلاینت جعلی اضافه شد). >۵GiB در این مسیر پشتیبانی نمی‌شود (پیام واضح)؛ فایل‌های بزرگ از مسیر کپی سرد upload.am چانکی می‌روند.
- **`scripts/cold-crypto.mjs`** — پاکت چانکی AES-256-GCM (`KZCOLD1`): هدر JSON شامل نسخه/الگوریتم/`keyId`/`chunkSize`/`plainSize`، هر چانک با nonce یکتا و AAD شامل هدر+ایندکس (جلوگیری از جابه‌جایی/برش/کلید اشتباه). خروجی encrypt: `plainSha256`, `ciphertextSha256`, `chunkCount`؛ decrypt: تأیید `keyId` و هش. تست‌ها: roundtrip چندتکه، tamper/truncate/wrong key/wrong keyId/reorder.
- **`scripts/cold-copy.mjs`** — آداپتور upload.am: رمزنگاری هر شیء به‌صورت جدا (`<plainSha256>.enc`)، آپلود presigned `token→PUT→confirm` برای ≤۸MB و multipart `create/sign-part/complete→confirm` برای بزرگ‌تر (part پیش‌فرض ۳۲MiB، حداقل ۵MiB)، ارسال `sha256` متن رمزشده در confirm، idempotent بر اساس نام/اندازه (اجرای دوم skip)، **resume** از فایل state (`<state>.enc` + state JSON؛ ناموفق در میانهٔ multipart → فقط پارت‌های باقی‌مانده آپلود می‌شوند)، و `writeAccountManifest` برای فایل `_kanzhe__manifest.json` (معادل uploaded.am از `_kanzhe/manifest.json`؛ upload.am نام‌ها را flatten می‌کند و با uuid ذخیره می‌کند). تصمیم ظرفیت (`planColdCopies`): ≤۹۵GiB سه کپی مستقل، ۹۵–۱۵۰GiB دو کپی منطقی، >۱۵۰GiB یک کپی + توصیهٔ فضای سرد دوم. `--plan --total-gb <N>`.
- **`scripts/recovery-kit.mjs`** — ساخت کیت بازیابی آروان: ۳ دامپ آخر + ۳ JSON snapshot آخر + `storage-manifest.json` + آرشیو کاور اختیاری؛ همه با `KZCOLD1` رمزنگاری می‌شوند؛ `kit-manifest.json` (هش‌ها + `keyId`، بدون کلید) و `README.txt` (مراحل بازیابی، بدون سکرت)؛ سقف حجم پیش‌فرض ۲GiB (خطای واضح در عبور). فایل‌های ورودی خام در کیت نمی‌مانند.
- **`docs/RECOVERY-RUNBOOK-FA.md`** — سناریوهای A تا E (Hot از دست رفته، CDN خراب، تعلیق پارس‌پک، از دست رفتن یک اکانت upload.am، فاجعهٔ کامل)، مدیریت/چرخش کلیدها، تصمیم ظرفیت، سؤالات باز (retention 180 روز، سهمیهٔ ۸۰۰GB) و جدول ثبت تمرین بازیابی.
- **تست‌های افزوده:** `scripts/offsite-backup.test.mjs` (+۱ تست S3: آپلود/مانیفست/restore/prune/خطای env)، `scripts/cold-crypto.test.mjs` (۴)، `scripts/cold-copy.test.mjs` (۴: ظرفیت، آپلود+رمزگشایی برگشتی، multipart resume، مانیفست)، `scripts/recovery-kit.test.mjs` (۳). همه در `npm run test:scripts`.
- **آنچه نیازمند env/تأیید شماست:** آپلود واقعی به Arvan/ParsPack/upload.am و تمرین بازیابی DB روی دادهٔ واقعی (RTO واقعی) — با پر کردن `OFFSITE_S3_*`، `MEDIA_COLD_UPLOADAM_TOKEN_ACC*`، `KANZHE_OFFSITE_KEY`/`KANZHE_COLD_KEY`/`KANZHE_RECOVERY_KEY` و تأیید شما انجام می‌شود. هیچ داده‌ای روی سرویس واقعی نوشته نشده است.

## ۱۴. گزارش پیاده‌سازی فاز ۵ (پایش، ادمین، مستندات، CI)

- **مدل `BandwidthSample`** (مایگریشن `20261221010000_bandwidth_meter`): روز UTC + گروه مسیر (`stream|media|covers|downloads`) با `bytes BIGINT`, `requests Int`, کلید مرکب؛ در `BACKUP_EXCLUDED_MODELS` (تلمتری بازسازشدنی). با `MEDIA_BANDWIDTH_METER=true` فعال می‌شود (پیش‌فرض خاموش).
- **`apps/api/src/storage/bandwidth.ts`** — شمارندهٔ حافظه‌ای + `flushBandwidth` با increment اتمیک (چند پروسه جمع می‌شوند) و `bandwidthReport` (روزهای داخل پنجره، سقف ۹۰ روز، جمع کل و به‌ازای مسیر). هوک `onResponse` در `server.ts` فقط وقتی فلگ روشن است Content-Length را برای مسیرهای مترشده ثبت می‌کند. جاب `bandwidth.flush` اضافه شد.
- **`apps/api/src/storage/admin-routes.ts`** (ثبت در `server.ts`):
  - `GET /api/v1/admin/storage/status` (`config:read`) — mode، وضعیت Hot/Master/Arvan/cold، baseها، خطاهای env، دیسک، شمارش object و replica به تفکیک backend/status، آخرین `verifiedAt`.
  - `POST /api/v1/admin/storage/sync` (`jobs:write`, audited) — `runReplicaLoop`؛ اگر هیچ backendی پیکربندی نشده باشد با ۴۰۰ رد می‌کند تا ردیف‌ها را بی‌دلیل FAILED نکند.
  - `POST /api/v1/admin/storage/doctor` (`config:read`) — env + `healthy()` واقعی هر درایور پیکربندی‌شده با timeout ۱۰ ثانیه + دیسک + خلاصهٔ replicaها.
  - `GET /api/v1/admin/storage/usage?days=N` (`analytics:read`) — گزارش مصرف روزانه/مسیر + `meterEnabled`.
  - `POST /api/v1/admin/storage/bandwidth/flush` (`jobs:write`, audited).
- **`system-health`** بلوک `storagePlan` گرفت: پیکربندی (بولین/تعداد حساب)، شمارش object و replica‌ها، `lastVerifiedAt`، `disk`، `lastBackup` (جدیدترین فایل پوشهٔ backups)، `recentFailures` (۳ replica ناموفق + ۳ AdminOperation ناموفق با پیام بریده، بدون سکرت)، `envErrors`، `bandwidthMeter`.
- **جاب‌های جدید** (قابل ساخت از `POST /api/v1/admin/jobs`): `storage.sync`، `storage.cleanup`، `bandwidth.flush`.
- **CI:** استپ «Script tests» به `.github/workflows/ci.yml` اضافه شد (`npm run test:scripts && npm run test:offsite`) کنار `lint:env`/`lint:secrets` موجود. smokeهای واقعی CDN/FTP/S3 در CI اجرا نمی‌شوند (دستی).
- **مستندات:** همین سند (§۱۰–§۱۴)، `docs/RECOVERY-RUNBOOK-FA.md`، و به‌روزرسانی‌های کوتاه در `docs/DEPLOYMENT-FA.md` و `docs/ARCHITECTURE.md`؛ `docs/STATUS.md` با `npm run status`.
- **تست‌های افزوده:** `apps/api/src/storage/bandwidth.test.ts` (۵ تست شامل DB) و `apps/api/src/storage-admin.test.ts` (۶ تست DB: ۴۰۳ ناشناس، status بدون سکرت، ۴۰۰ sync بدون backend، doctor با probe محلی، usage+flush با audit، بلوک storagePlan در system-health).

### دروازه‌های نهایی فازهای ۳–۵ (۲۰۲۶-۱۲-۲۱)

- `npm run typecheck` (۸ workspace) ✅؛ `npm run lint` ✅؛ `npm run lint:env` ✅ (۷۹ متغیر)؛ `npm run lint:secrets` ✅ (۸۶۳ فایل).
- `npm run test:scripts` ✅ **۳۶ تست** (env-parity، secret-scan، inventory، doctor، check-cdn، cold-crypto، cold-copy، recovery-kit)؛ `npm run test:offsite` ✅ ۲ تست.
- `npm test` با DB محلی: ✅ **۱۰۳۳ تست پاس، ۰ خطا** (core 163 + sourcer 57 + ui 3 + api 796 + desktop 14). ۷۰ تست جدید API در فازهای ۳–۵ اضافه شد (worker/archive، migrate، ladder، policy، eviction، bandwidth، storage-admin).
- `docs/STATUS.md` بازتولید شد: ۱۶۵ فایل تست، ۳۱۶ روت، ۳۷ مایگریشن، ۸۸ نام env.
- هیچ commit/push ای انجام نشد؛ DB محلی با دو مایگریشن جدید (`media_storage`، `bandwidth_meter`) همگام شد.

---

## ۱۵. نتیجهٔ بررسی زندهٔ زیرساخت (۲۰۲۶-۱۲-۲۱، فقط‌خواندنی + اصلاح .htaccess)

### تأییدشده

- **`dl.kanzhe.ir`:** DNS → `194.147.142.36`؛ TLS معتبر (SAN: `dl.kanzhe.ir`, `dl2.kanzhe.ir`؛ انقضا ۲۰۲۷-۰۳-۲۱). HTTP Range/206 و `Content-Range` سالم روی فایل ۱۱۴٬۹۷۶ بایتی (`Content-Range: bytes 0-1023/114976`)؛ `?probe=1` حذف و همان ۲۰۶.
- **docroot هاست دانلود:** ریشهٔ FTP حساب `3264450084.cloudydl.com` است با پوشه‌های `Maildir`, `.php`, `imap`, `domains/pz26336.parspack.net` و `public_html`. دامنهٔ `dl.kanzhe.ir` همین `/public_html` را سرو می‌کند (فایل تأیید DirectAdmin `7AAPR61cLc5N4e.txt` از دامنه ۲۰۰ داد، و `domains/dl.kanzhe.ir` وجود ندارد). ⇒ **`MEDIA_HOT_FTP_ROOT=/public_html`** (نه `/`).
- **FTP/FTPS:** ورود explicit FTPS و لیست/دانلود فایل با `basic-ftp` از این میزبان کار کرد (data channel در PASV باز شد: `194.147.142.36:35789`).
- **ParsPack S3:** `HeadBucket` و `ListObjectsV2` روی باکت `c388443` (path-style) موفق، خالی.
- **Arvan S3:** `HeadBucket` + `List` روی `kanzhe-meta-backup` (اروین `ir-thr-at1`) موفق، خالی.
- **upload.am:** هر سه توکن (اولین word هر خط `acc1/2/3` در `مخزن رمز محرمانهٔ بیرون از مخزن`؛ دنبالهٔ «100GiB/125GiB» جزو توکن نیست) معتبرند: `GET /api/v1/me` → 200، ایمیل تأییدشده، پلن Free: `retention_days=180`، `max_file_bytes=5GiB`، `storage_bytes=100GiB` برای هر سه (acc2 هم ۱۰۰GiB گزارش می‌دهد نه ۱۲۵)، مصرف تقریباً صفر.

### مسائل باز

1. **CORS هنوز غایب است:** `https://dl.kanzhe.ir` با `Origin: https://kanzhe.ir` هیچ `Access-Control-Allow-Origin` ندارد، preflight با `405`، `Accept-Ranges` روی `/` غایب، `Vary` بدون `Origin`. علت: **سرور `nginx` است و `.htaccess` را برای فایل‌های استاتیک نادیده می‌گیرد** (بدنهٔ `.htaccess` قبلی فقط متن دستور `npm run cdn:check ...` بود، نه هدر). محتوای `.htaccess` با نسخهٔ صحیح (IfModule mod_headers + CORS برای `kanzhe.ir`/`www.kanzhe.ir` + Expose-Headers + OPTIONS 204 + Cache-Control immutable برای `/audio|covers/vN/` + بلاک dotfile/`.part`) جایگزین شد؛ اما چون nginx آن را نمی‌خواند اثری نداشت. **راه‌حل: افزودن هدرها در کانفیگ nginx وبهوست dl.kanzhe.ir توسط پشتیبانی پارس‌پک/DirectAdmin، یا سرو این دامنه با Apache.** بلوک لازم برای nginx:

```nginx
map $http_origin $cors_origin {
  default "";
  "https://kanzhe.ir"      "https://kanzhe.ir";
  "https://www.kanzhe.ir"  "https://www.kanzhe.ir";
}
server {
  # داخل وبهوست dl.kanzhe.ir
  add_header Access-Control-Allow-Origin $cors_origin always;
  add_header Access-Control-Expose-Headers "Content-Range, Accept-Ranges, Content-Length, ETag" always;
  add_header Vary "Origin, Accept-Encoding" always;
  add_header Accept-Ranges "bytes" always;
  add_header Access-Control-Max-Age "86400" always;
  location ~ ^/(audio|covers)/v[0-9]+/ {
    add_header Cache-Control "public, max-age=31536000, immutable" always;
    add_header Access-Control-Allow-Origin $cors_origin always;
    add_header Access-Control-Expose-Headers "Content-Range, Accept-Ranges, Content-Length, ETag" always;
    add_header Vary "Origin, Accept-Encoding" always;
  }
  if ($request_method = OPTIONS) {
    add_header Access-Control-Allow-Origin $cors_origin always;
    add_header Access-Control-Allow-Methods "GET, HEAD, OPTIONS" always;
    add_header Access-Control-Allow-Headers "Range, If-Range, Content-Type" always;
    add_header Access-Control-Max-Age "86400" always;
    return 204;
  }
  location ~ /\.(?!well-known) { deny all; }
  location ~* \.part$ { deny all; }
}
```
(نکته: در nginx اگر مقدار `$cors_origin` خالی باشد `add_header` مقداری نمی‌فرستد.)

2. **گواهی TLS سرو FTP:** سرور FTP گواهی **منقضی** (`CN=server-194-147-142-28.da.direct`, Let's Encrypt R3, انقضا ۲۰۲۳-۰۶-۱۱) ارائه می‌دهد، نه گواهی دامنه. درایور `ftp-hot` به‌صورت پیش‌فرض verify می‌کند و با این گواهی رد می‌شود. دو راه: (الف) پارس‌پک گواهی FTP را با گواهی دامنه/معتبر جایگزین کند (بهتر)، یا (ب) با تأیید صریح شما `MEDIA_HOT_FTP_ALLOW_SELF_SIGNED=true` در `.env` (توجه: این گزینه verify را کامل خاموش می‌کند؛ رمزنگاری می‌ماند ولی MITM قابل تشخیص نیست).
3. **CDN.ir:** هاست‌نیم `https://kanzhe.218741.ir.cdn.ir` اصلاً resolve نمی‌شود (`getaddrinfo failed`) — سرویس CDN جدید در پنل فعال/تأیید نشده یا نامش متفاوت است. کانال قدیمی `dl.843445.ir.cdn.ir` برای فایل‌های docroot جواب می‌دهد (۲۰۶، `Age: 1`) ولی چون مبدأ ACAO ندارد CORS هم ندارد؛ فایل جدید از آن ۳۰۲ برمی‌گرداند. تا فعال شدن CDN، مبدأ مستقیم `dl.kanzhe.ir` کافی است.
4. **فایل‌های اضافی در docroot:** `index.html` پیش‌فرض پارس‌پک («pz26336.parspack.net») و یک PNG تست. بهتر است `index.html` حداقلی/بدون اطلاعات جایگزین یا حذف شود؛ `robots.txt` (Disallow) و `health.txt` هم هنوز نیستند و باید آپلود شوند.
5. **upload.am:** تأیید پشتیبانی دربارهٔ معنای `retention_days=180` و ظرفیت واقعی acc2 (100GiB گزارش شد، نه 125) همچنان باز است.

### قدم بعدی پس از رفع مورد ۱ و ۲

```
npm run cdn:check -- --base https://dl.kanzhe.ir --origin https://kanzhe.ir   # باید ACAO/OPTIONS/206 OK شود
npm run storage:doctor                                                         # با .env کامل
node scripts/storage-migrate.mjs --dry-run --to both
```
### بازبینی پس از اعلام پشتیبانی (۲۰۲۶-۱۲-۲۱ ۱۶:۲۱ UTC)

- پشتیبانی پارس‌پک گفت CORS فعال شد؛ تست مجدد: روی `dl.kanzhe.ir` و `dl2.kanzhe.ir` (http/https، فایل‌های txt/html و probe موقت mp3/bin که بعد پاک شد، و با Host/IP مستقیم) هنوز `Access-Control-Allow-Origin` غایب است، `OPTIONS` همچنان `405` و `Vary` بدون `Origin`. یعنی تغییر روی vhost این دامنه‌ها اعمال/رلـود نشده (احتمالاً روی دامنهٔ اصلی حساب).
- CDN جدید `https://kanzhe.218741.ir.cdn.ir` اکنون resolve و فعال است: ۲۰۶/Age:1 سالم، `?query` حذف می‌شود، ولی لبه (`edgeNN.218741.ir.cdn.ir`, Server: CDN.IR-v4.2) هم `Access-Control-Allow-Origin` ندارد و `OPTIONS` 405 است (فقط پاسخ ۳۰۲ مبدأ `ACAO: *` دارد؛ پاسخ نهایی ۲۰۶ بدون ACAO است).
- `Accept-Ranges: bytes` روی پاسخ ۲۰۰ دیده می‌شود و Range/206 درست است.

---

## ۱۶. اجرای واقعی روی سرویس‌ها (۲۰۲۶-۱۲-۲۱ عصر)

با اطلاعات به‌روز `مخزن رمز محرمانهٔ بیرون از مخزن` (فقط خواندن؛ مقادیر در گزارش/کد نیامده‌اند) این موارد واقعاً اجرا و تأیید شد:

### کلیدها

- `KANZHE_OFFSITE_KEY` و `KANZHE_COLD_KEY` (base64 32 بایت) تولید و به `مخزن رمز محرمانهٔ بیرون از مخزن` اضافه شدند (فقط در فایل محرمانه و `.env` سرور؛ باید یک کپی آفلاین از آن‌ها نگهداری شود — بدون آن‌ها کیت و کپی سرد غیرقابل‌بازیابی‌اند). `KANZHE_RECOVERY_KEY` جداگانه ساخته نشد؛ کیت از `KANZHE_OFFSITE_KEY` استفاده می‌کند.

### `storage-doctor` زنده (env کامل از `مخزن رمز محرمانهٔ بیرون از مخزن`)

- `hot.ftp` ✅ — `PWD /domains/pz26336.parspack.net/public_html`؛ put/SIZE/RNFR-RNTO/remove ۲۰ بایت سالم. (با `MEDIA_HOT_FTP_ROOT=/public_html` و برای گواهی منقضی سرور FTP فعلاً `MEDIA_HOT_FTP_ALLOW_SELF_SIGNED=true`.)
- `master.s3` ✅ — `HeadBucket + put/get/delete round-trip ok` روی `c388443` (ParsPack).
- `arvan.s3` ✅ — `HeadBucket + put/get/delete round-trip ok` روی `kanzhe-meta-backup`.
- `cold.uploadam` ✅ — `GET /me` ۲۰۰.
- `hot.http` ⚠️ — `HEAD 200`؛ ACAO برای `https://kanzhe.ir` هنوز غایب (منتظر nginx).
- دو باگ حین اجرای واقعی رفع شد: (۱) `storage-doctor` پس از `ensureDir('.doctor')` مسیر نسبی می‌ساخت چون basic-ftp داخل پوشه می‌شود (حالا مسیرها absolute از `PWD`؛ تست fake هم واقعی شد)؛ (۲) `offsite-backup.mjs` در ویندوز CLI را اجرا نمی‌کرد (`new URL(import.meta.url).pathname` vs `fileURLToPath`) — رفع شد.

### بکاپ آفلاین روی Arvan (S3 واقعی)

- ۵ فایل از `/music/backups` سرور ایران (۳ دامپ آخر DB + JSON snapshot ۷۲٬۹۸۶٬۸۴۵ بایتی از والیوم `music_backups` + manifest دیپلوی) با `offsite-backup.mjs --dest s3://kanzhe-meta-backup/offsite` رمزنگاری (`KZOFFS1`) و آپلود شدند؛ `manifest.json` با هش‌ها نوشته شد؛ `--status` → `ok:true`.
- **تمرین بازیابی واقعی:** `--restore s3://kanzhe-meta-backup/offsite/2026-12-21T16-50-13-655Z-db-20261221-033001.sql.gz.enc --out …` → ۲۳٫۹ ثانیه (دانلود ۱۲MB + رمزگشایی)؛ `sha256` بازگشتی `c556270e…` دقیقاً برابر دامپ مبدأ.

### کیت بازیابی روی Arvan

- `recovery-kit.mjs` با ۳ دامپ آخر + JSON snapshot ساخت: **۱۰۸٫۵MB** (۴ فایل `.enc` + `kit-manifest.json` + `README.txt`)؛ در `s3://kanzhe-meta-backup/recovery-kit/2026-12-21/` آپلود و با `ListObjectsV2` تأیید شد (۶ شیء).
- کاورها (۲۸٬۳۹۵ فایل، **۲٫۵GB** در والیوم `music_media_cache`) به‌دلیل سقف ۲GB داخل کیت نرفتند؛ باید در فاز بعد جداگانه (آرشیو zstd/سطل جدا) پشتیبان شوند.

### کپی سرد upload.am (واقعی)

- دامپ DB `db-20261221-033001.sql.gz` (۱۱٬۸۸۵٬۷۰۷ بایت) در هر سه حساب به‌صورت جداگانه رمزنگاری (`KZCOLD1`، ۲ چانک، ۱۱٬۸۸۵٬۸۷۷ بایت) و با upload.am multipart آپلود شد:
  - acc1 → uuid `b79e5157-8a4f-425d-bdad-758756d5edbe` (۳۰ ثانیه)
  - acc2 → uuid `6289164c-b96a-4c26-96a0-4b2dadc905a2` (۱۹ ثانیه)
  - acc3 → uuid `131aac73-868d-44dc-a57f-2de5fdada5b6` (۲۱ ثانیه)
- در هر حساب `_kanzhe__manifest.json` (۵۹۵ بایت) ساخته و آپلود شد.
- **تأیید رفت‌وبرگشت:** از acc1 دانلود شد (پلن رایگان: ۲۰۲/۴۲۹ انتظار ۱۰ ثانیه‌ای)، رمزگشایی شد و `plainSha256` با دامپ مبدأ مطابقت کرد.
- JSON snapshot (۷۲٬۹۸۶٬۸۴۵ بایت) هم در هر سه حساب جداگانه رمزنگاری و آپلود شد (۹ چانک، ۷۲٬۹۸۷٬۲۳۹ بایت): acc1 `dbc4aa26…`، acc2 `87ac1619…`، acc3 `e8b2cba1…`؛ هر سه در ~۱۰۰ ثانیه.
- مانیفست `_kanzhe__manifest.json` هر سه حساب به‌روزرسانی شد (۹۵۷ بایت، ۲ ورودی: دامپ DB و JSON snapshot) و لیست فایل‌های هر سه حساب هر سه شیء را نشان می‌دهد.

### موجودی واقعی سرور ایران (فقط‌خواندنی)

- `/music`: دیپلوی داکر (`music-api-1`, `music-web-1`, `music-postgres-1`)؛ Node/ffmpeg داخل کانتینر API موجودند (`v22.24.0`, `/usr/bin/ffmpeg`).
- دیتابیس: **۳۸٬۴۴۹ ترک**؛ `streamUrl LIKE '/api/v1/media/%'` = **۰**؛ دارای `sourceUrl` = ۲۹٬۳۸۱؛ `streamUrl` مطلق http(s) = ۳۲٬۳۹۲. ⇒ دامنهٔ مهاجرت LOCAL_FILE خالی است؛ مسیر اصلی آرشیو همان resolver + archive-on-play است.
- `/music/media` روی سرور خالی است (۸KB، ۱ فایل)؛ والیوم `music_media_cache` برابر **۲٫۵GB / ۲۸٬۳۹۵ کاور** است (پوشهٔ audio وجود ندارد).
- بکاپ‌ها: `/music/backups` سه دامپ اخیر ~۱۱٫۹MB + source tgz ~۵۲۰MB؛ والیوم `music_backups` دامپ‌های JSON روزانه ~۶۸–۷۳MB.
- دیتابیس تولیدی هنوز جدول‌های `MediaObject`/`MediaReplica` را ندارد ⇒ بیلد API روی سرور پیش از این تغییرات است.

### کارهای باقی‌مانده

1. ~~**CORS روی nginx**~~ — **حل شد (۲۰۲۶-۱۲-۲۱ ۱۷:۳۶):** `dl.kanzhe.ir` اکنون `Access-Control-Allow-Origin: *` می‌دهد، `OPTIONS` → `204`، `Range/206` و `Accept-Ranges: bytes` سالم؛ `npm run cdn:check` همهٔ موارد کلیدی OK. نکتهٔ کوچک: `Access-Control-Allow-Headers` فعلاً `Origin, Content-Type, Accept, Authorization` است و `Range, If-Range` را ندارد (برای پخش media معمولاً preflight لازم نیست چون Range در مرورگرهای جدید safelisted است؛ در صورت امکان بهتر است به Allow-Headers اضافه شود).
2. ~~**گواهی TLS سرو FTP**~~ — **تصمیم (۲۰۲۶-۱۲-۲۱):** کاربر `MEDIA_HOT_FTP_ALLOW_SELF_SIGNED=true` را به‌عنوان راه‌حل موقت تأیید کرد (رمزنگاری FTPS برقرار است ولی verify گواهی خاموش؛ چون گواهی فعلی سرور FTP منقضی است). این مقدار در `مخزن رمز محرمانهٔ بیرون از مخزن` ثبت شد و باید در `.env` سرور هم بیاید؛ اصلاح گواهی FTP در پنل همچنان توصیه می‌شود تا بتوان این flag را خاموش کرد.
3. **دیپلوی بیلد جدید API** برای فعال‌شدن کدهای فاز ۱–۵، مایگریشن‌ها و archive-on-play روی تولید — این نیاز به تأیید شما دارد چون درخت کاری شامل ۱۸۵ فایل تغییریافته/غیرکامیت (از جمله کارهای طراحی) است و `scripts/deploy.sh` کل بسته را می‌فرستد؛ پیشنهاد: کامیت روی شاخه/دیپلوی بعد از سبز شدن CORS.
4. پر کردن `MEDIA_*`/`OFFSITE_S3_*` در `.env` سرور (آماده در `مخزن رمز محرمانهٔ بیرون از مخزن`) در همان زمان دیپلوی؛ سپس `storage:doctor` روی سرور، `preferHot` و `MEDIA_BANDWIDTH_METER=true`.
5. تیکت upload.am برای `retention_days=180` و ظرفیت acc2 (۱۰۰ یا ۱۲۵GiB).
6. پشتیبان‌گیری کاورها (۲٫۵GB) خارج از والیوم.

---

## ۱۷. محاسبهٔ حجم آرشیو و پهنای باند برای پخش از سرورهای خودمان (۲۰۲۶-۱۲-۲۱)

**دادهٔ واقعی از DB تولیدی:** ۳۸٬۴۴۹ ترک (۳۸٬۲۵۸ ترک با مدت معتبر)؛ مجموع مدت **۱۱٬۶۵۷٬۹۱۸ ثانیه = ۳٬۲۳۸٫۳ ساعت**؛ میانگین ۵:۰۵؛ پراکندگی `qualityBitrate`: ۳۲۰k = ۲۵٬۷۲۹، ۱۹۲k = ۱۰٬۹۰۸، ۱۲۸k = ۱٬۷۹۹؛ وزن‌دار بر اساس بیت‌ریت متادیتا = **۳۷۲٫۲GB**.

### فضا (اگر فایل‌ها را خودمان نگه داریم)

| سناریو | حجم |
|---|---|
| فقط ۱۲۸k | ۱۸۶٫۵ GB |
| فقط ۱۹۲k | ۲۷۹٫۸ GB (۲۷۳ GiB) |
| فقط ۳۲۰k | ۴۶۶٫۳ GB |
| نردبان ۱۲۸ + ۱۹۲ | ۴۶۶٫۳ GB |
| نردبان ۱۲۸ + ۱۹۲ + ۳۲۰ | ۹۳۲٫۶ GB |
| Master با بیت‌ریت فعلی متادیتا (عمدتاً ۳۲۰) | ~۳۷۲ GB |
| اگر Master بی‌اتلاف (FLAC ~۹۰۰–۱۰۰۰k) هم داشته باشیم | ~۱٫۳–۱٫۵ TB اضافه |

جمع‌بندی برای معماری خودمیزبان با آرشیو فعلی: **Master ~۳۷۲GB + Hot ۱۹۲k ~۲۸۰GB = ~۶۵۲GB** (با ۱۲۸k اضافه ~۸۳۸GB)؛ با ۲۰–۲۵٪ فضای آزاد ⇒ **~۸۰۰GB تا ۱TB** دیسک مفید. هاست دانلود فعلی (۲۰۰GB) کل آرشیو ۱۹۲k را جا نمی‌دهد (~۲٬۳۱۵ ساعت ≈ ۷۱٪ ⇒ ~۲۷٬۰۰۰ ترک)؛ یا باید فضای Hot بزرگ‌تر شود یا Hot همان working-set بماند (طرح فعلی). کپی سرد upload.am (۳۰۰–۳۲۵GiB) برای Master ۳۷۲GB حتی یک کپی کامل هم نمی‌شود (۳۷۲GB ≈ ۳۴۷GiB)؛برای ۱۹۲k (۲۸۰GB=۲۶۱GiB) یک کپی جا می‌شود نه دو کپی — طبق قاعدهٔ ظرفیت، برای آرشیو خودمیزبان به فضای سرد دوم (یا Master با حجم کمتر) نیاز است.

### پهنای باند (۱ شنونده)

| بیت‌ریت | Mbps خالص | با ۲۰٪ سربار | ترافیک هر ساعت |
|---|---|---|---|
| ۱۲۸k | ۰٫۱۲۸ | ۰٫۱۵ | ۵۷٫۶ MB |
| ۱۹۲k | ۰٫۱۹۲ | ۰٫۲۳ | ۸۶٫۴ MB |
| ۳۲۰k | ۰٫۳۲ | ۰٫۳۸ | ۱۴۴ MB |

- ۱۰۰ شنوندهٔ هم‌زمان @۱۹۲k ≈ **۲۳ Mbps**؛ ۵۰۰ نفر ≈ ۱۱۵ Mbps؛ ۱۰۰۰ نفر ≈ ۲۳۰ Mbps.
- ۱۰۰ کاربر × ۱ ساعت/روز @۱۹۲k = **۲۵۹ GB/ماه**؛ ۱٬۰۰۰ کاربر = **۲٫۵۹ TB/ماه**؛ ۱٬۰۰۰ کاربر × ۳ ساعت = ۷٫۸ TB/ماه؛ ۱۰٬۰۰۰ کاربر × ۱ ساعت = ~۲۶ TB/ماه.
- سهمیهٔ فعلی هاست دانلود (۸۰۰GB/ماه) @۱۹۲k = ۹٬۲۵۹ ساعت شنونده ≈ **۳۰۹ ساعت در روز** ⇒ حدود ۳۰۰ کاربر هر کدام ۱ ساعت/روز (یا ۱۰۰ کاربر × ۳ ساعت)؛ @۱۲۸k ≈ ۴۶۳ ساعت/روز.
- سرور خودی: برای شروع (تا ~۵۰۰ شنوندهٔ هم‌زمان) پورت **۱۰۰ Mbps** با ترافیک ~۵–۱۰TB/ماه؛ برای چند هزار هم‌زمان **۱ Gbps** و ۳۰TB+/ماه. سرویس استاتیک nginx برای MP3 بار CPU/RAM بسیار کمی دارد: **۲–۴ vCPU، ۴–۸GB RAM، NVMe ۵۰۰GB–۱TB**؛ گلوگاه واقعی فقط پهنای باند/ترافیک است. CDN جلو آن برای پیک‌ها توصیه می‌شود.

---

## ۱۸. آپلود کاور و گیت‌های انتشار (۲۰۲۶-۱۲-۲۱)

- **مدل داده:** `Track.coverMediaObjectId` (nullable، `onDelete: SetNull`، ایندکس) + رابطهٔ `TrackCover` به `MediaObject` (مایگریشن `20261221020000_cover_media`). شیء کاور `kind='cover'` با کلید `covers/v1/<sha256>.<ext>` است.
- **`ingestCoverFile`** در `storage/ingest.ts`: فقط فرمت‌های raster مجاز `coverKey` (jpg/jpeg/png/webp/gif/avif)؛ SVGهای placeholder روی مبدأ می‌مانند. مثل صوت، replicaها `PENDING` ساخته می‌شوند و worker آپلود+verify می‌کند.
- **`migrateCovers` + `scripts/storage-covers.mjs` (`npm run storage:covers`):** اسکن `KANZHE_COVER_DIR` (پیش‌فرض `.media/covers`) برای کاورهای محلی ارجاع‌شده در `Track.coverUrl`؛ گروه‌بندی ترک‌های هم‌کاور روی یک شیء؛ `--dry-run` بدون هیچ نوشتن؛ مانیفست `covers-manifest.json` قبل از اولین آپلود؛ آپلود idempotent (replica READY دوباره آپلود نمی‌شود)؛ `--verify` عدم تطابق را گزارش و replica را FAILED می‌کند؛ اتصال `Track.coverMediaObjectId`؛ گزارش `uploaded/alreadyReady/verifyOk/verifyFailed/tracksLinked/errors`.
- **سریالایزر:** `TRACK_PUBLIC_SELECT` و دو مسیر جزئیات `coverMediaObject` را با replica READY روی `ftp-hot` include می‌کنند؛ `publicTrack` فقط وقتی `coverUrl` نسبی `/api/v1/covers/...` و `preferHot` و `coverBase` فعال و replica کاور READY باشد آن را به `${coverBase}/covers/v1/...` بازنویسی می‌کند و رابطهٔ داخلی را حذف می‌کند. `coverUrlOnBase` قدیمی حذف شد (دیگر بازنویسی بدون replica ممکن نیست).
- **گیت‌های انتشار:** `release-mobile.yml` قبل از build و `release-desktop.yml` در یک job جدا‌ی `quality` (قبل از هر سه پلتفرم) همان گیت‌های CI را اجرا می‌کنند: `prisma generate`، `typecheck`، `lint`، `lint:secrets`، `lint:env`، `lint:admin-dto`، `lint:tone`، `lint:design`، `tokens:check`، `status`، `npm test`، `test:scripts` + `test:offsite`.
- **تست‌ها:** `storage/migrate-covers.test.ts` (dry-run/آپلود/لینک/idempotency/verify و demote) و تست بازنویسی کاور در `storage-hot-bridge.test.ts`.

---

## ۱۹. خودکارسازی بکاپ شبانه (۲۰۲۶-۱۲-۲۱)

- `scripts/nightly-storage-backup.sh` (نصب روی سرور در `/usr/local/bin/kanzhe-nightly-storage-backup.sh`، cron ساعت ۰۵:۰۰): کپی جدیدترین دامپ DB میزبان به کانتینر، `offsite-backup --keep 14` برای DB و JSON به `s3://kanzhe-meta-backup/offsite`، ساخت و آپلود `recovery-kit` روزانه به `recovery-kit/<date>/` با نگه‌داری ۷ روز، و کپی سرد روی هر سه اکانت upload.am.
- `scripts/s3-upload-kit.mjs`: آپلود فایل‌های کیت (از قبل رمزنگاری‌شده با `KZCOLD1`) به S3 + پاک‌سازی خودکار پوشه‌های تاریخ قدیمی (`ListObjectsV2`/`DeleteObjects`).
- `scripts/offsite-backup.mjs`: اگر `OFFSITE_S3_*` تنظیم نباشد، از `MEDIA_ARVAN_S3_*` کانتینر استفاده می‌کند (نیازی به تکرار secret در compose نیست).
- فراخوانی‌ها از میزبان با `docker exec` انجام می‌شود؛ اسکریپت‌های به‌روز داخل `/app/scripts` کانتینر هم‌گام شده‌اند.

---

## ۲۰. اجرای نهایی کاورها، پایش و زمان‌بندها (۲۰۲۶-۱۲-۲۲)

- **آپلود کاورها کامل شد:** ۲۳٬۵۵۰ شیء کاور (`kind=cover`) ساخته شد؛ **۲۳٬۵۵۰ replica READY روی Hot و ۲۳٬۵۵۰ روی Master**، `cover_failed_any=0`، `tracks_local_unlinked=0`؛ همهٔ ترک‌های دارای کاور محلی (`coverMediaObjectId`) لینک شدند. آپلود اولیه با ۴ شارد موازی روی سرور انجام شد (مصرف تقریبی ۲۳٫۵ کیلوفایل یکتا، ~۲٫۵GB در هر بکند) و سپس یک پاس نهایی روی پوشهٔ اصلی برای کاورهای جدید/جامانده اجرا شد (۷ آپلود جدید، `alreadyReady=47,081`).
- **بازیابی خطاهای S3:** آپلود همزمان ۴ شارد روی ParsPack S3 خطای گذرای `UnknownError` داد (حدود ۱۰٪)؛ حالت `--failed-only` به `migrateCovers`/CLI اضافه شد (`reset nextAttemptAt` + `syncReplicaRow`) و در سه پاس، `master_failed` از ۲۵۳۵ به **۰** رسید (Hot هرگز fail نشد). تست واحد این مسیر هم به `migrate-covers.test.ts` اضافه شد.
- **فعال‌سازی:** `mediaRouting` در Config تولید = `preferHot:true`, `hotBase/directBase/coverBase=https://dl.kanzhe.ir`. ترک‌های لینک‌شده الان `coverUrl=https://dl.kanzhe.ir/covers/v1/...` می‌گیرند (تست نمونه: ۲۰۰ از Hot). پخش صوت دست‌نخورده است چون هیچ audio replica وجود ندارد (`stream` → 206 audio/mpeg تست شد).
- **متر پهنای باند:** `MEDIA_BANDWIDTH_METER=true` روی سرور و در compose؛ کانتینر با env جدید بازسازی شد. با یک درخواست کاور، `bandwidth.flush` اجرا و ردیف `BandwidthSample` ثبت شد (`flushed=1 bytes=132286 requests=1`).
- **جاب‌های زمان‌بند (ScheduledJob):** `storage.sync` هر ۱۵ دقیقه (`{"limit":50}`)، `storage.cleanup` روزانه (`{"staleHours":24}`)، `bandwidth.flush` هر ۶۰ دقیقه؛ هر سه با `enabled=true` و در اولین تیک زمان‌بند با `OK` اجرا شدند (`storage.sync`: scanned=0؛ `storage.cleanup`: removed=0، diskUsed=50.7% free=27.8GB).
- **بکاپ شبانه:** cron میزبان `0 5 * * * /usr/local/bin/kanzhe-nightly-storage-backup.sh` نصب شد و یک اجرای کامل تست با موفقیت انجام داد (جزئیات در `docs/RECOVERY-RUNBOOK-FA.md`).
- **پاک‌سازی:** symlink-dirهای شارد، manifestهای موقت، لاگ‌های retry/pilot و فایل‌های موقت داخل والیوم `media_cache` حذف شدند؛ فقط `.media/covers` (منبع کاورها)، `audio-cache` و بکاپ‌های کانتینر باقی ماندند.

---

## ۲۱. بهبودها و ابزارهای عملیاتی پس از فعال‌سازی (۲۰۲۶-۱۲-۲۲)

- **جست‌وجوی فینگلیش تقویت شد:** علاوه بر armهای strict و loose موجود، لایهٔ سوم `wordFoldArm` اضافه شد که هر کلمهٔ کوئری را به اسکلت صامت‌ها تبدیل و همه را در `searchFold` ذخیره‌شده جست‌وجو می‌کند (پوشش اختلاف فاصله در نام‌های مرکب مثل «Amirabbas» و غلط املایی مثل «abbas/abas»). این fallback در `/api/v1/tracks?q=`, آرشیو، جست‌وجوی تلگرام و ایمپورت لیست‌ها فعال است؛ تست زنده: `amir abas golab` → Amirabbas Golab. متن placeholder جست‌وجو هم به «(فینگلیش هم می‌شود)» به‌روز شد.
- **`npm run test:db`:** اسکریپت `scripts/test-with-db.mjs` (سازگار ویندوز/لینوکس) کل تست‌ها را با `DATABASE_URL` واقعی اجرا می‌کند تا ۴۳ تست دیتابیس‌محور skip نشوند؛ در این اجرا ۱۰۶۳ تست پاس شد.
- **پروب تولید `scripts/probe-prod.mjs`:** سلامت `/readyz`، تحویل کاور، Range صوت (206) و preflight کورس Hot (شامل Range/If-Range) را می‌سنجد؛ روی سرور در cron `15 6 * * *` (اجرا داخل کانتینر API) نصب شد و log در `/var/log/kanzhe-probe.log` ثبت می‌شود. اجرای دستی از داخل کانتینر هم موفق بود.
- **بازبینی امنیتی:** پیکربندی SSH سرور ایران از قبل سخت‌سازی شده (`PermitRootLogin prohibit-password`, `PasswordAuthentication no`). دسترسی کلید root به رلهٔ اروپا از این میزبان برقرار نشد (`Permission denied (publickey)`) و برای بررسی جداگانه نیاز به کلید/مسیر مدیریتی دارد.
- **وابستگی‌ها:** Next نصب‌شده ۱۵٫۵٫۳۱ (به‌روز) است؛ ۳۷ هشدار باقی‌ماندهٔ `npm audit` عمدتاً زنجیرهٔ توسعهٔ Expo/Metro/ws است و ارتقای major آن‌ها (Expo 58) در پنجرهٔ جداگانه انجام می‌شود.

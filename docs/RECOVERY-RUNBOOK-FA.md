# کتاب بازیابی کانژه (Hot / CDN / بکاپ / کپی سرد)

**مرجع:** `docs/STORAGE-CDN-PLAN-FA.md` §۱۲–§۱۴
**دامنهٔ Hot:** `https://dl.kanzhe.ir`

این runbook برای هر سناریوی خرابی می‌گوید چه چیزی را از کجا بازیابی کنی و چطور تأیید کنی. اعداد RPO/RTO در بخش ۷ توضیح داده شده‌اند؛ هر بازیابی واقعی روی سرور باید زمان و نتیجه‌اش را در پایین همین فایل ثبت کند.

## ۱. نقشهٔ سه لایه

| لایه | محل | نقش | رمزنگاری |
|---|---|---|---|
| Hot | هاست دانلود پارس‌پک، `https://dl.kanzhe.ir` (+ CDN اختیاری) | سرو مستقیم پخش با ۳۰۲/پخش مستقیم | ندارد (فایل محتوامحور) |
| Master | ParsPack Cloud Storage (`MEDIA_MASTER_S3_*`، خصوصی، path-style) | نسخهٔ مرجع/اصلی (FLAC/WAV) + قابل‌بازسازی برای Hot | ندارد (باکت خصوصی) |
| Arvan | `kanzhe-meta-backup` (خصوصی، ۵GB) | «کیت بازیابی»: دامپ‌های DB + JSON snapshot + مانیفست + README | هر فایل با `KZCOLD1` (کلید `KANZHE_RECOVERY_KEY`/`KANZHE_OFFSITE_KEY`) |
| Cold | upload.am ×۳ (۱۰۰/۱۲۵/۱۰۰GiB) | کپی سرد رمزنگاری‌شدهٔ یک‌به‌یک اشیا + `_kanzhe__manifest.json` | `KZCOLD1` چانکی (کلید `KANZHE_COLD_KEY`) |
| Local staging | `<IMPORT_DIR>/.media-store` (اختیاری) | کپی موقت برای worker | ندارد؛ پس از READY می‌تواند پاک شود |

## ۲. سناریو A — Hot از دست رفت (سرور دانلود خالی/تخلیه/تغییر هاست)

1. `storage-manifest.json` (خروجی مهاجرت) یا جدول `MediaReplica` منبع کلیدهاست؛ Master منبع بایت‌های اصلی است.
2. روی سرور جدید: `MEDIA_HOT_*` را برای میزبان جدید در `.env` بگذار و `npm run storage:doctor` را اجرا کن (probe واقعی FTPS/PUT/HEAD/RNTO).
3. بازسازی Hot از Master: ابتدا `--dry-run`، سپس:
   ```
   node scripts/storage-migrate.mjs --to hot --verify --manifest ./storage-manifest.json
   ```
   (در صورت داشتن فایل‌های اصلی روی دیسک؛ وگرنه با اسکریپت دانلود از Master و ingest مجدد — `--to hot` replica را از فایل محلی می‌سازد و verify می‌کند.)
4. `npm run cdn:check -- --base https://dl.kanzhe.ir --origin https://kanzhe.ir` باید ۲۰۶/CORS/Accept-Ranges را OK بدهد.
5. اگر در این فاصله Hot در دسترس نیست، پل را خاموش کن تا پخش از مبدأ ادامه یابد:
   `PATCH /api/v1/admin/config/media-routing` با `{"hosts":[], "preferHot": false}`.

## ۳. سناریو B — CDN خراب یا query/۳۰۲ ناسازگار

- `mediaRouting.hotBase` را از دامنهٔ CDN به دامنهٔ مستقیم (`MEDIA_HOT_DIRECT_BASE`) تغییر بده یا `preferHot` را موقتاً false کن (پخش از gateway؛ بدون قطعی).
- با `scripts/check-cdn.mjs --redirect-path /api/v1/stream/<id> --origin https://kanzhe.ir` مشخص کن CDN ریدایرکت را پاس می‌دهد یا خودش follow می‌کند.

## ۴. سناریو C — تعلیق ParsPack (هاست دانلود + S3)

1. Hot از دسترس خارج است → پل را خاموش کن (`preferHot:false`) تا پخش از resolver/کش ادامه پیدا کند.
2. دیتابیس: جدیدترین دامپ را از کیت آروان (`kit-manifest.json` newest `db-dump`) با کلید بازیابی رمزگشایی و روی Postgres تازه بازیابی کن:
   ```
   KANZHE_RECOVERY_KEY=... node scripts/cold-crypto.mjs decrypt <db-dump>.enc db.sql
   pg_restore ... / psql ...
   ```
   sha256 را با `kit-manifest.json` مقایسه کن.
3. JSON snapshot رمزگشایی‌شده را از طریق مسیر restore ادمین (سوپرادمین) بازگردان.
4. Hot جدید (هاست دیگر یا سرور اختصاصی) با `MEDIA_HOT_*` جدید؛ بایت‌های اصلی را از کپی سرد upload.am (رمزگشایی با `KANZHE_COLD_KEY` روی فایل‌های `<sha>.enc`) یا از Master بازگردان و با `storage-migrate` دوباره ingest کن.
5. `mediaRouting.hotBase` را به میزبان جدید عوض کن و `preferHot` را روشن کن.

## ۵. سناریو D — از دست رفتن یک اکانت upload.am

- هر حساب مانیفست `_kanzhe__manifest.json` جدا دارد؛ کپی‌های دیگر را دست نزن.
- اگر شیئی فقط در همان حساب بود، از Master/Arvan kit بازسازی‌اش کن و به حساب دیگر بفرست (`cold:copy --file <enc> --account accN`).
- تا وقتی `retention_days=180` از پشتیبانی تأیید نشده، کپی‌های upload.am را «کوتاه‌مدت تا ۱۸۰ روز» فرض کن، نه آرشیو دائمی.

## ۶. سناریو E — فاجعهٔ کامل (سرور ایران از دست رفت)

1. سرور جدید + Postgres + `.env` (کلیدها از مدیر رمز آفلاین؛ هیچ‌کدام در گیت نیست).
2. دامپ DB از Arvan kit (`cold-crypto decrypt`) → restore دیتابیس.
3. JSON snapshot (آخرین) → restore از API یا مستقیم.
4. `system-health` و `MediaReplica` را ببین (`GET /api/v1/admin/storage/status`)؛ replicaهای READY باید میزبان‌های جدید را نشان بدهند، وگرنه با `storage:doctor` و `storage:migrate` بازسازی کن.
5. DNS: `kanzhe.ir` و `dl.kanzhe.ir` به مقصد جدید.
6. `check-cdn` + یک پخش واقعی + یک دانلود واقعی.

## ۷. RPO / RTO و وضعیت تست

- **RPO**: آخرین بکاپ آفلاین/ابری؛ `npm run offsite:status` باید `ageSeconds < 26h` و RTO verify را زیر آستانهٔ `KANZHE_OFFSITE_MAX_RTO_SECONDS` (پیش‌فرض ۹۰۰ ثانیه) نشان دهد.
- **RTO verify** چیزی است که `offsite-backup` در هر بکاپ اندازه می‌گیرد (رمزگشایی + sha256). مقدار آن در `manifest.latest.restoreVerifyMs` و `offsite:status` دیده می‌شود.
- **RTO کامل بازیابی DB** باید روی محیط تست با دامپ واقعی اندازه‌گیری و اینجا ثبت شود (هنوز انجام نشده — اقدام باز فاز ۴).
- تمرین محلی رمزنگاری/رمزگشایی و بازیابی فایل با پسوند/کلید درست در تست‌های `scripts/offsite-backup.test.mjs`, `scripts/cold-crypto.test.mjs`, `scripts/cold-copy.test.mjs`, `scripts/recovery-kit.test.mjs` پوشش داده شده است.

| تاریخ | سناریو | دامپ واقعی؟ | RPO | RTO | نتیجه/یادداشت |
|---|---|---|---|---|---|
| ۲۰۲۶-۱۲-۲۱ | بازیابی دامپ DB از Arvan S3 (offsite/…sql.gz.enc) → رمزگشایی → مقایسه sha256 | بله (`db-20261221-033001.sql.gz`) | آخرین دامپ ۰۳:۳۰ همان روز | ۲۴ ثانیه (دانلود ۱۲MB + رمزگشایی) | sha256 برابر `c556270e…` ✅ |
| ۲۰۲۶-۱۲-۲۱ | کپی سرد upload.am acc1: دانلود شیء رمزنگاری‌شده → رمزگشایی `KZCOLD1` → مقایسه sha256 | بله (همان دامپ) | — | ~۱۰–۲۰ ثانیه انتظار پلن رایگان + دانلود | sha256 برابر ✅؛ mانیفست `_kanzhe__manifest.json` در هر سه حساب |
| ۲۰۲۶-۱۲-۲۱ | بازیابی کامل دامپ `/music/backups/db-20261221-033001.sql.gz` روی Postgres 16 تازه (پایگاه تست `kanzhe_restore_20261221`) با `psql` | بله (دیتابیس تولیدی) | آخرین دامپ ۰۳:۳۰ همان روز (همان لحظه ۳۸٬۳۶۵ ترک در برابر ۳۸٬۴۴۹ ترک فعلی تولید؛ ~۸۴ ترک) | ۹٫۷ ثانیه برای اعمال دامپ روی پایگاه خالی (حجم نهایی ۸۰MB؛ دانلود ۱۲MB جدا) | ✅ ۳۸٬۳۶۵ ترک، ۹ کاربر، ۷٬۹۹۱ هنرمند، ۶ Config؛ خطا صفر. نکته: `psql` محلی ۱۶٫۹ دستورهای `\restrict/\unrestrict` دامپ ۱۶٫۱۶ را نمیشناخت (۲ خط فیلتر شد) و نقش `kanzhe` باید در کلاستر مقصد وجود داشته باشد؛ روی کانتینر تولیدی با `psql` ۱۶٫۱۶ این مشکلها نیست. |

## ۸. کلیدها و چرخش

- `KANZHE_BACKUP_KEY`: رمزنگاری JSON snapshot/بکاپ داخلی API (AES-256-GCM، `backup.ts`).
- `KANZHE_OFFSITE_KEY`: رمزنگاری `scripts/offsite-backup.mjs` (پاکت `KZOFFS1`).
- `KANZHE_COLD_KEY` / `KANZHE_RECOVERY_KEY`: پاکت چانکی `KZCOLD1` برای upload.am و کیت بازیابی (در نبودشان از `KANZHE_OFFSITE_KEY` استفاده می‌شود).
- هیچ‌کدام نباید در گیت/چت/لاگ باشند (`npm run lint:secrets`). نسخهٔ آفلاین (مدیر رمز یا فلش رمزنگاری‌شده در جای دیگر) الزامی است؛ بدون کلید، کیت و کپی سرد غیرقابل بازیابی‌اند.
- `keyId` در هدر پاکت‌ها/مانیفست‌ها (`kit-manifest.json`، `_kanzhe__manifest.json`) ثبت می‌شود تا در چرخش کلید معلوم باشد هر فایل با کدام کلید باز می‌شود. چرخش: کلید جدید را هم‌زمان با کلید قدیم در محیط نگه دار، کپی‌های سرد جدید را با آن بساز و بعد کلید قدیم را بازنشسته کن.

## ۹. تصمیم ظرفیت کپی سرد (بدون حدس)

قاعده در `scripts/cold-copy.mjs --plan` پیاده شده است:

| حجم آرشیو | تعداد کپی | یادداشت |
|---|---|---|
| ≤ ۹۵GiB | ۳ کپی مستقل (هر اکانت یکی) | ظرفیت ۳۲۵GiB |
| ۹۵–۱۵۰GiB | ۲ کپی منطقی، پخش‌شده بین سه اکانت | |
| > ۱۵۰GiB | ۱ کپی کامل + توصیهٔ صریح فضای سرد ارزان دوم بیرون از ایران | |

عدد واقعی را از `npm run storage:inventory -- --json` و سپس `node scripts/cold-copy.mjs --plan --total-gb <N>` بگیر؛ تا آن زمان هر عددی حدس است.

## ۱۰. سؤالات باز پشتیبانی

- upload.am: معنی `retention_days=180` در پلن رایگان (حذف خودکار یا فقط عمر لینک اشتراکی؟) — تا پاسخ، آرشیو بلندمدت فقط روی Master/Arvan kit حساب می‌شود.
- ParsPack: آیا آپلود FTP و CDN pull جزو سهمیهٔ ۸۰۰GB ماهانه است؟ قیمت هر GB اضافه؟

## زمان‌بندی خودکار بکاپ (روی سرور ایران)

- `cron` میزبان تا امروز فقط بکاپ روزانهٔ DB را داشت:
  `30 3 * * * /bin/bash /music/backups/backup-db.sh >> /var/log/music-backup.log 2>&1`
- از این پس `0 5 * * * /usr/local/bin/kanzhe-nightly-storage-backup.sh >> /var/log/kanzhe-nightly.log 2>&1` نیز اجرا می‌شود (اسکریپت در `scripts/nightly-storage-backup.sh` مخزن نگهداری می‌شود و نسخهٔ نصب‌شده در `/usr/local/bin` است). هر شب:
  1. جدیدترین `db-*.sql.gz` میزبان را به والیوم `/app/apps/api/backups` کانتینر API کپی می‌کند (با استریم و کاربر `node` تا مالکیت فایل درست بماند).
  2. `offsite-backup.mjs` را روی جدیدترین دامپ DB و جدیدترین JSON (`kanzhe-*.json`) با مقصد `s3://kanzhe-meta-backup/offsite` و `--keep 14` اجرا می‌کند؛ کلید رمز `KANZHE_OFFSITE_KEY` است و در صورت نبود `OFFSITE_S3_*`، از `MEDIA_ARVAN_S3_*` کانتینر استفاده می‌کند.
  3. یک recovery kit رمزنگاری‌شده (۳ دامپ آخر + ۳ JSON آخر) در `/app/apps/api/backups/recovery-kits/<YYYY-MM-DD>` می‌سازد و با `scripts/s3-upload-kit.mjs` به `s3://kanzhe-meta-backup/recovery-kit/<date>/` آپلود می‌کند و کیت‌های قدیمی‌تر از ۷ روز را پاک می‌کند.
  4. کپی سرد (`cold-copy.mjs`) از جدیدترین DB و JSON روی هر سه اکانت upload.am می‌گیرد (`KANZHE_COLD_KEY`).
  5. دامپ‌های کپی‌شدهٔ قدیمی‌تر از ۱۴ روز، کیت‌های محلی قدیمی‌تر از ۷ روز و stateهای موقت را نگه‌داری/پاک می‌کند.
- لاگ‌ها: `/var/log/kanzhe-nightly-storage.log` (خروجی JSON اسکریپت‌ها) و `/var/log/kanzhe-nightly.log` (خلاصهٔ اجرای cron). خطاها در لاگ می‌مانند و برای بررسی باید `-s` در stdout خالی نباشد؛ شکست هر مرحله با `set -e` کل اجرا را متوقف می‌کند.
- **تمرین واقعی ۲۰۲۶-۱۲-۲۲ ۰۰:۳۶ (+۰۳:۳۰):** اسکریپت یک‌بار دستی اجرا شد و کامل با موفقیت تمام شد (`nightly storage backup complete`): آپلود offsite دامپ DB (۱۱٬۹۷۹٬۰۶۳B) و JSON (۷۳٬۲۴۶٬۸۲۵B) با رمزنگاری و verify داخلی، ساخت کیت روزانه در `recovery-kits/2026-12-22` (۸ فایل، ۲۵۴٬۲۶۰٬۰۷۵B) و آپلود به `s3://kanzhe-meta-backup/recovery-kit/2026-12-22/` (۸ شیء)، و کپی سرد روی هر سه اکانت upload.am (DB و JSON). خطا: صفر. یک ایراد اولیه (`docker cp` مالک root و خطای EACCES) با استریم فایل به کاربر `node` رفع شد. cron ساعت ۰۵:۰۰ روی میزبان نصب شد.

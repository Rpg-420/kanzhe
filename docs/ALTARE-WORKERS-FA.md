# ورکرهای آرشیو/متادیتا روی سرور رایگان Altare (به‌جای سرور EU)

آخرین به‌روزرسانی: ۲۰۲۶-۱۲-۲۷

سرور اروپایی قبلی (`188.130.154.42`) کار خودش را تمام کرده و خاموش‌شدنی است؛ همه‌ی چهار ورکر
(`archive-worker-eu.py`، `metadata-worker-eu.py`، `audio-worker-eu.py`، `aparat-archiver.py`)
به یک Sandbox رایگان در **altare.gg** منتقل شده‌اند. این سند باید بعد از هر تغییر یا ری‌استارت
کانتینر به‌روز بماند.

## ۱) مشخصات سرور

| مورد | مقدار |
|---|---|
| آدرس SSH | `ssh -p 26727 root@nl-ams01.altare.global` (نام جایگزین: `kanzhe.go.tryaltare.ai`) |
| ورود | فقط با **کلید عمومی** (کلید محلی `~/.ssh/id_ed25519` روی سرور در `authorized_keys` است). پسورد root در `D:\srv.txt` (بیرون از ریپو) است — در هیچ فایلی از پروژه نیاورید. |
| پلن | Sandbox رایگان همیشگی: **۴ GiB رم / ۱۲۵٪ CPU (۱.۲۵ هسته) / ۱۵ GiB دیسک**، رجین **Amsterdam** |
| سیستم‌عامل | Ubuntu 24.04 داخل کانتینر `proot` (tini + altare-sshd) — **systemd ندارد** |
| نصب‌شده‌ها | `python3` 3.12، `node` 18 + `npm`، `ffmpeg` 6.1، `aubio-tools`، `cron`، `curl`، `git`، `ca-certificates` |

### ⚠️ نکته‌ی مهم: cron بعد از ری‌استارت کانتینر
پنل Altare فیلد **Startup command** را **قابل ویرایش نمی‌دهد** (همیشه `./.sandbox/start.sh` است و ذخیره نمی‌شود؛ `~/.ssh/rc` هم توسط altare-sshd اجرا نمی‌شود).
برای همین یک **نگهبان (guard)** روی سرور ایران گذاشته شد: کرون ایران هر ۱۵ دقیقه با کلید `/root/.ssh/altare_guard` به Altare وصل می‌شود و اگر `cron` خاموش باشد آن را روشن می‌کند.
- خط crontab روی ایران:
  ```
  */15 * * * * ssh -i /root/.ssh/altare_guard -o BatchMode=yes -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o HostKeyAlgorithms=ssh-ed25519 -o ConnectTimeout=15 -p 26727 root@nl-ams01.altare.global "pgrep -x cron >/dev/null || service cron start" >> /var/log/altare-cron-guard.log 2>&1
  ```
- کلید عمومی نگهبان در `/root/.ssh/authorized_keys` سرور Altare اضافه است.
- اسکریپت `/opt/kanzhe-archive/startup.sh` هم هست (برای وقتی که روزی Startup command قابل ویرایش شد): `service cron start` + `exec tail -f /dev/null`.
- باز هم اگر خواستید دستی مطمئن شوید: `ssh ... 'pgrep -x cron || service cron start'`.

## ۲) فایل‌ها

- مسیر همه‌چیز: **`/opt/kanzhe-archive/`** (از EU با `tar czf` کپی شد)
  - اسکریپت‌ها: `archive-worker-eu.py` (مرجع در ریپو: `tools/music-catalog/relay/archive-worker-eu.py`)، `metadata-worker-eu.py`، `audio-worker-eu.py`، `aparat-archiver.py` (مرجع: `tools/music-catalog/relay/aparat-archiver.py`)، `aparat-archiver-watch.sh`، `ftp-upload.js`، `melodify-*.py/json`
  - وابستگی Node: `node_modules/basic-ftp` (برای `ftp-upload.js` لازم است؛ پایتون `ftplib` روی ParsPack در آپلود TLS خطا می‌دهد)
  - **`.env`** (دسترسی ۶۰۰): همان مقادیر EU — `ARCHIVE_WORKER_KEY`، `KANZHE_API_BASE`، `MEDIA_HOT_FTP_*`، `DISCOGS_TOKEN`، `ARCHIVE_FTP_HELPER`. مقدارش را کپی/چاپ نکنید؛ فقط از خود سرور بخوانید.
- لاگ‌ها در `/var/log/`:
  - `kanzhe-archive.log` (Audius)
  - `kanzhe-archive-aparat.log` (آرشیو اپارات، ساعت :۲۰)
  - `kanzhe-aparat.log` (آرشیو روی‌دمند اپارات، هر ۱۰ دقیقه)
  - `kanzhe-metadata.log` / `kanzhe-audio.log`

## ۳) crontab فعلی (۵ کار)

```
30 3 * * *  flock -n /tmp/kanzhe-meta.lock   python3 /opt/kanzhe-archive/metadata-worker-eu.py --limit 400 --env /opt/kanzhe-archive/.env >> /var/log/kanzhe-metadata.log 2>&1
10 4 * * *  flock -n /tmp/kanzhe-audio.lock  python3 /opt/kanzhe-archive/audio-worker-eu.py --limit 100 --env /opt/kanzhe-archive/.env >> /var/log/kanzhe-audio.log 2>&1
5 * * * *   flock -n /tmp/kanzhe-archive.lock python3 /opt/kanzhe-archive/archive-worker-eu.py --source AUDIUS --limit 600 --concurrency 4 --env /opt/kanzhe-archive/.env >> /var/log/kanzhe-archive.log 2>&1
20 * * * *  flock -n /tmp/kanzhe-archive-aparat.lock python3 /opt/kanzhe-archive/archive-worker-eu.py --source APARAT --min-plays 3 --limit 100 --env /opt/kanzhe-archive/.env >> /var/log/kanzhe-archive-aparat.log 2>&1
*/10 * * * * flock -n /tmp/kanzhe-aparat-archiver.lock python3 /opt/kanzhe-archive/aparat-archiver.py --concurrency 2 --batch 20 --played 1 --poll 0 >> /var/log/kanzhe-aparat.log 2>&1
40 5 * * *  flock -n /tmp/kanzhe-archive-aparat-pop.lock python3 /opt/kanzhe-archive/archive-worker-eu.py --source APARAT --min-plays 1 --limit 80 --concurrency 2 --env /opt/kanzhe-archive/.env >> /var/log/kanzhe-archive-aparat.log 2>&1
0 6 * * 0   flock -n /tmp/kanzhe-link-health.lock python3 /opt/kanzhe-archive/link-health.py --limit 150 --env /opt/kanzhe-archive/.env >> /var/log/kanzhe-link-health.log 2>&1
```
- `link-health.py` (مرجع: `scripts/link-health.py` / `tools/music-catalog/relay/link-health.py`): هفتگی نمونه‌ای از لینک‌های استریمِ بدون‌آرشیو را HEAD می‌کند و گزارش را با `POST /api/v1/internal/archive/link-report` در Config (`linkHealth.last`) ثبت می‌کند؛ در `/admin/infra` و گزارش روزانه دیده می‌شود.
- پنل ادمین `/api/v1/admin/infra` + صفحه‌ی `/admin/infra` و گزارش روزانه‌ی زیرساخت (`runInfraDigest` در `apps/api/src/infra-report.ts`) به چت‌های ادمین تلگرام/بله.

آخری هر ۱۰ دقیقه **یک دسته** (حداکثر ۲۰ ترک پخش‌شده‌ی اپارات) را آرشیو می‌کند و خارج می‌شود (`--poll 0`) تا پروسه‌ی دائمی لازم نباشد. برای آرشیو کل آرشیو اپارات (نه فقط پخش‌شده‌ها) دستی این را بزنید (با احتیاط سهمیه‌ی ۱۵۰ گیگ ورودی سرور ایران):

```bash
python3 /opt/kanzhe-archive/aparat-archiver.py --concurrency 1 --batch 20 --max-bytes 1200000000 --played 1 --poll 0 --env /opt/kanzhe-archive/.env
```

## ۴) تست‌های سالم‌بودن (one-shot)

```bash
# ارتباط با API و صف اپارات (باید "idle" یا "batch" بدهد)
python3 /opt/kanzhe-archive/aparat-archiver.py --concurrency 1 --batch 2 --played 1 --poll 0

# آپلود مستقیم FTP با نود (باید {"ok":true,...} بدهد؛ این مسیر آپلود واقعی است)
head -c 100000 /dev/urandom > /tmp/_probe.bin
node /opt/kanzhe-archive/ftp-upload.js audio/v1/zi/_probe.bin /tmp/_probe.bin /opt/kanzhe-archive/.env
rm -f /tmp/_probe.bin

# یک دسته‌ی کوچک آرشیو/متادیتا
python3 /opt/kanzhe-archive/archive-worker-eu.py --source AUDIUS --limit 2 --concurrency 1 --env /opt/kanzhe-archive/.env
python3 /opt/kanzhe-archive/metadata-worker-eu.py --limit 2 --env /opt/kanzhe-archive/.env
```

APIهای داخلی مربوطه: `/api/v1/internal/archive/{pending,register}`، `/api/v1/internal/metadata/{pending,apply,credits,register-cover}`، `/api/v1/internal/audio/*` — همه با هدر `x-archive-worker-key`.

## ۵) U3 Storage (۱۰ GiB) — bucket `kanzhe-app`

- Endpoint: `https://u3.altare.global` (سازگار با S3)، Region: `auto`
- Access Key / Secret در `D:\srv.txt` (بخش altare.gg) است؛ در ریپو نیاورید.
- Bucket ساخته‌شده: **`kanzhe-app`** (خالی)
- **وضعیت ۲۰۲۶-۱۲-۲۷**: `ListObjects` روی bucket کار می‌کند ولی `PutObject` → `AccessDenied`؛ باید در پنل U3 کلید را به این bucket با دسترسی نوشتن وصل/مجاز کرد (Policy/Permission کلید).
- بعد از حل دسترسی، کاربردهای برنامه‌ریزی‌شده: ویس دمو/پریویو کانال‌ها، کاورها، و بکاپ‌های کوچک — تا سهمیه‌ی ۱۵۰ گیگ ورودی سرور ایران مصرف نشود.

تست S3 با boto3 (روی سیستم شخصی؛ نیاز به `python3 -m pip install boto3`):

```python
import boto3
s3 = boto3.client("s3", endpoint_url="https://u3.altare.global", region_name="auto",
                  aws_access_key_id="...", aws_secret_access_key="...")
s3.put_object(Bucket="kanzhe-app", Key="_probe.txt", Body=b"hi")
print(s3.get_object(Bucket="kanzhe-app", Key="_probe.txt")["Body"].read())
s3.delete_object(Bucket="kanzhe-app", Key="_probe.txt")
```

## ۶) سرور EU (قبلی) — خاموش‌کردنی

- کرون‌های EU کامنت شده‌اند (پشتیبان: `/root/crontab.disabled.bak` در EU) و `aparat-archiver` آن کشته شده است.
- اگر روزی لازم شد EU را برگردانید: `crontab /root/crontab.disabled.bak` و پروسه‌ی archiver را دوباره اجرا کنید.
- داده‌ی دائمی روی EU نمی‌ماند؛ آرشیوها در Hot FTP (`dl.kanzhe.ir`) هستند و DB در سرور ایران است.

## ۷) مسائل باز / یادآوری‌ها

- **فایل‌های بزرگ‌تر از ۸۰MB** (ست‌های DJ و پادکست‌های ۱–۳ ساعتهٔ Audius) — رفع شد: در `archive-worker-eu.py` با `probe_size` (HEAD/Range) قبل از دانلود تشخیص داده می‌شوند و در `report()` خطاهای دائمی (`file exceeds max size`، `file too small`، `unsupported audio container`، `unexpected content-type`، `non-http streamUrl` و HTTP 403/404/410) با `POST /api/v1/internal/archive/mark-failed` → `Track.archiveSkippedAt` علامت می‌خورند و از صف `pending` حذف می‌شوند (قبلاً دو ترک اول صف برای همیشه گیر می‌کردند و صف جلو نمی‌رفت). نسخهٔ مرجع اسکریپت در ریپو: `tools/music-catalog/relay/archive-worker-eu.py`.
- **MusicBrainz** گاهی `HTTP 503` می‌دهد (عادی است؛ اجرای بعدی دوباره امتحان می‌کند).
- **U3** تا وقتی `PutObject` مجاز نشود قابل استفاده نیست.
- بعد از ری‌استارت کانتینر Altare: `service cron start` (بالا).

## ۸) تازگی کاتالوگ (جوب هفتگی)

`scripts/freshness.py` (اجرا از `tools/music-catalog/freshness.py`):
1. سه فایل کمکی دی‌دوپ (`main_tracks.json`، `main_artists.csv`، `main_aparat_ids.txt`) را از DB پروداکشن دوباره می‌سازد،
2. `apm_scan.py home` را اجرا می‌کند (شلف‌های featured/recommended اپارات = انتشارات جدید)،
3. `import_loop.py 3` را می‌زند تا ترک‌های تازه وارد DB شوند.

زمان‌بندی: کرون‌جاب Hermes با شناسه `d564ad04dd0e` («kanzhe-aparat-freshness»، یکشنبه‌ها ۰۴:۰۰) که اسکریپت واسط `hermes/scripts/kanzhe_aparat_freshness.py` را اجرا می‌کند (خروجی به‌صورت local ذخیره می‌شود). اگر خواستی دستی هم بزنی: `python tools/music-catalog/freshness.py`.

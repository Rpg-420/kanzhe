# استقرار جامیو موزیک روی سرور — راهنمای کامل

این سند دو چیز را پوشش می‌دهد: **دیتابیس** (ساخت، مهاجرت، بکاپ، ادغام) و **هر چیزی که برای بالا آوردن نسخهٔ production لازم است** (متغیرهای محیطی، داکر، Caddy، وب، موبایل، کراولرها، نگهداری).

آخرین به‌روزرسانی: ۲۰۲۶-۱۲-۰۱ · بر اساس کد همین مخزن (`D:\mymusic`) و دیتابیسِ در حال اجرا.

---

## ۱. نمای کلی معماری

| جزء | تکنولوژی | پورت پیش‌فرض | مسیر |
|---|---|---|---|
| API | Fastify + Prisma (TypeScript، اجرا با `tsx`) | `4001` | `apps/api` |
| وب | Next.js App Router (standalone) | `3000` در داکر، `3100` در `next dev` | `apps/web` |
| دیتابیس | PostgreSQL ≥ ۱۶ + افزونهٔ `pg_trgm` | `5438` در داکر، `5432` داخل کانتینر | `apps/api/prisma` |
| موبایل | Expo / React Native | — | `apps/mobile` |
| دسکتاپ | Tauri | — | `apps/desktop` |
| ریورس‌پروکسی | Caddy (TLS خودکار) | `80/443` | `deploy/Caddyfile` |

پکیج‌های مشترک در `packages/` هستند (`core`, `sourcer`, `ui`, `api-types`) و نسخهٔ Node باید **≥ ۲۲** باشد (`package.json → engines`). پکیج‌منیجر: `npm@11.19.1`.

---

## ۲. پیش‌نیازها روی سرور

```bash
# پایه
Node.js >= 22        # یا فقط Docker (ایمیج‌ها خودشان Node 22 دارند)
npm 11
PostgreSQL >= 16     # با افزونهٔ pg_trgm
ffmpeg               # لودنس + رمکس HLS به MP3
yt-dlp               # استخراج استریم از منابع خارجی
git, curl, openssl
```

> اگر بدون داکر نصب می‌کنید، `ffmpeg` و `yt-dlp` باید روی PATH باشند یا با `FFMPEG_PATH` / `YTDLP_PATH` معرفی شوند. بدون آنها فقط مسیرهای استریم خارجی ۵۰۳ می‌دهند و بقیهٔ اپ سالم کار می‌کند.

---

## ۳. متغیرهای محیطی

فایل نمونه: `.env.example` (ریشه) و `apps/api/.env.example` و `apps/web/.env.example`.

### ۳-۱. اجباری

| متغیر | توضیح | نمونه |
|---|---|---|
| `DATABASE_URL` | رشتهٔ اتصال Prisma | `postgresql://jamio:PASS@db:5432/jamiomusic?schema=public` |
| `PORT` | پورت API | `4001` |
| `CORS_ORIGINS` | مبدأهای مجاز مرورگر، با کاما | `https://music.example.com` |
| `NEXT_PUBLIC_API_URL` | آدرس API که **در زمان build** داخل باندل وب می‌رود | `https://music.example.com` |

> **هیچ `JWT_SECRET`ی وجود ندارد.** سشن‌ها توکن تصادفی ۲۵۶ بیتی‌اند که فقط SHA-256‌شان در جدول `Session` ذخیره می‌شود (`apps/api/src/auth.ts`). کلید امضا وجود ندارد که لو برود.

### ۳-۲. مهم اما اختیاری

| متغیر | کار |
|---|---|
| `ADMIN_BOOTSTRAP_EMAIL` | تنها این ایمیل هنگام ثبت‌نام **superadmin** می‌شود. در production حتماً ست کن، وگرنه اولین ثبت‌نام‌کننده مالک سرور می‌شود. |
| `PUBLIC_ORIGIN` | دامنهٔ عمومی برای لینک‌های خروجی (M3U/JSON) و callback اوآث. |
| `TRUST_PROXY=1` | فقط پشت پروکسی معتمد (Caddy) — برای خواندن `X-Forwarded-For`. |
| `JAMIO_BACKUP_KEY` | رمز AES-256-GCM برای بکاپ‌های رمزنگاری‌شده. بدون آن بکاپ plaintext و هش رمزها حذف می‌شود. |
| `JAMIO_SCHEDULER` / `JAMIO_SCHEDULER_MS` | زمان‌بند نگهداری (پیش‌فرض ۶۰ ثانیه). `0` = خاموش. |
| `JAMIO_AUTO_INGEST` / `JAMIO_AUTO_INGEST_MINUTES` | کراول خودکار منابع هنگام بوت (پیش‌فرض روشن، هر ۶۰ دقیقه). |
| `JAMIO_MAX_STREAMS` / `JAMIO_MAX_STREAMS_PER_IP` / `JAMIO_MAX_STREAM_BYTES` | سقف استریم هم‌زمان (پیش‌فرض ۶۴ / ۸ / ۵۰۰MB). |
| `JAMIO_STREAM_BITRATE` / `JAMIO_STREAM_FORMAT` | ترنسکد منابع HLS (پیش‌فرض `192k` / `mp3`). `fmp4` فقط برای استقرار وب. |
| `JAMIO_COVER_DIR` | مسیر کاورهای کَش‌شده (پیش‌فرض `<cwd>/.media/covers`). |
| `JAMIO_IMPORT_DIR` | ریشهٔ ایمپورت‌های محلی (مسیرهای بیرون آن رد می‌شوند). |
| `JAMIO_IMPORT_COOKIE` + `JAMIO_IMPORT_USER_AGENT` | کوکی و UA مرورگر خودِ اپراتور برای منابع پشت Cloudflare. **جفت** باید ست شوند؛ هیچ چالشی حل/جعل نمی‌شود. |
| `JAMIO_ENABLE_DOCS=1` | سرو Swagger در production (پیش‌فرض خاموش؛ Caddy هم `/docs` را پروکسی نمی‌کند). |
| `JAMIO_SLOW_QUERY_MS` | آستانهٔ لاگ کوئری کند (پیش‌فرض ۵۰۰ms، `0` = خاموش). |
| `LASTFM_API_KEY` / `LASTFM_SHARED_SECRET` | اسکراب اختیاری Last.fm (بدون آنها مسیرها ۵۰۳ می‌دهند). |
| `GOOGLE_CLIENT_ID/SECRET`, `GITHUB_CLIENT_ID/SECRET`, `TELEGRAM_BOT_TOKEN` | ورود اجتماعی و ربات تلگرام (اختیاری). |

---

## ۴. دیتابیس

### ۴-۱. ساخت

```sql
CREATE ROLE jamio LOGIN PASSWORD 'یک-رمز-قوی';
CREATE DATABASE jamiomusic OWNER jamio;
\c jamiomusic
CREATE EXTENSION IF NOT EXISTS pg_trgm;   -- جست‌وجوی فازی؛ schema.prisma هم اعلامش کرده
```

### ۴-۲. مهاجرت‌ها

۲۵ مایگریشن اعمال‌شده (۲۶ فایل، آخری `20261201150000_track_search_fold`). اسکریپت `apps/api/scripts/migrate.ts` مایگریشن‌ها را اعمال می‌کند و دیتابیسی که قبلاً با `db push` ساخته شده را baseline می‌کند:

```bash
cd /srv/jamio
DATABASE_URL='postgresql://jamio:PASS@127.0.0.1:5432/jamiomusic?schema=public' \
  npx tsx apps/api/scripts/migrate.ts
```

برای اینکه drift باعث fail شود: `MIGRATE_FAIL_ON_DRIFT=1`.

### ۴-۳. مدل‌های اصلی (۴۳ مدل)

`User`, `Session`, `Artist`, `TrackArtist`, `Track`, `TrackVariant`, `Playlist`, `PlaylistItem`, `PlaylistMember`, `PlaylistRule`, `PlaylistReaction`, `Like`, `Profile`, `ProfileLike`, `ProfilePlay`, `PlayEvent`, `Scrobble`, `PodcastShow`, `PodcastEpisode`, `PodcastSubscription`, `Room`, `RoomMember`, `RoomQueueItem`, `RoomMessage`, `IngestJob`, `SourceConfig`, `DownloadTask`, `StreamResolution`, `ScheduledJob`, `AuditLog`, `Config`, `ApiKey`, `Webhook`, `WebhookDelivery`, `DeviceSync`, `ArtistFollow`, `UserFollow`, `TrackComment`, `SearchQuery`, `Approval`, `LastfmLink`, `TelegramLink`, `TelegramLinkToken`.

نکته‌های طرح داده که هنگام استقرار مهم‌اند:

- `Track` یونیک روی `sourceId` و `slug` دارد → ایمپورت دوباره ردیف تکراری نمی‌سازد.
- `TrackArtist` جدول خط اعتبار است؛ یک ترک چند هنرمند دارد و صفحهٔ هر نام جدا باز می‌شود.
- `Track.hiddenFromPublic` پرچم قرنطینه است (ترک‌های غیرقابل‌پخش پنهان می‌شوند، حذف نمی‌شوند).
- `PodcastEpisode.streamCheckedAt` تعیین می‌کند قسمت واقعاً پخش‌شدنی است یا نه.
- `Session` توکن هش‌شده نگه می‌دارد؛ کپی‌کردنش بین دو دیتابیس ممنوع است.

### ۴-۴. وضعیت دیتابیس مرجع (همین ماشین)

| مورد | مقدار |
|---|---|
| نسخه | PostgreSQL **16.4** |
| DSN | `postgresql://jamio@127.0.0.1:5499/jamio_fresh?schema=public` |
| حجم | ۵۲MB |
| tracks | ۱۵٬۲۰۴ |
| artists | ۴٬۴۶۳ |
| TrackArtist | ۱۴٬۰۸۷ |
| TrackVariant | ۴٬۲۱۵ |
| playlists / items | ۶۱ / ۷٬۸۲۴ |
| podcasts | ۱۰۱ شو / ۸۳۹ قسمت |
| کاورها | ۱۰٬۷۱۰ فایل، **۷۰۱MB** در `apps/api/.media/covers` |
| افزونه‌ها | `plpgsql`, `pg_trgm` |

### ۴-۵. بکاپ و ریستور

```bash
# دیتابیس + مدیا، با چک‌سام و نگهداری ۷ نسخه
DATABASE_URL='postgresql://...' MEDIA_DIR=apps/api/.media BACKUP_KEEP=7 \
  ./scripts/backup.sh ./backups

# ریستور دستی
gunzip -c backups/jamio-db-YYYYmmdd-HHMMSS.sql.gz | psql "$DATABASE_URL"
```

`pg_dump` لازم است. اگر `JAMIO_BACKUP_KEY` ست شده باشد، بکاپ API رمزنگاری‌شده است. کران پیشنهادی:

```cron
15 3 * * * cd /srv/jamio && DATABASE_URL=... ./scripts/backup.sh /var/backups/jamio >> /var/log/jamio-backup.log 2>&1
```

### ۴-۶. ادغام دو دیتابیس (بدون حذف داده)

`apps/api/scripts/merge-db.ts` یک آرشیو را از دیتابیس مبدأ به مقصد **اضافه** می‌کند:

```bash
SRC='postgresql://jamio@127.0.0.1:5499/jamio_fresh?schema=public' \
DST='postgresql://harmoniq:PASS@127.0.0.1:5434/jamiomusic?schema=public' \
  npx tsx apps/api/scripts/merge-db.ts --backup /tmp/jamio-backup
```

قواعدش:

- ترتیب والد→فرزند، `ON CONFLICT DO NOTHING` (ردیف موجود همیشه برنده است)، هیچ UPDATE/DELETE.
- شناسهٔ هنرمندها بر اساس `slug` نگاشت می‌شود (چون ~۳۰۰ هنرمند روی slug تصادم دارند و id مبدأ در مقصد وجود ندارد).
- هر دستهٔ ناموفق تک‌به‌تک دوباره تلاش می‌شود تا یک کلید خارجی خراب کل صفحه را نبرد.
- `_prisma_migrations`, `Session`, `ApiKey` کپی **نمی‌شوند**.
- `--dry` برای پیش‌نمایش، `--backup <dir>` برای گرفتن JSON از مقصد قبل از تغییر.

آخرین اجرا روی `jamiomusic` (5434): tracks از ۲٬۷۳۳ به **۱۷٬۰۱۸** رسید، صفر ردیف یتیم.

### ۴-۷. کوئری‌های سلامت

```sql
-- یتیمی‌ها (همه باید ۰ باشند)
select count(*) from "Track" t where t."artistId" is not null
  and not exists (select 1 from "Artist" a where a.id = t."artistId");
select count(*) from "PlaylistItem" i
  where not exists (select 1 from "Track" t where t.id = i."trackId");

-- کیفیت کاتالوگ
select count(*) filter (where "streamUrl" is null or "streamUrl" = '') as بدون_استریم,
       count(*) filter (where "coverUrl" is null or "coverUrl" = '') as بدون_کاور,
       count(*) filter (where "hiddenFromPublic") as قرنطینه
from "Track";
```

---

## ۵. استقرار با داکر (توصیه‌شده)

### ۵-۱. سرور واقعی با دامنه — `docker-compose.remote.yml`

```bash
git clone <repo> /srv/jamio && cd /srv/jamio
cat > .env <<'EOF'
DOMAIN=music.example.com
POSTGRES_PASSWORD=$(openssl rand -hex 24)
ADMIN_BOOTSTRAP_EMAIL=you@example.com
COMPOSE_PROJECT_NAME=jamio
EOF
docker compose -f docker-compose.remote.yml up -d --build
```

چه می‌کند:

- فقط **Caddy** روی ۸۰/۴۴۳ منتشر می‌شود؛ دیتابیس و API فقط روی شبکهٔ داخلی هستند.
- Caddy گواهی Let’s Encrypt را خودکار می‌گیرد و وب را روی `/` و API را روی `/api/*` سرو می‌کند (یک origin ⇒ بدون CORS).
- سرویس `migrate` قبل از API مایگریشن‌ها را اعمال می‌کند.
- همهٔ سرویس‌ها `restart: unless-stopped`.
- `/docs` (Swagger) عمداً پروکسی نمی‌شود؛ با تونل SSH ببین: `ssh -L 4001:localhost:4001 host`.

### ۵-۲. توسعه/آزمایش — `docker-compose.yml`

| سرویس | پورت |
|---|---|
| postgres | `5438` |
| api | `4001` |
| web | `3000` |

```bash
docker compose up -d --build
docker compose logs -f api
```

سلامت API: `GET /api/v1/health` (همان چیزی که healthcheck داکر صدا می‌زند).

### ۵-۳. نصب یک‌خطی

```bash
curl -fsSL https://raw.githubusercontent.com/<owner>/<repo>/main/scripts/install.sh | bash
```

اسکریپت داکر را نصب می‌کند، compose را بالا می‌آورد و رمزها را می‌سازد.

---

## ۶. استقرار بدون داکر (systemd)

```bash
npm ci
npm run build          # packages + api + web
npm run typecheck      # باید ۰ باشد
```

`/etc/systemd/system/jamio-api.service`:

```ini
[Unit]
Description=Jamio API
After=network.target postgresql.service

[Service]
WorkingDirectory=/srv/jamio
EnvironmentFile=/srv/jamio/apps/api/.env
ExecStart=/usr/bin/npx tsx apps/api/src/server.ts
Restart=always
RestartSec=5
User=jamio

[Install]
WantedBy=multi-user.target
```

`/etc/systemd/system/jamio-web.service`:

```ini
[Unit]
Description=Jamio Web
After=jamio-api.service

[Service]
WorkingDirectory=/srv/jamio/apps/web
Environment=PORT=3000
Environment=NEXT_PUBLIC_API_URL=https://music.example.com
ExecStart=/usr/bin/node .next/standalone/server.js
Restart=always
User=jamio

[Install]
WantedBy=multi-user.target
```

سپس Caddy (`/etc/caddy/Caddyfile`) — همان `deploy/Caddyfile` با `DOMAIN` خودت.

---

## ۷. وب و موبایل

**وب:** `NEXT_PUBLIC_API_URL` در **زمان build** داخل باندل می‌رود؛ تغییرش بعد از build اثری ندارد و باید دوباره build شود. اگر API و وب هم‌مبدأ هستند، خالی بگذار و پروکسی را با Caddy انجام بده (Next rewrite وجود ندارد).

**موبایل (Android):**

```bash
cd apps/mobile
EXPO_PUBLIC_API_URL="https://music.example.com" \
  ./android/gradlew -p android assembleRelease
# خروجی: android/app/build/outputs/apk/release/app-release.apk
```

- برای بیلد ریلیز، **RTL نیتیو** در `MainApplication.kt` ست می‌شود (`I18nUtil.forceRTL`) — بدون آن متن‌ها چپ‌چین می‌مانند.
- اگر API روی HTTP لوکال است، `android:usesCleartextTraffic="true"` لازم است؛ در production HTTPS بگذار.

---

## ۸. رسانه و کاورها

- هر کاور یک‌بار دانلود و با نام هش محتوا در `<cwd>/.media/covers` ذخیره می‌شود و از `/api/v1/covers/<hash>.<ext>` سرو می‌شود. هش محتوایی ⇒ دانلود دوباره no-op است و دو ترک با یک کاور یک فایل دارند.
- مسیر قابل تغییر: `JAMIO_COVER_DIR`.
- **بکاپ مدیا جدا از دیتابیس لازم است** (`MEDIA_DIR` در `scripts/backup.sh`)؛ دیتابیس بدون کاورها ردیف‌هایی می‌دهد که تصویر ندارند.
- اسکریپت‌های نگهداری: `mirror-covers.ts` (آینه‌کردن)، `fill-missing-covers.ts` (ساخت تایل برای منابع مرده)، `fix-album-tracks.ts` (عنوان/مدت آلبومی).

---

## ۹. کراولرها و منابع

- منابع در جدول `SourceConfig` تعریف می‌شوند؛ در بوت برای هر منبع فعال یک `IngestJob` ساخته می‌شود (`JAMIO_AUTO_INGEST`).
- Resourceهای خارجی به `yt-dlp` وابسته‌اند؛ بدون آن ۵۰۳.
- منابع پشت Cloudflare: `JAMIO_IMPORT_COOKIE` + `JAMIO_IMPORT_USER_AGENT` از مرورگر خود اپراتور. هیچ راهی برای حل/جعل چالش وجود ندارد؛ بدون سشن واقعی، کراول ۴۰۳ ثبت می‌کند.
- اسکریپت‌های ایمپورت: `import-radiojavan.ts` (songs/albums)، `import-albums.ts`، `import-audius.ts`، `backfill-albums.ts`، `quarantine-unplayable.ts`.

---

## ۱۰. نگهداری و پایش

| کار | دستور/مسیر |
|---|---|
| سلامت | `curl -fsS https://DOMAIN/api/v1/health` |
| لاگ کندی کوئری | خودکار روی stderr (`JAMIO_SLOW_QUERY_MS`) |
| زمان‌بند | `ScheduledJob` + تیک هر ۶۰ ثانیه |
| پاکسازی | نشست‌ها/اتاق‌ها/audit به‌صورت خودکار prune می‌شوند |
| بکاپ | `scripts/backup.sh` + cron |
| وضعیت | `node scripts/status.mjs` |

---

## ۱۱. امنیت — چک‌لیست قبل از عمومی‌کردن

- [ ] `ADMIN_BOOTSTRAP_EMAIL` ست شده و حساب مالک ساخته شده است.
- [ ] `POSTGRES_PASSWORD` تصادفی است؛ پورت دیتابیس از بیرون بسته است.
- [ ] HTTPS فعال (Caddy) و `TRUST_PROXY=1` فقط پشت همان پروکسی.
- [ ] `CORS_ORIGINS` فقط دامنهٔ خودت (نه `*`).
- [ ] `JAMIO_ENABLE_DOCS` خاموش؛ `/docs` پروکسی نمی‌شود.
- [ ] `JAMIO_BACKUP_KEY` ست شده (بکاپ رمزنگاری‌شده).
- [ ] کوکی‌های ایمپورت فقط در `.env` سرور، نه در گیت.

---

## ۱۲. عیب‌یابی موارد واقعی

| نشانه | علت | راه‌حل |
|---|---|---|
| همه‌چیز راست‌به‌چپ است ولی متن‌ها چپ‌چین | `I18nManager.forceRTL` از JS فقط در اجرای بعدی اثر دارد | فلگ را نیتیو در `MainApplication.onCreate` ست کن (همین حالا در کد هست) |
| خط زمانی پادکست ثابت است و `۰:۰۰` می‌ماند | پروکسی استریم `Content-Length` را relay نمی‌کرد؛ ExoPlayer موقعیت را حساب نمی‌کند | هدر relay می‌شود (اصلاح‌شده) |
| پخش پادکست شروع نمی‌شود | `onPlayEpisode` با `ep.id` در صف جست‌وجو می‌کرد در حالی که شناسهٔ ترک `pod-<id>` است | با `pod-${id}` تطبیق بده |
| کاورها ۴۰۴ | نام فایل خط تیره دارد و الگوی مسیر قبول نمی‌کرد | الگوی مسیر (`covers.ts`) خط تیره را می‌پذیرد |
| ایمپورت با «Unique constraint failed» می‌افتد | `sourceId`/`slug` تکراری | همین رفتار درست است؛ اسکریپت باید upsert کند نه create |
| بعد از restore، ورودها کار نمی‌کند | بکاپ بدون `JAMIO_BACKUP_KEY` هش رمزها را حذف می‌کند | با `JAMIO_BACKUP_KEY` بکاپ بگیر یا رمزها را ریست کن |
| `prisma migrate` روی دیتابیس قدیمی گیر می‌کند | دیتابیس با `db push` ساخته شده | `apps/api/scripts/migrate.ts` آن را baseline می‌کند |

---

## ۱۳. پورت‌ها و مسیرهای این ماشین (برای کار محلی)

| سرویس | آدرس |
|---|---|
| API | `http://127.0.0.1:4001` |
| وب (`next dev`) | `http://127.0.0.1:3100` |
| PG مرجع | `127.0.0.1:5499` → `jamio_fresh` (کاربر `jamio`، بدون رمز) |
| PG دیتابیس ادغام‌شده | `127.0.0.1:5434` → `jamiomusic` (کاربر `harmoniq`) |
| PG باینری | `D:\AiAnime\.pgbin\bin\` · داده‌ها: `D:/tmp/jamio-pg` |
| کاورها | `apps/api/.media/covers` (۱۰٬۷۱۰ فایل، ۷۰۱MB) |
| ffmpeg | `C:/Users/Ahmad/AppData/Local/hermes/tools/ffmpeg-9.0.1-win32-x64/bin/` |
| adb | `C:/Users/Ahmad/AppData/Local/Android/Sdk/platform-tools/adb.exe` |

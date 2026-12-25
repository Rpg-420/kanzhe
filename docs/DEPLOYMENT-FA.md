# استقرار کانژه روی سرور — راهنمای کامل

این سند دو چیز را پوشش می‌دهد: **دیتابیس** (ساخت، مهاجرت، بکاپ، ادغام) و **هر چیزی که برای بالا آوردن نسخهٔ production لازم است** (متغیرهای محیطی، داکر، Caddy، وب، موبایل، کراولرها، نگهداری).

آخرین به‌روزرسانی: ۲۰۲۶-۱۲-۰۴ · بر اساس کد همین مخزن (`D:\mymusic`) و دیتابیسِ در حال اجرا.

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
fpcalc               # تشخیص اثر انگشت صوتی (بستهٔ libchromaprint-tools)
yt-dlp               # استخراج استریم از منابع خارجی
git, curl, openssl
```

> اگر بدون داکر نصب می‌کنید، `ffmpeg`، `fpcalc` و `yt-dlp` باید روی PATH باشند یا با `FFMPEG_PATH` / `YTDLP_PATH` معرفی شوند. در بیلد داکر (`apps/api/Dockerfile`) همهٔ این ابزارها همراه ایمیج نصب می‌شوند. بدون `yt-dlp`/`ffmpeg` فقط مسیرهای استریم خارجی ۵۰۳ می‌دهند و بقیهٔ اپ سالم کار می‌کند.

---

## ۳. متغیرهای محیطی

فایل نمونه: `.env.example` (ریشه) و `apps/api/.env.example` و `apps/web/.env.example`.

### ۳-۱. اجباری

| متغیر | توضیح | نمونه |
|---|---|---|
| `DATABASE_URL` | رشتهٔ اتصال Prisma | `postgresql://kanzhe:PASS@db:5432/kanzhe?schema=public` |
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
| `KANZHE_BACKUP_KEY` | رمز AES-256-GCM برای بکاپ‌های رمزنگاری‌شده. بدون آن بکاپ plaintext و هش رمزها حذف می‌شود. |
| `KANZHE_SECRET_KEY` | رمز AES-256-GCM برای **رازهای داخل دیتابیس** (secret TOTP، client secret پراوایدرها، کلید امضای وبهوک). بدون آن همه‌چیز plaintext می‌ماند و اپ مثل قبل کار می‌کند. جزئیات: بند ۱۱-۱. |
| `KANZHE_SCHEDULER` / `KANZHE_SCHEDULER_MS` | زمان‌بند نگهداری (پیش‌فرض ۶۰ ثانیه). `0` = خاموش. |
| `KANZHE_AUTO_INGEST` / `KANZHE_AUTO_INGEST_MINUTES` | کراول خودکار منابع هنگام بوت (پیش‌فرض روشن، هر ۶۰ دقیقه). |
| `KANZHE_MAX_STREAMS` / `KANZHE_MAX_STREAMS_PER_IP` / `KANZHE_MAX_STREAM_BYTES` | سقف استریم هم‌زمان (پیش‌فرض ۶۴ / ۸ / ۵۰۰MB). |
| `KANZHE_STREAM_BITRATE` / `KANZHE_STREAM_FORMAT` | ترنسکد منابع HLS (پیش‌فرض `192k` / `mp3`). `fmp4` فقط برای استقرار وب. |
| `KANZHE_COVER_DIR` | مسیر کاورهای کَش‌شده (پیش‌فرض `<cwd>/.media/covers`). |
| `KANZHE_IMPORT_DIR` | ریشهٔ ایمپورت‌های محلی (مسیرهای بیرون آن رد می‌شوند). |
| `KANZHE_IMPORT_COOKIE` + `KANZHE_IMPORT_USER_AGENT` | کوکی و UA مرورگر خودِ اپراتور برای منابع پشت Cloudflare. **جفت** باید ست شوند؛ هیچ چالشی حل/جعل نمی‌شود. |
| `KANZHE_ENABLE_DOCS=1` | سرو Swagger در production (پیش‌فرض خاموش؛ Caddy هم `/docs` را پروکسی نمی‌کند). |
| `KANZHE_SLOW_QUERY_MS` | آستانهٔ لاگ کوئری کند (پیش‌فرض ۵۰۰ms، `0` = خاموش). |
| `LASTFM_API_KEY` / `LASTFM_SHARED_SECRET` | اسکراب اختیاری Last.fm (بدون آنها مسیرها ۵۰۳ می‌دهند). |
| `GOOGLE_CLIENT_ID/SECRET`, `GITHUB_CLIENT_ID/SECRET`, `TELEGRAM_BOT_TOKEN` | ورود اجتماعی و ربات تلگرام (اختیاری). |

---

## ۴. دیتابیس

### ۴-۱. ساخت

```sql
CREATE ROLE kanzhe LOGIN PASSWORD 'یک-رمز-قوی';
CREATE DATABASE kanzhe OWNER kanzhe;
\c kanzhe
CREATE EXTENSION IF NOT EXISTS pg_trgm;   -- جست‌وجوی فازی؛ schema.prisma هم اعلامش کرده
```

### ۴-۲. مهاجرت‌ها

۲۶ مایگریشن اعمال‌شده (آخری `20261201170000_track_search_fold_trgm`). اسکریپت `apps/api/scripts/migrate.ts` مایگریشن‌ها را اعمال می‌کند و دیتابیسی که قبلاً با `db push` ساخته شده را baseline می‌کند:

```bash
cd /srv/kanzhe
DATABASE_URL='postgresql://kanzhe:PASS@127.0.0.1:5432/kanzhe?schema=public' \
  npx tsx apps/api/scripts/migrate.ts
```

برای اینکه drift باعث fail شود: `MIGRATE_FAIL_ON_DRIFT=1`.

### ۴-۳. مدل‌های اصلی (۴۴ مدل)

`User`, `Session`, `Artist`, `TrackArtist`, `Track`, `TrackVariant`, `Playlist`, `PlaylistItem`, `PlaylistMember`, `PlaylistRule`, `PlaylistReaction`, `Like`, `Profile`, `ProfileLike`, `ProfilePlay`, `PlayEvent`, `Scrobble`, `PodcastShow`, `PodcastEpisode`, `PodcastSubscription`, `Room`, `RoomMember`, `RoomQueueItem`, `RoomMessage`, `IngestJob`, `SourceConfig`, `DownloadTask`, `StreamResolution`, `ScheduledJob`, `AuditLog`, `Config`, `ApiKey`, `Webhook`, `WebhookDelivery`, `DeviceSync`, `ArtistFollow`, `UserFollow`, `TrackComment`, `SearchQuery`, `Approval`, `LastfmLink`, `TelegramLink`, `TelegramLinkToken`, `PasswordResetToken`.

نکته‌های طرح داده که هنگام استقرار مهم‌اند:

- `Track` یونیک روی `sourceId` و `slug` دارد → ایمپورت دوباره ردیف تکراری نمی‌سازد.
- `TrackArtist` جدول خط اعتبار است؛ یک ترک چند هنرمند دارد و صفحهٔ هر نام جدا باز می‌شود.
- `Track.hiddenFromPublic` پرچم قرنطینه است (ترک‌های غیرقابل‌پخش پنهان می‌شوند، حذف نمی‌شوند).
- `PodcastEpisode.streamCheckedAt` تعیین می‌کند قسمت واقعاً پخش‌شدنی است یا نه.
- `Session` توکن هش‌شده نگه می‌دارد؛ کپی‌کردنش بین دو دیتابیس ممنوع است.
- `PasswordResetToken` فقط **هش کلیددار** کد ۸ رقمی را نگه می‌دارد، در هر لحظه یک ردیف زنده دارد، هنگام خرج‌شدن حذف می‌شود و از بکاپ **حذف** است (یک snapshot از آن، یک اعتبارنامهٔ قابل‌بازپخش است).

### ۴-۴. وضعیت دیتابیس مرجع (همین ماشین)

| مورد | مقدار |
|---|---|
| نسخه | PostgreSQL **16** |
| DSN | `postgresql://kanzhe@127.0.0.1:5499/kanzhe_fresh?schema=public` |
| tracks | ۱۵٬۲۷۹ |
| artists | ۴٬۵۱۸ |
| TrackArtist | ۱۴٬۰۸۷ |
| TrackVariant | ۴٬۲۵۸ |
| playlists / items | ۶۱ / ۷٬۸۲۵ |
| podcasts | ۱۰۱ شو / ۸۳۹ قسمت |
| کاورها | ۱۰٬۷۱۰ فایل، **۷۰۱MB** در `apps/api/.media/covers` |
| افزونه‌ها | `plpgsql`, `pg_trgm` |

### ۴-۵. بکاپ و ریستور

```bash
# دیتابیس + مدیا، با چک‌سام و نگهداری ۷ نسخه
DATABASE_URL='postgresql://...' MEDIA_DIR=apps/api/.media BACKUP_KEEP=7 \
  ./scripts/backup.sh ./backups

# ریستور دستی
gunzip -c backups/kanzhe-db-YYYYmmdd-HHMMSS.sql.gz | psql "$DATABASE_URL"
```

`pg_dump` لازم است. اگر `KANZHE_BACKUP_KEY` ست شده باشد، بکاپ API رمزنگاری‌شده است. کران پیشنهادی:

```cron
15 3 * * * cd /srv/kanzhe && DATABASE_URL=... ./scripts/backup.sh /var/backups/kanzhe >> /var/log/kanzhe-backup.log 2>&1
```

### ۴-۶. ادغام دو دیتابیس (بدون حذف داده)

`apps/api/scripts/merge-db.ts` یک آرشیو را از دیتابیس مبدأ به مقصد **اضافه** می‌کند:

```bash
SRC='postgresql://kanzhe@127.0.0.1:5499/kanzhe_fresh?schema=public' \
DST='postgresql://kanzhe:PASS@127.0.0.1:5438/kanzhe?schema=public' \
  npx tsx apps/api/scripts/merge-db.ts --backup /tmp/kanzhe-backup
```

قواعدش:

- ترتیب والد→فرزند، `ON CONFLICT DO NOTHING` (ردیف موجود همیشه برنده است)، هیچ UPDATE/DELETE.
- شناسهٔ هنرمندها بر اساس `slug` نگاشت می‌شود (چون ~۳۰۰ هنرمند روی slug تصادم دارند و id مبدأ در مقصد وجود ندارد).
- هر دستهٔ ناموفق تک‌به‌تک دوباره تلاش می‌شود تا یک کلید خارجی خراب کل صفحه را نبرد.
- `_prisma_migrations`, `Session`, `ApiKey` کپی **نمی‌شوند**.
- `--dry` برای پیش‌نمایش، `--backup <dir>` برای گرفتن JSON از مقصد قبل از تغییر.

آخرین اجرا روی `kanzhe` (5434): tracks از ۲٬۷۳۳ به **۱۷٬۰۱۸** رسید، صفر ردیف یتیم.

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
git clone <repo> /srv/kanzhe && cd /srv/kanzhe
cat > .env <<'EOF'
DOMAIN=music.example.com
POSTGRES_PASSWORD=$(openssl rand -hex 24)
ADMIN_BOOTSTRAP_EMAIL=you@example.com
COMPOSE_PROJECT_NAME=kanzhe
EOF
docker compose -f docker-compose.remote.yml up -d --build
```

چه می‌کند:

- فقط **Caddy** روی ۸۰/۴۴۳ منتشر می‌شود؛ دیتابیس و API فقط روی شبکهٔ داخلی هستند.
- Caddy گواهی Let’s Encrypt را خودکار می‌گیرد و وب را روی `/` و API را روی `/api/*` سرو می‌کند (یک origin ⇒ بدون CORS).
- سرویس `migrate` قبل از API مایگریشن‌ها را اعمال می‌کند.
- همهٔ سرویس‌ها `restart: unless-stopped`.
- `/docs` (Swagger) عمداً پروکسی نمی‌شود؛ با تونل SSH ببین: `ssh -L 4001:localhost:4001 host`.

### ۵-۲. سرور چندپروژه‌ای (Caddy در سطح سیستم + استک ایزوله در `/music`)

اگر چند پروژه روی یک سرور دارید، به‌جای اشغال پورت‌های `80`/`443` درون استک داکرِ کانژه:
- **Caddy** را مستقیم روی میزبان نصب کنید و `/etc/caddy/Caddyfile` را روی `import /etc/caddy/sites/*.caddy` بگذارید (هر پروژه فایل دامنهٔ خودش را در `/etc/caddy/sites/` دارد).
- پروژه را در پوشه‌ای مثل `/music` قرار دهید، `COMPOSE_PROJECT_NAME=music` بگذارید، و فقط `127.0.0.1:4001:4001` (API) و `127.0.0.1:3100:3000` (Web) را منتشر کنید.
- در `/etc/caddy/sites/music.caddy` برای `/api/*` گزینهٔ `flush_interval -1` بگذارید تا SSE و استریم بلافاصله فلاش شوند.
- **نکته سرورهای داخل ایران:** در صورت خطای `403` از `registry-1.docker.io` یا تایم‌اوت IPv4 مخزن `deb.debian.org` داخل کانتینر، DNS ضدتحریم (`systemd-resolved` با `Domains=~.` و `/etc/docker/daemon.json` همراه با `registry-mirrors`) و میرور `mirror.iranserver.com/debian` داخل `apps/api/Dockerfile` مشکل را حل می‌کند.

### ۵-۳. توسعه/آزمایش — `docker-compose.yml`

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

### ۵-۴. نصب یک‌خطی

```bash
bash scripts/install.sh
```

اسکریپت `scripts/install.sh` پیش‌نیازهای Docker را بررسی می‌کند، فایل `.env` را می‌سازد و متناسب با `localhost` یا دامنهٔ واقعی، `docker-compose.yml` یا `docker-compose.remote.yml` را بالا می‌آورد.

---

## ۶. استقرار بدون داکر (systemd)

```bash
npm ci
npm run build          # packages + api + web
npm run typecheck      # باید ۰ باشد
```

`/etc/systemd/system/kanzhe-api.service`:

```ini
[Unit]
Description=Kanzhe API
After=network.target postgresql.service

[Service]
WorkingDirectory=/srv/kanzhe
EnvironmentFile=/srv/kanzhe/apps/api/.env
ExecStart=/usr/bin/npx tsx apps/api/src/server.ts
Restart=always
RestartSec=5
User=kanzhe

[Install]
WantedBy=multi-user.target
```

`/etc/systemd/system/kanzhe-web.service`:

```ini
[Unit]
Description=Kanzhe Web
After=kanzhe-api.service

[Service]
WorkingDirectory=/srv/kanzhe/apps/web
Environment=PORT=3000
Environment=API_INTERNAL_URL=http://127.0.0.1:4001
ExecStart=/usr/bin/node .next/standalone/apps/web/server.js
Restart=always
User=kanzhe

[Install]
WantedBy=multi-user.target
```

> نکته: پیش از اجرای `kanzhe-web.service`، بیلد وب باید با `NEXT_PUBLIC_API_URL=https://music.example.com` انجام شده باشد؛ تغییر این متغیر بعد از `next build` اثری ندارد. همچنین فایل `deploy/Caddyfile` برای شبکهٔ داخلی داکر (`api:4001` و `web:3000`) نوشته شده؛ در نصب بدون داکر (`systemd`) آدرس بالادست Caddy را به `127.0.0.1:4001` و `127.0.0.1:3000` تغییر دهید.

---

## ۷. وب و موبایل

**وب:** `NEXT_PUBLIC_API_URL` در **زمان build** داخل باندل می‌رود؛ تغییرش بعد از build اثری ندارد و باید دوباره build شود. اگر API و وب هم‌مبدأ هستند، خالی بگذار و پروکسی را با Caddy انجام بده (Next rewrite وجود ندارد).

**موبایل (Android):**

```bash
cd apps/mobile
EXPO_PUBLIC_API_URL="https://music.example.com" \
KANZHE_RELEASE_STORE_FILE="/path/to/kanzhe-release.keystore" \
KANZHE_RELEASE_STORE_PASSWORD="..." \
KANZHE_RELEASE_KEY_ALIAS="kanzhe" \
KANZHE_RELEASE_KEY_PASSWORD="..." \
  ./android/gradlew -p android assembleRelease -PreactNativeArchitectures=armeabi-v7a,arm64-v8a
# خروجی: android/app/build/outputs/apk/release/app-release.apk
```

- فایل `apps/mobile/android/app/build.gradle` برای بیلد امضاشدهٔ `release` هر چهار متغیر `KANZHE_RELEASE_*` را می‌خواند؛ بدون آن‌ها APK خروجی امضا ندارد و نصب نمی‌شود.
- برای بیلد ریلیز، **RTL نیتیو** در `MainApplication.kt` ست می‌شود (`I18nUtil.forceRTL`) — بدون آن متن‌ها چپ‌چین می‌مانند.
- اگر API روی HTTP لوکال است، `android:usesCleartextTraffic="true"` لازم است؛ در production از HTTPS استفاده کنید.

### ۷-۱. اجرای بیلد دیباگ روی گوشی (Metro)

APK دیباگ، باندل JS را داخل خودش ندارد و هنگام اجرا از Metro می‌گیرد؛ پس روی گوشی به دو چیز نیاز دارد: سرور Metro و پل `adb reverse`.

```bash
adb reverse tcp:8081 tcp:8081
cd apps/mobile
EXPO_NO_METRO_WORKSPACE_ROOT=1 npx expo start --port 8081
# در ترمینال دیگر: نصب و اجرا
adb install -r android/app/build/outputs/apk/debug/app-debug.apk
adb shell am start -n ir.kanzhe.app/.MainActivity
```

- **`EXPO_NO_METRO_WORKSPACE_ROOT=1` اجباری است.** این مخزن یک workspace است و در حالت پیش‌فرض Expo سرور را «ریشهٔ workspace» فرض می‌کند ولی ماژول ورودی را نسبت به ریشهٔ پروژه می‌سازد؛ نتیجه `404` روی `/.expo/.virtual-metro-entry.bundle` با پیام `Unable to resolve module ./apps/mobile/index` است و اپ روی صفحهٔ قرمز «Unable to load script» می‌ماند.
- `adb reverse` فقط وقتی لازم است که Metro روی همین کامپیوتر اجرا شود؛ در `package.json` موبایل، `main` همان `index.js` است.
- APK دیباگ با کلید `debug.keystore` و APK ریلیز با `KANZHE_RELEASE_*` امضا می‌شود؛ Android اجازهٔ جای‌گزینی متقابل نمی‌دهد. برای جابه‌جایی بین این دو باید یک‌بار `adb uninstall ir.kanzhe.app` بزنید (داده‌های محلی اپ پاک می‌شود).
- بیلد دیباگ `./android/gradlew -p android assembleDebug -PreactNativeArchitectures=arm64-v8a` روی چهار هسته حدوداً ۴۵ دقیقه است.

---

## ۸. رسانه و کاورها

- هر کاور یک‌بار دانلود و با نام هش محتوا در `<cwd>/.media/covers` ذخیره می‌شود و از `/api/v1/covers/<hash>.<ext>` سرو می‌شود. هش محتوایی ⇒ دانلود دوباره no-op است و دو ترک با یک کاور یک فایل دارند.
- مسیر قابل تغییر: `KANZHE_COVER_DIR`.
- **بکاپ مدیا جدا از دیتابیس لازم است** (`MEDIA_DIR` در `scripts/backup.sh`)؛ دیتابیس بدون کاورها ردیف‌هایی می‌دهد که تصویر ندارند.
- اسکریپت‌های نگهداری: `mirror-covers.ts` (آینه‌کردن)، `fill-missing-covers.ts` (ساخت تایل برای منابع مرده)، `fix-album-tracks.ts` (عنوان/مدت آلبومی).

---

## ۹. کراولرها و منابع

- منابع در جدول `SourceConfig` تعریف می‌شوند؛ در بوت برای هر منبع فعال یک `IngestJob` ساخته می‌شود (`KANZHE_AUTO_INGEST`).
- Resourceهای خارجی به `yt-dlp` وابسته‌اند؛ بدون آن ۵۰۳.
- منابع پشت Cloudflare: `KANZHE_IMPORT_COOKIE` + `KANZHE_IMPORT_USER_AGENT` از مرورگر خود اپراتور. هیچ راهی برای حل/جعل چالش وجود ندارد؛ بدون سشن واقعی، کراول ۴۰۳ ثبت می‌کند.
- اسکریپت‌های ایمپورت: `import-radiojavan.ts` (songs/albums)، `import-albums.ts`، `import-audius.ts`، `backfill-albums.ts`، `quarantine-unplayable.ts`.

---

## ۱۰. نگهداری و پایش

| کار | دستور/مسیر |
|---|---|
| سلامت | `curl -fsS https://DOMAIN/api/v1/health` |
| لاگ کندی کوئری | خودکار روی stderr (`KANZHE_SLOW_QUERY_MS`) |
| زمان‌بند | `ScheduledJob` + تیک هر ۶۰ ثانیه |
| پاکسازی | نشست‌ها/اتاق‌ها/audit به‌صورت خودکار prune می‌شوند |
| بکاپ | `scripts/backup.sh` + cron |
| وضعیت | `node scripts/status.mjs` |

### ۱۰-۱. تست

```bash
cd apps/api
export DATABASE_URL="postgresql://***:***@127.0.0.1:5432/kanzhe?schema=public"
npm test          # node --test روی src/**/*.test.ts
```

- `DATABASE_URL` را صریح export کنید؛ به `apps/api/.env` تکیه نکنید (فایل می‌تواند به دیتابیس دیگری اشاره کند).
- فایل‌های دیتابیسی اگر دیتابیس جواب ندهد خودشان `t.skip()` می‌کنند؛ برای اینکه این رفتار به «حفرهٔ پوشش بی‌صدا» تبدیل نشود، `src/test-db-preflight.ts` (با `--import` در اسکریپت `test`) قبل از هر فایل اجرا می‌شود: `DATABASE_URL` ست ولی دیتابیس بی‌جواب ⇒ اجرا **fail** می‌شود، نه skip.
- خطای `Raw query failed. Code: 22023 … time zone "Etc/Unknown" not recognized` نشانهٔ TZ نامعتبر در محیط تست است.

---

## ۱۱. امنیت — چک‌لیست قبل از عمومی‌کردن

- [ ] `ADMIN_BOOTSTRAP_EMAIL` ست شده و حساب مالک ساخته شده است.
- [ ] `POSTGRES_PASSWORD` تصادفی است؛ پورت دیتابیس از بیرون بسته است.
- [ ] HTTPS فعال (Caddy) و `TRUST_PROXY=1` فقط پشت همان پروکسی.
- [ ] `CORS_ORIGINS` فقط دامنهٔ خودت (نه `*`).
- [ ] `KANZHE_ENABLE_DOCS` خاموش؛ `/docs` پروکسی نمی‌شود.
- [ ] `KANZHE_BACKUP_KEY` ست شده (بکاپ رمزنگاری‌شده).
- [ ] `KANZHE_SECRET_KEY` ست شده و ردیف‌های قدیمی با `npm run secrets:seal -- --apply` مهروموم شده‌اند (بند ۱۱-۱).
- [ ] کوکی‌های ایمپورت فقط در `.env` سرور، نه در گیت.

### ۱۱-۱. رمزنگاری رازها در حالت سکون

رازهایی که API در دیتابیس نگه می‌دارد — `User.totpSecret`، `Webhook.secret` و کلیدهای پراوایدر در جدول `Config` — با `KANZHE_SECRET_KEY` و الگوریتم AES-256-GCM مهروموم می‌شوند و در ستون به‌شکل `enc:v1:…` می‌نشینند.

```bash
# ۱. کلید را بساز (۳۲ بایت تصادفی) و در .env سرور بگذار
openssl rand -base64 32        # → KANZHE_SECRET_KEY=...

# ۲. API را ری‌استارت کن تا نوشتن‌های جدید مهروموم شوند
docker compose -f docker-compose.prod.yml up -d api

# ۳. ردیف‌های قدیمی (plaintext) را یک‌بار مهروموم کن
cd apps/api
npm run secrets:seal            # dry-run: فقط می‌شمارد، هیچ مقداری چاپ نمی‌شود
npm run secrets:seal -- --apply # اعمال؛ idempotent است
```

قواعد رفتاری که باید بدانی:

- **خواندن بخشنده است.** ردیفی که با `enc:v1:` شروع نشود بی‌تبه‌برگشت خوانده می‌شود؛ پس ست‌کردن کلید هیچ ردیف قدیمی را نمی‌شکند و کلید را می‌توان بعداً هم اضافه کرد.
- **نوشتن جایی است که رفتار عوض می‌شود.** با کلید، هر نوشتن جدید رمزنگاری‌شده ذخیره می‌شود.
- **بدون کلید، ردیف مهروموم باز نمی‌شود و خطا نمی‌دهد:** صفحهٔ ورود پراوایدر را «تنظیم‌نشده» می‌بیند و پنل مدیر در `unreadableSecretKeys` نام ردیف را گزارش می‌کند. به‌جای حدس‌زدن، صریح شکست می‌خورد.
- **کلید را با بکاپ‌ها نگه دار.** گم‌شدن کلید = باید secret TOTP را دوباره ثبت کنی، کلید وبهوک را rotate کنی و راز پراوایدر‌ها را از نو وارد کنی. چرخش (rotation) کلید همان معنا را دارد: اول با کلید قدیم بازخوانی/مهروموم کن، بعد کلید را عوض کن.
- **کلید در بکاپ نیست.** اگر `KANZHE_BACKUP_KEY` نداری، بکاپ plaintext است؛ `KANZHE_SECRET_KEY` را در جای امن و جدا نگه دار.

---

## ۱۲. عیب‌یابی موارد واقعی

| نشانه | علت | راه‌حل |
|---|---|---|
| همه‌چیز راست‌به‌چپ است ولی متن‌ها چپ‌چین | `I18nManager.forceRTL` از JS فقط در اجرای بعدی اثر دارد | فلگ را نیتیو در `MainApplication.onCreate` ست کن (همین حالا در کد هست) |
| خط زمانی پادکست ثابت است و `۰:۰۰` می‌ماند | پروکسی استریم `Content-Length` را relay نمی‌کرد؛ ExoPlayer موقعیت را حساب نمی‌کند | هدر relay می‌شود (اصلاح‌شده) |
| پخش پادکست شروع نمی‌شود | `onPlayEpisode` با `ep.id` در صف جست‌وجو می‌کرد در حالی که شناسهٔ ترک `pod-<id>` است | با `pod-${id}` تطبیق بده |
| کاورها ۴۰۴ | نام فایل خط تیره دارد و الگوی مسیر قبول نمی‌کرد | الگوی مسیر (`covers.ts`) خط تیره را می‌پذیرد |
| ایمپورت با «Unique constraint failed» می‌افتد | `sourceId`/`slug` تکراری | همین رفتار درست است؛ اسکریپت باید upsert کند نه create |
| بعد از restore، ورودها کار نمی‌کند | بکاپ بدون `KANZHE_BACKUP_KEY` هش رمزها را حذف می‌کند | با `KANZHE_BACKUP_KEY` بکاپ بگیر یا رمزها را ریست کن |
| ورود دومرحله‌ای بعد از تعویض/گم‌شدن `KANZHE_SECRET_KEY` کار نمی‌کند | ردیف `totpSecret` مهروموم است و کلید فعلی بازش نمی‌کند | با همان کلید بازش کن، یا TOTP را دوباره ثبت کن (بند ۱۱-۱) |
| پنل مدیر `unreadableSecretKeys` نشان می‌دهد | کلید عوض شده و ردیف با کلید قدیم مهروموم است | با کلید قدیم بازخوانی/مهروموم کن، بعد کلید را چرخش بده |
| `prisma migrate` روی دیتابیس قدیمی گیر می‌کند | دیتابیس با `db push` ساخته شده | `apps/api/scripts/migrate.ts` آن را baseline می‌کند |

---

## ۱۳. پورت‌ها و مسیرهای این ماشین (برای کار محلی)

| سرویس | آدرس |
|---|---|
| API محلی | `http://127.0.0.1:4001` |
| وب محلی (`next dev`) | `http://127.0.0.1:3100` |
| سرور زنده (Production) | `https://kanzhe.ir` (مسیر `/music` روی `193.151.152.85`) |
| PG محلی فعال | `127.0.0.1:5499` → `kanzhe_fresh` (کاربر `kanzhe`، بدون رمز) |
| PG باینری محلی | `D:\AiAnime\.pgbin\bin\postgres.exe` (ابزارهای `psql`/`pg_dump` در آن مسیر نیستند) |
| کاورها | `apps/api/.media/covers` (۱۰٬۷۱۰ فایل، ۷۰۱MB) |
| ffmpeg | `C:/Users/Ahmad/AppData/Local/hermes/tools/ffmpeg-9.0.1-win32-x64/bin/` |
| adb | `C:/Users/Ahmad/AppData/Local/Android/Sdk/platform-tools/adb.exe` |

---

## ذخیره‌سازی Hot/CDN و بکاپ (طرح ذخیره‌سازی)

جزئیات در `docs/STORAGE-CDN-PLAN-FA.md` و runbook بازیابی در `docs/RECOVERY-RUNBOOK-FA.md` است. خلاصهٔ عملیاتی:

- پخش مستقیم از Hot با `mediaRouting.preferHot` + `hotBase` (پیش‌فرض خاموش)؛ دامنهٔ Hot: `https://dl.kanzhe.ir`. برگشت فوری با `PATCH /api/v1/admin/config/media-routing` (`preferHot:false`).
- متغیرهای `MEDIA_*` فقط در `.env` سرور (از `مخزن رمز محرمانهٔ بیرون از مخزن`)؛ `npm run storage:doctor` برای probe واقعی و `npm run cdn:check -- --base https://dl.kanzhe.ir --origin https://kanzhe.ir` برای CORS/Range/302.
- روی هاست پارس‌پک حتماً `MEDIA_HOT_FTP_ROOT=/public_html` (docroot دامنه `dl.kanzhe.ir`؛ ریشهٔ `/` پوشهٔ خانگی FTP است و فایل‌هایش سرو نمی‌شود) و `MEDIA_HOT_FTP_ALLOW_SELF_SIGNED=true` (تأییدشده ۲۰۲۶-۱۲-۲۱ به‌دلیل گواهی منقضی سرور FTP؛ بعد از اصلاح گواهی توسط میزبان خاموش شود).
- مهاجرت آرشیو: `npm run storage:migrate -- --dry-run` سپس `--to both --manifest ./storage-manifest.json` (با `--ladder` مشتق‌های ۱۲۸/۱۹۲ روی Hot).
- تست‌های دیتابیس‌محور: `npm run test:db` (DATABASE_URL را از env می‌گیرد و در نبودش `postgresql://harmoniq@127.0.0.1:5434/kanzhe?schema=public` را استفاده می‌کند؛ برای اجرای کامل بدون skip).
- پروب تولید: `node scripts/probe-prod.mjs --base https://kanzhe.ir --hot https://dl.kanzhe.ir` — سلامت API، تحویل کاور، Range صوت و preflight کورس Hot را می‌سنجد (خروجی JSON و exit غیرصفر در خطا).
- کاورها: `npm run storage:covers -- --dry-run` سپس `npm run storage:covers -- --verify --manifest ./covers-manifest.json` (Hot + Master؛ `coverUrl` فقط برای ترک‌هایی که replica READY کاور روی Hot دارند به `coverBase` بازنویسی می‌شود، بقیه روی مبدأ API می‌مانند).
- ادمین: `GET /api/v1/admin/storage/status|usage`، `POST /api/v1/admin/storage/sync|doctor|bandwidth/flush`؛ `system-health` بلوک `storagePlan` دارد.
- جاب‌های زمان‌بندی: `storage.sync`، `storage.cleanup`، `bandwidth.flush` و `bandwidth` با `MEDIA_BANDWIDTH_METER=true`.
- بکاپ بیرونی: `npm run offsite:backup -- --source <file> --dest s3://<bucket>/<prefix>`؛ کیت بازیابی: `npm run recovery:kit -- --out <dir> --db-dump ... --json-backup ...`؛ کپی سرد: `npm run cold:copy -- --file <path> --account acc1` و `npm run cold:plan -- --plan --total-gb <N>`.


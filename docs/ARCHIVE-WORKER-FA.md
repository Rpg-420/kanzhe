# Archive Worker خارج از ایران

هدف: بزرگ‌کردن آرشیو **بدون عبور یک بایت صوت از سرور ایران**.

```
منبع (Audius / RadioJavan / ...) ──► Archive Worker (EU/VPS)
                                         │
                                         ├─► Hot FTP (audio/v1/<sha[0:2]>/<sha>.<ext>)
                                         └─► JSON ثبت (چند صد بایت) ──► API ایران ──► MediaObject/MediaReplica
```

## راه‌اندازی

1. روی سرور خارج از ایران (فعلاً `eu.kanzhe.ir`) فایل `/opt/kanzhe-archive/.env`:
   - `KANZHE_API_BASE=https://kanzhe.ir`
   - `ARCHIVE_WORKER_KEY=<مقدار همین متغیر در /music/.env سرور ایران>`
   - `MEDIA_HOT_FTP_HOST` / `PORT` / `USER` / `PASS` / `ROOT` / `TLS` / `ALLOW_SELF_SIGNED`
2. اسکریپت: `python3 scripts/archive-worker-eu.py --source AUDIUS --limit 100`
3. Cron پیشنهادی (شبانه، دسته‌ای):
   `15 2 * * * python3 /opt/kanzhe-archive/archive-worker-eu.py --source AUDIUS --limit 400 >> /var/log/kanzhe-archive.log 2>&1`

## endpointهای داخلی API (هدر `x-archive-worker-key`)

- `GET /api/v1/internal/archive/pending?source=AUDIUS&limit=50&after=<ISO>` — ترک‌های direct-http بدون `mediaObjectId`
- `POST /api/v1/internal/archive/register` — ثبت `{trackId, sha256, sizeBytes, ext, bitrate, durationMs}`؛ فقط پس از آپلود و SIZE-check روی Hot

`streamUrl`های غیرمستقیم (مسیر `/api/v1/discover/...`) در این مسیر نیستند؛ Worker فقط URLهای مستقیم http(s) را برمی‌دارد. برای منبع جدید، کافی است resolver سمت EU همان URL مستقیم را تولید کند یا ردیف با `streamUrl` مستقیم ساخته شود.

> **به‌روزرسانی (۲۰۲۶-۱۲-۲۷):** ورکرها از سرور EU به کانتینر رایگان Altare منتقل شدند — راه‌اندازی، crontab، تست‌ها و نکات ری‌استارت در `docs/ALTARE-WORKERS-FA.md`.

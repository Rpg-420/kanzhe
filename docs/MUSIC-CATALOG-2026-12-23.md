# کاتالوگ موسیقی کانژه — پایپ‌لاین چندمنبعی (۲۳ دسامبر ۲۰۲۶)

شب ۲۳ دسامبر یک پایپ‌لاین کامل برای ساخت **آرشیو محلی** کانژه ساخته شد که از چند منبع
به‌صورت لایه‌ای داده می‌کشد: متادیتا/شناسه از **Deezer / iTunes / MusicBrainz**، لیریکس
هم‌زمان از **LRCLIB** (بدون کلید)، استریم آزاد از **Audius**، کاتالوگ فارسی **RadioJavan**،
و بدنه‌ی اصلی کاتالوگ (هم فارسی هم خارجی) از **Melodify** — به‌علاوه‌ی یک نکته‌ی مهم که
اجازه می‌دهد صدا بدون توکن سرو شود.

## چی ساخته شد

```
tools/music-catalog/
├── crawl.py              # خزنده‌ی فازی (resumable) برای Melodify + LRCLIB + ...
├── store.py              # SQLite: tracks, artists, playlists, playlist_tracks, lyrics, meta
├── site.py               # ساخت سایت استاتیک آرشیو (site/index.html + site/data.js)
├── site_template.html    # UI آرشیو: RTL، تم تیره‌ی گرم، پلیر، جست‌وجو، کشوی لیریکس
├── sources/
│   ├── melodify.py       # کلاینت API دسکتاپ melodify.pw/api/desktop/v9
│   └── public.py         # Deezer, iTunes, LRCLIB, Audius, RadioJavan API2
├── catalog.sqlite        # خودِ کاتالوگ (خروجی خزیدن)
├── site/                 # خروجی قابل باز کردن: index.html + data.js
└── README.md
```

هیچ فایلی از بقیه‌ی ریپو تغییر نکرده؛ همه‌چیز زیر `tools/music-catalog/` است (پوشه‌ی جدید).

## اعداد کاتالوگ (تا این لحظه)

| مورد | تعداد |
|---|---|
| ترک (متادیتای کامل + کاور + hash صدا + ۳ کیفیت) | **۳۲٬۵۹۹** |
| هنرمند (از کاتالوگ فارسی melodify) | **۲٬۸۲۸** (۱٬۸۰۰ هنرمند ترک‌هایشان خزیده شده) |
| پلی‌لیست / کالکشن (شامل زیر‌دسته‌های سبک/مود/کشور + «This Is …» + پلی‌لیست کاربران) | **۲٬۹۷۷** |
| ردیف پلی‌لیست↔ترک | **۶٬۵۲۳** (۳۲ پلی‌لیست با ترک) |
| لیریکس هم‌زمان (LRCLIB) | **۲۳۶** (۲۲۹ تای آن synced) |
| لینک پخش CDN (امضای s1/s2) | **۱٬۱۸۹** — همه با تست واقعی ۲۰۶ گرفتن |

## نکته‌ی کلیدی صدا: لینک بدون توکن

1. Melodify هر ترک را با `mp3s[].name = https://cdn.melodify.pw/handle/v2/tracks/<hash>/<quality>/<device_token>` می‌دهد.
2. `GET` آن با query امضا‌شده (`?type=pwa&melodify_token=<uid>&download_token=<token>&stamp<ms>`) و **بدون دنبال‌کردن ریدایرکت** → `307` با
   `Location: https://s1-cdn.melodify.pw/serve/v1/track/<hash>/<sig40>/track_<quality>.mp3` (ایران → s1، خارج → s2؛ هر دو از همه‌جا جواب می‌دهند).
3. `sig40` برای هر ترک **ثابت** است و برای هر سه کیفیت یکی است؛ خروجی **بدون توکن، بدون query، بدون هدر** کار می‌کند — فقط `User-Agent` مرورگر (وگرنه Cloudflare `1010` می‌دهد).
4. خزنده `(hash, sig)` را ذخیره می‌کند و سایت لینک `https://s2-cdn.melodify.pw/serve/v1/track/<hash>/<sig>/track_160.mp3` را می‌سازد (fallback به s1 روی خطا) — پس **هیچ توکنی داخل سایت یا ریپو نیست**.

## آنچه در مسیر یاد گرفتیم (برای مستندات)

* `handle` بدون query امضا نباید صدا زده شود → ۴۰۳؛ با query → ۳۰۷. (باگ اولیه‌ی resolve همین بود.)
* `handle` سهمیه دارد: `X-RateLimit-Limit: 500` و پنجره‌اش در ~۶۰ ثانیه ریست می‌شود.
* API اصلی هم throttle دارد: بعد از کلی کراول سریع، `/getCollectionTracks` → `HTTP 429 {"message":"Too Many Attempts."}`. در `Melodify.call` عقب‌نشینی ۲۰/۴۰ ثانیه‌ای اضافه شد.
* `cdn.melodify.pw` و `s1/s2` هر دو به Cloudflare تکیه دارند؛ UA غیرمرورگر = `403 error code: 1010`.
* لیریکس‌های LRCLIB برای ترک‌های فارسی غالباً **لاتین‌نویسی** هستند (`Baraaye Man / Googoosh`)؛ برای همین `download_title` ملودیفای به‌عنوان `alt_title` ذخیره شد و جست‌وجوی لیریکس اول با آن انجام می‌شود + امتیازدهی با مدت‌زمان (تلرانس ۳ ثانیه).
* SQLite با چند پروسه‌ی خزنده قفل می‌کند → `isolation_level=None` (autocommit) + `busy_timeout=60000` + تراکنش‌های کوتاه.
* ساختار دسته‌بندی‌ها: `getCollectionHome` → دسته‌های `persian/foreign/special` → `getCollectionCategoryChildren` (بازگشتی) → `getCategoryCollections`. بعضی دسته‌ها (سبک/مود/محلی) مجموعه‌شان زیر زیر‌دسته‌هاست.

## سایت آرشیو

```bash
cd tools/music-catalog
python site.py              # می‌سازد: site/index.html + site/data.js (۱ تا ۳ MB)
# باز کردن site/index.html در مرورگر (روی file:// هم کار می‌کند)
```

- خانه: چارت‌ها، پلی‌لیست‌های هوشمند (تازه‌ها / با لیریکس / قابل پخش)، پلی‌لیست‌های سرویس، کاربران، هنرمندان برتر
- تب پلی‌لیست‌ها: همه‌ی پلی‌لیست‌های دارای ترک
- تب هنرمندان + صفحه‌ی هر هنرمند
- جست‌وجوی زنده (نرمال‌سازی ی/ک/آ/نیم‌فاصله) روی عنوان+هنرمند+آلبوم
- پلیر ثابت پایین: prev/next، نوار پیشرفت، صدا، fallback خودکار s2→s1
- کشوی لیریکس: متن هم‌زمان با هایلایت خط جاری و اسکرول خودکار

## وضعیت پردازش‌های پس‌زمینه

سه فاز جدا با `persist_on_release` در حال اجرا هستند و با تمام شدن، خودشان خبر می‌دهند:

```
python -u crawl.py resolve --limit 4000      # mint CDN signatures (≈1/s)
python -u crawl.py lyrics  --limit 900       # LRCLIB synced lyrics (≈0.4/s، ~45% هیت)
```

## قدم‌های بعدی پیشنهادی

1. ادامه‌ی `resolve` تا همه‌ی ۳۲k ترک (با احتساب سهمیه‌ی ۵۰۰/دقیقه، حدود ۱ ساعت دیگر).
2. `collection-tracks` برای همه‌ی پلی‌لیست‌ها با عقب‌نشینی ۴۲۹ (فعلاً ۳۲ از ۲٬۹۷۷ پلی‌لیست ترک دارند).
3. `enrich` (Deezer/iTunes) برای ISRC و کاور بهتر — برای de-dupe بین منبع‌ها.
4. اتصال به اپ: در `apps/api/src/discover.ts` یک provider برای Melodify یا import مستقیم از همین DB؛ نگاشت `tracks.audio_hash/audio_sig` به `streamUrl`.
5. آداپتور RadioJavan برای پوشش فارسی دوباره فعال شود (فعلاً فقط ادامتور در `sources/public.py` هست و در کراول استفاده نشده).

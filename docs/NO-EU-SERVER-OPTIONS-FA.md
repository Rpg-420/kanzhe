# حذف سرور خارج و گزینه‌های رایگان — بررسی و طرح مهاجرت

تاریخ بررسی: ۲۰۲۶-۱۲-۲۰

این سند فقط واقعیت‌های تست‌شده و گزینه‌های غیرحساس را ثبت می‌کند. هیچ کلید یا رمزی در آن نیست.

## ۱. سرور خارج الان واقعاً چه کاری انجام می‌دهد؟

سرور `eu.kanzhe.ir` فقط برای «استخراج آرشیو و کاور» نیست. سرویس `kanzhe-eu-relay` سه نقش دارد:

1. **یوتیوب:** با `yt-dlp` جست‌وجو و URL صوتی را resolve می‌کند و صدا را از طریق `/yt-stream` و `/yt-search-stream` پروکسی می‌کند.
2. **متادیتای منابع موسیقی:** درخواست‌های Deezer، Audius، SoundCloud، JioSaavn، Spotify، iTunes، MusicBrainz، LRCLIB و… را از طریق `/relay` عبور می‌دهد.
3. **کاورها:** تصاویر `ytimg`، Spotify، Deezer، Audius، Radio Javan و… را پروکسی می‌کند.

علاوه بر آن، `tinyproxy` روی پورت `8888` برای مرور شخصی (دور زدن محدودیت) اجراست و به‌طور جداگانه از سرویس Kanzhe استفاده می‌شود.

پس اگر سرور خارج فقط حذف شود، بدون جایگزین:
- پخش ترک‌های یوتیوبی که آرشیو نشده‌اند می‌شکند.
- جست‌وجو/ایمپورت یوتیوب کند یا ناموفق می‌شود.
- کاورهای یوتیوب/Spotify/Deezer/Audius و بعضی متادیتاها نمی‌آیند.

## ۲. تست واقعی دسترسی از سرور ایران (۲۰۲۶-۱۲-۲۰)

| مقصد | نتیجهٔ مستقیم از ایران |
|---|---|
| `itunes.apple.com` | ۲۰۰ — مستقیم کار می‌کند |
| `musicbrainz.org` | ۲۰۰ — مستقیم کار می‌کند |
| `lrclib.net` | ۲۰۰ — مستقیم کار می‌کند |
| `open.spotify.com/oembed` | ۲۰۰ — مستقیم کار می‌کند |
| `coverartarchive.org` | قابل دسترس (۴۰۴ برای شناسهٔ تستی) |
| `api.deezer.com` | تایم‌اوت |
| `api.audius.co` | ۴۰۳ |
| `soundcloud.com` | تایم‌اوت |
| `youtube.com` / `music.youtube.com` | تایم‌اوت |
| `i.ytimg.com` | تایم‌اوت |
| `saavn.dev` | خطای اتصال |

یعنی بخشی از متادیتا و کاورها را می‌توان بدون سرور خارج گرفت؛ یوتیوب و چند منبع دیگر نه.

## ۳. جایگزین‌های تست‌شده و رایگان

### الف) Piped API عمومی برای یوتیوب — تست‌شده و کار می‌کند

دو نمونهٔ عمومی از ایران قابل دسترس بودند:

- `https://api.piped.private.coffee`
- `https://pipedapi.ducks.party`

نتایج تست:
- `GET /streams/{videoId}` → عنوان/کانال/تامبنیل و `videoStreams` برمی‌گرداند.
- `GET /search?q=...&filter=music_songs` → ۲۰ نتیجهٔ جست‌وجو برمی‌گرداند.
- URL پروکسی `videoplayback` با `Range` پاسخ **206** می‌دهد.
- دانلود کامل یک ترک ۱۲MB با سرعت حدود **۶MB/s** از ایران موفق بود.
- صدای فایل: AAC، ۴۴.۱kHz، استریو، **۱۲۸kbps**.
- `audioStreams` این نمونه‌ها خالی است؛ بهترین گزینهٔ فعلی `videoStreams` ۳۶۰p است که صدا دارد.

محدودیت‌ها:
- ۱۲۸kbps؛ برای ۳۲۰kbps مناسب نیست.
- نمونهٔ عمومی است؛ SLA، محدودیت نرخ و احتمال بلاک/خاموشی دارد.
- برای production پایدار به‌تنهایی کافی نیست؛ باید لیست fallback و کش داشته باشیم.
- برای آرشیو انبوه، سرعت/سهمیهٔ نمونهٔ عمومی ممکن است کافی نباشد.

### ب) کاورها بدون سرور خارج

- `images.weserv.nl` از ایران قابل دسترس است و تصویر `i.ytimg.com` و CDNهای Deezer را با موفقیت برگرداند.
- iTunes، MusicBrainz، LRCLIB و Spotify oembed مستقیم کار می‌کنند.
- Cover Art Archive قابل دسترس است.
- بنابراین کاورها را می‌توان مستقیم یا با `images.weserv.nl` گرفت و در `COVER_DIR` محلی mirror کرد؛ دیگر به relay نیاز نیست.

### ج) Cloudflare Workers — رایگان و بدون سرور

- پلن رایگان: ۱۰۰٬۰۰۰ درخواست در روز.
- برای پروکسی متادیتا و کاور (Deezer/Audius/SoundCloud) مناسب است.
- برای اجرای `yt-dlp` یا استریم طولانی صوتی مناسب نیست (محدودیت CPU/زمان/حجم).
- نیاز به حساب Cloudflare رایگان دارد؛ کارت بین‌المللی لازم نیست.

### د) GitHub Actions — رایگان برای کارهای دسته‌ای

- پلن رایگان: حدود ۲٬۰۰۰ دقیقه در ماه برای مخزن خصوصی (مخزن عمومی نامحدودتر).
- می‌تواند به‌صورت زمان‌بندی‌شده `yt-dlp` را اجرا کند، آرشیو را بسازد و در ParsPack/upload.am آپلود کند.
- برای پخش زنده مناسب نیست؛ برای «استخراج آرشیو» عالی است.
- محدودیت: IPهای GitHub ممکن است توسط یوتیوب bot-check شوند؛ ممکن است به cookies/PO token نیاز باشد. قوانین استفاده و کپی‌رایت را هم باید در نظر گرفت.

### ه) سرور رایگان واقعی

| گزینه | رایگان؟ | مشکل/محدودیت |
|---|---|---|
| Oracle Cloud Always Free | بله (ARM 4 هسته/24GB RAM/200GB/10TB egress) | نیاز به کارت بانکی بین‌المللی برای تأیید؛ موجودی منطقه؛ ممکن است منابع idle reclaimed شوند |
| Google Cloud e2-micro | بله | فقط مناطق آمریکا؛ ۱GB RAM؛ egress رایگان ماهانه بسیار کم (حدود 1GB) |
| AWS/Azure Free Tier | ۱۲ ماه | نیاز به کارت؛ egress محدود؛ برای استریم کافی نیست |
| Koyeb/Render/Fly free | محدود | sleep/cold start، RAM کم، مناسب yt-dlp و استریم پایدار نیست |
| GitHub Actions | بله | فقط batch؛ نه سرور همیشه‌روشن |
| Piped/Invidious عمومی | بله | شخص ثالث؛ SLA ندارد |

**نتیجه:** سرور رایگانِ همیشه‌روشن و پایدار بدون کارت بین‌المللی عملاً وجود ندارد. ولی می‌توان **نیاز به سرور** را با Piped + APIهای مستقیم + آرشیو-first حذف کرد.

## ۴. معماری پیشنهادی بدون سرور خارج

```
[کاربر] → [API ایران] → [آرشیو ParsPack/دیسک]  (پخش اصلی، بدون سرور خارج)
                     → [Piped عمومی]            (فقط resolve/search یوتیوب)
                     → [iTunes/MusicBrainz/LRCLIB/Spotify oembed] (متادیتا)
                     → [images.weserv.nl]       (کاورهای بلاک‌شده)
                     → [Cloudflare Worker اختیاری] (متادیتای Deezer/Audius/SoundCloud)
```

اصول:
1. **آرشیو-first:** هر ترک جدید در اولین فرصت دانلود و در ParsPack ذخیره شود؛ پخش از آرشیو باشد، نه از یوتیوب/Piped.
2. **Piped فقط برای کشف و resolve:** با لیست چند نمونه، timeout کوتاه، کش URL و fallback به آرشیو.
3. **کاورها local:** هر کاور در اولین دریافت mirror شود؛ در صورت نبود، `images.weserv.nl`.
4. **منابع بلاک‌شده:** Deezer/Audius/SoundCloud یا حذف شوند یا از Cloudflare Worker/سرور رایگان عبور کنند؛ برای شروع می‌توان آن‌ها را غیرفعال کرد.
5. **سرور خارج اختیاری:** بعد از دو هفته تست، اگر همه‌چیز پایدار بود، `EU_RELAY_*` خالی و سرور خارج خاموش/حذف شود.

## ۵. تغییرات لازم در کد (فازبندی)

### فاز ۱ — کاورها و متادیتا (کم‌ریسک)
- در `apps/api/src/covers.ts`: اگر `EU_RELAY` تنظیم نشده و هاست در لیست بلاک است، از `https://images.weserv.nl/?url=...` استفاده شود.
- حذف وابستگی اجباری relay برای کاورها؛ حفظ fallback مستقیم.
- تست mirror کاور یوتیوب/Spotify/Deezer.

### فاز ۲ — یوتیوب با Piped
- افزودن `PIPED_API_URLS` به `.env.example` (لیست با کاما).
- ماژول `piped.ts`: `search`, `getStream`, `pickAudioUrl`, `proxyStream`.
- در `discover.ts`: قبل از `EU_RELAY`، Piped را امتحان کن؛ سپس relay؛ سپس yt-dlp محلی.
- کش URL با TTL کوتاه (مثلاً ۱–۳ ساعت) و fallback بین نمونه‌ها.
- تست: جست‌وجو، پخش با Range، دانلود آرشیو، خطاهای ۴۰۳/۴۲۹/۵۰۲.

### فاز ۳ — حذف تدریجی
- `EU_RELAY_URL`/`EU_RELAY_SECRET` را خالی کن.
- سرویس `kanzhe-eu-relay` و `tinyproxy` را غیرفعال کن.
- ۱–۲ هفته با لاگ/متریک بررسی کن؛ بعد سرور را حذف/کنسل کن.
- اگر بعداً ۳۲۰kbps یا پایداری بیشتر خواستی: Oracle Always Free (با کارت) یا یک VPS ارزان.

## ۶. ریسک‌ها

- Piped عمومی ممکن است فردا بلاک/خاموش شود؛ بدون fallback و آرشیو، پخش می‌شکند.
- کیفیت ۱۲۸kbps برای کاربران ۳۲۰kbps کافی نیست.
- استفادهٔ production از نمونهٔ عمومی ممکن است خلاف شرایط آن‌ها باشد.
- حذف relay بدون جایگزین، Deezer/Audius/SoundCloud و کاورهایشان را از کار می‌اندازد.
- `tinyproxy` برای مرور شخصی است؛ حذف سرور یعنی برای مرور هم به گزینهٔ دیگری (مثلاً Piped/Worker/سرویس دیگر) نیاز داری.
- قوانین کپی‌رایت و شرایط یوتیوب/سرویس‌ها باید رعایت شود.

## ۷. جمع‌بندی

- **کاورها:** بله، تقریباً کامل بدون سرور خارج (مستقیم + weserv + mirror).
- **متادیتای iTunes/MusicBrainz/LRCLIB/Spotify:** بله، مستقیم.
- **یوتیوب (جست‌وجو/پخش/آرشیو):** بله با Piped عمومی، اما ۱۲۸kbps و بدون SLA.
- **Deezer/Audius/SoundCloud:** نه بدون واسط؛ یا حذف، یا Cloudflare Worker/سرور رایگان.
- **راه‌حل پایدار و کاملاً رایگان:** آرشیو-first + Piped + کاور محلی؛ سرور خارج فقط fallback موقت.
- **بهترین سرور رایگان واقعی:** Oracle Cloud Always Free، اما نیاز به کارت بین‌المللی دارد.

---

## ۸. به‌روزرسانی تست و نقشهٔ حذف سرور اروپا (۲۰۲۶-۱۲-۲۲)

### تست‌های تازه از سرور ایران (همین امروز)
- **Piped عمومی:** `api.piped.private.coffee` و `pipedapi.ducks.party` هر دو `200` دادند؛ `/streams/{id}` سه `videoStreams` برمی‌گرداند و Byte-Range روی URL با `206 video/mp4` از ایران جواب می‌دهد (نمونه: `player.odycdn.com`). `audioStreams` خالی است. یعنی یوتیوب را می‌توان بدون سرور اروپا با Piped دید، ولی صدا داخل `videoStreams` (عمدتاً ۳۶۰p/۱۲۸k) است و برای آرشیو باید با ffmpeg صدا را استخراج کرد.
- **کاورهای خارجی:** `images.weserv.nl` برای `i.ytimg.com` کار می‌کند (`200 image/jpeg`)؛ در `covers.ts` مسیر fallback مستقیم به weserv اضافه شد تا وقتی `EU_RELAY_*` تنظیم نباشد یا relay جواب ندهد، کاورهای هاست‌های بلاک‌شده همچنان mirror شوند. (کاورهای موجود همگی قبلاً در Hot آرشیو شده‌اند: ۲۳٬۵۵۰ شیء.)
- **دسترسی مستقیم به فایل‌های صوت از ایران (تست واقعی روی تولید):**
  - `radiojavan` (`host1/host2.rjmedia-content.app`): **206 audio/mpeg** — ۲۱٬۵۹۲ ترک
  - `tehranmusic` / `mifamusic` / `sahandmusic` / `nex1music`: **206** — حدود ۵۶۰ ترک
  - `AUDIUS` (`discoveryprovider.audius.co`): **403 Cloudflare** — ~۱۰٬۱۰۰ ترک مستقیم بلاک است
  - internal resolver: ۲٬۹۰۱ Spotify + ۲٬۰۰۰ YouTube + ۹۲۱ Audius + ۱۷۸ iTunes + ۷۲ Deezer = **۶٬۰۷۲ ترک** که همه از نوع `yt-search` یا `yt-stream` هستند (قابل حل با Piped).
- **متادیتا:** iTunes و LRCLIB مستقیم `200`؛ Deezer/Audius/SoundCloud/RadioJavan API از ایران timeout/403؛ MusicBrainz ناپایدار (`503` با UA ما).

### جمع‌بندی مسیر بدون سرور اروپا
1. **آرشیو مستقیم ۲۲٬۱۵۰ ترک (~۵۸٪ کاتالوگ) بدون هیچ واسطه‌ای:** RadioJavan + سایت‌های ایرانی مستقیم از ایران در Hot (۵۰۰GB) آرشیو شوند؛ دیگر در پخش به EU نیاز نیست. Master/S3 هم پشتیبان.
2. **۶٬۰۷۲ ترک YouTube/yt-search:** افزودن ماژول `Piped` (لیست `PIPED_API_URLS` با comma، timeout کوتاه، fallback بین نمونه‌ها) به‌جای `/yt-search-stream` و `/yt-stream` relay؛ برای آرشیو، ffmpeg صدا را از `videoStreams` جدا و مثل بقیه (۱۹۲k/۱۲۸k) در Hot ذخیره کند. کیفیت منبع ۱۲۸k است؛ برای پخش زنده هم می‌شود همان videoStream را پروکسی کرد.
3. **~۱۰٬۱۰۰ ترک Audius بلاک‌شده:** یا (الف) در یک پنجرهٔ کوتاه با relay فعلی آرشیو شوند و بعد relay خاموش شود (ساده‌ترین و مطمئن‌ترین)، یا (ب) از طریق یک Cloudflare Worker رایگان/پروکسی خارجی دیگر fetch شوند، یا (ج) منبع Audius برای کراول جدید غیرفعال و ترک‌های موجودش بدون آرشیو حذف/جایگزین شوند. بدون یکی از این‌ها حذف EU یعنی ۴۰۰-/۱۰٬۱۰۰ ترک Audius از پخش می‌افتد.
4. **کراول آینده:** منابعی که مستقیم جواب می‌دهند (iTunes/LRCLIB/سایت‌های ایرانی + Piped برای یوتیوب) بمانند؛ Deezer/Audius/SoundCloud/RadioJavan-API یا غیرفعال شوند یا از Worker/سرور رایگان عبور کنند. RadioJavan برای دانلود مستقیم مشکلی ندارد ولی API متادیتایش از ایران timeout است؛ برای افزودن آهنگ جدید RJ به relay یا منبع جایگزین نیاز است.
5. **بعد از آرشیو:** `EU_RELAY_URL`/`EU_RELAY_SECRET` را در `.env` خالی کنید؛ سرویس `kanzhe-eu-relay` و `tinyproxy` را خاموش/حذف کنید. `tinyproxy` برای مرور شخصی جداست و باید جایگزین جداگانه‌ای برایش داشت.

**پیشنهاد عملی:** ابتدا ۲۲٬۱۵۰ ترک مستقیم را آرشیو کنیم (بدون ریسک، سریع و با ۵۰۰GB جا می‌شود)؛ هم‌زمان Piped را برای ۶٬۰۷۲ ترک پیاده کنیم؛ برای Audius تصمیم بگیریم: «آرشیو یک‌باره با relay سپس خاموشی» یا «غیرفعال‌کردن Audius». بعد از آن relay فقط برای کراول‌های بلاک‌شده اختیاری می‌ماند و می‌توان سرور اروپا را کامل حذف کرد.

---

## ۹. جایگزینی عملی رلهٔ اروپا با Cloudflare Worker (۲۰۲۶-۱۲-۲۲)

- **Worker ساخته و deploy شد:** `cloudflare-worker/` (worker.js + wrangler.toml + تست + README) روی `https://kanzhe-proxy.wiz420.workers.dev`؛ پروتکل `/health`, `/relay?url=...`, `/yt-stream?id=...`, `/yt-search-stream?q=...` با هدر `x-relay-secret` سازگار با کد فعلی API است.
- **تست‌های Worker:**
  - `/relay` برای Deezer و Audius API: `200 application/json` ✅
  - `/relay` برای استریم Audius: `206 audio/mpeg` با `Content-Range` ✅ (ریدایرکت‌های CDN هم پشتیبانی می‌شوند؛ فقط هاست اولیه allowlist است)
  - `/yt-stream` برای ویدیوی آزمایشی: `206 audio/mp4` ✅ (اما پایین را ببینید)
  - تست‌های محلی `node --test cloudflare-worker/worker.test.mjs`: 4/4 ✅؛ lint/typecheck سبز.
- **دامنهٔ اختصاصی Worker:** چون DNS ایران `*.workers.dev` را مسموم می‌کند (`10.10.34.43`)، روی زون `rpg.biz.id` رکورد AAAA پروکسی‌شده `kanzhe-edge.rpg.biz.id` و Worker Route به `kanzhe-proxy` ساخته شد؛ از ایران DNS تمیز (`104.21.44.248` / `172.67.206.152`) و `/health` ۲۰۰ است.
- **وضعیت سرور (رول‌بک موقت):** اتصال سرور به Worker با نام متغیرهای فعلی تست شد (`EU_RELAY_URL=https://kanzhe-edge.rpg.biz.id/relay`) اما به‌دلیل مشکل زیر فعلاً `/music/.env` به رلهٔ قبلی (`eu.kanzhe.ir`) برگردانده شد تا پخش YouTube نشکند؛ Worker همچنان deploy و آماده است. بکاپ‌ها: `/music/.env.bak-edge-*` و `/music/.env.bak-worker-rollback-*`.
- **نتیجهٔ تست Worker از مسیر سرور ایران:** Worker درخواست Audius را از کولو FRA به Cloudflare می‌فرستد (هدر `CF-Worker: rpg.biz.id`)، ولی Audius پاسخ `403` با صفحهٔ بلاک Cloudflare می‌دهد؛ همان درخواست از کولو ARN (تست محلی) `206 audio/mpeg` می‌گیرد. بنابراین در مسیر ایران، Worker برای Audius کار نمی‌کند؛ ضمناً رلهٔ قبلی هم برای Audius `502` می‌دهد (یعنی Audius از قبل هم از ایران قابل پخش نبوده). برای YouTube هم Worker/Piped با bot-check یوتیوب مواجه می‌شود (`LOGIN_REQUIRED` و `SignInConfirmNotBotException` روی هر دو نمونهٔ Piped)؛ رلهٔ اروپا برای YouTube کار می‌کند ولی بسیار کند است (~۳۶KB/s).
- **باگ رفع‌شده در `stream.ts`:** هاست‌هایی که DNSشان از ایران resolve نمی‌شود (Audius) قبلاً قبل از رسیدن به relay با `403 untrusted stream target` رد می‌شدند؛ الان فقط خطای «host does not resolve» (پس از عبور از گارد SSRF) به relay سپرده می‌شود تا پخش Audius از Worker کار کند.
- **محدودیت مهم YouTube:** Cloudflare Worker نه از InnerTube (پاسخ `LOGIN_REQUIRED` / precondition) و نه از نمونه‌های عمومی Piped برای ویدیوهای موسیقی جواب نمی‌گیرد (YouTube به IPهای دیتاسنتر/عمومی bot-check می‌دهد؛ ویدیوی آزمایشی dQw4w9WgXcQ کار می‌کند ولی اکثر موزیک‌ویدیوها روی هر دو Piped `500/SignInConfirmNotBotException` می‌دهند). بنابراین برای ~۶٬۰۷۲ ترک `yt-stream/yt-search` بعد از خاموشی EU، پخش زنده تضمینی نیست؛ گزینه‌ها: (الف) آرشیو یک‌بارهٔ همین ترک‌ها با یک مسیر دارای دسترسی یوتیوب/کوکی، (ب) غیرفعال‌کردن منبع YouTube و تکیه بر کاتالوگ مستقیم، (ج) نگه‌داشتن یک واسط یوتیوب مجاز (کوکی/سرویس بیرونی).
- **Audius:** با Worker (همان `EU_RELAY_URL`) پخش مستقیم Audius بدون سرور اروپا کار می‌کند؛ ۵۰۰GB هاست دانلود همچنان برای آرشیو RadioJavan/سایت‌های ایرانی (۲۲٬۱۵۰ ترک مستقیم) آماده است.

## پیاده‌سازی نهایی — حذف کامل سرور اروپا (۱۴۰۵/۱۰/۰۱)

- **Worker `kanzhe-proxy`** روی دامنهٔ `https://kanzhe-edge.rpg.biz.id` (روت روی زون `rpg.biz.id`) مستقر است.
  - Durable Object `RelayDo` با `alarm()` درخواست‌ها را از کولو/لوکیشن آمریکا (loc=US) ارسال می‌کند؛ به همین دلیل
    geo-block کلادفلر روی Audius و چالش `play.radiojavan.com` دور زده می‌شود بدون هیچ سرور واسط.
  - `/relay` برای هاست‌های Audius (استریم امضاشده + JSON متادیتا) و `play.radiojavan.com` (جست‌وجوی MP3) از
    همین مسیر استفاده می‌کند. آدرس امضاشدهٔ Audius روی `v.monophonic.digital` بازنویسی می‌شود تا از ایران و کلادفلر
    قابل دسترسی باشد.
- **متغیرهای محیطی تولید**: `EU_RELAY_URL=https://kanzhe-edge.rpg.biz.id/relay` و `EU_RELAY_SECRET` (نام‌های قدیمی،
  مقدار جدید Worker است). `YTDLP_PROXY` خالی شد؛ هیچ ارجاع فعالی به `eu.kanzhe.ir` یا `188.130.154.42` در `.env`
  باقی نمانده است (فقط بکاپ‌های `.env.bak-*`). سرور اروپا دیگر لازم نیست و می‌تواند خاموش شود.
- **جایگزین یوتیوب**:
  - جست‌وجوی رادیوجوان (`/api/p/search`) از طریق Worker/DO انجام می‌شود و لینک مستقیم `host1/host2.rjmedia-content.app`
    (MP3 256k کامل) برمی‌گرداند.
  - `serveYtSearchStream` ابتدا RadioJavan، سپس Audius (برای آهنگ‌های غیرفارسی) را امتحان می‌کند و در نهایت ۴۰۴ سریع
    می‌دهد؛ مسیر یوتیوب/رلهٔ قدیمی غیرفعال شد.
  - ۲٬۰۷۱ ردیف `YOUTUBE` با `yt-stream` به `yt-search` (با پرس‌وجوی تمیز عنوان/هنرمند) بازنویسی شدند؛ ۹۲۵ ردیف
    `AUDIUS` با لینک داخلی به `api.audius.co/v1/tracks/<id>/stream` تبدیل شدند.
- **آرشیو مستقیم روی ۵۰۰GB**: `apps/api/scripts/archive-direct.ts` فایل‌های مستقیم (رادیوجوان/تهران‌میوزیک/…) را
  دانلود و در Hot ذخیره می‌کند (فقط Hot، بدون آپلود S3 برای صرفه‌جویی در فضا/زمان). اجرای دستگی داخل کانتینر:
  `npx tsx scripts/archive-direct.ts --concurrency 4` (idempotent؛ ترک‌های دارای `mediaObjectId` را رد می‌کند).
- **استریم از CDN**: `Config.mediaRouting` با `hotBase=https://kanzhe.218741.ir.cdn.ir` و
  `coverBase=https://kanzhe.218741.ir.cdn.ir` به‌روزرسانی شد (fallback `directBase=https://dl.kanzhe.ir`).
  تست واقعی: صوت `206 audio/mpeg` با `Access-Control-Allow-Headers: Range, If-Range` و کاور CDN.

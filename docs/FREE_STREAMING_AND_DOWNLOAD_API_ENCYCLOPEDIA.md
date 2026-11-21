# دانشنامه جامع APIها و منابع رایگان استریم و دانلود (Free Streaming & Media Ingestion Encyclopedia)
>
> ⚠️ **تحقیقاتی / تأییدنشده:** این سند مرجعی تحقیقاتی است و بخشی از پیادهسازی جامیو موزیک نیست. اندپوینتها و وضعیت سرویسها (از جمله Piped که طبق `docs/ARCHITECTURE.md` از کار افتاده) پیش از استفاده باید دوباره بررسی شوند. یوتیوب، ساندکلاد و Piped صرفاً **اکتشافی/تحقیقاتی**اند و در جامیو موزیک بهعنوان منبع کشف وصل نشدهاند (ر.ک. `docs/ARCHITECTURE.md` و `docs/FEATURES.md`).

این سند، مرجع جامع فنی، مهندسی معکوس و معماری وب‌سرویس‌های رایگان برای راه‌اندازی پلتفرم استریم و دانلود فیلم، سریال، انیمه، انیمیشن، موسیقی، پادکست، رادیو و تلویزیون اینترنتی (IPTV) است. تمامی اندپوینت‌ها، ساختار داده‌ها، نحوه استخراج لینک‌های مستقیم مدیا و معماری هدایت ترافیک به CDNهای اختصاصی جهت کسب درآمد ترافیکی با جزئیات کامل در این سند گردآوری شده‌اند.

---

## فهرست سرفصل‌ها
1. [تحلیل تخصصی ریپازیتوری‌های گیت‌هاب مورد بررسی](#۱-تحلیل-تخصصی-ریپازیتوریهای-گیتهاب-مورد-بررسی)
2. [وب‌سرویس‌ها و منابع استریم و دانلود موسیقی و پادکست](#۲-وبسرویسها-و-منابع-استریم-و-دانلود-موسیقی-و-پادکست)
3. [وب‌سرویس‌ها و منابع استریم و دانلود فیلم، سریال و انیمه](#۳-وبسرویسها-و-منابع-استریم-و-دانلود-فیلم-سریال-و-انیمه)
4. [منابع استریم زنده تلویزیون و رادیو اینترنتی (IPTV & Radio)](#۴-منابع-استریم-زنده-تلویزیون-و-رادیو-اینترنتی-iptv--radio)
5. [معماری عبور ترافیک از CDN اختصاصی و کسب درآمد ترافیکی](#۵-معماری-عبور-ترافیک-از-cdn-اختصاصی-و-کسب-درآمد-ترافیکی)
6. [تحلیل تخصصی الگوهای کراول وب‌سایت‌های ایرانی (Iranian Media Crawler Patterns)](#۶-تحلیل-تخصصی-الگوهای-کراول-وبسایتهای-ایرانی-iranian-media-crawler-patterns)
7. [مهندسی معکوس و استخراج وب‌سرویس‌های موتور CCloud (مرجع فیلم و سریال فارسی)](#۷-مهندسی-معکوس-و-استخراج-وبسرویسهای-موتور-ccloud-مرجع-فیلم-و-سریال-فارسی)
8. [گنجینه تخصصی استریم و دانلود: منابع مخفی و متدهای ناشناخته (Architect's Secret Stash)](#۸-گنجینه-تخصصی-استریم-و-دانلود-منابع-مخفی-و-متدهای-ناشناخته-architects-secret-stash)

---

## ۱. تحلیل تخصصی ریپازیتوری‌های گیت‌هاب مورد بررسی

### ۱. پروژه `gogetta69/TMDB-To-VOD-Playlist`
- **هدف و ماهیت:** ابزار شبیه‌ساز سرور Xtream Codes و تولیدکننده داینامیک پلی‌لیست‌های M3U8 برای پلیرهای IPTV (مانند TiviMate و XCIPTV).
- **نحوه کارکرد فنی:** 
  - دریافت متادیتای فیلم‌ها و سریال‌ها از TMDB API بر اساس دسته‌بندی، محبوبیت و سال انتشار.
  - اتصال به پرووایدرهای Debrid (نظیر Real-Debrid و Premiumize) یا اسکرپرهای لینک مستقیم برای پیدا کردن فایل ویدیو متناظر با شناسه IMDB/TMDB.
  - خروجی‌دادن یک اندپوینت سازگار با پروتکل Xtream Codes:
    - `/player_api.php?username={u}&password={p}&action=get_vod_categories`
    - `/player_api.php?username={u}&password={p}&action=get_vod_streams`
    - لینک استریم مستقیم هر فیلم به صورت: `http://{server}:{port}/movie/{u}/{p}/{stream_id}.mp4`
- **ارزش پیاده‌سازی:** مناسب‌ترین ساختار معماری برای تبدیل وب‌سایت به یک سرویس IPTV/VOD کامل و پشتیبانی از تلویزیون‌های هوشمند و رسیورها.

---

### ۲. پروژه `SuperAB123/Free-Official-Youtube-Content`
- **هدف و ماهیت:** دایرکتوری مدون و دسته‌بندی‌شده از کانال‌های رسمی یوتیوب که فیلم‌های سینمایی، انیمیشن‌ها و سریال‌ها را به صورت کامل و قانونی به رایگان منتشر می‌کنند.
- **دسته‌بندی‌های کلیدی:**
  - کانال‌های استودیوهای انیمه (مانند Muse Asia, Ani-One, GundamInfo).
  - کانال‌های فیلم‌های کلاسیک و عمومی (مانند Popcornflix, FilmRise, Movie Central).
- **نحوه استخراج لینک بدون تبلیغات یوتیوب:** شناسه ویدیوها (`videoId`) از این لیست استخراج شده و از طریق APIهای Piped یا Invidious به لینک استریم خام صوتی/تصویری تبدیل می‌شود.

---

### ۳. دایرکتوری `Tal0na/Awesome-SelfHosted-Music-Awesome`
- **هدف و ماهیت:** لیست جامع پروژه‌های استریم موزیک، کلاینت‌ها و سرورهای سلف‌هاستد.
- **مهم‌ترین استانداردهای استخراج‌شده:**
  - **پروتکل Subsonic API (v1.16.1):** استانداردی جهانی که توسط ده‌ها سرور (Navidrome, Gonic, Airsonic) و صدها اپلیکیشن اندروید/iOS/دسکتاپ پشتیبانی می‌شود.
  - امکاناتی نظیر جستجو، گروه‌بندی، ایجاد پلی‌لیست و ترانسکود در لحظه (On-the-fly transcoding) فایل‌های صوتی سنگین به MP3 سبک برای پخش در وب.

---

### ۴. پروژه `ShivamJoker/Ylight-Music`
- **هدف و ماهیت:** کلاینت PWA استریم موسیقی بر پایه React که کاتالوگ خود را مستقیماً از دیتابیس یوتیوب موزیک تامین می‌کند.
- **معماری فنی:** 
  - دارای بک‌اند مجزا (`Ylight-music-server`) روی Node.js.
  - جستجو و استخراج مستقیم فایل صوتی با کیفیت ۲۵۶kbps AAC / Opus از طریق لایبرری‌های اسکرپینگ یوتیوب بدون نیاز به کلید رسمی Google API.

---

### ۵. پروژه‌های سرور موزیک (`airsonic-refix`, `soundscape`, `mStream`, `gonic`)
- **`lxea/gonic` (بسیار توصیه شده):** پیاده‌سازی سبک‌وزن Subsonic با زبان Go. به شدت بهینه در مصرف RAM (زیر ۵۰ مگابایت) با سرعت پاسخگویی خارق‌العاده؛ ایده‌آل برای سرورهای توزیع فایل مدیا.
- **`IrosTheBeggar/mStream` & `mstream_music`:** سرور نوشته‌شده با Node.js/Express همراه با ترانسکودینگ FFmpeg در پرواز و کلاینت اپ موبایل.
- **`tamland/airsonic-refix`:** نسخه بهینه‌شده Airsonic به زبان Java، مناسب برای کاتالوگ‌های عظیم چند ترابایتی.

---

### ۶. پروژه `miraclx/freyr-js`
- **هدف و ماهیت:** ابزار پیشرفته دانلودر مدیا در Node.js که متادیتا را از اسپاتیفای، اپل موزیک و دیزر می‌گیرد و فایل صوتی باکیفیت را از منابع ثانویه (یوتیوب موزیک و ساندکلاد) استخراج می‌کند.
- **الگوریتم تطبیق اثر (Track Resolver Algorithm):**
  1. دریافت `ISRC` و عنوان اثر، نام خواننده و مدت زمان ترک از اسپاتیفای.
  2. کوئری زدن به ایندکس YouTube Music.
  3. مقایسه طول اثر (Duration Tolerance: ±3s) و شباهت نام اثر برای یافتن نسخه دقیق صوتی رسمی.

---

### ۷. پروژه `cyberboysumanjay/JioSaavnAPI` و جایگزین مدرن `saavn.dev`
- **هدف و ماهیت:** وب‌سرویس متن‌باز برای استخراج مستقیم موزیک‌های سرویس JioSaavn (یکی از بزرگترین استریم‌های موسیقی جهان با ده‌ها میلیون موزیک بین‌المللی و شرقی).
- **مزیت فوق‌العاده:** بازگرداندن لینک مستقیم فایل `mp4/aac/mp3` با کیفیت ۳۲۰kbps بدون هیچ‌گونه لایه رمزنگاری DRM و بدون نیاز به کلید یا توکن.

---

### ۸. وب‌سرویس `Last.fm`
- **آدرس ریشه API:** `https://ws.audioscrobbler.com/2.0/`
- **کاربرد:** معتبرترین دیتابیس جهانی برای بیوگرافی خوانندگان، متادیتای آلبوم‌ها، ژانرها و ترک‌های مشابه (Similar Artists / Recommendations).
- **اندپوینت‌های کلیدی:**
  ```http
  GET https://ws.audioscrobbler.com/2.0/?method=artist.getinfo&artist={artist_name}&api_key={api_key}&format=json
  GET https://ws.audioscrobbler.com/2.0/?method=track.getsimilar&artist={artist}&track={track}&api_key={api_key}&format=json
  ```

---

## ۲. وب‌سرویس‌ها و منابع استریم و دانلود موسیقی و پادکست

### الف) رادیو جوان (Radio Javan) — مهندسی معکوس API کامل
رادیو جوان بزرگترین آرشیو موسیقی، موزیک‌ویدیو و پادکست‌های فارسی را در اختیار دارد.

- **آدرس پایه API موبایل:**
  ```
  https://api.radiojavan.com/api
  ```
- **هدرهای ضروری (مشابه اپ رسمی iOS/Android):**
  ```http
  User-Agent: Radio Javan/10.0.0 (iPhone; iOS 17.4; Scale/3.00)
  Accept: application/json
  ```

#### ۱. جستجوی جامع (Search Everything)
- **اندپوینت:**
  ```http
  GET https://api.radiojavan.com/api/v2/search?query={search_term}
  ```
- **خروجی:** شیء شامل `mp3s`, `podcasts`, `videos`, `playlists`, `artists`.

#### ۲. دریافت اطلاعات و لینک آهنگ (Song Details & Stream URL)
- **اندپوینت:**
  ```http
  GET https://api.radiojavan.com/api/v2/mp3?id={song_id_or_slug}
  ```
- **فیلدهای کلیدی پاسخ:**
  ```json
  {
    "id": 123456,
    "title": "Song Title",
    "artist": "Artist Name",
    "photo": "https://assets.rjassets.com/static/mp3/artist-song/photo.jpg",
    "link": "https://host1.rjmusicmedia.com/media/mp3/mp3-320/Artist-Song.mp3",
    "audio_link": "https://host1.rjmusicmedia.com/media/mp3/mp3-320/Artist-Song.mp3",
    "duration": 215,
    "plays": 1542000
  }
  ```

#### ۳. دریافت پادکست‌ها و دی‌جی‌میکس‌ها (Podcasts)
- **اندپوینت:**
  ```http
  GET https://api.radiojavan.com/api/v2/podcast?id={podcast_id}
  GET https://api.radiojavan.com/api/v2/podcasts?page=1
  ```

#### ۴. دریافت موزیک‌ویدیوها (Music Videos)
- **اندپوینت:**
  ```http
  GET https://api.radiojavan.com/api/v2/music_video?id={video_id}
  ```
- **کیفیت‌ها:** دارای فیلدهای لینک مستقیم `video_link_1080p` و `video_link_720p` با فرمت `.mp4`.

#### ۵. ترندها و تازه‌ها (Trending & Charts)
- **اندپوینت:**
  ```http
  GET https://api.radiojavan.com/api/v2/trending
  GET https://api.radiojavan.com/api/v2/popular
  ```

---

### ب) سرویس JioSaavn (آرشیو عظیم موزیک خارجی و بین‌المللی با کیفیت ۳۲۰)
- **اندپوینت‌های عمومی (با استفاده از اینستنس saavn.dev یا سلف‌هاست):**
  - **جستجوی موزیک:**
    ```http
    GET https://saavn.dev/api/search/songs?query={query}&page=1&limit=20
    ```
  - **اطلاعات کامل و لینک‌های دانلود:**
    ```http
    GET https://saavn.dev/api/songs/{song_id}
    ```
- **نمونه خروجی ساختار لینک‌های دانلود بدون DRM:**
  ```json
  {
    "name": "Blinding Lights",
    "downloadUrl": [
      { "quality": "12kbps", "url": "https://aac.saavncdn.com/..._12.mp4" },
      { "quality": "48kbps", "url": "https://aac.saavncdn.com/..._48.mp4" },
      { "quality": "96kbps", "url": "https://aac.saavncdn.com/..._96.mp4" },
      { "quality": "160kbps", "url": "https://aac.saavncdn.com/..._160.mp4" },
      { "quality": "320kbps", "url": "https://aac.saavncdn.com/..._320.mp4" }
    ]
  }
  ```
> **نکته CDN:** این فایل‌ها با فرمت صوتی AAC درون کانتینر MP4 هستند که مستقیماً در پلیر HTML5 با کیفیت فوق‌العاده بالا پخش می‌شوند و قابلیت کش شدن روی CDN اختصاصی ما (`cdn.688018.ir.cdn.ir`) را دارند.

---

### ج) یوتیوب موزیک و ساندکلاد بدون محدودیت (YouTube Music & SoundCloud)

#### ۱. استفاده از Piped API برای استخراج استریم YouTube Music
- **اینستنس‌های عمومی و پایدار:**
  - `https://pipedapi.kavin.rocks`
  - `https://api.piped.private.coffee`
  - `https://piped-api.garudalinux.org`
- **دریافت استریم مستقیم صدا:**
  ```http
  GET https://pipedapi.kavin.rocks/streams/{youtube_video_id}
  ```
- **پاسخ:** آرایه `audioStreams` حاوی لینک‌های مستقیم با فرمت `audio/webm; codecs="opus"` و `audio/mp4; codecs="mp4a.40.2"` از سرورهای گوگل (Googlevideo CDN).

#### ۲. دانلودر مدیا Cobalt API
- **آدرس:** `https://api.cobalt.tools/`
- **ارسال درخواست استخراج مستقیم صدا از هر لینکی (YouTube, SoundCloud, TikTok):**
  ```http
  POST https://api.cobalt.tools/
  Content-Type: application/json
  Accept: application/json

  {
    "url": "https://music.youtube.com/watch?v=dQw4w9WgXcQ",
    "downloadMode": "audio",
    "audioFormat": "mp3",
    "audioBitrate": "320"
  }
  ```
- **پاسخ:** شیء `{ "status": "redirect", "url": "https://..." }` حاوی لینک مستقیم فایل MP3 بدون تبلیغات.

#### ۳. مهندسی معکوس API ساندکلاد (SoundCloud v2)
- **دریافت کلاینت آی‌دی عمومی:** از کدهای صفحه اول ساندکلاد استخراج می‌شود.
- **جستجوی آهنگ‌ها:**
  ```http
  GET https://api-v2.soundcloud.com/search/tracks?q={query}&client_id={client_id}&limit=20
  ```
- **استخراج لینک استریم مستقیم:**
  در آبجکت هر ترک، مسیر `media.transcodings` وجود دارد. با ارسال درخواست به آدرس `transcoding.url + "?client_id=" + client_id` یک لینک موقت با دسترسی مستقیم به فایل صوتی روی CDN آمازون ساندکلاد بازگردانده می‌شود.

---

### د) متادیتا و لیریکس هماهنگ‌شده (LRCLIB & MusicBrainz)

#### ۱. سرویس LRCLIB (متن هماهنگ‌شده و کارائوکه رایگان):
- **بدون نیاز به ثبت نام و رایگان:**
  ```http
  GET https://lrclib.net/api/get?artist_name={artist}&track_name={track}&album_name={album}&duration={duration_in_seconds}
  ```
- **خروجی:**
  ```json
  {
    "plainLyrics": "متن ساده آهنگ...",
    "syncedLyrics": "[00:12.30]خط اول با زمان‌بندی دقیق\n[00:15.80]خط دوم..."
  }
  ```

#### ۲. دیتابیس پادکست‌های باز (PodcastIndex):
- **بیش از ۴ میلیون پادکست جهان با فایل‌های MP3 مستقیم:**
  - `https://api.podcastindex.org/api/1.0/search/byterm?q={podcast_name}`
  - کلیه فیدها حاوی تگ استاندارد `<enclosure url="..." type="audio/mpeg"/>` هستند که لینک مستقیم دانلود و استریم پادکست است.

---

## ۳. وب‌سرویس‌ها و منابع استریم و دانلود فیلم، سریال و انیمه

### الف) فریم‌ورک متن‌باز Consumet API (مرجع جهانی فیلم، سریال و انیمه)
- **ریپازیتوری:** `https://github.com/consumet/consumet.api`
- **پرووایدرهای فعال:**
  - **انیمه:** Gogoanime, Zoro (Hianime), AnimePahe, Enime
  - **فیلم و سریال:** FlixHQ, ViewVault, DramaCool

#### اندپوینت‌های استخراج استریم انیمه:
1. **جستجوی انیمه:**
   ```http
   GET https://api.consumet.org/anime/gogoanime/{query}
   ```
2. **دریافت لیست قسمت‌ها:**
   ```http
   GET https://api.consumet.org/anime/gogoanime/info/{anime_id}
   ```
3. **دریافت لینک‌های استریم HLS و فایل‌های دانلود:**
   ```http
   GET https://api.consumet.org/anime/gogoanime/watch/{episode_id}
   ```
   - **خروجی:**
     ```json
     {
       "headers": { "Referer": "https://..." },
       "sources": [
         {
           "url": "https://.../master.m3u8",
           "isM3U8": true,
           "quality": "1080p"
         }
       ],
       "download": "https://gogo-stream.com/download?id=..."
     }
     ```

#### اندپوینت‌های فیلم و سریال (FlixHQ Provider):
```http
GET https://api.consumet.org/movies/flixhq/{query}
GET https://api.consumet.org/movies/flixhq/info?id={movie_id}
GET https://api.consumet.org/movies/flixhq/watch?episodeId={ep_id}&mediaId={movie_id}
```
> خروجی مستقیماً شامل لینک استریم HLS و لیست زیرنویس‌های چندزبانه با فرمت WebVTT است.

---

### ب) پلتفرم‌های فیلم و سریال ایرانی (فیلیمو، نماوا، سی‌نما و سایت‌های دانلود مستقیم)

#### ۱. فیلیمو (Filimo)
- **استخراج متادیتای کامل، پوستر و تیزر رسمی:**
  ```http
  GET https://www.filimo.com/api/fa/v1/movie/movie/show/uid/{uid}
  ```
  - `data.attributes.title_fa`: نام فارسی
  - `data.attributes.descr`: خلاصه داستان
  - `data.attributes.poster`: پوستر باکیفیت
  - `data.attributes.trailer`: لینک فایل ویدئویی MP4 پیش‌نمایش روی سرورهای آپارات/فیلیمو (بدون DRM و کاملاً رایگان).
- **وضعیت فیلم‌های کامل:** فیلیمو از سیستم رمزنگاری DRM (Widevine/FairPlay) استفاده می‌کند؛ در نتیجه فیلم‌های اصلی برای پخش بدون اشتراک مناسب نیستند اما متادیتا و تیزرهای آن کامل‌ترین منبع فارسی است.

#### ۲. وب‌سایت‌های ارائه‌دهنده لینک مستقیم دانلود در ایران (Zarfilm, Digimoviez, AvaMovie)
سایت‌های دانلود ایرانی فیلم‌ها را با دوبله فارسی اختصاصی یا زیرنویس چسبیده به صورت فایل‌های `.mp4` و `.mkv` با لینک مستقیم و بدون DRM روی سرورهای پرسرعت آپلود می‌کنند.

- **ساختار استخراج خودکار (Crawler Pattern):**
  با استفاده از کتابخانه‌هایی مانند `cheerio` در Node.js یا `BeautifulSoup` در پایتون، صفحات عناوین این سایت‌ها کراول شده و تگ‌های دانلود استخراج می‌شوند:
  ```regex
  href="(https?:\/\/[^"]+\.(mp4|mkv))"
  ```
- **نمونه ساختار فایل‌های مستقیم کشف‌شده:**
  - `https://dl*.zarfilm.com/Movies/2026/Movie.Name.2026.1080p.WEB-DL.SoftSub.mp4`
  - `https://dl*.digimovie.top/film/2026/Movie.Title.1080p.mp4`
- **ویژگی برای پروژه شما:** این فایل‌ها قابلیت بازپخش مستقیم با تگ `<video>` HTML5 یا پلیرهایی مانند `Video.js` و `Artplayer` را دارند و به آسانی پشت CDN اختصاصی ما (`cdn.688018.ir.cdn.ir`) کش می‌شوند.

---

### ج) انیمکس (Animex — animex.pro) — API اختصاصی اپ اندروید

سایت انیمکس (WordPress + قالب filmbaz) دامنه‌اش را عوض کرده، اما مهم‌تر از آن: افزونه‌ی
`animex-app-api` که برای اپ اندرویدشان نوشته شده، یک **REST عمومی نسخه‌دار** زیر
`/wp-json/app/v1` منتشر می‌کند. پس به‌جای اسکرپ HTML، مستقیم JSON خوانده می‌شود:

| روت | کاربرد | نکته |
| --- | --- | --- |
| `GET /wp-json/app/v1/items?type=anime&page=N&per_page=50` | فهرست کاتالوگ | `meta.total` = ۲۸۱۸ انیمه، ۱۰۶۰ فیلم (به‌علاوه `serial`, `korean`, `turkey`)؛ **لینکی در فهرست نیست** |
| `GET /wp-json/app/v1/items/{id}` | جزئیات + لینک‌ها | تنها روتی که `download_groups` دارد |
| `GET /wp-json/app/v1/search?q=&type=` | جست‌وجوی عنوان | برای resolve لحظه‌ای |
| `GET /wp-json/app/v1/schedule` | جدول پخش (۷ روز) | `day: 0` = شنبه |
| `GET /wp-json/app/v1/home` | ریل‌های صفحه‌ی اصلی | `featured`, `latest_episodes`, `popular_week`, `by_type` |

**ساختار لینک‌ها:** `download_groups[].sources[]` = یک ورودی به‌ازای هر کیفیت
(`label`, `resolution`, `codec`, `access`, `locked`) و `sources[].episodes[]` = فایل
مستقیم هر قسمت (`file_name`, `size`, `sub_type`, `url`). میزبان‌ها
`rdl1.hollowofthealley.space` (سریال) و `sr2.hollowofthealley.space` (فیلم).

**راستی‌آزمایی واقعی (۱۴۰۵/۰۷/۲۲):** درخواست Range روی یک فایل →
`206 Partial Content`، `Content-Range: bytes 0-1023/243060879` و magic bytes
ماتروسکا (`1a 45 df a3`). یعنی فایل واقعی است و seek پشتیبانی می‌شود.

**قواعد صداقت در مَپر:** آیتم‌های `only_user` (نیازمند ورود در اپ) و سورس‌های
`locked`/غیر‌`free` هرگز ذخیره نمی‌شوند و فقط **شمارش** می‌شوند؛ امتیاز فقط از
`imdb_rate`/`mal_rate`/`mdl_rate` منتشرشده گرفته می‌شود؛ شماره‌ی قسمت با شماره‌ی
خودِ منبع حفظ می‌گردد (فصل ۲ با قسمت‌های ۱۳ و ۱۴) و شماره‌ی **فصل** از برچسب فارسی
گروه («دانلود فصل دوم») خوانده می‌شود.

**تله‌ی قفسه (اندازه‌گیری‌شده، مهم):** اسلایس `type=movie` در انیمکس **کاتالوگ
عمومی فیلم** است، نه فیلم‌های انیمه — در ۱۰ مورد اولش Spider-Man، De Gaulle و
Coyote vs. Acme (لایو‌اکشن) بودند. پس نشانگر `'انیمه'` در ژانرها (که با
`classifyCinemaCategory` ردیف را روی قفسه‌ی ANIME می‌نشاند) **نباید** از روی اسلایس
لیست انتخاب شود؛ باید از `type` خودِ پاسخ جزئیات (`/items/{id}`) خوانده شود، چون
همان API برای یک فیلم انیمه‌ی واقعی که در فهرست عمومی هم هست `type: "anime"`
برمی‌گرداند و برای لایو‌اکشن `type: "movie"`. اندازه‌گیری متقاطع:
`mal_rate` فقط روی موارد `type=anime` مقدار داشت و `imdb_rate` فقط روی لایو‌اکشن‌ها —
یعنی مال‌ریت هم نشانه‌ی دوم «انیمه بودن» است. با رعایت این نکته، ۲۱ ردیف انیمکس به
۱۳ سریال (قفسه‌ی ANIME) و ۸ فیلم لایو‌اکشن (قفسه‌ی MOVIE) تقسیم شد.

**خزش واقعی (۱۴۰۵/۰۷/۲۳، روی دیتابیس خود پروژه):** ۳۰ عنوان (۲۰ سریال + ۱۰ فیلم)
→ ۲۱ ردیف جدید + ۷۶ قسمت جدید؛ مجموعاً ۱۷۴ لینک مستقیم `.mkv` روی
`rdl1.hollowofthealley.space` (۷۷ در سطح قسمت + ۹ در سطح فیلم) و همه با کد ۲۰۶
و فایل واقعی تأیید شدند. جمع کاتالوگ پس از خزش: ۱۱۷۴ فیلم/سریال و ۱۶۸۱۰ قسمت.

**فایل‌های کد:** `services/scraper/animex-provider.service.ts` (کلاینت + مَپر) و
`services/scraper/animex.scraper.ts` (خزش آرشیو). اتصال: `global-source.resolver`،
کرون `40 */6 * * *`، `forceSyncSource('ANIMEX')` و انتخاب‌گر پنل ادمین
(`animex` / `animex-movies` / `animex-all`).

### د) انیمگ (Animag — animag.ir) — اطلاعات پست‌های انیمه

سایت مرجع/اطلاعاتی (زیرمجموعه‌ی allinone.ir) است و **منبع فایل نیست**. نه
`robots.txt` دارد و نه `sitemap.xml` (هر دو ۴۰۴)، پس پارسر HTML روی سه صفحه کار
می‌کند:

| صفحه | داده‌ی استخراجی |
| --- | --- |
| `/search?key=<عبارت>` | کارت‌های نتیجه: اسلاگ، شناسه، پوستر، عنوان |
| `/anime/<Slug>-<id>` | JSON-LD: نام روماجی، پوستر، **خلاصه‌ی فارسی**، ژانر، `contentRating`، امتیاز + جعبه‌ی `div.info-box` (نوع، تعداد قسمت، وضعیت پخش، **زمان پخش**، مدت) + چیپ‌های ژانر فارسی با href انگلیسی (`/genre/Sports` → «ورزش») |
| `/calendar` | جدول پخش هفتگی: `h2#clN` هر روز + کارت‌ها با `p.time` (ساعت) |

دو نکته‌ی مهم در پارس: مقادیر جانشین (`نامشخص`، `نا مشخص`، `به زودی`) به‌عنوان
«نداریم» برگردانده می‌شوند، و `aggregateRating.ratingCount: "0"` به‌معنای «کسی
امتیاز نداده» است نه «امتیاز صفر». انطباق عنوان با امتیاز Dice bigram و آستانه
انجام می‌شود و موارد رد‌شده با امتیازشان لاگ می‌گردند
(نمونه: `"Dandivine"` رد شد چون بهترین کاندید `0.57` بود).

**فایل کد:** `services/scraper/animag-provider.service.ts`. مصرف: تکمیل شکاف‌های
متادیتای انیمه در `animex.scraper` و در شاخه‌ی انیمه‌ی `movies.scraper` (بعد از
Jikan) — فقط پرکردن جاهای خالی، هرگز بازنویسی داده‌ی موجود.

---

## ۴. منابع استریم زنده تلویزیون و رادیو اینترنتی (IPTV & Radio)

### الف) شبکه‌های تلویزیونی زنده (IPTV-Org & Telewebion)

#### ۱. لیست رسمی IPTV-Org (بیش از ۳۰,۰۰۰ شبکه تلویزیونی)
- **پلی‌لیست M3U8 شبکه‌های ایران:**
  ```
  https://iptv-org.github.io/iptv/countries/ir.m3u
  ```
- **دسته‌بندی‌های موضوعی:**
  - فیلم و سریال: `https://iptv-org.github.io/iptv/categories/movies.m3u`
  - انیمیشن و کودک: `https://iptv-org.github.io/iptv/categories/animation.m3u`
  - ورزشی: `https://iptv-org.github.io/iptv/categories/sports.m3u`
  - موسیقی: `https://iptv-org.github.io/iptv/categories/music.m3u`

#### ۲. استریم مستقیم شبکه‌های صداوسیما با سرورهای داخلی (HLS Streams)
استریم‌های زنده صدا و سیما با فرمت HLS روی بستر CDN داخلی تلوبیون و سپهر به صورت پایدار فعال هستند:
```http
# شبکه سه سیما (IRIB TV3 HD)
https://live.telewebion.com/live/ch003/master.m3u8

# شبکه ورزش (IRIB Varzesh HD)
https://live.telewebion.com/live/ch015/master.m3u8

# شبکه نسیم (IRIB Nasim HD)
https://live.telewebion.com/live/ch018/master.m3u8

# شبکه آی‌فیلم (iFilm Farsi)
https://live.telewebion.com/live/ch014/master.m3u8

# شبکه پویا و نهال (کودک و نوجوان)
https://live.telewebion.com/live/ch017/master.m3u8
```

---

### ب) دایرکتوری رادیوهای زنده (Radio-Browser API)
- **پروتکل ارتباطی:** REST JSON
- **آدرس سرور مرکزی:** `https://all.api.radio-browser.info/json`
- **دریافت لیست رادیوهای زنده ایران:**
  ```http
  GET https://all.api.radio-browser.info/json/stations/bycountrycodeexact/IR?limit=60
  ```
- **خروجی:** شیء شامل نام ایستگاه، لوگو (`favicon`) و لینک استریم مستقیم صوتی (`url_resolved`) به فرمت MP3 یا AAC با بیت‌ریت‌های 128 و 320 kbps.

---

## ۵. معماری عبور ترافیک از CDN اختصاصی و کسب درآمد ترافیکی

### الف) منطق عملکرد و سازوکار درآمدزایی ترافیکی (IXP / Internal CDN Monetization)
در مدل‌های تسهیم درآمد ترافیک در ایران، زمانی که کاربر فایلی را از سرورها یا CDN ثبت‌شده داخلی (با IPهای ترافیک نیم‌بها/ملی) دانلود یا تماشا می‌کند، به ازای هر ترابایت ترافیک مصرفی، ارائه‌دهنده دیتاسنتر یا CDN به وب‌مستر مبلغ مشخصی پرداخت می‌کند.

```
+------------------+             +------------------------+             +------------------------+
|   کاربر نهایی    | ----------> |    CDN لبه اختصاصی     | ----------> | سرور مبدا اینترنت خارجی |
| (مرورگر یا اپلیکیشن) |             | (cdn.688018.ir.cdn.ir / Nginx)  |             | (YouTube / RJ / Saavn) |
+------------------+             +------------------------+             +------------------------+
         ▲                                   |
         |                                   v
         +------------------------ [ذخیره در دیسک/رم کش]
```

### ب) کانفیگ عملیاتی Nginx به عنوان Media Reverse Proxy با کش لبه (Edge Cache)
این کانفیگ درخواست‌های دانلود و استریم را از کاربر تحویل گرفته، هدرهای لازم برای جلوگیری از خطای ۴۰۳ (مانند Referer و User-Agent جعلی) را تزریق می‌کند و چانک‌های ویدیو یا ترک‌های صوتی را در کش ذخیره می‌کند:

```nginx
# تعریف مسیر و مشخصات کش حافظه و دیسک
proxy_cache_path /var/cache/nginx/media levels=1:2 keys_zone=MEDIA_CACHE:200m max_size=50g inactive=7d use_temp_path=off;

server {
    listen 80;
    listen 443 ssl http2;
    server_name cdn.688018.ir.cdn.ir cdn.jamio.ir;

    # گواهی‌نامه SSL
    ssl_certificate /etc/letsencrypt/live/jamio.ir/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/jamio.ir/privkey.pem;

    # پروکسی فایل‌های صوتی و استریم ویدیویی
    location /proxy-stream/ {
        # حذف پیشوند و استخراج آدرس مقصد
        # نمونه آدرس استریم از CDN اختصاصی: https://cdn.688018.ir.cdn.ir/proxy-stream/https/host1.rjmusicmedia.com/media/mp3/track.mp3
        rewrite ^/proxy-stream/(https?)/(.*)$ $1://$2 break;

        # تنظیمات پروکسی معکوس
        proxy_pass $1://$2$is_args$args;
        proxy_ssl_server_name on;

        # تزریق هدرهای اعتبارسنجی جهت دور زدن محدودیت‌های Hotlink
        proxy_set_header User-Agent "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";
        proxy_set_header Referer "https://google.com/";
        proxy_set_header Origin "";

        # پشتیبانی حیاتی از Byte-Range برای پلیرهای ویدیو و موسیقی (Seek)
        proxy_force_ranges on;
        proxy_set_header Range $http_range;
        proxy_set_header If-Range $http_if_range;

        # تنظیمات کش رسانه
        proxy_cache MEDIA_CACHE;
        proxy_cache_valid 200 206 7d;
        proxy_cache_valid 301 302 1h;
        proxy_cache_use_stale error timeout updating http_500 http_502 http_503 http_504;
        proxy_cache_lock on;

        # هدر جهت بررسی وضعیت کش در پاسخ کلاینت
        add_header X-Cache-Status $upstream_cache_status;
        add_header Access-Control-Allow-Origin *;
        add_header Access-Control-Allow-Headers "*";
        add_header Access-Control-Allow-Methods "GET, HEAD, OPTIONS";
    }
}
```

### ج) اسکریپت بازنویسی مانیفست‌های HLS (M3U8 Manifest Rewriter)
هنگامی که استریم‌ها از نوع HLS (`.m3u8`) هستند، سگمنت‌های درون فایل متنی باید آدرس‌دهی مجدد شوند تا چانک‌های ویدیو نیز از CDN اختصاصی ما (`cdn.688018.ir.cdn.ir`) عبور کنند.

نمونه کنترلر فشرده Node.js / Express:
```typescript
import { Router, Request, Response } from 'express';
import axios from 'axios';

const streamProxyRouter = Router();

streamProxyRouter.get('/hls-proxy', async (req: Request, res: Response) => {
  try {
    const targetUrl = req.query.url as string;
    if (!targetUrl) return res.status(400).send('Missing target URL');

    const baseUrl = targetUrl.substring(0, targetUrl.lastIndexOf('/') + 1);
    const response = await axios.get<string>(targetUrl, {
      responseType: 'text',
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
      }
    });

    let manifest = response.data;
    // بازنویسی مسیرهای نسبی چانک‌ها به آدرس پروکسی CDN خودمان
    manifest = manifest.replace(/^(?!#)(.*\.ts.*)$/gm, (chunk) => {
      const fullChunkUrl = chunk.startsWith('http') ? chunk : `${baseUrl}${chunk}`;
      return `https://cdn.688018.ir.cdn.ir/proxy-stream/${fullChunkUrl.replace('://', '/')}`;
    });

    res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
    res.setHeader('Access-Control-Allow-Origin', '*');
    return res.send(manifest);
  } catch (error: any) {
    return res.status(500).json({ error: 'Stream proxy resolution failed' });
  }
});

export default streamProxyRouter;
```


---

## ۶. تحلیل تخصصی الگوهای کراول وب‌سایت‌های ایرانی (Iranian Media Crawler Patterns)

این بخش به تحلیل عمیق مهندسی معکوس، ساختار CMS، اندپوینت‌های داده، و الگوهای استخراج فایل‌های صوتی و تصویری از ۷ وب‌سایت درخواستی می‌پردازد:

### دسته‌بندی معماری سایت‌های مورد بررسی:
1. **وب‌سرویس‌های بر بستر وردپرس با REST API باز:** `film2movie.asia`, `ravcast.ir`, `radiomosbat.com`, `tehranpodcast.ir`
2. **سایت‌های مبتنی بر استخراج HTML و فید رسانه (Cheerio Scrapers):** `mybia2music.com`, `navidak.ir`
3. **پلتفرم‌های تک‌صفحه‌ای جاوااسکریپتی (SPA / React):** `plan.ir`

---

### ۱. وب‌سایت Film2Movie (فیلم‌تومووی - مرجع فیلم و سریال خارجی)
- **آدرس:** `https://www.film2movie.asia/`
- **معماری:** WordPress + افزونه Yoast SEO بر بستر وب‌سرور LiteSpeed و ابر آروان.
- **استراتژی بهینه کراول (REST API Ingestion):**
  خوشبختانه این وب‌سایت دسترسی به REST API وردپرس را مسدود نکرده است:
  ```http
  GET https://www.film2movie.asia/wp-json/wp/v2/posts?per_page=20&page=1
  ```
  - **فیلدهای دریافتی:**
    - `title.rendered`: عنوان فارسی و انگلیسی پست.
    - `yoast_head_json.og_image[0].url`: پوستر اصلی باکیفیت بالا.
    - `content.rendered`: متن کامل پست شامل بخش لینک‌های دانلود.
- **الگوی استخراج لینک‌های مستقیم ویدیو (MP4/MKV):**
  لینک‌های ویدیو مستقیماً روی سرورهای شبکه توزیع فایل `cdn.ftk.pw` قرار دارند و به صورت مستقیم و بدون توکن قابل دانلود هستند:
  ```regex
  https:\/\/cdn\.ftk\.pw\/[^\s"'<>]+\.(?:mp4|mkv)
  ```
  - تفکیک کیفیت‌ها با تطبیق رشته‌های نام فایل: `1080p.HardSub`, `720p.HardSub`, `480p.HardSub` یا `Dubbed`.

---

### ۲. وب‌سایت MyBia2Music (بیا۲موزیک - آرشیو موسیقی و موزیک‌ویدیو)
- **آدرس:** `https://www.mybia2music.com/`
- **معماری:** وردپرس سفارشی‌شده با کش لایت‌اسپید و سرورهای اختصاصی دانلود موزیک.
- **استراتژی بهینه کراول (HTML Parsing & Feed):**
  - ساختار آدرس‌دهی پست‌ها: `https://www.mybia2music.com/{post_id}/{slug}`
  - فید RSS تازه‌ها: `https://www.mybia2music.com/category/mp3/feed/`
- **الگوهای استخراج مدیا:**
  - **کاور اختصاصی با وضوح بالا:**
    ```
    https://www.mybia2music.com/assets/thumbs/{post_id}_500.jpg
    ```
  - **لینک مستقیم استریم و دانلود ۳۲۰kbps:**
    لینک‌های اصلی در سرورهای استریم `sv*.mybia2music.com` نگهداری می‌شوند:
    ```regex
    https:\/\/sv\d+\.mybia2music\.com\/s\d+\/Music\/[^\s"'<>]+\.mp3
    ```
  - **تفکیک کیفیت‌ها:**
    - کیفیت ۱۲۸kbps: حاوی رشته ` [128].mp3`
    - کیفیت ۳۲۰kbps: فایل اصلی بدون پسوند کیفیت.

---

### ۳. وب‌سایت TehranPodcast (تهران پادکست)
- **آدرس:** `https://tehranpodcast.ir/`
- **معماری:** وردپرس به همراه افزونه Elementor.
- **استراتژی بهینه کراول (Custom Post Type REST API):**
  این وب‌سایت از نوع پست سفارشی `portfolio` برای ذخیره‌سازی اپیزودهای پادکست استفاده می‌کند که اندپوینت آن کاملاً باز است:
  ```http
  GET https://tehranpodcast.ir/wp-json/wp/v2/portfolio?per_page=20&page=1
  ```
  - **اطلاعات اپیزود:** فیلد `title.rendered` و پوستر در `yoast_head_json.og_image`.
  - **فایل صوتی MP3:** از طریق رجکس زیر در فیلد `content.rendered` استخراج می‌شود:
    ```regex
    https?:\/\/tehranpodcast\.ir\/wp-content\/uploads\/[^\s"'<>]+\.mp3
    ```

---

### ۴. وب‌سایت Ravcast (پادکست راوکست)
- **آدرس:** `https://ravcast.ir/`
- **معماری:** وردپرس استاندارد روی وب‌سرور Nginx.
- **استراتژی بهینه کراول (REST API Ingestion):**
  کل آرشیو اپیزودهای راوکست از طریق اندپوینت استاندارد زیر در دسترس است:
  ```http
  GET https://ravcast.ir/wp-json/wp/v2/posts?per_page=50&page=1
  ```
  - تعداد کل محتوا در هدرهای پاسخ: `X-WP-Total: 45` و `X-WP-TotalPages: 5`.
  - فایل صوتی و پلیر اپیزود در فیلد `content.rendered` قرار دارد.

---

### ۵. وب‌سایت Navidak (نویدک - پادکست‌های کتاب صوتی)
- **آدرس:** `https://navidak.ir/book`
- **معماری:** پلتفرم اختصاصی PHP با ساختار تمیز و ساده.
- **استراتژی بهینه کراول (DOM Scraping):**
  1. **دریافت لیست کتاب‌ها با صفحه‌بندی:**
     ```http
     GET https://navidak.ir/book?page_post={page_number}
     ```
  2. **استخراج پیوند هر کتاب:** سلکتور `h2 a[href*="/book/"]`
  3. **استخراج تمامی فصل‌های صوتی هر کتاب:**
     در صفحه هر کتاب، تمامی فصل‌ها در تگ‌های صوتی استاندارد HTML5 تعبیه شده‌اند:
     ```html
     <audio src="../assets/download/{chapter_file}.mp3" controls="controls" class="audioPodcastPlayer"></audio>
     ```
  4. **تبدیل به آدرس مستقیم و نهایی:**
     ```
     https://navidak.ir/assets/download/{chapter_file}.mp3
     ```
  - **نکته برجسته CDN:** سرورهای نویدک از هدر `Accept-Ranges: bytes` پشتیبانی می‌کنند و هیچ‌گونه محدودیت رفرر یا توکن موقت ندارند؛ در نتیجه بلافاصله درون پلیر اختصاصی سایت پخش شده و در CDN لبه اختصاصی ما (`cdn.688018.ir.cdn.ir`) کش می‌شوند.

---

### ۶. وب‌سایت RadioMosbat (رادیو مثبت)
- **آدرس:** `https://radiomosbat.com/podcast/`
- **معماری:** وردپرس با وب‌سرور LiteSpeed و ساب‌دامین اختصاصی فایل `dl.radiomosbat.com`.
- **ویژگی فنی استثنایی:** سرور این سایت هدر **`Access-Control-Allow-Origin: *`** را بازگردانده است؛ یعنی حتی از داخل مرورگر کلاینت و بدون سرور واسط قابل واکشی است.
- **استراتژی بهینه کراول (REST API Ingestion):**
  ```http
  GET https://radiomosbat.com/wp-json/wp/v2/posts?per_page=20&page=1
  ```
  - تعداد بیش از ۳۲۰ اپیزود در هدر: `X-WP-Total: 327`.
  - فایل صوتی مستقیم اپیزودها در `content.rendered`:
    ```regex
    https:\/\/dl\.radiomosbat\.com\/[^\s"'<>]+\.mp3
    ```

---

### ۷. وب‌سایت Plan.ir (پلان - VOD تئاتر و فیلم‌های نمایشی)
- **آدرس:** `https://www.plan.ir/`
- **معماری:** React Single Page Application (SPA) وابسته به زیرساخت ژوبین / لنز ایرانسل.
- **مسیرهای سرویس داده:** بر بستر `https://www.plan.ir/ws/` به صورت درخواست‌های `POST` با پی‌لود JSON (`marketPort: 2`).
- **نحوه عملکرد استریم و حفاظت رسانه:**
  - به دلیل ساختار کلاینت‌ساید و احراز هویت توکن‌محور، محتوای ویدیوهای کامل نیازمند توکن اشتراک فعال روی سرورهای `*.lenz.ir` و `*.tapcdn.ir` است.
  - جهت کراول متادیتا و تیزرهای رایگان، استفاده از مرورگر هدلس (مانند Puppeteer یا Playwright) الزامی است تا کامپوننت‌های رندرشده استخراج گردند.

---

### نمونه کد ماژولار کراولر تجمیعی به زبان TypeScript (Production Crawler Engine)

```typescript
import axios from 'axios';
import * as cheerio from 'cheerio';

export interface CrawledMediaItem {
  source: string;
  title: string;
  type: 'movie' | 'music' | 'podcast' | 'audiobook';
  coverUrl?: string;
  streamUrls: Array<{ quality?: string; url: string }>;
  publishedAt?: string;
}

export class IranianMediaCrawler {
  private userAgent = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36';

  // ۱. کراول فیلم و سریال از Film2Movie
  async crawlFilm2Movie(page = 1): Promise<CrawledMediaItem[]> {
    const url = `https://www.film2movie.asia/wp-json/wp/v2/posts?per_page=20&page=${page}`;
    const { data } = await axios.get(url, { headers: { 'User-Agent': this.userAgent } });
    
    return data.map((post: any) => {
      const content = post.content?.rendered || '';
      const videoMatches = content.match(/https:\/\/cdn\.ftk\.pw\/[^\s"'<>]+\.(?:mp4|mkv)/gi) || [];
      const uniqueLinks = [...new Set(videoMatches)] as string[];

      return {
        source: 'film2movie.asia',
        title: post.title?.rendered,
        type: 'movie',
        coverUrl: post.yoast_head_json?.og_image?.[0]?.url,
        publishedAt: post.date,
        streamUrls: uniqueLinks.map(link => ({
          quality: link.includes('1080p') ? '1080p' : link.includes('720p') ? '720p' : '480p',
          url: link
        }))
      };
    });
  }

  // ۲. کراول پادکست از RadioMosbat
  async crawlRadioMosbat(page = 1): Promise<CrawledMediaItem[]> {
    const url = `https://radiomosbat.com/wp-json/wp/v2/posts?per_page=20&page=${page}`;
    const { data } = await axios.get(url, { headers: { 'User-Agent': this.userAgent } });

    return data.map((post: any) => {
      const content = post.content?.rendered || '';
      const mp3Matches = content.match(/https:\/\/dl\.radiomosbat\.com\/[^\s"'<>]+\.mp3/gi) || [];
      return {
        source: 'radiomosbat.com',
        title: post.title?.rendered,
        type: 'podcast',
        coverUrl: post.yoast_head_json?.og_image?.[0]?.url,
        publishedAt: post.date,
        streamUrls: [...new Set(mp3Matches)].map(u => ({ quality: '320kbps', url: u as string }))
      };
    });
  }

  // ۳. کراول کتاب صوتی از Navidak
  async crawlNavidakBooks(page = 1): Promise<CrawledMediaItem[]> {
    const listUrl = `https://navidak.ir/book?page_post=${page}`;
    const { data: html } = await axios.get(listUrl, { headers: { 'User-Agent': this.userAgent } });
    const $ = cheerio.load(html);
    const bookLinks: string[] = [];

    $('h2 a[href*="/book/"]').each((_, el) => {
      const href = $(el).attr('href');
      if (href) bookLinks.push(href);
    });

    const items: CrawledMediaItem[] = [];
    for (const bookUrl of bookLinks) {
      try {
        const { data: bookHtml } = await axios.get(bookUrl, { headers: { 'User-Agent': this.userAgent } });
        const $b = cheerio.load(bookHtml);
        const title = $b('h1').text().trim();
        const cover = $b('meta[property="og:image"]').attr('content');
        const streams: Array<{ quality?: string; url: string }> = [];

        $b('audio').each((_, el) => {
          const src = $b(el).attr('src');
          if (src) {
            const fullUrl = src.startsWith('http') ? src : new URL(src, bookUrl).href;
            streams.push({ quality: 'standard', url: fullUrl });
          }
        });

        if (streams.length > 0) {
          items.push({
            source: 'navidak.ir',
            title,
            type: 'audiobook',
            coverUrl: cover,
            streamUrls: streams
          });
        }
      } catch (err) {
        console.error(`Failed to crawl book ${bookUrl}:`, err);
      }
    }
    return items;
  }
}
```

---

## ۷. مهندسی معکوس و استخراج وب‌سرویس‌های موتور CCloud (مرجع فیلم و سریال فارسی)

پروژه متن‌باز [code3-dev/CCloud](https://github.com/code3-dev/CCloud) یک کلاینت اندرویدی بومی و پیشرفته برای استریم و دانلود فیلم و سریال‌های خارجی و ایرانی با زیرنویس چسبیده و دوبله فارسی است. این اپلیکیشن با استفاده از معماری پاک (Clean Architecture)، زبان Kotlin، فریم‌ورک Jetpack Compose و پخش‌کننده Media3 ExoPlayer توسعه یافته است.

تحلیل سورس کدهای لایه دیتای این اپلیکیشن نشان می‌دهد که کلاینت مستقیماً به یک سامانه جامع مدیریت محتوای ویدیویی (VOD CMS) اختصاصی با آرشیوی بسیار غنی متصل است.

---

### ۱. زیرساخت سرور و معماری تاب‌آوری (Multi-Server Failover Architecture)

در کلاس `BaseRepository.kt` از کلاینت OkHttp3 با تنظیم تایم‌اوت ۳۰ ثانیه‌ای استفاده شده و یک پروتکل جایگزینی خودکار آدرس سرور پیاده‌سازی شده است:

- **سرور اولیه (Primary Base URL):**
  ```
  https://server-hi-speed-iran.info/api
  ```
- **سرورهای کمکی و پشتیبان (Helper / Fallback Servers):**
  ```
  https://hostinnegar.com/api
  https://windowsdiba.info/api
  ```
- **کلید ثابت دسترسی (Hardcoded API Key):**
  ```
  4F5A9C3D9A86FA54EACEDDD635185
  ```

> [!TIP]
> **رفتار Failover در کلاینت:** چنانچه سرور اولیه با خطای شبکه، وقفه (Timeout) یا کدهای HTTP ناموفق پاسخ دهد، کلاینت بلافاصله بخش دامنه را با استفاده از عبارت باقاعده `Regex("^https?://[^/]+")` با دامنه‌های کمکی جایگزین کرده و درخواست را مجدداً ارسال می‌کند. تست‌های زنده نشان می‌دهد که دامنه `hostinnegar.com` فعال بوده و دیتای کاملاً همگام و یکسانی با سرور اولیه بازمی‌گرداند.

> [!IMPORTANT]
> **قانون اسلش انتهایی (Trailing Slash):** سرورهای CCloud به اسلش انتهایی حساس هستند. در صورتی که انتهای آدرس اندپوینت فاقد `/` باشد، وب‌سرور خطای ریدایرکت ۳۰۱ بازمی‌گرداند. بنابراین تمام درخواست‌ها باید دقیقاً با `/` خاتمه یابند.

---

### ۲. جدول جامع وب‌سرویس‌ها و متدهای استخراج‌شده (CCloud API Reference)

| # | عنوان متد / مخزن داده | آدرس اندپوینت (Endpoint URL) | متد HTTP | نوع پارامترها | وضعیت تست زنده |
|---|---|---|---|---|---|
| **۱** | **صفحه نخست و ویترین** | `/api/first/{API_KEY}/` | `GET` | بدون پارامتر | `200 OK` (۲۶۹ کیلوبایت) |
| **۲** | **فهرست ژانرها** | `/api/genre/all/{API_KEY}/` | `GET` | بدون پارامتر | `200 OK` (۳.۵ کیلوبایت) |
| **۳** | **فهرست دسته‌ها** | `/api/category/all/{API_KEY}/` | `GET` | بدون پارامتر | `200 OK` |
| **۴** | **کاتالوگ فیلترشده فیلم‌ها** | `/api/movie/by/filtres/{genreId}/{filterType}/{page}/{API_KEY}/` | `GET` | `genreId`, `filterType`, `page` | `200 OK` (۶۴ کیلوبایت) |
| **۵** | **دریافت مستقیم یک فیلم** | `/api/movie/by/{movieId}/{API_KEY}/` | `GET` | `movieId` (شناسه عددی) | `200 OK` (۲.۴ کیلوبایت) |
| **۶** | **کاتالوگ فیلترشده سریال‌ها** | `/api/serie/by/filtres/{genreId}/{filterType}/{page}/{API_KEY}/` | `GET` | `genreId`, `filterType`, `page` | `200 OK` (۴۴ کیلوبایت) |
| **۷** | **فصل‌ها و قسمت‌های سریال** | `/api/season/by/serie/{seriesId}/{API_KEY}/` | `GET` | `seriesId` (شناسه عددی سریال) | `200 OK` (منابع کامل) |
| **۸** | **فهرست کشورها و پرچم‌ها** | `/api/country/all/{API_KEY}/` | `GET` | بدون پارامتر | `200 OK` (۱۵ کیلوبایت) |
| **۹** | **فیلتر مدیا بر اساس کشور** | `/api/poster/by/filtres/0/{countryId}/{filterType}/{page}/{API_KEY}/` | `GET` | `countryId`, `filterType`, `page` | `200 OK` |
| **۱۰** | **موتور جستجوی هم‌زمان** | `/api/search/{encodedQuery}/{API_KEY}/` | `GET` | عبارت جستجو انکود شده | `200 OK` (۱۵۴ کیلوبایت) |
| **۱۱** | **زیرنویس‌های مستقل** | `/api/subtitles/by/movie/{movieId}/{API_KEY}/` | `GET` | `movieId` | `200 OK` |
| **۱۲** | **عوامل و بازیگران اثر** | `/api/role/by/poster/{posterId}/{API_KEY}/` | `GET` | `posterId` | `200 OK` |

---

### ۳. تحلیل تخصصی ساختار هر متد و نمونه پاسخ‌های زنده (Live Responses)

#### ۱. متد دریافت صفحه اصلی (`/api/first/{API_KEY}/`)
این متد جامع‌ترین اندپوینت سیستم است که داده‌های لازم برای ساخت صفحه هوم شبیه به نتفلیکس یا فیلیمو را در یک درخواست بازمی‌گرداند:
- **کلیدهای بدنه پاسخ:**
  - `slides`: اسلایدهای عریض بالای صفحه به همراه بنر (`image`) و لینک مقصد.
  - `genres`: ریل‌های چرخشی هوم، شامل:
    - شناسه `id: -2`: «آخرین فیلم و سریال‌های اضافه شده»
    - شناسه `id: 27`: «ویژه‌ها»
    - شناسه `id: 31`: «سریال‌های بروز شده»
    - شناسه `id: 0`: «فیلم‌ها با بیشترین دانلود»
    - شناسه `id: 0`: «سریال‌ها با بیشترین دانلود»
  - `countries`: لیست کشورهای پرتکرار.
  - `actors`: لیست بازیگران پرطرفدار.

#### ۲. فیلترها و مرتب‌سازی کاتالوگ (`FilterType`)
در اندپوینت‌های فیلم (`movie/by/filtres`)، سریال (`serie/by/filtres`) و کشورها (`poster/by/filtres`) سه نوع مرتب‌سازی پشتیبانی می‌شود:
1. `created`: مرتب‌سازی بر اساس جدیدترین آثار ثبت‌شده (پیش‌فرض).
2. `year`: مرتب‌سازی بر اساس سال ساخت اثر.
3. `imdb`: مرتب‌سازی بر اساس بالاترین نمره IMDb.
- پارامتر `genreId`: عدد `0` به منزله همه ژانرها است؛ در غیر این صورت شناسه ژانر دریافتی از `/api/genre/all/` قرار می‌گیرد.
- پارامتر `page`: از شماره `0` آغاز می‌شود.

#### ۳. ساختار شیء فیلم (`Movie Payload`):
```json
{
  "id": 14853,
  "title": "The Batman",
  "type": "movie",
  "description": "نام اصلی: The Batman\r\nامتیاز فیلم: 8.3/10\r\nژانر: اکشن, جنایی\r\nمحصول: آمریکا 2022",
  "year": 2022,
  "imdb": 8.3,
  "rating": 5.0,
  "duration": "176 min",
  "image": "https://server-hi-speed-iran.info/uploads/cache/poster_thumb/uploads/...",
  "cover": "https://server-hi-speed-iran.info/uploads/cache/poster_cover/uploads/...",
  "genres": [
    { "id": 1, "title": "اکشن" },
    { "id": 3, "title": "جنایی" }
  ],
  "sources": [
    {
      "id": 118462,
      "quality": "720 زیرنویس",
      "type": "mkv",
      "url": "http://peer.tci.229.giftmond.ir/filmjaded/The.Batman.2022.720p.WEB-DL.GalaxyRG.mkv"
    },
    {
      "id": 118463,
      "quality": "1080 زیرنویس",
      "type": "mkv",
      "url": "http://peer.tci.229.giftmond.ir/filmjaded/The.Batman.2022.1080p.WEB-DL.GalaxyRG.mkv"
    },
    {
      "id": 256512,
      "quality": "480 زیرنویس",
      "type": "mkv",
      "url": "http://drive.google.dl175m.info/film/The.Batman.2022.480p.BluRay.x264.Pahe.FilmKio.mkv"
    }
  ],
  "country": [
    { "id": 1, "title": "آمریکا", "image": "https://server-hi-speed-iran.info/uploads/..." }
  ]
}
```

#### ۴. ساختار فصل‌ها و اپیزودهای سریال (`Seasons & Episodes Payload`):
در سریال‌ها، متادیتا از متد `serie/by/filtres` استخراج شده و لینک‌های پخش و قسمت‌ها با فراخوانی متد `season/by/serie/{seriesId}/{API_KEY}/` دریافت می‌شوند:
```json
[
  {
    "id": 19967,
    "title": "فصل اول زیرنویس",
    "episodes": [
      {
        "id": 354485,
        "title": "تیزر",
        "duration": null,
        "sources": [
          {
            "id": 497178,
            "quality": "تیزر",
            "type": "mp4",
            "url": "http://drive3.google.dl175m.info/tizer/A.Love.Other.than.Yours.2026.Teaser.mp4"
          }
        ]
      },
      {
        "id": 354486,
        "title": "قسمت 1",
        "duration": "60 min",
        "sources": [
          {
            "id": 497179,
            "quality": "480",
            "type": "mkv",
            "url": "http://drive3.google.dl175m.info/tv2/A%20Love%20Other%20than%20Yours/E01.480p.mkv"
          },
          {
            "id": 497180,
            "quality": "720",
            "type": "mkv",
            "url": "http://drive3.google.dl175m.info/tv2/A%20Love%20Other%20than%20Yours/E01.720p.mkv"
          }
        ]
      }
    ]
  }
]
```

---

### ۴. ویژگی‌های شبکه توزیع فایل (Storage & CDN Characteristics)

1. **میزبانی داخلی روی شبکه ملی اطلاعات:** فایل‌های چندرسانه‌ای روی سرورهای متعددی با پیشوندهای `peer.tci.*.giftmond.ir`، `drive*.google.dl175m.info` و `dl150m.info` نگهداری می‌شوند.
2. **پشتیبانی از پروتکل HTTP Range Requests:** سرورها از هدر `Accept-Ranges: bytes` پشتیبانی می‌کنند و امکان استریم بدون بافر (Seeking سریع در نوار زمان پلیر) را در پخش‌کننده‌های تحت وب میسر می‌سازند.
3. **پخش مستقیم بدون نیاز به احراز هویت یا کوکی:** فایل‌ها لینک مستقیم هستند و به هیچ هدر توکن یا کوکی احراز هویت وابستگی ندارند.
4. **قابلیت عبور از پروکسی معکوس CDN پلتفرم:** لینک‌های خروجی با تبدیل به قالب زیر، از لایه کش سرورهای لبه عبور کرده و ترافیک کاربر تماماً مشمول مصرف داخلی و درآمدزایی ترافیکی می‌گردد:
   ```
   https://cdn.688018.ir.cdn.ir/proxy-stream/{encoded_direct_url}
   ```

---

### ۵. پیاده‌سازی کلاینت جامع و آماده تولید به زبان تایپ‌اسکریپت (TypeScript Client)

کد زیر یک کلاینت ماژولار و تاب‌آور برای تجمیع موتور CCloud در بک‌اند یا ورکر پلتفرم است:

```typescript
import axios, { AxiosInstance } from 'axios';

export interface CCloudGenre {
  id: number;
  title: string;
}

export interface CCloudCountry {
  id: number;
  title: string;
  image: string;
}

export interface CCloudSource {
  id: number;
  quality: string;
  type: string;
  url: string;
}

export interface CCloudMovie {
  id: number;
  type: 'movie' | 'serie';
  title: string;
  description: string;
  year: number;
  imdb: number;
  rating: number;
  duration?: string | null;
  image: string;
  cover: string;
  genres: CCloudGenre[];
  sources?: CCloudSource[];
  country: CCloudCountry[];
}

export interface CCloudEpisode {
  id: number;
  title: string;
  description?: string | null;
  duration?: string | null;
  image?: string;
  sources: CCloudSource[];
}

export interface CCloudSeason {
  id: number;
  title: string;
  episodes: CCloudEpisode[];
}

export interface CCloudHomeSlide {
  id: number;
  title: string;
  type: string;
  image: string;
  url: string;
}

export interface CCloudHomeData {
  slides: CCloudHomeSlide[];
  genres: Array<{ id: number; title: string; posters: CCloudMovie[] }>;
  countries: CCloudCountry[];
}

export type CCloudFilter = 'created' | 'year' | 'imdb';

export class CCloudApiClient {
  private static readonly API_KEY = '4F5A9C3D9A86FA54EACEDDD635185';
  private static readonly SERVERS = [
    'https://server-hi-speed-iran.info/api',
    'https://hostinnegar.com/api',
  ];

  private client: AxiosInstance;

  constructor() {
    this.client = axios.create({
      timeout: 15000,
      headers: {
        'User-Agent': 'CCloud/1.0 Android',
      },
    });
  }

  // متد هوشمند ارسال درخواست با قابلیت Failover خودکار بین سرورها
  private async request<T>(path: string): Promise<T> {
    let lastError: any = null;

    for (const server of CCloudApiClient.SERVERS) {
      try {
        const fullUrl = `${server}${path.startsWith('/') ? path : `/${path}`}`;
        const normalizedUrl = fullUrl.endsWith('/') ? fullUrl : `${fullUrl}/`;
        const response = await this.client.get<T>(normalizedUrl);
        return response.data;
      } catch (err: any) {
        lastError = err;
        continue; // تست سرور پشتیبان بعدی
      }
    }

    throw new Error(`All CCloud servers failed. Last error: ${lastError?.message}`);
  }

  // ۱. دریافت صفحه نخست و بیلبوردهای اختصاصی
  async getHomeShowcase(): Promise<CCloudHomeData> {
    return this.request<CCloudHomeData>(`/first/${CCloudApiClient.API_KEY}/`);
  }

  // ۲. دریافت فهرست کلیه ژانرها
  async getGenres(): Promise<CCloudGenre[]> {
    return this.request<CCloudGenre[]>(`/genre/all/${CCloudApiClient.API_KEY}/`);
  }

  // ۳. دریافت فهرست فیلم‌ها با فیلتر، ژانر و صفحه‌بندی
  async getMovies(genreId = 0, filter: CCloudFilter = 'created', page = 0): Promise<CCloudMovie[]> {
    return this.request<CCloudMovie[]>(
      `/movie/by/filtres/${genreId}/${filter}/${page}/${CCloudApiClient.API_KEY}/`
    );
  }

  // ۴. دریافت جزئیات تکی یک فیلم و سورس‌های استریم
  async getMovieById(movieId: number): Promise<CCloudMovie> {
    return this.request<CCloudMovie>(`/movie/by/${movieId}/${CCloudApiClient.API_KEY}/`);
  }

  // ۵. دریافت فهرست سریال‌ها با فیلتر، ژانر و صفحه‌بندی
  async getSeries(genreId = 0, filter: CCloudFilter = 'created', page = 0): Promise<CCloudMovie[]> {
    return this.request<CCloudMovie[]>(
      `/serie/by/filtres/${genreId}/${filter}/${page}/${CCloudApiClient.API_KEY}/`
    );
  }

  // ۶. دریافت فصل‌ها و قسمت‌های یک سریال
  async getSeriesSeasons(seriesId: number): Promise<CCloudSeason[]> {
    return this.request<CCloudSeason[]>(
      `/season/by/serie/${seriesId}/${CCloudApiClient.API_KEY}/`
    );
  }

  // ۷. جستجوی پیشرفته عناوین فیلم و سریال
  async search(query: string): Promise<CCloudMovie[]> {
    const encoded = encodeURIComponent(query.trim()).replace(/%20/g, '+');
    const result = await this.request<{ posters: CCloudMovie[] }>(
      `/search/${encoded}/${CCloudApiClient.API_KEY}/`
    );
    return result.posters || [];
  }

  // ۸. دریافت فهرست کشورها
  async getCountries(): Promise<CCloudCountry[]> {
    return this.request<CCloudCountry[]>(`/country/all/${CCloudApiClient.API_KEY}/`);
  }

  // ۹. دریافت آثار یک کشور خاص
  async getByCountry(countryId: number, filter: CCloudFilter = 'created', page = 0): Promise<CCloudMovie[]> {
    return this.request<CCloudMovie[]>(
      `/poster/by/filtres/0/${countryId}/${filter}/${page}/${CCloudApiClient.API_KEY}/`
    );
  }
}
```

---

## ۸. گنجینه تخصصی استریم و دانلود: منابع مخفی و متدهای ناشناخته (Architect's Secret Stash)

این بخش دربرگیرنده کلکسیون اختصاصی و مهندسی معکوس‌شده از قوی‌ترین، پایدارترین و ناشناخته‌ترین وب‌سرویس‌ها، سرورهای توزیع محتوای لخت (Raw CDN) و متدهای استخراج بدون لایسنس برای پلتفرم چندرسانه‌ای است:

---

### ۱. استریم رسمی و زنده تمام شبکه‌های صداوسیما با کیفیت Full HD (Telewebion CDN Raw Feeds)
سرورهای لبه تلوبیون استریم HLS چندکیفیته (Multi-Bitrate Adaptive HLS) تمامی شبکه‌های ملی و استانی ایران را بدون نیاز به لاگین، کلید یا توکن منقضی‌شونده ارائه می‌دهند:
- **فرمول آدرس استریم مستقیم:**
  ```
  https://ncdn.telewebion.net/{channel}/live/playlist.m3u8
  ```
- **کانال‌های تست‌شده و پایدار:**
  - شبکه یک: `https://ncdn.telewebion.net/tv1/live/playlist.m3u8`
  - شبکه دو: `https://ncdn.telewebion.net/tv2/live/playlist.m3u8`
  - شبکه سه (پخش فوتبال و رویدادهای زنده): `https://ncdn.telewebion.net/tv3/live/playlist.m3u8`
  - شبکه ورزش: `https://ncdn.telewebion.net/varzesh/live/playlist.m3u8`
  - شبکه پویا و نهال (کودک): `https://ncdn.telewebion.net/pooya/live/playlist.m3u8`
  - شبکه نسیم: `https://ncdn.telewebion.net/nasim/live/playlist.m3u8`
  - شبکه نمایش: `https://ncdn.telewebion.net/namayesh/live/playlist.m3u8`
  - شبکه آی‌فیلم: `https://ncdn.telewebion.net/ifilmtv/live/playlist.m3u8`
  - شبکه خبر: `https://ncdn.telewebion.net/khabar/live/playlist.m3u8`
  - شبکه مستند: `https://ncdn.telewebion.net/mostanad/live/playlist.m3u8`
- **ویژگی‌های استریم:**
  - بازگرداندن ریدایرکت 302 به نزدیک‌ترین سرور لبه توزیع محتوای پرسرعت (`live-aburayhan*.telewebion.net`).
  - حاوی پلی‌لیست‌های تطبیقی با کیفیت‌های `240p`, `480p`, `720p HD` و `1080p FHD`.
  - پشتیبانی کامل از بازپخش زنده (Timeshift / DVR).

---

### ۲. موتور متن همگام میلی‌ثانیه‌ای ترانه‌ها (Synced Karaoke Lyrics API)
یکی از خیره‌کننده‌ترین امکاناتی که سایت‌های استریم مانند اسپاتیفای دارند، نمایش لیریکس همگام به سبک کارائوکه است. سرویس کاملاً متن‌باز و رایگان `LRCLIB`:
- **آدرس وب‌سرویس:**
  ```http
  GET https://lrclib.net/api/get?artist_name={artist}&track_name={title}&duration={duration_in_seconds}
  ```
- **خروجی نمونه:**
  ```json
  {
    "id": 197097,
    "name": "Hello",
    "trackName": "Hello",
    "artistName": "Adele",
    "albumName": "25",
    "duration": 296.0,
    "instrumental": false,
    "plainLyrics": "Hello, it's me\nI was wondering if after all these years...",
    "syncedLyrics": "[00:12.34] Hello, it's me\n[00:15.20] I was wondering if after all these years you'd like to meet\n[00:22.50] To go over everything..."
  }
  ```
- **مزیت فوق‌العاده:** صفر ریت‌لیمیت، بدون نیاز به API Key، پوشش تمامی آثار روز دنیا و حتی موزیک‌های معروف ایرانی و تلفیقی.

---

### ۳. دایرکتوری مادر پادکست‌های جهان (Apple iTunes Podcast Directory API)
تمام پادکست‌های دنیا (از جمله پادکست‌های فارسی) در دایرکتوری اپل ایندکس می‌شوند. بدون نیاز به هیچ کلید یا لایسنسی، اپل یک جستجوگر مستقیم با فرمت JSON در اختیار می‌گذارد:
- **آدرس وب‌سرویس:**
  ```http
  GET https://itunes.apple.com/search?term={query}&entity=podcast&limit=20
  ```
- **داده‌های کلیدی خروجی:**
  - `feedUrl`: آدرس مستقیم فایل فید RSS پادکست (شامل لینک‌های مستقیم صوتی MP3 تمام اپیزودها بدون هزینه).
  - `artworkUrl600`: کاور بسیار باکیفیت وضوح ۶۰۰x۶۰۰.
  - `artistName`, `collectionName`, `genres`: اطلاعات کامل تولیدکننده و موضوعات.

---

### ۴. وب‌سرویس جهانی رادیو (Radio-Browser API با بیش از ۳۸,۰۰۰ ایستگاه زنده)
دیتابیس جامعه‌محور جهانی با بالاترین پایداری برای استریم زنده رادیوهای موسیقی، خبری و ورزشی:
- **اندپوینت رادیوهای پرطرفدار جهان:**
  ```http
  GET https://de1.api.radio-browser.info/json/stations/topclick/50
  ```
- **اندپوینت ایستگاه‌های رادیویی ایران:**
  ```http
  GET https://de1.api.radio-browser.info/json/stations/bycountry/iran
  ```
- **خروجی:** برچسب نرخ بیت‌ریت (`bitrate`)، لینک مستقیم استریم خام (`url_resolved` مانند Icecast/Shoutcast MP3/AAC)، لوگوی ایستگاه و زبان.

---

### ۵. موتورهای جهانی فیلم و سریال بر پایه شناسه IMDb و TMDB (Vidsrc, EmbedSoup & 2Embed)
این پرووایدرها هسته اصلی پخش استریم در پلتفرم‌هایی نظیر Stremio، Cloudstream و وب‌سایت‌های مطرح استریم بین‌المللی هستند. با داشتن تنها شناسه TMDB یا IMDb یک فیلم/سریال، استریم کامل فیلم با زیرنویس‌های چندزبانه تحویل داده می‌شود:
- **الگوهای فراخوانی Embed مستقیم:**
  1. **VidSrc ICU / To:**
     - فیلم: `https://vidsrc.to/embed/movie/{tmdb_id}`
     - سریال: `https://vidsrc.to/embed/tv/{tmdb_id}/{season}/{episode}`
  2. **AutoEmbed:**
     - فیلم: `https://player.autoembed.cc/embed/movie/{tmdb_id}`
     - سریال: `https://player.autoembed.cc/embed/tv/{tmdb_id}/{season}/{episode}`
  3. **MultiEmbed (پشتیبانی از IMDb):**
     - فیلم: `https://multiembed.mov/?video_id={imdb_id}&tmdb=1`
     - سریال: `https://multiembed.mov/?video_id={imdb_id}&s={season}&e={episode}`
  4. **SmashyStream:**
     - `https://embed.smashystream.com/playere.php?tmdb={tmdb_id}`

> [!TIP]
> **روش استخراج لینک تمیز بدون تبلیغات (Ad-Free Stream Extraction):**
> برای نمایش در پلیر سایت خودمان بدون پاپ‌آپ‌های تبلیغاتی این سرویس‌ها، یک ورکر سبک در پس‌زمینه با ابزارهایی نظیر `Puppeteer-core` یا اسکریپت‌های رمزگشایی کانسپت Rabbitstream/Megacloud پیاده‌سازی می‌شود که صفحه Embed را بارگذاری کرده، رویداد شبکه را اسنیف (Network Intercept) می‌کند و لینک نهایی پلی‌لیست `.m3u8` را خارج کرده و درون پلیر سایت (Video.js) لود می‌نماید.

---

### ۶. وب‌سرویس عمومی دیتابیس عظیم Deezer (کیفیت استودیویی ۳۲۰kbps و متادیتا)
دیزر بدون نیاز به هیچ کلید امنیتی، امکان جستجو و استخراج اطلاعات بیش از ۹۰ میلیون قطعه موسیقی را فراهم می‌سازد:
- **جستجوی ترک یا هنرمند:**
  ```http
  GET https://api.deezer.com/search?q={artist_or_track_name}
  ```
- **دریافت اطلاعات دقیق ترک همراه با پیش‌نمایش ۳۰ ثانیه‌ای CDN:**
  ```http
  GET https://api.deezer.com/track/{track_id}
  ```
- **ویژگی‌های دیتای دیزر:**
  - `preview`: استریم مستقیم MP3 با کیفیت ۱۲۸kbps روی سرورهای Akamai دیزر (`https://cdns-preview-d.dzcdn.net/stream/...`) بدون هیچ واترمارک یا تبلیغ.
  - `album.cover_xl`: کاورهای سایز بزرگ ۱۰۰۰x۱۰۰۰ و ۳۰۰۰x۳۰۰۰ پیکسل.
  - `isrc`: کد بین‌المللی استاندارد اثر (ISRC) جهت تطبیق میلی‌متری با منابع Lossless و یوتیوب موزیک.

---

### ۷. وب‌سرویس آرشیو اینترنت (Internet Archive Media API)
وب‌سایت آرشیو جهانی (`archive.org`) حاوی میلیون‌ها فیلم سینمایی کلاسیک، مستند، انیمیشن‌های نوستالژیک و اجراهای زنده موسیقی است که با پهنای باند کاملاً نامحدود و رایگان در دسترس قرار دارد:
- **کوئری جستجو در آرشیو فیلم‌های سینمایی:**
  ```http
  GET https://archive.org/advancedsearch.php?q=collection:(feature_films)&fl[]=identifier,title,description,year,mediatype&rows=50&output=json
  ```
- **دریافت لیست فایل‌های یک اثر و لینک دانلود مستقیم:**
  ```http
  GET https://archive.org/metadata/{identifier}
  ```
- **ساختار لینک مستقیم مدیا:**
  ```
  https://archive.org/download/{identifier}/{filename.mp4}
  ```
  پشتیبانی ۱۰۰٪ از پروتکل HTTP Range بدون وقفه و با قابلیت شتاب‌دهنده‌های دانلود.

---

### ۸. معماری ذخیره‌سازی ابری نامحدود و رایگان تلگرام به عنوان CDN اختصاصی (Telegram MTProto Media Streaming Gateway)
یکی از انقلابی‌ترین ترفندهای مهندسی نرم‌افزار برای ذخیره‌سازی چند ترابایتی فیلم و موزیک با هزینه سرور صفر:
- **نحوه کارکرد:**
  1. آپلود فایل‌های مدیا (فیلم‌های تا ۲ گیگابایت، یا ۴ گیگابایت با تلگرام پرمیوم) در یک کانال خصوصی اختصاصی.
  2. ایجاد یک میکروسرویس سبک نود جی‌اس یا گو با کتابخانه `GramJS` یا `TDLib`.
  3. تبدیل شناسه پیام (`channel_id` و `message_id`) به یک آدرس وب استریم مستقیم:
     ```
     https://cdn.688018.ir.cdn.ir/api/v1/stream/tg/{channel_id}/{message_id}.mp4
     ```
  4. میکروسرویس از طریق متد `upload.getFile` چانک‌های فایل را بر اساس هدر `Range: bytes=start-end` از دیتاسنترهای تلگرام واکشی کرده و بدون ذخیره روی هارد دیسک، آن را استریم می‌کند.
- **مزایا:** فضای نامحدود کاملاً رایگان، بدون تاریخ انقضا و با سرعت دانلود فوق‌العاده بالا روی بستر دیتاسنترهای بین‌المللی تلگرام.

---

## جمع‌بندی استراتژیک برای پیاده‌سازی در سایت
1. **بخش فیلم و سریال:** تجمیع کاتالوگ جامع و پرسرعت `CCloud API` (با بیش از ۳۴ هزار عنوان فیلم و سریال و لینک‌های مستقیم پرسرعت روی سرورهای داخلی) در کنار منابع جهانی `Consumet` و کراولر فیلم‌تومووی.
2. **بخش موزیک و پادکست:** تجمیع دو سرویس `Radio Javan API` و `Bia2Music` (برای موسیقی فارسی) و `JioSaavn / Piped` (برای موسیقی خارجی) به همراه پادکست‌های `RadioMosbat`، `TehranPodcast`، `Ravcast` و کتاب‌های صوتی `Navidak`.
3. **بخش زنده (TV & Radio):** پیوند مستقیم به دایرکتوری `iptv-org` و کانال‌های رسمی داخلی تلوبیون به همراه ۳۵,۰۰۰ رادیوی `Radio-Browser`.
4. **ترافیک و درآمد CDN:** کلیه لینک‌های واکشی‌شده از فیلتر `https://cdn.688018.ir.cdn.ir/proxy-stream/...` عبور می‌کنند تا ضمن حذف تبلیغات و محدودیت‌های رفرر، ترافیک مدیا از داخل کشور سرو شده و حداکثر درآمد ترافیکی حاصل گردد.


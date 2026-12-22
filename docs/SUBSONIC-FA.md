# دروازهٔ Subsonic / OpenSubsonic

کانژه یک لایهٔ سازگاری استاندارد Subsonic در مسیر `/rest/*` دارد تا کلاینت‌های موجود (DSub، Symfonium، Feishin، Sonixd، Amperfy، play:Sub و …) بدون UI جدید به آرشیو وصل شوند.

## فعال‌سازی

در `.env` سرور (و در dev در `apps/api/.env`) این متغیرها را تنظیم کن:

```
SUBSONIC_USER=kanzhe
SUBSONIC_PASSWORD=<رمز قوی>
SUBSONIC_LIBRARY_NAME=Kanzhe Archive
```

- اگر `SUBSONIC_PASSWORD` خالی باشد، دروازه خاموش است و همهٔ درخواست‌ها خطای `50` (احراز هویت) می‌گیرند.
- احراز هویت استاندارد Subsonic است: `t = md5(password + s)` با `u/t/s`؛ حالت قدیمی `p` و `p=enc:<hex>` هم پشتیبانی می‌شود.

## آدرس اتصال در کلاینت

- Server URL: `https://kanzhe.ir`
- Username: مقدار `SUBSONIC_USER`
- Password: مقدار `SUBSONIC_PASSWORD`
- در صورت نیاز به مسیر مستقیم API: `https://kanzhe.ir/rest/ping.view?u=...&t=...&s=...&v=1.16.1&c=test&f=json`

Caddy باید `/rest/*` را به API (پورت `4001`) پروکسی کند (در `deploy/caddy/music.caddy` اضافه شده؛ در سرور تولید هم سایت `kanzhe.caddy` باید همین handle را داشته باشد).

## endpointهای پیاده‌شده

`ping`, `getLicense`, `getUser`, `getMusicFolders`, `getScanStatus`, `getGenres`, `getArtists`, `getIndexes`, `getArtist`, `getAlbum`, `getAlbumList`, `getAlbumList2`, `getSong`, `search2`, `search3`, `getRandomSongs`, `getSongsByGenre`, `getPlaylists`, `getPlaylist`, `createPlaylist`, `updatePlaylist`, `deletePlaylist`, `getLyrics`, `getLyricsBySongId`, `stream`, `download`, `getCoverArt`, `scrobble`, `star`, `unstar`, `setRating`, `getStarred`, `getStarred2`, `getNowPlaying`, `getPlayQueue`, `savePlayQueue`, `getOpenSubsonicExtensions`.

نوشتن پلی‌لیست، ستاره‌کردن/امتیاز (نگاشت به لایک حساب ادمین) و `scrobble` (ثبت `PlayEvent`) روی حساب ادمین اول دیتابیس انجام می‌شود.

فرمت پاسخ با `f=json` یا `f=jsonp` یا پیش‌فرض XML است. `stream` برای ترک‌های آرشیوشده به CDN و برای بقیه به `/api/v1/stream/:id` ریدایرکت ۳۰۲ می‌کند؛ هیچ بایت صوتی از خود دروازه عبور نمی‌کند.

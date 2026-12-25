# گزارش اصلاحات پس از بازبینی — ۲۰۲۶-۱۲-۱۷

این سند خلاصهٔ کارهای انجام‌شده پس از گزارش `docs/AUDIT-2026-12-17-FULL.md` است. هیچ commitای زده نشده؛ فایل‌های جدید stage شده‌اند و تغییرات فایل‌های موجود در working tree هستند.

## وضعیت نهایی gateها (اجرای واقعی)

| Gate | نتیجه |
|---|---|
| `npm run typecheck` (۸ ورک‌اسپیس) | ✅ exit 0 |
| `npm run lint` | ✅ exit 0 |
| `npm run lint:design` (check-classes + unslop) | ✅ exit 0 — ۲۰۳ کلاس `jm-*` تعریف‌شده، ۴۰ یافتهٔ orange بدون قرمز |
| `npm run lint:tone` | ✅ exit 0 |
| `npm run tokens:check` | ✅ exit 0 |
| `npm run test` با `DATABASE_URL` واقعی | ✅ ۹۱۳ تست، ۹۱۳ pass، ۰ fail، ۰ skip (core 159، sourcer 55، ui 3، api 682، desktop 14) |
| `npm run build` | ✅ exit 0 |
| `npx playwright test` (stub suite) | ✅ ۳۶ pass، ۴ skip (live)، ۰ fail |
| `cargo check` دسکتاپ | ✅ exit 0 |
| `npm run status` | ✅ STATUS.md بازتولید شد (۳۱ مایگریشن، ۱۱۹ فایل تست، ۸۰ env) |
| مایگریشن جدید روی DB تست محلی | ✅ اعمال شد (`20261217000000_user_github_id`) |

## اصلاحات فاز ۱ — API (۵ کارگزار موازی)

### امنیت/حساب/OAuth
- **P0 دور زدن ۲FA:** `POST /me/totp/setup` در حالت فعال نیازمند step-up است، `totpEnabled` را صفر نمی‌کند، و `confirm` با سکرت جدید کار می‌کند.
- **P0 قرارداد step-up:** پاسخ ۴۰۳ حالا `stepUpRequired: true` دارد؛ کلاینت وب فرم رمز/کد اضافه کرده و برای غیرفعال‌سازی ۲FA و حذف حساب می‌فرستد.
- **P1 GitHub pre-hijack:** ستون `User.githubId` + مایگریشن؛ تطبیق با `githubId` اول، ۴۰۹ روی برخورد ایمیل با حساب رمزی، و ۴۰۹ برای `googleId` متفاوت.
- **P1 XSS/Open redirect:** `safeClientRedirect`/`safeWidgetRedirect` با رد backslash/کنترل‌کاراکتر/کوتیشن، اسکیم `kanzhe://auth` مجاز، JSON ویجت با escape یونیکد `<>&`.
- **P1 password reset:** pepper غیرخالی، ارسال تلگرام و audit غیرمسدودکننده، نام ربات از DB.
- **P1 race آخرین superadmin:** advisory lock داخل تراکنش.
- **P2:** سقف retention (۳۶۵۰۰ روز)، فیلتر `hiddenFromPublic` در users/radio/feed، محافظ replay کد TOTP با `totpLastStep` و RFC 6238-step، `lib/origin.ts` در production بدون origin به Host اعتماد نمی‌کند.

### کاتالوگ/جست‌وجو/پلی‌لیست
- نشت ترک مخفی در export پلی‌لیست، recommendations، discover preview، ruleها، featured/trending/continue، artist lists و آمار پلی‌شمار اصلاح شد.
- صفحه‌بندی جست‌وجو دیگر arm فازی را در صفحهٔ ۲ گم نمی‌کند.
- چارت‌ها تراکنشی با advisory lock، dedupe و `skipDuplicates`؛ `searchFold` در چارت/ژانر نوشته می‌شود.
- `import-url` ورودی را اعتبارسنجی و `publicTrack` برمی‌گرداند؛ `duplicates` در import متنی؛ position پلی‌لیست زیر lock؛ `inviteCode` برای API keyها حذف شد.
- stats با `AT TIME ZONE 'Asia/Tehran'` و بدون سقف ۵۰۰۰؛ credits با «و» فارسی/`/`/`x`/`feat` درست split می‌شود؛ smart per genre؛ AI playlist فیلتر visible/measured + rate limit؛ catalogue-health با `safeFetch`؛ source ruleها case-insensitive.

### رسانه/پخش
- **P0 crash stream:** بدنهٔ Range-sliced با `pipeline`/error handler بسته شد + تست رگرسیون.
- `/stream`, radio, podcast playback ترک مخفی را رد می‌کنند؛ merge ترک‌ها artist/comment/scrobble/podcastEpisode/deviceSync را منتقل می‌کند؛ lastfm یک ردیف خراب کل صف را قفل نمی‌کند.
- کش صدا با URL hash کلید و content-type جانبی؛ `UnsafeUrlError` دیگر به relay retry نمی‌رود؛ `Content-Range` نامعتبر حذف شد؛ کش warm `safeFetch`/content-type/len؛ RSS redirect و 422 oversize؛ podcast playback HEAD خاموش و `streamCheckedAt` gate؛ covers با بودجه/پروتئین/avif/بودجه prune؛ کاور ETag در 304.
- huge list از P2ها: regex عنوان «دانلود»، select عمومی رادیو، publicShow، lyrics stamp/misses، dryRun asBool + مصرف approval بعد از merge، سهمیهٔ کارائوکه و sweep `.bin`، هم‌ترازی پاترول.

### ادمین/بکاپ/کراولر/تلگرام/آنالیتیکس
- telegram inline همیشه hidden-filter؛ `linkChat` chat متعلق به دیگری را نمی‌دزدد (کد `claimed` + پیام ربات).
- بکاپ: `pipeline` با error propagation، temp با مجوز ۰۶۰۰ و حذف در finally، سقف حجم restore، `confirmReplace: true` برای replace؛ `writeChunk` بدون نشت listener.
- کوکی کراولر فقط same-origin؛ artist normalization قبل از lookup؛ bulk delete snapshot قبل از مصرف approval + rollback وضعیت approval؛ `searchFold` در مسیرهای نوشتن ادمین؛ auto-fix ایمن؛
- recap با پنجرهٔ محلی تهران و claim قابل reclaim/صفحه‌بندی/ارسال دسته‌ای؛ archive total هم‌فیلتر؛ analytics تهران‌محور و بدون Cartesian؛ سقف زمان admin-ops؛ chart run clamp + audit؛ claim یکتای digest؛ warm queue سقف/دوده؛ source-health موازی؛ کدهای مرده حذف.

### اتاق‌ها/اجتماعی/کامنت‌ها
- ترتیب صف REST با WS یکی شد (`compareQueuePriority`) و WS `voterIds` دارد (وب هم merge می‌کند).
- نشت `queueVotes` با `clearRoomVotes` در prune/close/kick/delete برطرف شد؛ ترک مخفی از REST قابل افزودن نیست.
- rate limit/سقف صف (۱۰۰) روی queue/next/leave؛ DELETE reactions فقط برای playlist قابل‌دیدن؛ پروفایل default زیر قفل و PATCH no-op امن؛ `/notifications` با hidden+credits؛ `/sync` اعتبارسنجی trackId/queueIds؛ خطاهای فارسی/۴۰۳ درست؛ تراکنش create/join/leave و ۴۰۹ روی P2002؛ رفع باگ‌های room-bus.

### discover/sourcer
- همهٔ مسیرهای yt-dlp زیر semaphore مشترک + rate limit مسیرهای عمومی discover؛ حذف `err.message` از پاسخ‌ها؛ برچسب `audius`؛ `sourceIdForItem` پایدار و `youtube-` یکسان؛ import پلی‌لیست کاربر تراکنشی با artistName کانونیک و `cacheSet`؛ P2002 per-item، بودجهٔ import-artist، smart playlist غیرمسدودکننده؛ مسیرهای legacy به backfill امن واگذار شدند؛ fallback عنوان با `displayKey` (case حفظ می‌شود)؛ broken-links فیلتر hidden + هم‌روندی ۵.

## اصلاحات فاز ۲ — وب، موبایل و پکیج‌ها/زیرساخت

### وب (پوسته/پلیر)
- `window.stop()` → `player.stop()`؛ gapless voices در onLost خاموش؛ آفست پایین `.jm-player` بالای bottom nav؛ auth dialog با useDialog؛ هدر با `jm-auth-changed` همگام؛ Space روی دکمه/دیالوگ‌ها hijack نمی‌کند؛ پین‌ها با routing هم‌منبع؛ SW بدون reload وسط پخش؛ فرمان‌های cross-tab گسترش؛ gapless seek؛ تم یکپارچه (`jm_web_mode`)؛ حذف رنگ/ایموجی/تارگت‌های زیر ۴۴؛ i18n/num؛ باگ‌های کوچک (sleep timer، RadioButton مخفی، sitemap با صفحه‌بندی و پورت ۴۰۰۱، JSON-LD nonce، cancel واریانت‌ها، desktop-import فقط در origin محلی).

### وب (صفحات عمومی)
- **P0 کارائوکه:** `selectedIdRef` همگام و `loadingTrans` در finally.
- Wrapped chipهای سال ثابت؛ سرعت پادکست ریست؛ آفلاین بدون hydration mismatch/خطای کهنه؛ حالت‌های loading/error/notfound پادکست؛ پروفایل موازی + ۴۰۱؛ کارائوکه فقط ترک انتخابی؛ OG با timeout/سقف بایت/بررسی URL و پروکسی کاور.
- P2: car mode/Wake Lock، تایمر ضبط کارائوکه و جست‌وجوی سروری، undo پلی‌لیست با reorder، کپی embed، لینک feed/رادیو، StoryCanvas دیالوگ، security step-up UI و states، u/[id]، profile dashboard، حذف flash ورود، ۲۰ فایل `loading.tsx` اسکلتونی، خطاهای ثانویهٔ قابل‌نمایش.

### وب (ادمین)
- broken-links با GET + مجوز sources؛ فرم پادکست (currentTarget قبل از await)؛ webhook بدون پاک‌کردن events؛ branding reload واقعی؛ گیت‌های مجوز درست (import-url/EnrichPanel/warm/tracks)؛ پیام موفقیت bulk؛ export scope؛ TrackEditor با key نسخه و validation؛ shell (عنوان metrics، آیکون‌ها، توست tone، useDialog، Kpi با Link، skeleton)؛ busy guards؛ config/settings fallback هم‌تراز؛ retention confirm؛ `confirmReplace` در restore؛ حذف uppercase/letter-spacing فارسی، توکن‌ها، ۴۴px coarse، ایموجی‌ها، صفحه‌بندی comments/podcasts/metrics، scope/caption جدول‌ها، رفرش توکن با storage/focus.

### موبایل
- deep link یکپارچه (`kanzhe`/`kanzhe.radio`/legacy `kanzhe`) و `track/<id>`؛ shortcuts با `targetPackage=ir.kanzhe.app` و اسکیم `kanzhe://`؛ `app.json android.package = ir.kanzhe.app`؛ Manifest اسکیم legacy را هم دارد.
- actions آفلاین مهمان دیگر سشن را پاک نمی‌کند؛ cold-start فقط با ۴۰۱ واقعی logout؛ پیش‌نمایش discover قابل پخش؛ NowPlayingModal فقط وقتی visible ساعت را subscribe می‌کند.
- P2: replay با `kanzheConnection` و بعد از لاگین، BrandSplash، DeviceSync، pull-to-refresh صادق، شمارش خطای دانلود، history chip، audio retry، Auto-DJ، kid-PIN، admin capabilities، UpdateBanner، توکن‌ها/دیجیت‌ها/۴۴px/accessibilityLabel/reduced-motion، LibraryScreen با Set، timeoutها، پاک‌سازی کش‌ها بین اکانت‌ها، direct-downloads، assetBundlePatterns محدود، SetupScreen برای همه.

### پکیج‌ها/دسکتاپ/زیرساخت (والد)
- core: grouping پیش‌فرض اعداد، تایم‌زون `Asia/Tehran` برای تاریخ‌ها، `toJalali/jalaliWeekday` تهران‌محور با Intl (سازگار با DST تاریخی)، اعتبارسنجی jalali، `buildUrl` با `&`، تایم‌اوت تا پایان بدنه، alias `moveQueue`→`move`، `startIndex` صحیح، Camelot قطری و clamp فید، پاک‌سازی em dash/گلیف/رشته‌های خراب در `messages.ts`.
- sourcer: decode یک‌بار، `displayKey`، حفظ نسخه `(Live)`, حذف `"undefined"`، انتخاب بالاترین bitrate JioSaavn، decode attributeها، Deezer بدون preview→null و duration=30.
- design-tokens/ui: `onAccent` تیره برای همه پالت‌ها در تم روشن (AA)، `rnColors` از `accentFor`، حذف letterSpacing منفی/radius 22/پدینگ‌های off-grid.
- desktop: `githubId` نه (اینجا)؛ tray با آیکون صریح، Discord RPC با worker/سوکت پایدار و clear واقعی، `get_audio_capabilities` صادق، پشتیبانی `KANZHE_IMPORT_DIR` در شل، productName هم‌برند، تست پسوند صوتی واقعاً `admin.ts` را می‌خواند.
- اسکریپت‌ها/CI/دیپلوی: `install.sh` با `exec < /dev/tty` + تولید `KANZHE_SECRET_KEY`، `backup-db.sh` با pipefail/gzip -t، prune فایل sha، `release-mobile.mjs` با `fileURLToPath`، `status.mjs` تشخیص env پارامتری/داینامیک، unslop allowlist با اسلش لاینکس، `docker-compose.remote.yml` forward کامل envها، CI اجرای `lint:design`/`lint:tone`، release workflow با ci/lint/build، node 22 در release-mobile، rollback دیپلوی با بازگردانی DB، rebuild ایمیج migrate در `deploy-prod.ps1`، `.gitattributes` برای LF ماندن `.sh`، به‌روزرسانی AGENTS.md و STATUS.md، بازتولید `docs/STATUS.md`.

## موارد باقی‌مانده (عمداً defer شده)

- کلیدهای i18n پیشنهادی کارگزارها (برای رشته‌های جدیدی که موقتاً به‌صورت متن کوتاه فارسی/انگلیسی در کد مانده‌اند) به `messages.ts` اضافه و جایگزین نشده‌اند: `browseByGenre`, `trendingWeek`, `newAlbums`, `seeAll`, `downloadAndroidApp`, `liveStudio`, `secStepUpLabel`, `secStepUpRequired`, `secStepUpRejected`, `playlistRestorePartial`, `roleSuperadmin/roleAdmin/roleModerator/roleUser`, `confirmRetentionPurge`, `restoreModeMerge/Replace`, `lyricsLoadedHint`, `releaseYearInvalid`, `circuit*`, `approvalIdColumn`, `backupSizeKb` و برچسب‌های وضعیت.
- `packages/api-types` بازتولید نشده (نیاز به API زنده و `generate:api-types`).
- موبایل: `LibraryScreen` هنوز ScrollView است (فقط Set بهینه شد)، English-mode برخی رشته‌های هارد‌کد کامل نشد، NowPlayingModal memo نشد.
- دسکتاپ: single-instance plugin اضافه نشد، گارد origin برای `set_discord_presence`/`get_audio_capabilities` اضافه نشد، `dist/index.html` همچنان رنگ‌های هارد‌کد و بدون timeout اتصال است.
- `release.json` ترک‌شده هنوز کهنه است و `kanzhe-deploy.tar.gz` هنوز در git است؛ APKهای ۱۳۹MB در ریشهٔ ریپو باقی هستند.
- `deploy/Caddyfile` هنوز CSP را Report-Only می‌فرستد و دو نسخهٔ Caddy (deploy/Caddyfile و deploy/caddy/music.caddy) جدا مانده‌اند.
- E2E live (با API+DB واقعی) و تست روی گوشی واقعی اجرا نشد؛ فقط stub suite و unit/integration با DB محلی اجرا شد.
- تست‌های visual/دسترسی‌پذیری و بررسی اسکرین‌شات موبایل/وب طبق قانون UI انجام نشد.

## به‌روزرسانی تکمیلی (پس از تحویل فاز دوم)

- **i18n وب:** ۱۸ کلید جدید (browseByGenre/trendingWeek/newAlbums/seeAll/downloadAndroidApp/liveStudio/genreCount/albumByArtist/secStepUp*/playlistRestorePartial/confirmRetentionPurge/restoreModeMerge/Replace/lyricsLoadedHint/releaseYearInvalid) به `packages/core/src/messages.ts` اضافه و در DiscoverShelves، SiteFooter، home-view، profile/security، playlist/[id]، admin/config، admin/backups، TrackEditor و admin/tracks وصل شد؛ `navKaraoke` به «کارائوکه» یکسان شد. هم‌اکنون ۸۷۹ کلید fa = ۸۷۹ کلید en.
- **api-types:** با اجرای API روی DB محلی، `npm run generate:api-types` انجام شد (۱۴۱ declaration؛ ۶۱ خط جدید).
- **دسکتاپ:** `tauri-plugin-single-instance` + فوکوس پنجرهٔ موجود؛ گارد origin برای `get_audio_capabilities`/`set_discord_presence`؛ `probe` ۴ ثانیه‌ای سرور در صفحهٔ آدرس (CSP فقط در `connect-src` باز شد و تست CSP به‌روزرسانی شد)؛ توضیح ستون‌های `Webhook.secret` و `LastfmLink.sessionKey` از PLAINTEXT به `enc:v1` اصلاح شد (کد از قبل seal می‌کرد).
- **موبایل:** `LibraryScreen` به FlatList تبدیل شد؛ ۱۱۹ رشتهٔ fa/en به `src/i18n.tsx` اضافه و در NowPlayingModal/DetailSheets/HomeScreen/OfflinePanel/QueueSheetModal/RoomPanel وصل شد؛ NowPlayingModal با React.memo و جداسازی PlaybackProgress/LyricsPanel/CommentsPanel/CoverLyricOverlay/ShareCardLayer و useCallback در App.tsx بهینه شد؛ placeholder ایمپورت پلی‌لیست کوتاه شد تا در فیلد جا شود.
- **ریپو:** `release.json` و `kanzhe-deploy.tar.gz` از git خارج و به `.gitignore` اضافه شدند؛ دو APK ریشه به `backups/` (gitignored) منتقل شد؛ `.gitattributes` با `* text=auto eol=lf` (+ `.bat` CRLF) و نرمال‌سازی ۲۰۰ فایل CRLF→LF انجام شد.
- **Caddy:** هدرهای امنیتی (X-Frame-Options + CSP Report-Only) به `deploy/caddy/music.caddy` هم اضافه شد؛ CSP عمداً همچنان Report-Only است تا پس از پایش لاگ مرورگر روی دامنهٔ اصلی enforcing شود.
- **تأییدها:** E2E live روی build محلی + API + DB واقعی ۲/۲ سبز؛ `scripts/e2e-playback.sh` روی گوشی واقعی (SM-A705FN، نسخهٔ منتشرشده ۰.۹.۳۴) همه PASS؛ بازبینی UI وب (۲۰ مسیر دسکتاپ + ۹ مسیر موبایل + حالت واردشده + تعامل‌ها) و اپ (۵ صفحه) در `docs/UI-QA-2026-12-17.md` با ۴ اصلاح مستقیم (ورود بین‌صفحه‌ای، سرریز افقی، هدف لمسی، املای کارائوکه).
- **باقی‌مانده‌های شناخته‌شده:** پوشش EN پوسته (~۲۵ رشتهٔ هدر/سایدبار/خانه)، بریدگی نوار افقی RTL «اخیراً پخش‌شده» در اپ، نبود CTA ورود در پروفایل/Wrapped خارج از حساب، enforcing نکردن CSP، و ساخت/نصب نشدن APK جدید از این درخت (تست گوشی روی نسخهٔ منتشرشدهٔ قبلی بود).

## رفع فوری پس از دیپلوی (استریم ایمپورتهای Spotify/YouTube و CDN)

علت: (۱) محدودیت نرخ ۳۰/دقیقه روی `/discover/yt-search-stream` و ۶۰/دقیقه روی `/discover/yt-stream` که پلیر برای هر پخش/retry صدا به آن‌ها می‌زند، و (۲) `claimYtSlot` در هندلر `yt-search-stream` که تا پایان کل استریم نگه داشته می‌شد (سقف ۶ هم‌زمان کل سرور) → ۴۲۹ برای پخش‌های بعدی. (۳) ریدایرکت ۳۰۲ `/stream/:id` به `/discover/yt-search-stream?q=…` که CDN جلوی پلیر query string را روی `/api/v1/discover/*` حذف می‌کرد → ۴۰۰. (۴) اپ موبایل URLهای resolver را هم از CDN می‌گرفت.

اصلاحات: حذف rate-limit از دو مسیر استریم؛ اسلات yt-dlp فقط دور هر spawn (`resolveSearchMediaWithYtdlp`) و آزادسازی قبل از استریم؛ self-proxy کردن resolver داخل `/api/v1/stream/:id` (پاسخ ۲۰۶ مستقیم)؛ روت مسیرمحور `/api/v1/discover/yt-search/:q` + مایگریشن `20261217010000_path_yt_search_stream` برای تبدیل ردیف‌های موجود؛ وب برای ردیف‌های resolver مستقیم از API می‌خواند و اپ موبایل هم resolver/preview را بدون CDN می‌زند؛ تست `password-reset` برای انتظار audit پس از تایم‌اوت تلگرام پایدار شد.

تأیید: پخش ترک SPOTIFY ایمپورت‌شده در مرورگر production (`readyState=4`, `currentTime` جلو می‌رود، ۲۰۶ مستقیم از origin و ۲۰۶ از CDN برای مسیر path-محور)، صفر ۴۲۹ در لاگ بعد از deploy.

## اعمال تغییرات workflow

سه فایل `.github/workflows/{ci,release,release-mobile}.yml` پس از دریافت توکن دارای دسترسی Workflows اعمال و پوش شدند: `lint:tone` و `lint:design` در CI، `npm ci` + lint + build در release، و Node 22 در release-mobile.

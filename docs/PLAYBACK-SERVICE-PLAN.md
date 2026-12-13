# انتقال پخش به سرویس نیتیو (ExoPlayer / Media3)

**وضعیت:** تصمیم گرفته شد (مسیر درست). این سند طرح و ترتیب اجراست، نه گزارش کار انجام‌شده.

## چرا

اندازه‌گیری روی گوشی (`R58M62H4F2F`، اندروید ۹) با نسخهٔ ۰٫۹٫۱:

| لحظه | PlaybackState | منیجر صوتی |
|---|---|---|
| در حال پخش، اپ باز | `state=3`، موقعیت ۵٬۱۱۳ms | پخش فعال |
| همان لحظه پس از swipe از recents | `state=3`، موقعیت ۹٬۱۱۶ms (۴ ثانیه جلو رفت) | — |
| ۱۲ و ۲۲ ثانیه بعد | `state=3` (کهنه)، موقعیت **یخ‌زده روی ۹٬۱۱۶** | **هیچ پلیر فعالی برای uid ما نیست** |

یعنی: سرویس فورگراند و پروسه زنده می‌مانند (به همین دلیل MediaSession هنوز ادعای پخش دارد)،
ولی صدای واقعی می‌میرد. علت ساختاری است نه تنظیمی: پخش داخل **React instance** است و با
`onDestroy` شدن اکتیویتی، `expo-av` هم با آن از بین می‌رود. هر «تغییر تنظیم» در سرویس
فعلی این را درست نمی‌کند — سرویس فعلی فقط WakeLock و نوتیفیکیشن نگه می‌دارد.

## مقصد

`KanzhePlaybackService` از `androidx.media3.session.MediaSessionService` که خودش
`ExoPlayer` را درون سرویس نگه می‌دارد. صدا دیگر به چرخهٔ حیات اکتیویتی گره نمی‌خورد؛
از recents بستن، صفحه خاموش شدن، و حتی reclaim شدن پروسه توسط سیستم (با
`START_STICKY`) پخش را نمی‌کشد.

```
JS (PlayerEngine)  ──bridge──▶  JamioMediaModule  ──▶  KanzhePlaybackService
      ▲                                                     │
      └────────────────  events (position/state)  ◀─────────┘
```

## مراحل

1. **وابستگی‌ها** — `androidx.media3:media3-exoplayer`, `media3-session`, `media3-ui` (فقط برای
   نوتیفیکیشن/کنترل قفل صفحه استفاده از `media3-session` کافی است). بررسی سازگاری با
   minSdk فعلی و اندازهٔ APK.
2. **سرویس** — `MediaSessionService` + `ExoPlayer` + `MediaSession`؛ `onGetSession`،
   `onTaskRemoved`، `START_STICKY`؛ نوتیفیکیشن از `PlayerNotificationManager`.
3. **پل JS** — `play(url, metadata)`, `pause`, `seek`, `setQueue`, `setVolume`؛ و رویدادهای
   `onState`, `onPosition`, `onEnded` روی `DeviceEventEmitter`.
4. **تعویض موتور** — `usePlayback` فعلی روی `expo-av` است. مسیر امن: یک لایهٔ `AudioEngine`
   که یا expo-av (وب/iOS) یا سرویس نیتیو (اندروید) را انتخاب می‌کند؛ `PlayerEngine` مشترک
   در `@jamiomusic/core` دست نمی‌خورد.
5. **ویجت و مدیا باتن** — سرویس جدید همان `MediaSession` را می‌دهد، پس کنترل قفل صفحه و
   هدفون به‌طور طبیعی درست می‌شود و کد `media-session.ts` برای اندروید بازنشسته می‌شود.
6. **آفلاین** — مسیر `file://` و کش آفلاین باید از همان سرویس پاس داده شود (ExoPlayer
   `DefaultMediaSourceFactory` + `CacheDataSource` اگر لازم شد).

## ریسک‌ها

- **دو موتور هم‌زمان** = دو صدا. تعویض باید اتمیک باشد: سرویس نیتیو فقط وقتی فعال شود که
  `Platform.OS === 'android'` و `expo-av` در همان مسیر خاموش شود.
- **صف و shuffle** در `PlayerEngine` است؛ سرویس نباید صف خودش را بسازد، فقط «آیتم فعلی +
  prev/next» را اجرا کند تا دو منبع حقیقت نداشته باشیم.
- **مهاجرت کاربران**: این نسخه‌ها هنوز عمومی نیستند، پس سازگاری عقب‌رو لازم نیست.

## معیار پذیرش

1. آهنگ پخش → swipe از recents → **صدا ادامه دارد** و `dumpsys audio` یک پلیر فعال نشان می‌دهد.
2. `dumpsys media_session` موقعیت را جلو رونده نشان می‌دهد (نه یخ‌زده).
3. کنترل‌های قفل صفحه و هدفون روی همان سرویس کار می‌کنند.
4. قطع اینترنت → سرویس خطا را به UI گزارش می‌کند، بدون سکوتِ بی‌توضیح.

## پیشرفت واقعی (۱۲ دسامبر، شب)

ساخته شد و کامپایل/نصبش تأیید شد:

- `android/.../KanzhePlaybackService.kt` — `MediaSessionService` + `ExoPlayer`،
  دستورها با Intent (`audio.PLAY/PAUSE/RESUME/SEEK/STOP`)، `onTaskRemoved` فقط وقتی
  پخش متوقف است سرویس را می‌بندد.
- ثبت در `AndroidManifest.xml` با `foregroundServiceType="mediaPlayback"` و
  `intent-filter` استاندارد Media3.
- پل JS در `JamioMediaModule`: `audioPlay/audioPause/audioResume/audioSeek/audioStop`.

دو کرش مسیر راه‌اندازی که رفع شدند (هر دو واقعی و اندازه‌گیری‌شده):

1. `RemoteServiceException: Context.startForegroundService() did not then call
   Service.startForeground()` — چون `onStartCommand` بدون `super` override شده بود.
2. همان خطا دوباره، چون `MediaSessionService` تا وقتی پخش واقعاً شروع نشود خودش را
   foreground نمی‌کند. راه‌حل: پل JS `startService` می‌زند، نه `startForegroundService`.

**محدودیت تست:** `adb shell am start-service` با خطای
`Background start not allowed … uid=2000 pkg=com.android.shell` رد می‌شود؛ آزمون درست
فقط از داخل UI ممکن است.

## پیشرفت واقعی (۱۳ دسامبر)

- آداپتر JS ساخته شد: `apps/mobile/src/nativeAudio.ts` (`ServiceDeck` با همان شکل کوچکی از
  `Audio.Sound` که `usePlayback` استفاده می‌کند؛ پُل فقط روی `Platform.OS === 'android'` و وقتی
  `NativeModules.JamioMedia?.audioPlay` موجود باشد فعال است).
- `usePlayback.ts` در نقطهٔ ساخت Sound (loader، `createNativeDeck`) روی اندروید به سرویس می‌دهد و
  اگر `null` برگردد به همان مسیر expo-av برمی‌گردد. وب/iOS دست‌نخورده‌اند.
- موقعیت هر ثانیه با `audioPosition/audioDuration/audioPlaying/audioEnded` پُل می‌شود
  (`audioPosition()` از قبل در `JamioMediaModule` وجود داشت؛ `KanzhePlaybackService.currentPositionMs`).
- `next/prev` در JS (`PlayerEngine`) ماند؛ سرویس صف ندارد.

دو باگ اندازه‌گیری‌شده و رفع‌شده روی گوشی (R58M62H4R2F، اندروید ۹):

1. **سرویس هرگز foreground نمی‌شد.** حتی در حال پخش، `dumpsys activity services` مقدار
   `startForegroundCount=0` داشت و بعد از swipe از recents لاگ نشان می‌داد
   `Killing ... (adj 1001): remove task`. علت در Media3: `MediaNotificationManager.shouldShowNotification`
   فقط وقتی نوتیفیکیشن/foreground می‌سازد که یک `MediaController` به session وصل باشد و
   `addSession` هم فقط برای intentهای media-action صدا زده می‌شود (intentهای ما custom هستند).
   رفع: `addSession(session)` در `onCreate` سرویس (و `removeSession` در `onDestroy`). بعد از آن
   `startForegroundCount=1` و `isForeground=true` و پروسه بعد از swipe زنده می‌ماند.
2. **unload آداپتر، سرویس را pause می‌کرد.** با مرگ React instance موقع swipe، cleanup
   `disposeSound` → `unloadAsync` → `audioPause` صدا را می‌بست (position یخ‌زده روی همان مقدار).
   رفع: `ServiceDeck.unloadAsync` دیگر pause نمی‌کند؛ pause واقعی از intent پخش/توقف موتور می‌آید
   و `audioStop` فقط در logout یا خالی‌شدن صف صدا زده می‌شود.



## باقی‌مانده (چهار کار مشخص)

### پیگیری‌های بعدی (اندازه‌گیری‌شده، خارج از دامنهٔ این تسک)

- **باز کردن دوبارهٔ اپ در حین پخش:** JS وضعیت سرویس را نمی‌خواند؛ now-playing ذخیره‌شده restore
  می‌شود و loader با `audioPlay` آیتم سرویس را عوض می‌کند → پخش قطع می‌شود. رفع درست: همگام‌سازی
  state ابتدایی از سرویس (URL فعلی + position + playing) پیش از هر hand-off.
- **خطای منبع در سرویس به JS نمی‌رسد:** `audioEnded` فقط `STATE_ENDED` را map می‌کند، نه
  `STATE_IDLE` همراه با `playerError`؛ اسکیپ/فال‌بک مسیر expo-av برای دِک نیتیو اجرا نمی‌شود.

1. `usePlayback`: روی اندروید، `play/pause/seek` را به `NativeModules.JamioMedia.audio*`
   بسپار و از ساخت `Audio.Sound` صرف‌نظر کن (web/iOS دست‌نخورده با expo-av).
2. رویدادهای سرویس → JS: `onPosition`, `onState`, `onEnded` با `DeviceEventEmitter` تا
   نوار پیشرفت و «بعدی» کار کند.
3. `next/prev` سرویس را به صف `PlayerEngine` وصل کن (منبع حقیقت صف در JS می‌ماند).
4. تست پذیرش: پخش → swipe از recents → `state=3` و موقعیت جلو رونده در `dumpsys`.

## آپدیت ۰.۹.۸ (versionCode 81)

- **خطای منبع به JS رسید:** `audioError()` در `JamioMediaModule` (→ `KanzhePlaybackService.currentError()`،
  پیام `playerError`) و `ServiceDeck.poll` آن را یک‌بار به شکل `isLoaded:false, error` گزارش می‌کند.
  `usePlayback` حالا روی دِک نیتیو هم همان مسیر ریکاوری مسیر expo-av را اجرا می‌کند: یک retry برای همان
  ترک (`reloadToken`، در ۰.۹.۸ اضافه شد)، و اگر باز هم خطا داد اسکیپ به ترک بعدی (حداکثر ۳ بار) و بعد پیام «پخش ناموفق».
- **تأیید روی دستگاه (R58M62H4R2F، ۰.۹.۷):** پخش ترک → `state=3 position=18210` → swipe از recents
  (task count = 0) → `state=3 position=27220` و یک `AudioTrack ... state:started` برای uid 10391،
  `isForeground=true startForegroundCount=1`. معیار پذیرش پاس.
- **ریکاوری خطا روی دستگاه دیده شد:** ردیف‌های خراب «disc .1» → «What is Mine» → «Mojelo - No Man Is an
  Island» پشت سر هم `Source error` گرفتند و اپ روی هیچ‌کدام گیر نکرد و به ردیف بعد رفت.

### هنوز باز (خارج از کد اپ)

- **latency شروع پخش ردیف‌های resolver:** resolve سرد روی سرور ۱۱+ ثانیه است (warm ~۱.۳s)؛ warm-up این را
  از read timeout اکوپلیر پنهان می‌کند ولی کاربر همچنان منتظر می‌ماند.
- **محدودکنندهٔ اسلات `yt-stream`:** در `discover.ts` اسلات (`claimYtSlot`) تا پایان کامل استریم نگه داشته
  می‌شود (`releaseYtSlot` در finally بعد از `reply.send(stream)`)، و حتی وقتی پاسخ از cache می‌آید.
  با `YT_MAX_INFLIGHT_TOTAL=6` شش شنوندهٔ هم‌زمان کافی است که بقیه ۴۲۹ بگیرند. رفع پیشنهادی: اسلات فقط
  دور resolve تازه، و cache-hit بدون اسلات. نیاز به deploy روی سرور دارد (بدون دسترسی سرور در این نشست).
- **ردیف‌های مرده در کاتالوگ:** بخشی از ردیف‌های discover به URLهای خارجی مرده اشاره می‌کنند؛
  `apps/api/scripts/quarantine-unplayable.ts` برای همین وجود دارد ولی باید دوره‌ای اجرا شود.

## رفع‌های بعدی (۰.۹.۹ / versionCode 82 + سرور)

- **اسلات `yt-stream` دیگر کل استریم را نگه نمی‌دارد:** در `apps/api/src/discover.ts` اسلات فقط دور
  `resolveFresh` گرفته می‌شود (`withSlot`)؛ cache-hit روی دیسک و مسیر relay بدون اسلات سرو می‌شوند.
  `discover.test.ts` سبز (۹/۹) و typecheck سبز. روی سرور deploy شد (بکاپ: `/root/discover.ts.bak-pre-slot-fix`).
- **باز کردن دوبارهٔ اپ پخش را قطع نمی‌کند:** در `KanzhePlaybackService.play` اگر URI آیتم جاری با URL
  درخواستی یکی باشد، آیتم ریست نمی‌شود؛ فقط play/pause (موقعیت سرویس معتبر است، موقعیت restore‌شده نه).
- **پاک‌سازی:** `apps/web/app/home-view.BACKUP.tsx` و آرتیفکت ۲۰ بایتی
  `c/Users/Ahmad/AppData/Local/Temp/jamio-backup/jamio-db-...sql.gz` (فایل خالی که اشتباهاً کامیت شده بود) حذف شدند.

## باز شدن دوبارهٔ اپ: adoption به‌جای hand-off دوباره (۰.۹.۱۰ / 83)

- `audioPlay` حالا `trackId` را هم می‌گیرد و سرویس آن را نگه می‌دارد (`EXTRA_TRACK_ID`، `currentTrackId()`).
- `createNativeDeck` قبل از hand-off از سرویس می‌پرسد همین ردیف را دارد یا نه؛ اگر بله (و ترک تمام نشده
  باشد) دِک را adopt می‌کند و `audioPlay` صدا زده نمی‌شود - آیتم ریست نمی‌شود و صدا قطع نمی‌شود.
- علاوه بر این در `play()` اگر URI جاری با URL درخواستی یکی باشد آیتم ریست نمی‌شود (فقط play/pause).

## قرنطینهٔ استریم‌های مرده در پروداکشن (۱۳ دسامبر)

- با اجرای dry-run اسکریپت `quarantine-unplayable.ts` روی دیتابیس واقعی: از ۲۰۰ ردیف مستقیم،
  **۹۳ قابل پخش و ۱۰۷ مرده (همه http-403)** - علت اصلی «ترک‌های جدید پخش نمی‌شوند» برای ردیف‌های
  وارداتی. با `--apply` همان ۱۰۷ ردیف مخفی شدند (حذف نشدند؛ `--restore` برمی‌گرداند)؛ مجموع مخفی: ۱۹۸.
- تأیید end-to-end: ردیف `00294330-ee69-4a48-b76b-a3e7eb9fefed` (Rain Song) دیگر در نتیجهٔ
  `GET /api/v1/discover/search` برنمی‌گردد.
- اجرای کامل کاتالوگ به‌دلیل زمان‌بر بودن (probe با ۸ هم‌زمانی) باقی مانده است.

## باز شدن دوبارهٔ اپ: هم‌ترازی boot با سرویس (۰.۹.۲۲ / 95)

لاگ‌های واقعی (`adb logcat -s KanzhePlay ReactNativeJS AndroidRuntime`) روی R58M62H4R2F نشان دادند:

1. `clearNotification()` در کاتلین (صدا زده‌شده از effect نوتیفیکیشن وقتی `current` هنوز null است) با
   `nativeEngineActive` مستقیم `ACTION_STOP` می‌فرستاد - نه از مسیر JS `audioStop`. لاگ:
   `[play] queue empty` و بلافاصله `cmd=ir.jamiomusic.mobile.audio.STOP state=3`.
2. restore صف، ردیفی قدیمی‌تر از آیتم سرویس را با `shouldPlay=false` تحویل می‌داد و آیتم در حال پخش را
   ریست می‌کرد (`sameUri=false state=3 shouldPlay=false`).
3. دسترسی `hasActivePlayback()` از ترد native-modules باعث کرش
   `IllegalStateException: Player is accessed on the wrong thread` شد؛ به `mainHandler.post` منتقل شد.

رفع‌ها:
- `PlayerEngine.adopt(queueIndex, position, playing)`: یک emit بدون ریست موقعیت (تست در `player-engine.test.ts`؛
  کل core: 159/159).
- `App.tsx`: بعد از `finishRestore()` ردیف/موقعیت/وضعیت پخش سرویس adopt می‌شود.
- `usePlayback.ts`: شاخهٔ صف خالی دیگر `audioStop` نمی‌زند (فقط logout در `unloadSound`).
- `KanzhePlaybackService.play()`: short-circuit بر اساس `trackId` (نه URL، چون CDN/origin بین اجراها عوض
  می‌شود)، هرگز pause نمی‌کند، و handoff متوقف را وقتی چیزی در حال پخش است نادیده می‌گیرد.
- `JamioMediaModule.clearNotification()`: روی ترد main و فقط وقتی سرویس چیزی برای پخش ندارد stop می‌کند.

شواهد پذیرش (۰.۹.۲۱): قبل از reopen `state=3 position=16423`؛ بعد از reopen
`37530 → 40538 → 46539 → 49547 → 55555` بدون ریست، `AudioPlaybackConfiguration ... u/pid:10391/6945 state:started`،
`isForeground=true startForegroundCount=2`. لاگ سرویس: `ignore paused handoff while playing:
asked=f72bfa37 current=b11432b8`.

باقی‌مانده: UI ممکن است تا اولین تعامل ردیف قدیمی snapshot را نشان دهد، چون ترک در حال پخش در صف
restore‌شده نیست (`at=-1`) و adopt نمی‌تواند آن را پیدا کند؛ صدا دیگر قطع نمی‌شود.

## باز شدن دوبارهٔ اپ: ردیف UI با ترک در حال پخش هم‌تراز می‌شود (۰.۹.۲۴ / 97)

باقی‌ماندهٔ بخش قبل (UI تا اولین تعامل ردیف قدیمی را نشان می‌داد) ریشه‌یابی شد. یک پل موقت
(`JamioMedia.jsLog` → `Log.d("KanzheJS", …)`) چون بیلد release خروجی JS را drop می‌کند، روی R58M62H4R2F این‌ها را داد:

- قبل از swipe بعد از پخش «خرابم»: `[save] idx=2 qlen=3 cur=b11432b8`
- بعد از reopen: `[restore] svc=b11432b8 playing=true savedQlen=3 savedIdx=2 savedAt=2 qlen=3 idx=2 at=2 pos=65706`

**ریشه:** لودر کاتالوگ (`onFirstCatalogue`) پیش از resolve شدن خواندن کش، صف را seed می‌کرد
(`[save] idx=0 qlen=100 cur=72170a7f`) و restore فقط وقتی صف خالی بود snapshot را اعمال می‌کرد.
پس `at=-1` می‌شد، adopt اجرا نمی‌شد و لودر ردیف خودش را روی سرویس push می‌کرد - ترک زیر دست شنونده عوض می‌شد.

**رفع‌ها:**
- snapshot وقتی اعمال می‌شود که ردیف سرویس را داشته باشد (`savedAt >= 0`)، حتی اگر صف از قبل seed شده باشد.
- `currentTrack` هم در snapshot ذخیره می‌شود؛ اگر ردیف سرویس در صف نبود، جلوی صف می‌آید و `adopt(0, …)` می‌شود.
- ذخیره‌سازی صف تا پایان restore خاموش است (`queueRestoreDoneRef`) تا seed کاتالوگ روی snapshot نوشته نشود.

**شواهد پذیرش (۰.۹.۲۴، نصب‌شده):** swipe → `tasks=0` و position `47008 → 53027`؛ reopen → سرویس همان
«خرابم» با position پیوسته؛ pause از خود UI همان ترک را pause کرد (`state=2`) و dump نشان داد
`content-desc="در حال پخش: خرابم"` با متن‌های «خرابم / امیر عظیمی» - یعنی UI و صدای واقعی یکی هستند.
پل موقت در ۰.۹.۲۵ (98) حذف شد.

## ردیف بعدی در مسیر native گرم می‌شود (۰.۹.۲۶ / 99)

پیش‌گرم‌کردن ردیف بعدی فقط وقتی اجرا می‌شد که expo-av بازیکن را در دست داشت
(`secs >= 2 && !nativeAudioAvailable`)؛ روی اندروید با سرویس Media3 هیچ ردیفی از قبل
آماده نمی‌شد و دقیقاً لحظهٔ زدن Next ردیف سرد بود.

- ردیف resolver با `warmResolverRow` (GET با Range، بدون سقف read timeout) و ردیف
  مستقیم با endpoint `/api/v1/stream/:id/prefetch` گرم می‌شود، برای هر دو موتور.
- `KanzhePlaybackService` برای ExoPlayer یک `DefaultHttpDataSource.Factory` با
  connect 15s و read 30s می‌دهد (پیش‌فرض media3: 8s) تا اولین بایتِ دیررس به source
  error تبدیل نشود.

**شواهد روی R58M62H4R2F (۰.۹.۲۶):** پخش سالم (`state=3` با position متحرک)؛ لاگ API
درخواست‌های `POST /api/v1/stream/…/prefetch?quality=320` از مسیر native را نشان می‌دهد؛
بعد از swipe از recents هم `tasks=0` و پخش ادامه دارد (`state=3`، `AudioTrack started`
برای uid 10391). حالت «اولین بایت کند» به‌صورت اجباری تست نشده است.

## اکولایزر روی session واقعی پخش (۰.۹.۲۷ / 100)

`KanzhePlaybackService` یک `AudioEffect.EQUALIZER` روی session صدای خود ExoPlayer
می‌سازد، نه روی session ۰ (که سراسری است و صدای همهٔ اپ‌ها را تغییر می‌داد). شناسهٔ
session تا اولین AudioTrack صفر است، پس افکت به‌صورت تنبل (`ensureEqualizer()`)
ساخته می‌شود و اگر player روزی session را عوض کند، دوباره ساخته می‌شود.

- باندها از خود دستگاه خوانده می‌شوند (`eqInfo` → `enabled|bands|minMb|maxMb|freq:level;…`)،
  نه یک چیدمان ثابت: UI هر تعداد باند را می‌پذیرد.
- سطوح با واحد میلی‌بل (۱۰۰ = ۱dB) در تنظیمات ذخیره می‌شوند و در boot، هر تغییر
  تنظیمات و بعد از هر بار بارگذاری آهنگ روی سرویس اعمال می‌شوند.
- ویرایش یک باند از سطوح ذخیره‌شده شروع می‌شود، نه از snapshot افکت.

**شواهد روی R58M62H4R2F (Android 9، NXP):** UI «۵ باند روی خروجی صدا» با
`بم · ۶۰ Hz`، `باس · ۲۳۰ Hz`، `میان · ۹۱۰ Hz`، `وضوح · ۳.۶ kHz`، `زیر · ۱۴ kHz`؛
پریست «باس» → ۷.۰/۳.۰ dB و سوییچ روشن؛ خاموش/روشن شدن سوییچ و ماندگاری آن بعد از
بستن و باز کردن مودال؛ پخش با `state=3` سالم. تغییر شنیداری اندازه‌گیری نشده است
(خروجی صدا ضبط نمی‌شود).

# هندآف: اتصال سرویس پخش native به usePlayback

## وضعیت
- `KanzhePlaybackService.kt` (MediaSessionService + ExoPlayer) ساخته شده، در منیفست ثبت است، کامپایل و نصبش تأیید شده.
- پل JS در `KanzheMediaModule`: `audioPlay/audioPause/audioResume/audioSeek/audioStop` (با `startService`).
- `usePlayback.ts` هنوز expo-av است. دو کرش راه‌اندازی سرویس قبلاً رفع شده.

## نقطهٔ اتصال
- ساخت صدا: خطوط **۴۶۸** و **۴۸۲** (`createSoundWithTimeout`) در `apps/mobile/src/usePlayback.ts`
- آپدیت وضعیت هر تیک: حدود خط **۶۹۸**
- پاک‌سازی: خطوط ۳۷۲، ۳۹۳، ۱۰۴۰ (`soundRef.current = null`)

## چهار قدم
1. `apps/mobile/src/nativeAudio.ts`: آداپتر (`isAvailable`, `play`, `pause`, `resume`, `seek`, `stop`, `position`).
2. در `usePlayback` اگر آداپتر موجود بود، در همان نقطه `audioPlay` صدا زده شود و `Audio.Sound` ساخته نشود؛
   web/iOS دست‌نخورده.
3. `audioPosition()` در کاتلین (برگرداندن `player.currentPosition`) و پل زدن هر ثانیه به position store.
4. `next/prev` در JS بماند؛ سرویس فقط «ترک فعلی» را اجرا کند.

## معیار پذیرش
پخش از UI → `dumpsys media_session` = `state=3` → swipe از recents → همان `state=3` و `position` جلوتر
→ `dumpsys audio` پلیر فعال برای `ir.kanzhe.app`.

⚠️ تست از adb با `am start-service` معتبر نیست (`Background start not allowed … com.android.shell`).

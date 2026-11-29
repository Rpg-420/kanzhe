package ir.jamiomusic.mobile

import android.app.Activity
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.bluetooth.BluetoothA2dp
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.media.MediaMetadata
import android.media.audiofx.BassBoost
import android.media.audiofx.Equalizer
import android.media.audiofx.PresetReverb
import android.media.session.MediaSession
import android.media.session.PlaybackState
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.speech.RecognizerIntent
import android.view.WindowManager
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.BaseActivityEventListener
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableArray
import com.facebook.react.modules.core.DeviceEventManagerModule
import java.net.URL
import java.util.concurrent.Executors

class JamioMediaModule(private val reactCtx: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactCtx) {

  companion object {
    private const val CHANNEL_ID = "jamio_playback"
    private const val NOTIF_ID = 4701
    private const val ACTION_PREV = "ir.jamiomusic.mobile.ACTION_PREV"
    private const val ACTION_TOGGLE = "ir.jamiomusic.mobile.ACTION_TOGGLE"
    private const val ACTION_NEXT = "ir.jamiomusic.mobile.ACTION_NEXT"
    private const val VOICE_REQ_CODE = 4709

    @Volatile
    private var activeInstance: JamioMediaModule? = null

    fun dispatchExternalCommand(cmd: String) {
      activeInstance?.emitCommand(cmd)
    }
  }

  private var mediaSession: MediaSession? = null
  private var equalizer: Equalizer? = null
  private var bassBoost: BassBoost? = null
  private var presetReverb: PresetReverb? = null
  private var voicePromise: Promise? = null
  private var receiverRegistered = false
  private var audioDeviceCallback: AudioDeviceCallback? = null
  private var lastPositionMs: Long = PlaybackState.PLAYBACK_POSITION_UNKNOWN
  private var lastDurationMs: Long = 0L
  private var lastPlayingState: Boolean = false
  private val executor = Executors.newSingleThreadExecutor()
  private var lastCoverUrl: String? = null
  private var lastBitmap: Bitmap? = null

  private val actionReceiver = object : BroadcastReceiver() {
    override fun onReceive(context: Context?, intent: Intent?) {
      val cmd = when (intent?.action) {
        ACTION_PREV -> "prev"
        ACTION_TOGGLE -> "toggle"
        ACTION_NEXT -> "next"
        AudioManager.ACTION_AUDIO_BECOMING_NOISY -> "pause"
        else -> return
      }
      emitCommand(cmd)
    }
  }

  override fun getName(): String = "JamioMedia"

  init {
    activeInstance = this
    reactCtx.addActivityEventListener(object : BaseActivityEventListener() {
      override fun onActivityResult(activity: Activity, requestCode: Int, resultCode: Int, data: Intent?) {
        if (requestCode != VOICE_REQ_CODE) return
        val p = voicePromise
        voicePromise = null
        if (p == null) return
        if (resultCode == Activity.RESULT_OK && data != null) {
          val matches = data.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS)
          p.resolve(matches?.firstOrNull() ?: "")
        } else {
          p.resolve("")
        }
      }
    })
  }

  private fun emitCommand(cmd: String) {
    if (!reactCtx.hasActiveReactInstance()) return
    reactCtx
      .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
      .emit("jamioRemoteCommand", cmd)
  }

  private fun ensureInitialized() {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      val nm = reactCtx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      if (nm.getNotificationChannel(CHANNEL_ID) == null) {
        val ch = NotificationChannel(
          CHANNEL_ID,
          "پخش موسیقی جامیو",
          NotificationManager.IMPORTANCE_LOW
        )
        ch.setShowBadge(false)
        nm.createNotificationChannel(ch)
      }
    }

    if (mediaSession == null) {
      mediaSession = MediaSession(reactCtx, "JamioMusicSession").apply {
        setCallback(object : MediaSession.Callback() {
          override fun onPlay() { emitCommand("play") }
          override fun onPause() { emitCommand("pause") }
          override fun onStop() { emitCommand("pause") }
          override fun onSkipToNext() { emitCommand("next") }
          override fun onSkipToPrevious() { emitCommand("prev") }
          override fun onSeekTo(pos: Long) { emitCommand("seek:$pos") }
        })
        isActive = true
      }
    }

    if (audioDeviceCallback == null) {
      val am = reactCtx.getSystemService(Context.AUDIO_SERVICE) as AudioManager
      val cb = object : AudioDeviceCallback() {
        override fun onAudioDevicesAdded(addedDevices: Array<out AudioDeviceInfo>?) {
          emitAudioRoute()
        }
        override fun onAudioDevicesRemoved(removedDevices: Array<out AudioDeviceInfo>?) {
          emitAudioRoute()
        }
      }
      audioDeviceCallback = cb
      am.registerAudioDeviceCallback(cb, Handler(Looper.getMainLooper()))
    }

    if (!receiverRegistered) {
      val filter = IntentFilter().apply {
        addAction(ACTION_PREV)
        addAction(ACTION_TOGGLE)
        addAction(ACTION_NEXT)
        addAction(AudioManager.ACTION_AUDIO_BECOMING_NOISY)
        addAction(Intent.ACTION_HEADSET_PLUG)
        addAction(BluetoothA2dp.ACTION_CONNECTION_STATE_CHANGED)
      }
      if (Build.VERSION.SDK_INT >= 33) {
        reactCtx.registerReceiver(actionReceiver, filter, Context.RECEIVER_NOT_EXPORTED)
      } else {
        reactCtx.registerReceiver(actionReceiver, filter)
      }
      receiverRegistered = true
    }
  }

  private fun actionIntent(action: String, reqCode: Int): PendingIntent {
    val intent = Intent(action).setPackage(reactCtx.packageName)
    val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    return PendingIntent.getBroadcast(reactCtx, reqCode, intent, flags)
  }

  @ReactMethod
  fun updateNowPlaying(title: String, artist: String, coverUrl: String?, isPlaying: Boolean) {
    ensureInitialized()
    JamioWidgetProvider.saveState(reactCtx, title, artist, isPlaying)
    val cleanCover = coverUrl?.takeIf { it.startsWith("http") }
    if (cleanCover != null && cleanCover != lastCoverUrl) {
      lastCoverUrl = cleanCover
      lastBitmap = null
      executor.execute {
        val bmp = try {
          val conn = URL(cleanCover).openConnection()
          conn.connectTimeout = 5000
          conn.readTimeout = 5000
          conn.getInputStream().use { BitmapFactory.decodeStream(it) }
        } catch (_: Throwable) {
          null
        }
        if (bmp != null && lastCoverUrl == cleanCover) {
          lastBitmap = bmp
          JamioWidgetProvider.saveState(reactCtx, title, artist, isPlaying, bmp)
          postNotification(title, artist, isPlaying, bmp)
        }
      }
    }
    postNotification(title, artist, isPlaying, lastBitmap)
  }

  @ReactMethod
  fun updateProgress(positionMs: Double, durationMs: Double) {
    val session = mediaSession ?: return
    lastPositionMs = positionMs.toLong().coerceAtLeast(0L)
    lastDurationMs = durationMs.toLong().coerceAtLeast(0L)
    val state = PlaybackState.Builder()
      .setActions(
        PlaybackState.ACTION_PLAY or
          PlaybackState.ACTION_PAUSE or
          PlaybackState.ACTION_PLAY_PAUSE or
          PlaybackState.ACTION_SKIP_TO_NEXT or
          PlaybackState.ACTION_SKIP_TO_PREVIOUS or
          PlaybackState.ACTION_SEEK_TO
      )
      .setState(
        if (lastPlayingState) PlaybackState.STATE_PLAYING else PlaybackState.STATE_PAUSED,
        lastPositionMs,
        1.0f
      )
      .build()
    session.setPlaybackState(state)
  }

  private fun postNotification(title: String, artist: String, isPlaying: Boolean, art: Bitmap?) {
    val session = mediaSession ?: return
    lastPlayingState = isPlaying
    val state = PlaybackState.Builder()
      .setActions(
        PlaybackState.ACTION_PLAY or
          PlaybackState.ACTION_PAUSE or
          PlaybackState.ACTION_PLAY_PAUSE or
          PlaybackState.ACTION_SKIP_TO_NEXT or
          PlaybackState.ACTION_SKIP_TO_PREVIOUS or
          PlaybackState.ACTION_SEEK_TO
      )
      .setState(
        if (isPlaying) PlaybackState.STATE_PLAYING else PlaybackState.STATE_PAUSED,
        lastPositionMs,
        1.0f
      )
      .build()
    session.setPlaybackState(state)

    val metaBuilder = MediaMetadata.Builder()
      .putString(MediaMetadata.METADATA_KEY_TITLE, title)
      .putString(MediaMetadata.METADATA_KEY_ARTIST, artist)
    if (lastDurationMs > 0L) {
      metaBuilder.putLong(MediaMetadata.METADATA_KEY_DURATION, lastDurationMs)
    }
    if (art != null) {
      metaBuilder.putBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART, art)
    }
    session.setMetadata(metaBuilder.build())

    val launchIntent = reactCtx.packageManager.getLaunchIntentForPackage(reactCtx.packageName)
    val contentPi = if (launchIntent != null) {
      PendingIntent.getActivity(
        reactCtx,
        0,
        launchIntent,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
      )
    } else null

    val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      Notification.Builder(reactCtx, CHANNEL_ID)
    } else {
      @Suppress("DEPRECATION")
      Notification.Builder(reactCtx)
    }

    builder
      .setSmallIcon(android.R.drawable.ic_media_play)
      .setContentTitle(title)
      .setContentText(artist)
      .setOngoing(isPlaying)
      .setOnlyAlertOnce(true)
      .setVisibility(Notification.VISIBILITY_PUBLIC)
      .setStyle(
        Notification.MediaStyle()
          .setMediaSession(session.sessionToken)
          .setShowActionsInCompactView(0, 1, 2)
      )
      .addAction(
        Notification.Action.Builder(
          android.R.drawable.ic_media_previous,
          "قبلی",
          actionIntent(ACTION_PREV, 1)
        ).build()
      )
      .addAction(
        Notification.Action.Builder(
          if (isPlaying) android.R.drawable.ic_media_pause else android.R.drawable.ic_media_play,
          if (isPlaying) "توقف" else "پخش",
          actionIntent(ACTION_TOGGLE, 2)
        ).build()
      )
      .addAction(
        Notification.Action.Builder(
          android.R.drawable.ic_media_next,
          "بعدی",
          actionIntent(ACTION_NEXT, 3)
        ).build()
      )

    if (art != null) builder.setLargeIcon(art)
    if (contentPi != null) builder.setContentIntent(contentPi)

    val nm = reactCtx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    nm.notify(NOTIF_ID, builder.build())
  }

  @ReactMethod
  fun setEqualizerPreset(preset: String) {
    try {
      val eq = equalizer ?: Equalizer(0, 0).also { equalizer = it }
      eq.enabled = preset != "flat"
      val bands = eq.numberOfBands.toInt()
      if (bands <= 0) return
      val range = eq.bandLevelRange
      val minMb = range[0].toInt()
      val maxMb = range[1].toInt()
      // Normalized [-1..1] gains for 5 typical Android bands (60Hz, 230Hz, 910Hz, 3.6kHz, 14kHz)
      val profile = when (preset) {
        "bass" -> floatArrayOf(0.85f, 0.55f, 0.0f, -0.15f, 0.1f)
        "pop" -> floatArrayOf(-0.15f, 0.35f, 0.55f, 0.4f, -0.1f)
        "vocal" -> floatArrayOf(-0.3f, -0.1f, 0.65f, 0.55f, 0.2f)
        "classic" -> floatArrayOf(0.45f, 0.25f, -0.1f, 0.3f, 0.5f)
        else -> floatArrayOf(0f, 0f, 0f, 0f, 0f)
      }
      for (b in 0 until bands) {
        val norm = profile[b.coerceAtMost(profile.size - 1)]
        val mb = if (norm >= 0f) (norm * maxMb).toInt() else (-norm * minMb).toInt()
        eq.setBandLevel(b.toShort(), mb.coerceIn(minMb, maxMb).toShort())
      }
    } catch (_: Throwable) {
      // Ignore if device audio HAL blocks global session EQ
    }
  }

  @ReactMethod
  fun setEqualizerBands(bandsArray: ReadableArray) {
    try {
      val eq = equalizer ?: Equalizer(0, 0).also { equalizer = it }
      eq.enabled = true
      val bands = eq.numberOfBands.toInt()
      if (bands <= 0) return
      val range = eq.bandLevelRange
      val minMb = range[0].toInt()
      val maxMb = range[1].toInt()
      val count = bandsArray.size()
      for (b in 0 until bands) {
        val norm = if (b < count) bandsArray.getDouble(b).toFloat().coerceIn(-1f, 1f) else 0f
        val mb = if (norm >= 0f) (norm * maxMb).toInt() else (-norm * minMb).toInt()
        eq.setBandLevel(b.toShort(), mb.coerceIn(minMb, maxMb).toShort())
      }
    } catch (_: Throwable) {}
  }

  @ReactMethod
  fun setBassBoost(strength: Int) {
    try {
      val bb = bassBoost ?: BassBoost(0, 0).also { bassBoost = it }
      val clamped = strength.coerceIn(0, 1000)
      bb.enabled = clamped > 0
      if (bb.strengthSupported) {
        bb.setStrength(clamped.toShort())
      }
    } catch (_: Throwable) {}
  }

  @ReactMethod
  fun startVoiceSearch(lang: String, promise: Promise) {
    val activity = currentActivity
    if (activity == null) {
      promise.resolve("")
      return
    }
    try {
      voicePromise = promise
      val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
        putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
        putExtra(RecognizerIntent.EXTRA_LANGUAGE, if (lang == "fa") "fa-IR" else "en-US")
        putExtra(RecognizerIntent.EXTRA_PROMPT, if (lang == "fa") "نام آهنگ یا خواننده را بگویید..." else "Say a song or artist...")
      }
      activity.startActivityForResult(intent, VOICE_REQ_CODE)
    } catch (_: Throwable) {
      voicePromise = null
      promise.resolve("")
    }
  }

  private fun detectAudioRouteMap() = Arguments.createMap().apply {
    val am = reactCtx.getSystemService(Context.AUDIO_SERVICE) as AudioManager
    val outputs = am.getDevices(AudioManager.GET_DEVICES_OUTPUTS)
    var route = "speaker"
    var name = "اسپیکر گوشی"
    var isCar = false
    for (d in outputs) {
      when (d.type) {
        AudioDeviceInfo.TYPE_BLUETOOTH_A2DP,
        AudioDeviceInfo.TYPE_BLUETOOTH_SCO,
        AudioDeviceInfo.TYPE_BLE_HEADSET,
        AudioDeviceInfo.TYPE_BLE_SPEAKER -> {
          route = "bluetooth"
          val prod = d.productName?.toString()?.trim().orEmpty()
          name = if (prod.isNotEmpty()) prod else "بلوتوث"
          val lower = name.lowercase()
          isCar = listOf("car", "auto", "sync", "uconnect", "mbux", "bmw", "audi", "kia", "hyundai", "toyota", "mazda", "handsfree", "bt-").any { lower.contains(it) }
          break
        }
        AudioDeviceInfo.TYPE_WIRED_HEADSET,
        AudioDeviceInfo.TYPE_WIRED_HEADPHONES,
        AudioDeviceInfo.TYPE_AUX_LINE,
        AudioDeviceInfo.TYPE_USB_HEADSET -> {
          route = "wired"
          name = "کابل AUX / هدفون"
        }
      }
    }
    putString("route", route)
    putString("name", name)
    putBoolean("isCarLikely", isCar)
  }

  private fun emitAudioRoute() {
    if (!reactCtx.hasActiveReactInstance()) return
    reactCtx
      .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
      .emit("jamioAudioRoute", detectAudioRouteMap())
  }

  @ReactMethod
  fun getAudioRoute(promise: Promise) {
    try {
      promise.resolve(detectAudioRouteMap())
    } catch (_: Throwable) {
      promise.resolve(null)
    }
  }

  @ReactMethod
  fun setKeepScreenOn(enabled: Boolean) {
    val activity = currentActivity ?: return
    activity.runOnUiThread {
      try {
        if (enabled) activity.window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        else activity.window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
      } catch (_: Throwable) {}
    }
  }

  @ReactMethod
  fun setReverbPreset(preset: String) {
    try {
      val rev = presetReverb ?: PresetReverb(0, 0).also { presetReverb = it }
      val code = when (preset) {
        "smallroom" -> PresetReverb.PRESET_SMALLROOM
        "mediumhall" -> PresetReverb.PRESET_MEDIUMHALL
        "largehall" -> PresetReverb.PRESET_LARGEHALL
        "plate" -> PresetReverb.PRESET_PLATE
        else -> PresetReverb.PRESET_NONE
      }
      rev.preset = code
      rev.enabled = code != PresetReverb.PRESET_NONE
    } catch (_: Throwable) {}
  }

  @ReactMethod
  fun clearNotification() {
    JamioWidgetProvider.saveState(reactCtx, "جامیو موزیک", "برای پخش لمس کنید", false)
    val nm = reactCtx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    nm.cancel(NOTIF_ID)
  }

  override fun invalidate() {
    super.invalidate()
    if (receiverRegistered) {
      try { reactCtx.unregisterReceiver(actionReceiver) } catch (_: Throwable) {}
      receiverRegistered = false
    }
    try { equalizer?.release() } catch (_: Throwable) {}
    equalizer = null
    try { bassBoost?.release() } catch (_: Throwable) {}
    bassBoost = null
    try { presetReverb?.release() } catch (_: Throwable) {}
    presetReverb = null
    audioDeviceCallback?.let { cb ->
      try {
        val am = reactCtx.getSystemService(Context.AUDIO_SERVICE) as AudioManager
        am.unregisterAudioDeviceCallback(cb)
      } catch (_: Throwable) {}
    }
    audioDeviceCallback = null
    mediaSession?.release()
    mediaSession = null
  }
}

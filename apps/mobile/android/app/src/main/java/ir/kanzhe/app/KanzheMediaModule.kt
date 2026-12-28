package ir.kanzhe.app

import android.Manifest
import android.app.Activity
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.bluetooth.BluetoothA2dp
import android.content.BroadcastReceiver
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.MediaMetadata
import android.media.audiofx.BassBoost
import android.media.audiofx.Equalizer
import android.media.audiofx.PresetReverb
import android.media.session.MediaSession
import android.media.session.PlaybackState
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.net.Uri
import android.os.Build
import android.util.Log
import android.os.Handler
import android.os.Looper
import android.speech.RecognizerIntent
import android.view.WindowManager
import androidx.core.content.FileProvider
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
import java.util.concurrent.atomic.AtomicLong

class KanzheMediaModule(private val reactCtx: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactCtx) {

  companion object {
    private const val CHANNEL_ID = "kanzhe_playback"
    private const val NOTIF_ID = 4701
    private const val ACTION_PREV = "ir.kanzhe.app.ACTION_PREV"
    private const val ACTION_TOGGLE = "ir.kanzhe.app.ACTION_TOGGLE"
    private const val ACTION_NEXT = "ir.kanzhe.app.ACTION_NEXT"
    private const val VOICE_REQ_CODE = 4709

    @Volatile
    private var activeInstance: KanzheMediaModule? = null

    fun dispatchExternalCommand(cmd: String) {
      activeInstance?.emitCommand(cmd)
    }
  }

  private var mediaSession: MediaSession? = null
  // The equaliser is owned by KanzhePlaybackService (it must live on the
  // player's own audio session); these are the effects only this bridge creates.
  private var bassBoost: BassBoost? = null
  private var bassBoostSessionId = 0
  private var presetReverb: PresetReverb? = null
  private var reverbSessionId = 0
  private var voicePromise: Promise? = null
  private var receiverRegistered = false
  private var askedNotifPermission = false
  private var audioDeviceCallback: AudioDeviceCallback? = null
  private var networkCallback: ConnectivityManager.NetworkCallback? = null
  private var lastPositionMs: Long = PlaybackState.PLAYBACK_POSITION_UNKNOWN
  private var lastDurationMs: Long = 0L
  private var lastMetaDurationMs: Long = 0L
  @Volatile
  private var lastTitle: String = ""
  @Volatile
  private var lastArtist: String = ""
  @Volatile
  private var lastPlayingState: Boolean = false
  private val executor = Executors.newSingleThreadExecutor()
  @Volatile
  private var lastCoverUrl: String? = null
  @Volatile
  private var lastBitmap: Bitmap? = null
  private val coverGen = AtomicLong(0)

  private var focusRequest: AudioFocusRequest? = null

  /**
   * True once the JS layer has handed playback to [KanzhePlaybackService].
   *
   * From that moment the Media3 session inside the service owns the media
   * notification, the lock-screen state and the audio focus, so this module's
   * own [mediaSession] and the expo-av foreground service must go quiet: two
   * sessions and two notifications for one stream is exactly the kind of
   * "it says playing twice" state that makes `dumpsys` lie about what is heard.
   */
  @Volatile
  private var nativeEngineActive = false

  /** ExoPlayer may only be touched on the thread that created it. */
  private val mainHandler = Handler(Looper.getMainLooper())

  /**
   * Audio focus, held while playing.
   *
   * Without an explicit request the app never learns that another app took (and
   * then released) focus — on several devices the release restores nothing, so
   * the track stayed quiet after a notification or a screen lock. Requesting
   * focus and reporting GAIN back to JS is what lets the player re-assert volume.
   */
  private fun requestFocus() {
    try {
      val am = reactCtx.getSystemService(Context.AUDIO_SERVICE) as AudioManager
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        val req = focusRequest ?: AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
          .setAudioAttributes(
            AudioAttributes.Builder()
              .setUsage(AudioAttributes.USAGE_MEDIA)
              .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
              .build()
          )
          .setOnAudioFocusChangeListener { change ->
            when (change) {
              AudioManager.AUDIOFOCUS_GAIN -> emitCommand("focusGain")
              AudioManager.AUDIOFOCUS_LOSS -> emitCommand("focusLoss")
              AudioManager.AUDIOFOCUS_LOSS_TRANSIENT -> emitCommand("focusLossTransient")
              AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK -> emitCommand("focusDuck")
            }
          }
          .build()
          .also { focusRequest = it }
        am.requestAudioFocus(req)
      } else {
        @Suppress("DEPRECATION")
        am.requestAudioFocus(
          { change ->
            when (change) {
              AudioManager.AUDIOFOCUS_GAIN -> emitCommand("focusGain")
              AudioManager.AUDIOFOCUS_LOSS -> emitCommand("focusLoss")
              AudioManager.AUDIOFOCUS_LOSS_TRANSIENT -> emitCommand("focusLossTransient")
              AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK -> emitCommand("focusDuck")
            }
          },
          AudioManager.STREAM_MUSIC,
          AudioManager.AUDIOFOCUS_GAIN
        )
      }
    } catch (_: Throwable) {}
  }

  private val actionReceiver = object : BroadcastReceiver() {
    override fun onReceive(context: Context?, intent: Intent?) {
      val cmd = when (intent?.action) {
        ACTION_PREV -> "prev"
        ACTION_TOGGLE -> "toggle"
        ACTION_NEXT -> "next"
        "ir.kanzhe.app.LIKE" -> "like"
        AudioManager.ACTION_AUDIO_BECOMING_NOISY -> "pause"
        // Screen lock/unlock: some devices duck media when the display turns off
        // and never undo it. The player re-asserts its own volume on this signal.
        Intent.ACTION_SCREEN_OFF -> "screenOff"
        Intent.ACTION_SCREEN_ON -> "screenOn"
        else -> return
      }
      emitCommand(cmd)
    }
  }

  override fun getName(): String = "KanzheMedia"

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

  /**
   * Send a lock-screen / notification command to JS.
   *
   * Two things were wrong here. MediaSession callbacks and BroadcastReceivers run
   * on the MAIN thread, while React Native's device-event emitter must be called
   * on the native-modules queue — calling it from the wrong thread dropped every
   * remote command silently, which is why lock-screen buttons only worked after
   * opening the app. Posting to the module queue fixes the delivery.
   */
  private fun emitCommand(cmd: String) {
    val deliver = Runnable {
      try {
        if (!reactCtx.hasActiveReactInstance()) {
          android.util.Log.w("KanzheMedia", "remote $cmd dropped: no active React instance")
          return@Runnable
        }
        reactCtx
          .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
          .emit("kanzheRemoteCommand", cmd)
        android.util.Log.d("KanzheMedia", "remote $cmd → JS")
      } catch (t: Throwable) {
        android.util.Log.w("KanzheMedia", "remote $cmd failed: ${t.message}")
      }
    }
    try {
      reactCtx.runOnNativeModulesQueueThread(deliver)
    } catch (t: Throwable) {
      android.util.Log.w("KanzheMedia", "remote $cmd queue failed, emitting inline: ${t.message}")
      deliver.run()
    }
  }

  private fun ensureNotificationPermission() {
    if (Build.VERSION.SDK_INT >= 33 && !askedNotifPermission) {
      askedNotifPermission = true
      if (reactCtx.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
        currentActivity?.requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 4710)
      }
    }
  }

  private fun ensureInitialized() {
    ensureNotificationPermission()
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      val nm = reactCtx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      if (nm.getNotificationChannel(CHANNEL_ID) == null) {
        val ch = NotificationChannel(
          CHANNEL_ID,
          "پخش موسیقی کانژه",
          NotificationManager.IMPORTANCE_LOW
        )
        ch.setShowBadge(false)
        nm.createNotificationChannel(ch)
      }
    }

    if (mediaSession == null) {
      mediaSession = MediaSession(reactCtx, "KanzheRadioSession").apply {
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

    if (networkCallback == null) {
      // Network type drives the default streaming bitrate: Wi-Fi and mobile
      // have their own quality setting, and switching networks re-emits the
      // current type so playback can pick the right variant.
      try {
        val cm = reactCtx.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
        val cb = object : ConnectivityManager.NetworkCallback() {
          override fun onAvailable(network: Network) { emitConnection() }
          override fun onLost(network: Network) { emitConnection() }
          override fun onCapabilitiesChanged(network: Network, caps: NetworkCapabilities) { emitConnection() }
        }
        val req = NetworkRequest.Builder().build()
        cm.registerNetworkCallback(req, cb)
        networkCallback = cb
      } catch (_: Throwable) {}
    }

    if (!receiverRegistered) {
      val filter = IntentFilter().apply {
        addAction(ACTION_PREV)
        addAction(ACTION_TOGGLE)
        addAction(ACTION_NEXT)
        addAction("ir.kanzhe.app.LIKE")
        addAction(AudioManager.ACTION_AUDIO_BECOMING_NOISY)
        addAction(Intent.ACTION_SCREEN_OFF)
        addAction(Intent.ACTION_SCREEN_ON)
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

  private fun decodeCoverBitmap(rawUrl: String): Bitmap? {
    val raw = try {
      when {
        rawUrl.startsWith("file://") -> {
          val path = Uri.parse(rawUrl).path
          if (path != null) BitmapFactory.decodeFile(path) else null
        }
        rawUrl.startsWith("content://") -> {
          reactCtx.contentResolver.openInputStream(Uri.parse(rawUrl))?.use { BitmapFactory.decodeStream(it) }
        }
        rawUrl.startsWith("http://") || rawUrl.startsWith("https://") -> {
          val conn = URL(rawUrl).openConnection()
          conn.connectTimeout = 5000
          conn.readTimeout = 5000
          conn.getInputStream().use { BitmapFactory.decodeStream(it) }
        }
        else -> null
      }
    } catch (_: Throwable) {
      null
    } ?: return null
    val maxDim = 512
    val w = raw.width
    val h = raw.height
    return if (w > maxDim || h > maxDim) {
      val scale = maxDim.toFloat() / maxOf(w, h)
      Bitmap.createScaledBitmap(raw, (w * scale).toInt().coerceAtLeast(1), (h * scale).toInt().coerceAtLeast(1), true)
    } else {
      raw
    }
  }

  /** Copy plain text to the system clipboard (share links). */
  @ReactMethod
  fun copyToClipboard(text: String, promise: Promise) {
    try {
      val manager = reactCtx.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
      manager.setPrimaryClip(ClipData.newPlainText("Kanzhe", text))
      promise.resolve(true)
    } catch (e: Exception) {
      promise.reject("clipboard_failed", e)
    }
  }

  /** Return and clear the text shared into the app via Android SEND intent. */
  @ReactMethod
  fun consumeSharedText(promise: Promise) {
    val prefs = reactCtx.getSharedPreferences("kanzhe_share", Context.MODE_PRIVATE)
    val text = prefs.getString("pending_text", null)
    if (text != null) prefs.edit().remove("pending_text").apply()
    promise.resolve(text ?: "")
  }

  @ReactMethod
  fun updateNowPlaying(title: String, artist: String, coverUrl: String?, isPlaying: Boolean) {
    if (nativeEngineActive) {
      // The service owns the notification and the media session now; the home
      // screen widget is the one surface it does not draw.
      lastTitle = title
      lastArtist = artist
      lastPlayingState = isPlaying
      KanzheWidgetProvider.saveState(reactCtx, title, artist, isPlaying)
      return
    }
    // Audio focus belongs to expo-av's player. Requesting it here as well made the
    // two requests fight: the second one delivered AUDIOFOCUS_LOSS to the first,
    // our listener relayed "focusLoss" to JS, and the player paused itself the
    // moment it started. Focus is therefore left entirely to expo-av.
    ensureInitialized()
    KanzheWidgetProvider.saveState(reactCtx, title, artist, isPlaying)
    val cleanCover = coverUrl?.trim()?.takeIf {
      it.startsWith("http://") || it.startsWith("https://") || it.startsWith("file://") || it.startsWith("content://")
    }
    if (cleanCover == null) {
      coverGen.incrementAndGet()
      lastCoverUrl = null
      lastBitmap = null
    } else if (cleanCover != lastCoverUrl) {
      lastCoverUrl = cleanCover
      lastBitmap = null
      val gen = coverGen.incrementAndGet()
      executor.execute {
        val bmp = decodeCoverBitmap(cleanCover)
        if (coverGen.get() == gen && lastCoverUrl == cleanCover) {
          lastBitmap = bmp
          KanzheWidgetProvider.saveState(reactCtx, title, artist, isPlaying, bmp)
          postNotification(title, artist, isPlaying, bmp)
        }
      }
    }
    postNotification(title, artist, isPlaying, lastBitmap)
  }

  @ReactMethod
  fun updateProgress(positionMs: Double, durationMs: Double) {
    // The native engine's own session reports its position; posting this to the
    // retired expo-av session would make `dumpsys media_session` show a
    // plausible, frozen-looking state for a player that no longer exists.
    if (nativeEngineActive) return
    val session = mediaSession ?: return
    lastPositionMs = positionMs.toLong().coerceAtLeast(0L)
    lastDurationMs = durationMs.toLong().coerceAtLeast(0L)
    if (lastDurationMs > 0L && lastDurationMs != lastMetaDurationMs && lastTitle.isNotEmpty()) {
      lastMetaDurationMs = lastDurationMs
      val metaBuilder = MediaMetadata.Builder()
        .putString(MediaMetadata.METADATA_KEY_TITLE, lastTitle)
        .putString(MediaMetadata.METADATA_KEY_ARTIST, lastArtist)
        .putLong(MediaMetadata.METADATA_KEY_DURATION, lastDurationMs)
      lastBitmap?.let { metaBuilder.putBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART, it) }
      session.setMetadata(metaBuilder.build())
    }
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
        if (lastPlayingState) 1.0f else 0.0f
      )
      .build()
    session.setPlaybackState(state)
  }

  private fun postNotification(title: String, artist: String, isPlaying: Boolean, art: Bitmap?) {
    val session = mediaSession ?: return
    lastTitle = title
    lastArtist = artist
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
        if (isPlaying) 1.0f else 0.0f
      )
      .build()
    session.setPlaybackState(state)

    val metaBuilder = MediaMetadata.Builder()
      .putString(MediaMetadata.METADATA_KEY_TITLE, title)
      .putString(MediaMetadata.METADATA_KEY_ARTIST, artist)
    if (lastDurationMs > 0L) {
      lastMetaDurationMs = lastDurationMs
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
      .addAction(
        Notification.Action.Builder(
          android.R.drawable.btn_star_big_on,
          "علاقه‌مندی",
          actionIntent("ir.kanzhe.app.LIKE", 4)
        ).build()
      )

    if (art != null) builder.setLargeIcon(art)
    if (contentPi != null) builder.setContentIntent(contentPi)

    val notification = builder.build()
    KanzheLegacyPlaybackService.startOrUpdate(reactCtx, notification, isPlaying)
    val nm = reactCtx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    nm.notify(NOTIF_ID, notification)
  }

  @ReactMethod
  fun setEqualizerPreset(preset: String) {
    // Same effect instance the settings panel drives: creating Equalizer(0, 0)
    // here would equalise every app's audio and fight the service's own effect.
    val eq = KanzhePlaybackService.playbackEqualizer() ?: return
    try {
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
    val eq = KanzhePlaybackService.playbackEqualizer() ?: return
    try {
      val bands = eq.numberOfBands.toInt()
      if (bands <= 0) return
      val range = eq.bandLevelRange
      val minMb = range[0].toInt()
      val maxMb = range[1].toInt()
      val count = bandsArray.size()
      var anyNonZero = false
      for (b in 0 until bands) {
        val norm = if (b < count) bandsArray.getDouble(b).toFloat().coerceIn(-1f, 1f) else 0f
        if (kotlin.math.abs(norm) > 0.01f) anyNonZero = true
        val mb = if (norm >= 0f) (norm * maxMb).toInt() else (-norm * minMb).toInt()
        eq.setBandLevel(b.toShort(), mb.coerceIn(minMb, maxMb).toShort())
      }
      eq.enabled = anyNonZero
    } catch (_: Throwable) {}
  }

  @ReactMethod
  fun setBassBoost(strength: Int) {
    val sessionId = KanzhePlaybackService.playbackSessionId()
    if (sessionId == 0) return
    try {
      if (bassBoostSessionId != sessionId) {
        try { bassBoost?.release() } catch (_: Throwable) {}
        bassBoost = null
        bassBoostSessionId = sessionId
      }
      val bb = bassBoost ?: BassBoost(0, sessionId).also { bassBoost = it }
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
      voicePromise?.resolve("")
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
      .emit("kanzheAudioRoute", detectAudioRouteMap())
  }

  /** Current data network: wifi | cellular | ethernet | other | none. */
  private fun detectConnectionType(): String {
    return try {
      val cm = reactCtx.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
      val net = cm.activeNetwork ?: return "none"
      val caps = cm.getNetworkCapabilities(net) ?: return "other"
      when {
        caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) -> "wifi"
        caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> "cellular"
        caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) -> "ethernet"
        else -> "other"
      }
    } catch (_: Throwable) {
      "other"
    }
  }

  private fun emitConnection() {
    if (!reactCtx.hasActiveReactInstance()) return
    val map = Arguments.createMap().apply { putString("type", detectConnectionType()) }
    reactCtx
      .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
      .emit("kanzheConnection", map)
  }

  @ReactMethod
  fun getConnectionType(promise: Promise) {
    try {
      promise.resolve(detectConnectionType())
    } catch (_: Throwable) {
      promise.resolve("other")
    }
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
    val sessionId = KanzhePlaybackService.playbackSessionId()
    if (sessionId == 0) return
    try {
      if (reverbSessionId != sessionId) {
        try { presetReverb?.release() } catch (_: Throwable) {}
        presetReverb = null
        reverbSessionId = sessionId
      }
      val rev = presetReverb ?: PresetReverb(0, sessionId).also { presetReverb = it }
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
    // ExoPlayer may only be touched on the main thread, and this method is
    // invoked on the native-modules thread (accessing it here crashed the app
    // with "Player is accessed on the wrong thread").
    mainHandler.post {
      if (nativeEngineActive) {
        // This also runs on app boot, when the UI has no current row yet but the
        // service may still be playing what the listener hears (after a swipe).
        // Stopping there silenced the audio (STOP landed with the player in
        // state=3), so only a service with nothing playing is stopped.
        if (!KanzhePlaybackService.hasActivePlayback()) {
          KanzheWidgetProvider.saveState(reactCtx, "کانژه", "برای پخش لمس کنید", false)
          sendAudio(KanzhePlaybackService.ACTION_STOP)
          nativeEngineActive = false
        }
        return@post
      }
      KanzheWidgetProvider.saveState(reactCtx, "کانژه", "برای پخش لمس کنید", false)
      KanzheLegacyPlaybackService.stop(reactCtx)
      val nm = reactCtx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      nm.cancel(NOTIF_ID)
    }
  }

  /**
   * Diagnostic channel for release builds.
   *
   * React Native prints nothing to logcat outside `__DEV__`, so a field bug in the
   * audio path had to be guessed at from the lock-screen title. This exposes
   * `adb logcat -s KanzheDebug` to the JS layer.
   */
  @ReactMethod
  fun debugLog(message: String) {
    // Logcat is readable by anyone with adb access, and a release should not
    // narrate its internals: the bridge stays callable but writes only in dev.
    if (reactCtx.applicationInfo.flags and android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE != 0) {
      Log.i("KanzheDebug", message)
    }
  }

  @ReactMethod
  fun getAppVersionCode(promise: Promise) {
    try {
      val info = reactCtx.packageManager.getPackageInfo(reactCtx.packageName, 0)
      val code = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
        info.longVersionCode.toInt()
      } else {
        @Suppress("DEPRECATION")
        info.versionCode
      }
      promise.resolve(code)
    } catch (t: Throwable) {
      promise.resolve(0)
    }
  }

  private fun signerDigests(info: android.content.pm.PackageInfo?): Set<String> {
    if (info == null) return emptySet()
    val signatures = if (Build.VERSION.SDK_INT >= 28) {
      val signing = info.signingInfo
      signing?.apkContentsSigners ?: signing?.signingCertificateHistory ?: emptyArray()
    } else {
      @Suppress("DEPRECATION")
      info.signatures ?: emptyArray()
    }
    return signatures.map { sig ->
      val digest = java.security.MessageDigest.getInstance("SHA-256").digest(sig.toByteArray())
      digest.joinToString("") { "%02x".format(it) }
    }.toSet()
  }

  @ReactMethod
  fun installApk(fileUriOrPath: String, expectedSha256: String?, promise: Promise) {
    try {
      val cleanPath = fileUriOrPath.removePrefix("file://")
      // The path arrives from JS (and therefore from anything that can influence
      // the update URL): only an .apk inside our own storage is installable, so
      // this can never be turned into a launcher for an arbitrary file.
      val file = java.io.File(cleanPath).canonicalFile
      val roots = listOfNotNull(reactCtx.filesDir, reactCtx.cacheDir, reactCtx.getExternalFilesDir(null))
        .map { it.canonicalFile }
      val insideOwnStorage = roots.any { root -> file.path.startsWith(root.path + java.io.File.separator) }
      if (!file.name.endsWith(".apk") || !insideOwnStorage) {
        promise.reject("EPERM", "APK must be an .apk inside this app's own storage")
        return
      }
      if (!file.exists()) {
        promise.reject("ENOENT", "APK file not found")
        return
      }
      // Verify before handing a package to the system installer: same package,
      // same signing certificate as this installed app, and (when published)
      // the exact SHA-256 the release metadata announced.
      if (!expectedSha256.isNullOrBlank()) {
        val md = java.security.MessageDigest.getInstance("SHA-256")
        file.inputStream().use { input ->
          val buf = ByteArray(64 * 1024)
          while (true) {
            val n = input.read(buf)
            if (n <= 0) break
            md.update(buf, 0, n)
          }
        }
        val actual = md.digest().joinToString("") { "%02x".format(it) }
        if (!actual.equals(expectedSha256.trim(), ignoreCase = true)) {
          promise.reject("EHASH", "APK SHA-256 does not match the published release")
          return
        }
      }
      val flags = if (Build.VERSION.SDK_INT >= 28) PackageManager.GET_SIGNING_CERTIFICATES else {
        @Suppress("DEPRECATION")
        PackageManager.GET_SIGNATURES
      }
      val archiveInfo = reactCtx.packageManager.getPackageArchiveInfo(file.absolutePath, flags)
      if (archiveInfo == null || archiveInfo.packageName != reactCtx.packageName) {
        promise.reject("EPACKAGE", "APK package does not match this app")
        return
      }
      val selfInfo = reactCtx.packageManager.getPackageInfo(reactCtx.packageName, flags)
      val archiveSigners = signerDigests(archiveInfo)
      val selfSigners = signerDigests(selfInfo)
      if (archiveSigners.isEmpty() || selfSigners.isEmpty() || archiveSigners != selfSigners) {
        promise.reject("ESIGNER", "APK signer does not match this app's signing certificate")
        return
      }
      val uri = FileProvider.getUriForFile(reactCtx, "${reactCtx.packageName}.fileprovider", file)
      val intent = Intent(Intent.ACTION_VIEW).apply {
        setDataAndType(uri, "application/vnd.android.package-archive")
        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      }
      reactCtx.startActivity(intent)
      promise.resolve(true)
    } catch (t: Throwable) {
      promise.reject("EINSTALL", t.message ?: "Failed to launch APK installer", t)
    }
  }

  override fun invalidate() {
    super.invalidate()
    if (activeInstance === this) activeInstance = null
    KanzheLegacyPlaybackService.stop(reactCtx)
    executor.shutdownNow()
    if (receiverRegistered) {
      try { reactCtx.unregisterReceiver(actionReceiver) } catch (_: Throwable) {}
      receiverRegistered = false
    }
    // The equaliser belongs to the playback service; releasing it here would
    // kill the effect for the still-running player.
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
    networkCallback?.let { cb ->
      try {
        val cm = reactCtx.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
        cm.unregisterNetworkCallback(cb)
      } catch (_: Throwable) {}
    }
    networkCallback = null
    mediaSession?.release()
    mediaSession = null
  }

  /* ── Native playback engine (MediaSessionService) ─────────────────────────
   * The JS side calls these instead of expo-av on Android. The service owns the
   * player, so closing the app no longer takes the audio with it.
   */

  private fun sendAudio(action: String, configure: (Intent) -> Unit = {}): Boolean {
    return try {
      val intent = Intent(reactCtx, KanzhePlaybackService::class.java).apply {
        this.action = action
        configure(this)
      }
      // NOT startForegroundService: MediaSessionService promotes itself to
      // foreground when playback actually starts. Asking the platform for a
      // foreground service up front makes it demand `startForeground()` within
      // five seconds, and a track that has not started buffering yet cannot
      // satisfy that — the process is killed with a RemoteServiceException.
      reactCtx.startService(KanzhePlaybackService.authorizeControl(intent))
      true
    } catch (_: Throwable) {
      false
    }
  }

  @ReactMethod
  fun audioPlay(url: String, title: String, artist: String, artwork: String?, positionMs: Double, shouldPlay: Boolean, trackId: String, promise: Promise) {
    ensureNotificationPermission()
    val ok = sendAudio(KanzhePlaybackService.ACTION_PLAY) {
      it.putExtra(KanzhePlaybackService.EXTRA_URL, url)
      it.putExtra(KanzhePlaybackService.EXTRA_TITLE, title)
      it.putExtra(KanzhePlaybackService.EXTRA_ARTIST, artist)
      if (!artwork.isNullOrBlank()) it.putExtra(KanzhePlaybackService.EXTRA_ARTWORK, artwork)
      it.putExtra(KanzhePlaybackService.EXTRA_POSITION, positionMs.toLong())
      it.putExtra(KanzhePlaybackService.EXTRA_SHOULD_PLAY, shouldPlay)
      it.putExtra(KanzhePlaybackService.EXTRA_TRACK_ID, trackId)
    }
    if (ok) {
      // Hand the session over exactly once: the expo-av notification and media
      // session would otherwise stay on screen, stale, next to the service's own.
      nativeEngineActive = true
      try { mediaSession?.release() } catch (_: Throwable) {}
      mediaSession = null
      KanzheLegacyPlaybackService.stop(reactCtx)
      try {
        val nm = reactCtx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        nm.cancel(NOTIF_ID)
      } catch (_: Throwable) {}
    }
    promise.resolve(ok)
  }

  @ReactMethod
  fun audioPlayQueue(queue: String, positionMs: Double, shouldPlay: Boolean, promise: Promise) {
    if (queue.length > 500_000 || !positionMs.isFinite()) { promise.resolve(false); return }
    ensureNotificationPermission()
    val ok = sendAudio(KanzhePlaybackService.ACTION_QUEUE) {
      it.putExtra(KanzhePlaybackService.EXTRA_QUEUE, queue)
      it.putExtra(KanzhePlaybackService.EXTRA_POSITION, positionMs.toLong())
      it.putExtra(KanzhePlaybackService.EXTRA_SHOULD_PLAY, shouldPlay)
    }
    if (ok) {
      nativeEngineActive = true
      try { mediaSession?.release() } catch (_: Throwable) {}
      mediaSession = null
      KanzheLegacyPlaybackService.stop(reactCtx)
      try { (reactCtx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager).cancel(NOTIF_ID) } catch (_: Throwable) {}
    }
    promise.resolve(ok)
  }

  @ReactMethod
  fun audioUpdateQueue(queue: String, promise: Promise) {
    mainHandler.post { promise.resolve(KanzhePlaybackService.updateQueue(queue)) }
  }

  @ReactMethod
  fun audioState(promise: Promise) {
    mainHandler.post { promise.resolve(KanzhePlaybackService.stateSnapshot()) }
  }

  @ReactMethod
  fun audioPause(promise: Promise) { promise.resolve(sendAudio(KanzhePlaybackService.ACTION_PAUSE)) }

  @ReactMethod
  fun audioResume(promise: Promise) { promise.resolve(sendAudio(KanzhePlaybackService.ACTION_RESUME)) }

  @ReactMethod
  fun audioSeek(positionMs: Double, promise: Promise) {
    val ok = sendAudio(KanzhePlaybackService.ACTION_SEEK) {
      it.putExtra(KanzhePlaybackService.EXTRA_POSITION, positionMs.toLong())
    }
    promise.resolve(ok)
  }

  @ReactMethod
  fun audioStop(promise: Promise) { promise.resolve(sendAudio(KanzhePlaybackService.ACTION_STOP)) }

  @ReactMethod
  fun audioVolume(volume: Double, promise: Promise) {
    val ok = sendAudio(KanzhePlaybackService.ACTION_VOLUME) {
      it.putExtra(KanzhePlaybackService.EXTRA_VOLUME, volume.toFloat().coerceIn(0f, 1f))
    }
    promise.resolve(ok)
  }

  @ReactMethod
  fun audioRate(rate: Double, promise: Promise) {
    val ok = sendAudio(KanzhePlaybackService.ACTION_RATE) {
      it.putExtra(KanzhePlaybackService.EXTRA_RATE, rate.toFloat().coerceIn(0.25f, 4f))
    }
    promise.resolve(ok)
  }

  @ReactMethod
  fun audioSleepTimer(ms: Double, promise: Promise) {
    val ok = sendAudio(KanzhePlaybackService.ACTION_SLEEP) {
      it.putExtra(KanzhePlaybackService.EXTRA_SLEEP_MS, ms.toLong().coerceAtLeast(0L))
    }
    promise.resolve(ok)
  }

  /* Read-only state of the service's player, polled by JS once a second. The
   * player lives in the service, so these post to the main thread and answer
   * from the live ExoPlayer rather than from a copy that can drift. */

  @ReactMethod
  fun audioPosition(promise: Promise) {
    mainHandler.post { promise.resolve(KanzhePlaybackService.currentPositionMs().toDouble()) }
  }

  @ReactMethod
  fun audioDuration(promise: Promise) {
    mainHandler.post { promise.resolve(KanzhePlaybackService.currentDurationMs().toDouble()) }
  }

  @ReactMethod
  fun audioPlaying(promise: Promise) {
    mainHandler.post { promise.resolve(KanzhePlaybackService.isPlayingNow()) }
  }

  @ReactMethod
  fun audioBuffering(promise: Promise) {
    mainHandler.post { promise.resolve(KanzhePlaybackService.isBufferingNow()) }
  }

  @ReactMethod
  fun audioEnded(promise: Promise) {
    mainHandler.post { promise.resolve(KanzhePlaybackService.hasEnded()) }
  }

  /* The player's own error (a 429/404/timeout on the source, a decoder
   * failure). Without it a failed stream only ever shows as a media session
   * that says "Source error" while JS keeps believing it is playing. */
  @ReactMethod
  fun audioError(promise: Promise) {
    mainHandler.post { promise.resolve(KanzhePlaybackService.currentError()) }
  }

  @ReactMethod
  fun audioCurrentTrackId(promise: Promise) {
    mainHandler.post { promise.resolve(KanzhePlaybackService.currentTrackId()) }
  }

  /* The real equaliser lives on the service's audio session; these only read
   * and set it. `eqInfo` answers the device's own band layout (5 bands on most
   * phones) so the UI never invents frequencies or ranges. */

  @ReactMethod
  fun eqInfo(promise: Promise) {
    mainHandler.post { promise.resolve(KanzhePlaybackService.eqInfo()) }
  }

  @ReactMethod
  fun eqSetEnabled(enabled: Boolean, promise: Promise) {
    mainHandler.post { promise.resolve(KanzhePlaybackService.eqSetEnabled(enabled)) }
  }

  @ReactMethod
  fun eqSetBand(index: Int, levelMb: Int, promise: Promise) {
    mainHandler.post { promise.resolve(KanzhePlaybackService.eqSetBand(index, levelMb)) }
  }
}

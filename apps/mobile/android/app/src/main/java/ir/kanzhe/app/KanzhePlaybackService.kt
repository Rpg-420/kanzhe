package ir.kanzhe.app

import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.media.audiofx.Equalizer
import android.os.Handler
import android.os.Looper
import android.util.Log
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.PlaybackParameters
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.datasource.DefaultDataSource
import androidx.media3.datasource.DataSource
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.session.LibraryResult
import androidx.media3.session.MediaLibraryService
import androidx.media3.session.MediaLibraryService.MediaLibrarySession
import androidx.media3.session.MediaSession
import com.google.common.collect.ImmutableList
import com.google.common.util.concurrent.Futures
import com.google.common.util.concurrent.ListenableFuture
import org.json.JSONObject

/**
 * The audio engine that outlives the UI.
 *
 * Playback used to live inside the React instance (`expo-av`), so swiping the app
 * out of recents destroyed the Activity, tore down the JS host and killed the
 * player — while the foreground service and the notification still said "playing".
 * Measured on a real device: position froze at the exact moment of the swipe and
 * `dumpsys audio` showed no player for our uid.
 *
 * A `MediaSessionService` owns an ExoPlayer in the *service*, not the Activity.
 * Android can keep it (and the media notification) alive across task removal and
 * screen lock. Process death still requires a durable restoration implementation.
 * Controls (notification, lock screen, headset buttons) talk to the same
 * session.
 *
 * The service is driven by intents so the JS bridge never has to hold a binding:
 * ACTION_PLAY carries the resolved URL and metadata, the rest are transport
 * commands. `KanzhePlayer` (Kotlin) is the single entry point the RN module calls.
 */
class KanzhePlaybackService : MediaLibraryService() {

  private var player: ExoPlayer? = null

  // Native sleep timer: owned by the service so it fires while the JS runtime is
  // suspended or the app is swiped away. The deadline is persisted so a service
  // restart restores the pending timer instead of losing it.
  private val sleepHandler = Handler(Looper.getMainLooper())
  private var sleepRunnable: Runnable? = null
  private var sleepDeadline = 0L
  private val audioPrefs by lazy { getSharedPreferences("kanzhe_audio", MODE_PRIVATE) }
  private var session: MediaLibrarySession? = null
  private var equalizer: Equalizer? = null
  private var equalizerSessionId = 0
  @Volatile private var requestCredentials = Pair("", emptyMap<String, String>())
  private var queueDefinition = ""
  private var queueRaw = ""
  private var lastPersistAt = 0L
  private var stopAfterTriggered = false
  private var networkRecovery: ConnectivityManager.NetworkCallback? = null
  private var retryWhenOnline = false

  /** Persist the live queue/current row in app-private storage for process-death recovery. */
  private fun persistQueueState() {
    val p = player ?: return
    val raw = queueRaw
    if (raw.isEmpty()) return
    val trackId = p.currentMediaItem?.mediaId ?: lastTrackId ?: ""
    audioPrefs.edit()
      .putString(KEY_QUEUE_RAW, raw)
      .putString(KEY_QUEUE_TRACK, trackId)
      .putLong(KEY_QUEUE_POS, p.currentPosition.coerceAtLeast(0L))
      .putBoolean(KEY_QUEUE_PLAYING, p.playWhenReady)
      .apply()
  }

  private fun clearPersistedQueue() {
    queueRaw = ""
    audioPrefs.edit()
      .remove(KEY_QUEUE_RAW)
      .remove(KEY_QUEUE_TRACK)
      .remove(KEY_QUEUE_POS)
      .remove(KEY_QUEUE_PLAYING)
      .apply()
  }

  private fun restorePersistedQueue(): Boolean {
    val raw = audioPrefs.getString(KEY_QUEUE_RAW, null) ?: return false
    if (raw.isBlank()) return false
    val trackId = audioPrefs.getString(KEY_QUEUE_TRACK, null)
    val position = audioPrefs.getLong(KEY_QUEUE_POS, 0L)
    val playing = audioPrefs.getBoolean(KEY_QUEUE_PLAYING, false)
    return runCatching {
      applyQueue(raw, true, position, playing, trackId)
    }.getOrElse { e ->
      Log.w(TAG, "Persisted queue restore failed: ${e.message}")
      false
    }
  }

  /**
   * The player's own audio session, created on demand.
   *
   * The session id is only known once the player has an AudioTrack (0 before
   * the first play), and an effect bound to session 0 is global -- it would
   * equalise every app's audio, not just ours. So the effect is created the
   * first time it is needed after playback started, and re-created if the
   * player ever changes session.
   */
  private fun ensureEqualizer(): Equalizer? {
    val exo = player ?: return null
    val sessionId = exo.audioSessionId
    if (sessionId == 0) return null
    equalizer?.let { eq ->
      if (equalizerSessionId == sessionId) return eq
      runCatching { eq.release() }
      equalizer = null
    }
    return try {
      Equalizer(0, sessionId).apply { enabled = false }.also {
        equalizer = it
        equalizerSessionId = sessionId
      }
    } catch (t: Throwable) {
      Log.w(TAG, "equalizer unavailable: ${t.message}")
      null
    }
  }

  /** True when Android currently has a network with internet capability. */
  private fun hasInternet(): Boolean {
    val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return true
    val caps = cm.getNetworkCapabilities(cm.activeNetwork) ?: return false
    return caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
  }

  /** A source failed while offline: resume it as soon as a network comes back. */
  private fun waitForNetworkThenRetry() {
    val p = player ?: return
    retryWhenOnline = retryWhenOnline || p.playWhenReady
    if (networkRecovery != null) return
    val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return
    val callback = object : ConnectivityManager.NetworkCallback() {
      override fun onAvailable(network: Network) {
        networkRecovery?.let { cb ->
          networkRecovery = null
          runCatching { cm.unregisterNetworkCallback(cb) }
        }
        if (!retryWhenOnline) return
        retryWhenOnline = false
        sleepHandler.postDelayed({
          val current = player ?: return@postDelayed
          if (current.playerError != null) {
            Log.i(TAG, "network restored; retrying failed source")
            current.prepare()
            current.play()
          }
        }, 500)
      }
    }
    networkRecovery = callback
    try {
      cm.registerDefaultNetworkCallback(callback)
    } catch (t: Throwable) {
      networkRecovery = null
      Log.w(TAG, "network recovery callback failed: ${t.message}")
    }
  }

  private fun clearNetworkRecovery() {
    val cb = networkRecovery ?: return
    networkRecovery = null
    retryWhenOnline = false
    runCatching {
      (getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager)?.unregisterNetworkCallback(cb)
    }
  }

  override fun onCreate() {
    super.onCreate()
    // A resolver row's first byte can take 7-15 s (yt-dlp over the EU hop) and a
    // cold origin is not much faster; media3's default 8 s read timeout turns
    // that wait into a source error. This is a background streamer, not an
    // interactive request, so it waits like a download would instead of giving up.
    val http = DataSource.Factory { OriginScopedDataSource { requestCredentials } }
    val mediaSourceFactory = DefaultMediaSourceFactory(DefaultDataSource.Factory(this, http))
    val exo = ExoPlayer.Builder(this, mediaSourceFactory).build().apply {
      setAudioAttributes(
        AudioAttributes.Builder()
          .setContentType(C.AUDIO_CONTENT_TYPE_MUSIC)
          .setUsage(C.USAGE_MEDIA)
          .build(),
        /* handleAudioFocus = */ true,
      )
      // Pausing when headphones are unplugged is expected behaviour, not a bug.
      setHandleAudioBecomingNoisy(true)
    }
    player = exo
    val savedSleep = audioPrefs.getLong(KEY_SLEEP_AT, 0L)
    if (savedSleep > 0L) {
      val remaining = savedSleep - android.os.SystemClock.elapsedRealtime()
      if (remaining > 0L) {
        sleepDeadline = savedSleep
        scheduleSleep(remaining)
      } else {
        audioPrefs.edit().remove(KEY_SLEEP_AT).apply()
      }
    }
    exo.addListener(object : Player.Listener {
      override fun onMediaItemTransition(mediaItem: MediaItem?, reason: Int) {
        lastTrackId = mediaItem?.mediaId
        persistQueueState()
      }
      override fun onPlayWhenReadyChanged(playWhenReady: Boolean, reason: Int) {
        if (!playWhenReady && reason == Player.PLAY_WHEN_READY_CHANGE_REASON_END_OF_MEDIA_ITEM) {
          stopAfterTriggered = true
          exo.setPauseAtEndOfMediaItems(false)
        }
        persistQueueState()
      }

      override fun onPlayerError(error: PlaybackException) {
        super.onPlayerError(error)
        // When the device drops offline, ExoPlayer reports a source error and
        // never retries on its own after the network returns. Keep the intended
        // play state and retry the same row once connectivity is back.
        if (!hasInternet() || error.isNetworkFailure()) {
          Log.i(TAG, "player error (${error.errorCodeName}); arming network recovery")
          waitForNetworkThenRetry()
        }
      }
    })
    // The service must stay exported for the system's media controllers
    // (notification, bluetooth, lockscreen, Assistant), which also lets ANY
    // installed app bind and drive playback. The callback closes that gap: only
    // trusted controllers, the system UI, bluetooth and our own package connect.
    val callback = object : MediaLibrarySession.Callback {
      override fun onConnect(
        session: MediaSession,
        controller: MediaSession.ControllerInfo,
      ): MediaSession.ConnectionResult {
        val pkg = controller.packageName
        // Android Auto / Assistant / system media controllers arrive as trusted
        // or as these packages; keep the allow-list for everything else.
        val allowed = controller.isTrusted || pkg == packageName ||
          pkg == "com.android.systemui" || pkg == "android" ||
          pkg == "com.google.android.bluetooth" || pkg.startsWith("com.google.android.projection") ||
          pkg == "com.google.android.gms"
        return if (allowed) super.onConnect(session, controller) else MediaSession.ConnectionResult.reject()
      }

      override fun onGetLibraryRoot(
        session: MediaLibrarySession,
        browser: MediaSession.ControllerInfo,
        params: MediaLibraryService.LibraryParams?,
      ): ListenableFuture<LibraryResult<MediaItem>> {
        val root = MediaItem.Builder()
          .setMediaId("kanzhe_root")
          .setMediaMetadata(
            MediaMetadata.Builder()
              .setTitle("Kanzhe Radio")
              .setIsBrowsable(true)
              .setIsPlayable(false)
              .build()
          )
          .build()
        return Futures.immediateFuture(LibraryResult.ofItem(root, params))
      }

      override fun onGetChildren(
        session: MediaLibrarySession,
        browser: MediaSession.ControllerInfo,
        parentId: String,
        page: Int,
        pageSize: Int,
        params: MediaLibraryService.LibraryParams?,
      ): ListenableFuture<LibraryResult<ImmutableList<MediaItem>>> {
        // Expose the current playing queue as the browsable folder; Android Auto
        // can pick any item and start playback immediately.
        val items = if (parentId == "kanzhe_root") {
          val p = player
          if (p != null) (0 until p.mediaItemCount).map { p.getMediaItemAt(it) } else emptyList()
        } else emptyList()
        val paged = items.drop(page * pageSize).take(pageSize)
        return Futures.immediateFuture(LibraryResult.ofItemList(ImmutableList.copyOf(paged), params))
      }

    }
    session = MediaLibrarySession.Builder(this, exo, callback)
      .setSessionActivity(openAppIntent())
      .build()
    // Register the session with the service's notification manager. Media3 only
    // builds the media notification (and therefore promotes the service to
    // foreground) for a session it knows about; addSession() connects the
    // manager's own controller, which is what makes shouldShowNotification()
    // true. Without it the process stays a cached process (adj 1001) and Android
    // kills it the instant the task is swiped away -- measured on the device as
    // "Killing ... (adj 1001): remove task" while audio was playing.
    addSession(session!!)
    instance = this
  }

  override fun onGetSession(controllerInfo: MediaSession.ControllerInfo): MediaLibrarySession? = session

  /**
   * Swiping the task away must not stop the audio; only an empty or paused player
   * has nothing left to protect, so it is allowed to shut the service down.
   */
  override fun onTaskRemoved(rootIntent: Intent?) {
    val p = player
    if (p == null || p.mediaItemCount == 0 || !p.playWhenReady) {
      stopSelf()
    }
  }

  fun setSleepTimer(ms: Long) {
    sleepRunnable?.let { sleepHandler.removeCallbacks(it) }
    sleepRunnable = null
    sleepDeadline = 0L
    if (ms <= 0L) {
      audioPrefs.edit().remove(KEY_SLEEP_AT).apply()
      return
    }
    val deadline = android.os.SystemClock.elapsedRealtime() + ms
    sleepDeadline = deadline
    audioPrefs.edit().putLong(KEY_SLEEP_AT, deadline).apply()
    scheduleSleep(ms)
  }

  private fun scheduleSleep(delayMs: Long) {
    val runnable = Runnable {
      sleepRunnable = null
      sleepDeadline = 0L
      audioPrefs.edit().remove(KEY_SLEEP_AT).apply()
      player?.pause()
    }
    sleepRunnable = runnable
    sleepHandler.postDelayed(runnable, delayMs.coerceAtLeast(0L))
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    // MediaSessionService owns foregrounding: without this call the platform sees
    // `startForegroundService()` and no `startForeground()` and kills the process.
    val custom = intent?.action?.startsWith("ir.kanzhe.app.audio.") == true
    if (custom && intent?.getStringExtra(EXTRA_CONTROL_TOKEN) != controlToken) return START_NOT_STICKY
    val handled = super.onStartCommand(intent, flags, startId)
    Log.i(TAG, "cmd=${intent?.action} state=${player?.playbackState}")
    // Sticky restart after process death: the system invokes us with a null intent.
    if (intent == null && queueRaw.isEmpty()) {
      if (restorePersistedQueue()) Log.i(TAG, "Restored persisted queue after process death")
    }
    when (intent?.action) {
      ACTION_QUEUE -> runCatching {
        applyQueue(intent.getStringExtra(EXTRA_QUEUE) ?: "", true,
          intent.getLongExtra(EXTRA_POSITION, 0L), intent.getBooleanExtra(EXTRA_SHOULD_PLAY, false))
      }.onFailure { Log.w(TAG, "Invalid playback queue") }
      ACTION_PLAY -> {
        val url = intent.getStringExtra(EXTRA_URL)
        if (!url.isNullOrBlank() && android.net.Uri.parse(url).scheme?.lowercase() in setOf("https", "http", "file", "content")) {
          play(
            url = url,
            title = intent.getStringExtra(EXTRA_TITLE) ?: "",
            artist = intent.getStringExtra(EXTRA_ARTIST) ?: "",
            artwork = intent.getStringExtra(EXTRA_ARTWORK),
            positionMs = intent.getLongExtra(EXTRA_POSITION, 0L),
            // A paused listener who advances the queue must not get audio started
            // behind their back, so the play intent carries the engine's intent.
            shouldPlay = intent.getBooleanExtra(EXTRA_SHOULD_PLAY, true),
            trackId = intent.getStringExtra(EXTRA_TRACK_ID),
          )
        }
      }
      ACTION_PAUSE -> player?.pause()
      ACTION_RESUME -> player?.let { p ->
        if (p.playbackState == Player.STATE_ENDED) p.seekTo(p.currentMediaItemIndex, 0L)
        p.play()
      }
      ACTION_SEEK -> player?.seekTo(intent.getLongExtra(EXTRA_POSITION, 0L).coerceAtLeast(0L))
      ACTION_VOLUME -> intent.getFloatExtra(EXTRA_VOLUME, 1f).let { if (it.isFinite()) player?.volume = it.coerceIn(0f, 1f) }
      ACTION_RATE -> intent.getFloatExtra(EXTRA_RATE, 1f).let { if (it.isFinite() && it in 0.25f..4f) player?.playbackParameters = PlaybackParameters(it) }
      ACTION_SLEEP -> setSleepTimer(intent.getLongExtra(EXTRA_SLEEP_MS, 0L))
      ACTION_STOP -> {
        player?.stop()
        player?.clearMediaItems()
        requestCredentials = Pair("", emptyMap())
        queueDefinition = ""
        clearPersistedQueue()
        lastTrackId = null
        setSleepTimer(0L)
        stopSelf()
      }
    }
    // Queue survives both JS teardown and process death (app-private prefs).
    if (custom || intent == null) return if (queueRaw.isNotEmpty()) START_STICKY else START_NOT_STICKY
    return handled
  }

  /** Queue/credentials stay in the service; system controllers need no JS. */
  private fun applyQueue(raw: String, select: Boolean, positionMs: Long = 0L, shouldPlay: Boolean = false, selectTrackId: String? = null): Boolean {
    val p = player ?: return false
    if (raw.length > 500_000) return false
    val payload = JSONObject(raw)
    val rows = payload.getJSONArray("items")
    if (rows.length() == 0) return false
    val payloadIndex = payload.getInt("index")
    if (payloadIndex !in 0 until rows.length()) return false
    val items = (0 until rows.length()).map { i ->
      val row = rows.getJSONObject(i)
      val uri = android.net.Uri.parse(row.getString("uri"))
      require(uri.scheme?.lowercase() in setOf("https", "http", "file", "content"))
      require(!row.getString("id").isBlank())
      val metadata = MediaMetadata.Builder().setTitle(row.optString("title")).setArtist(row.optString("artist"))
      row.optString("artwork").takeIf { it.isNotBlank() && it != "null" }?.let { metadata.setArtworkUri(android.net.Uri.parse(it)) }
      MediaItem.Builder().setMediaId(row.getString("id")).setUri(uri).setMediaMetadata(metadata.build()).build()
    }
    val selectedFromId = if (selectTrackId != null) items.indexOfFirst { it.mediaId == selectTrackId } else -1
    val selected = if (selectedFromId >= 0) selectedFromId else payloadIndex
    val headers = payload.optJSONObject("headers")
    val values = mutableMapOf<String, String>()
    headers?.let { source ->
      source.keys().forEach { key ->
        if (key.lowercase() in setOf("authorization", "x-profile-id")) values[key] = source.getString(key)
      }
    }
    requestCredentials = Pair(payload.optString("apiOrigin"), values.toMap())
    val currentId = p.currentMediaItem?.mediaId
    val existingIndex = items.indexOfFirst { it.mediaId == currentId }
    // Updating future rows/repeat must not seek or revive a remotely paused item.
    val keepCurrent = existingIndex >= 0 && (!select || currentId == items[selected].mediaId) && p.playbackState != Player.STATE_ENDED
    val definition = rows.toString()
    if (definition != queueDefinition || p.mediaItemCount == 0) {
      val at = if (keepCurrent) existingIndex else selected
      val position = if (keepCurrent) p.currentPosition else positionMs.coerceAtLeast(0L)
      val wasPlaying = if (keepCurrent || !select) p.playWhenReady else shouldPlay
      val factory = DefaultMediaSourceFactory(DefaultDataSource.Factory(this,
        DataSource.Factory { OriginScopedDataSource { requestCredentials } }))
      p.setMediaSources(items.map { factory.createMediaSource(it) }, at, position)
      p.prepare()
      p.playWhenReady = wasPlaying
    } else if (select && !keepCurrent) {
      p.seekTo(selected, positionMs.coerceAtLeast(0L))
      if (p.playbackState == Player.STATE_ENDED || p.playbackState == Player.STATE_IDLE) p.prepare()
      p.playWhenReady = shouldPlay
    }
    p.repeatMode = when (payload.optString("repeat")) { "all" -> Player.REPEAT_MODE_ALL; "one" -> Player.REPEAT_MODE_ONE; else -> Player.REPEAT_MODE_OFF }
    p.shuffleModeEnabled = payload.optBoolean("shuffle")
    val stopAfter = payload.optBoolean("stopAfterTrack")
    p.setPauseAtEndOfMediaItems(stopAfter)
    if (!stopAfter) stopAfterTriggered = false
    lastTrackId = p.currentMediaItem?.mediaId ?: lastTrackId
    queueDefinition = definition
    queueRaw = raw
    persistQueueState()
    return true
  }

  private fun play(
    url: String,
    title: String,
    artist: String,
    artwork: String?,
    positionMs: Long,
    shouldPlay: Boolean,
    trackId: String? = null,
  ) {
    val p = player ?: return
    // Reopening the app while the service kept playing hands the loader the SAME
    // row it already holds. Resetting the item there restarts the song and cuts
    // the audio the listener is hearing, so an identical URI only resumes: the
    // service's position is authoritative, the restored one can be stale.
    val currentUri = p.currentMediaItem?.localConfiguration?.uri?.toString()
    // Same row, different URL is the normal case on boot: stream routing
    // (CDN vs origin) is re-resolved per app start, so comparing URIs alone
    // misses the track the listener hears and resets it.
    val sameTrack = trackId != null && trackId == lastTrackId
    Log.i(TAG, "play state=${p.playbackState} shouldPlay=$shouldPlay")
    if ((sameTrack || currentUri == url) && p.playbackState != Player.STATE_ENDED) {
      if (trackId != null) lastTrackId = trackId
      // Never pause here. This handoff runs on app boot too, where the restored
      // snapshot can say "paused" while the service is audibly playing; pausing
      // on that stale intent is exactly what cut the sound on reopen. A real
      // pause is a user action and goes through ACTION_PAUSE.
      if (shouldPlay) p.play()
      return
    }
    // A restore hand-off can name a row older than the item the service plays
    // (the queue snapshot lags). Replacing audible playback with a paused load
    // cut the sound and restarted it at 0, so a paused hand-off for another row
    // is ignored while this one is actually playing.
    if (!shouldPlay && p.mediaItemCount > 0 && p.playWhenReady && p.playbackState == Player.STATE_READY) {
      Log.i(TAG, "ignore paused handoff while playing: asked=$trackId current=$lastTrackId")
      return
    }
    lastTrackId = trackId
    val metadata = MediaMetadata.Builder()
      .setTitle(title)
      .setArtist(artist)
      .apply { if (!artwork.isNullOrBlank()) setArtworkUri(android.net.Uri.parse(artwork)) }
      .build()
    val item = MediaItem.Builder()
      .setMediaId(trackId ?: "")
      .setUri(url)
      .setMediaMetadata(metadata)
      .build()
    p.setMediaItem(item)
    p.prepare()
    if (positionMs > 0) p.seekTo(positionMs)
    if (shouldPlay) p.play()
  }

  private fun openAppIntent(): PendingIntent {
    val launch = packageManager.getLaunchIntentForPackage(packageName)
      ?: Intent(this, MainActivity::class.java)
    return PendingIntent.getActivity(
      this,
      0,
      launch,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
  }

  override fun onDestroy() {
    sleepRunnable?.let { sleepHandler.removeCallbacks(it) }
    sleepRunnable = null
    if (instance === this) instance = null
    clearNetworkRecovery()
    equalizer?.release()
    equalizer = null
    val s = session
    if (s != null) {
      try { if (isSessionAdded(s)) removeSession(s) } catch (_: Throwable) {}
    }
    session?.release()
    player?.release()
    session = null
    player = null
    super.onDestroy()
  }

  companion object {
    private val controlToken = java.util.UUID.randomUUID().toString()
    private const val EXTRA_CONTROL_TOKEN = "privateControlToken"
    private const val KEY_QUEUE_RAW = "queue_raw"
    private const val KEY_QUEUE_TRACK = "queue_track"
    private const val KEY_QUEUE_POS = "queue_position"
    private const val KEY_QUEUE_PLAYING = "queue_playing"
    /** Process-private capability; never persisted, logged or exported to JavaScript. */
    fun authorizeControl(intent: Intent): Intent = intent.putExtra(EXTRA_CONTROL_TOKEN, controlToken)
    const val TAG = "KanzhePlay"
    const val ACTION_PLAY = "ir.kanzhe.app.audio.PLAY"
    const val ACTION_QUEUE = "ir.kanzhe.app.audio.QUEUE"
    const val EXTRA_QUEUE = "queue"
    const val ACTION_PAUSE = "ir.kanzhe.app.audio.PAUSE"
    const val ACTION_RESUME = "ir.kanzhe.app.audio.RESUME"
    const val ACTION_SEEK = "ir.kanzhe.app.audio.SEEK"
    const val ACTION_STOP = "ir.kanzhe.app.audio.STOP"
    const val ACTION_VOLUME = "ir.kanzhe.app.audio.VOLUME"
    const val ACTION_RATE = "ir.kanzhe.app.audio.RATE"
    const val ACTION_SLEEP = "ir.kanzhe.app.audio.SLEEP"
    const val EXTRA_SLEEP_MS = "sleepMs"
    private const val KEY_SLEEP_AT = "sleep_at_elapsed"
    const val EXTRA_URL = "url"
    const val EXTRA_TITLE = "title"
    const val EXTRA_ARTIST = "artist"
    const val EXTRA_ARTWORK = "artwork"
    const val EXTRA_POSITION = "position"
    const val EXTRA_SHOULD_PLAY = "shouldPlay"
    const val EXTRA_TRACK_ID = "trackId"
    const val EXTRA_VOLUME = "volume"
    const val EXTRA_RATE = "rate"

    /**
     * The live service, for read-only state queries from the RN module.
     *
     * The player is owned by the service, so its position, duration and state
     * can only be read while the service exists. ExoPlayer is single-threaded:
     * every reader must run on the main thread (KanzheMediaModule posts there).
     */
    @Volatile
    private var instance: KanzhePlaybackService? = null

    private val mainHandler = Handler(Looper.getMainLooper())

    /**
     * Media3 players are single-threaded: they may only be touched on the
     * thread that built them, which is the main thread. React Native calls the
     * module's methods on its native-modules queue, so an accessor read there
     * crashed the app ("Player is accessed on the wrong thread", measured on a
     * real device from setEqualizerBands). Every reader hops to main and waits;
     * the 2 s ceiling makes a wedged main thread degrade to a default instead
     * of hanging the JS thread.
     */
    private fun <T> onMain(block: () -> T?): T? {
      if (Looper.myLooper() == Looper.getMainLooper()) return block()
      var result: T? = null
      val latch = java.util.concurrent.CountDownLatch(1)
      mainHandler.post {
        result = block()
        latch.countDown()
      }
      if (!latch.await(2, java.util.concurrent.TimeUnit.SECONDS)) return null
      return result
    }

    fun currentPositionMs(): Long = onMain { instance?.player?.currentPosition } ?: 0L
    fun currentDurationMs(): Long = onMain { instance?.player?.duration } ?: 0L
    fun isPlayingNow(): Boolean = onMain { instance?.player?.isPlaying } ?: false
    /** True while the player has nothing to play yet (a slow first byte). */
    fun isBufferingNow(): Boolean = onMain { instance?.player?.playbackState == Player.STATE_BUFFERING } ?: false
    fun hasEnded(): Boolean = onMain { instance?.player?.playbackState == Player.STATE_ENDED } ?: false

    /**
     * The playback session id, for effects the legacy module bridge creates.
     *
     * 0 means "no session yet" and every AudioEffect constructor treats it as
     * the GLOBAL session -- an effect there changes every app's audio, not ours.
     * Callers must treat 0 as "not available" and do nothing.
     */
    fun playbackSessionId(): Int = onMain { instance?.player?.audioSessionId } ?: 0

    /** The service's own equaliser (never a session-0 one), or null before playback. */
    fun playbackEqualizer(): Equalizer? = onMain { instance?.ensureEqualizer() }
    fun currentError(): String? = onMain {
      instance?.player?.playerError?.let { err ->
        if (err.isNetworkFailure()) "NETWORK" else err.message ?: err.errorCodeName
      }
    }
    /** The row the service holds right now; null when nothing was ever handed over. */
    @Volatile
    private var lastTrackId: String? = null
    fun currentTrackId(): String? = onMain { instance?.player?.currentMediaItem?.mediaId?.takeIf { it.isNotBlank() } }
    fun updateQueue(raw: String): Boolean = onMain {
      runCatching { instance?.applyQueue(raw, false) ?: false }.getOrDefault(false)
    } ?: false
    fun stateSnapshot(): String? = onMain {
      val service = instance ?: return@onMain null
      val p = service.player ?: return@onMain null
      val now = android.os.SystemClock.elapsedRealtime()
      if (now - service.lastPersistAt >= 5000L) {
        service.lastPersistAt = now
        service.persistQueueState()
      }
      JSONObject().put("trackId", p.currentMediaItem?.mediaId).put("positionMs", p.currentPosition)
        .put("durationMs", p.duration.coerceAtLeast(0L)).put("playing", p.isPlaying)
        .put("playWhenReady", p.playWhenReady).put("buffering", p.playbackState == Player.STATE_BUFFERING)
        .put("ended", p.playbackState == Player.STATE_ENDED).put("stopAfterTriggered", service.stopAfterTriggered)
        .put("error", p.playerError?.let { err -> if (err.isNetworkFailure()) "NETWORK" else err.errorCodeName }).toString()
    }
    /** True while the service holds a track that is meant to be audible. */
    fun hasActivePlayback(): Boolean = onMain {
      val p = instance?.player ?: return@onMain false
      p.mediaItemCount > 0 && p.playWhenReady
    } ?: false

    /**
     * The equaliser as `enabled|bands|minMb|maxMb|freqHz:levelMb;…`, or null when
     * the device has no effect on this session. Millibels are the platform's own
     * unit (100 mb = 1 dB); the UI converts.
     *
     * Every call can throw after an audio-server restart (the effect handle goes
     * stale), so a failure reads as "unavailable" instead of crashing the app.
     */
    fun eqInfo(): String? = onMain {
      val eq = instance?.ensureEqualizer() ?: return@onMain null
      runCatching {
        val range = eq.bandLevelRange
        val bands = (0 until eq.numberOfBands).map { i ->
          val band = i.toShort()
          "${eq.getCenterFreq(band) / 1000}:${eq.getBandLevel(band)}"
        }
        "${if (eq.enabled) 1 else 0}|${eq.numberOfBands}|${range[0]}|${range[1]}|${bands.joinToString(";")}"
      }.getOrNull()
    }

    fun eqSetEnabled(on: Boolean): Boolean = onMain {
      val eq = instance?.ensureEqualizer() ?: return@onMain false
      runCatching {
        eq.enabled = on
        true
      }.getOrDefault(false)
    } ?: false

    fun eqSetBand(index: Int, levelMb: Int): Boolean = onMain {
      val eq = instance?.ensureEqualizer() ?: return@onMain false
      runCatching {
        if (index < 0 || index >= eq.numberOfBands) return@runCatching false
        eq.setBandLevel(index.toShort(), levelMb.toShort())
        true
      }.getOrDefault(false)
    } ?: false
  }
}


/** Walk the cause chain so socket/DNS failures wrapped in PlayerException count. */
private fun PlaybackException.causeChain(): Sequence<Throwable> = generateSequence<Throwable>(this) { it.cause }

private fun PlaybackException.isNetworkFailure(): Boolean =
  errorCode == PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_FAILED ||
    errorCode == PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT ||
    errorCode == PlaybackException.ERROR_CODE_IO_UNSPECIFIED ||
    causeChain().any { it is java.io.IOException }

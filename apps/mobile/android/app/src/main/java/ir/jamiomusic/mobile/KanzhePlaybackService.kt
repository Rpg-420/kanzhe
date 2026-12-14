package ir.jamiomusic.mobile

import android.app.PendingIntent
import android.content.Intent
import android.media.audiofx.Equalizer
import android.os.Handler
import android.os.Looper
import android.util.Log
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.PlaybackParameters
import androidx.media3.common.Player
import androidx.media3.datasource.DefaultDataSource
import androidx.media3.datasource.DefaultHttpDataSource
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.session.MediaSession
import androidx.media3.session.MediaSessionService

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
 * Android keeps it (and the media notification) alive across a task removal, a
 * screen lock and even a low-memory process reclaim, so the stream simply keeps
 * running. Controls (notification, lock screen, headset buttons) talk to the same
 * session.
 *
 * The service is driven by intents so the JS bridge never has to hold a binding:
 * ACTION_PLAY carries the resolved URL and metadata, the rest are transport
 * commands. `KanzhePlayer` (Kotlin) is the single entry point the RN module calls.
 */
class KanzhePlaybackService : MediaSessionService() {

  private var player: ExoPlayer? = null
  private var session: MediaSession? = null
  private var equalizer: Equalizer? = null
  private var equalizerSessionId = 0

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

  override fun onCreate() {
    super.onCreate()
    // A resolver row's first byte can take 7-15 s (yt-dlp over the EU hop) and a
    // cold origin is not much faster; media3's default 8 s read timeout turns
    // that wait into a source error. This is a background streamer, not an
    // interactive request, so it waits like a download would instead of giving up.
    val http = DefaultHttpDataSource.Factory()
      .setConnectTimeoutMs(15_000)
      .setReadTimeoutMs(30_000)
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
    // The service must stay exported for the system's media controllers
    // (notification, bluetooth, lockscreen, Assistant), which also lets ANY
    // installed app bind and drive playback. The callback closes that gap: only
    // trusted controllers, the system UI, bluetooth and our own package connect.
    val callback = object : MediaSession.Callback {
      override fun onConnect(
        session: MediaSession,
        controller: MediaSession.ControllerInfo,
      ): MediaSession.ConnectionResult {
        val pkg = controller.packageName
        val allowed = controller.isTrusted || pkg == packageName ||
          pkg == "com.android.systemui" || pkg == "android" ||
          pkg == "com.google.android.bluetooth"
        return if (allowed) super.onConnect(session, controller) else MediaSession.ConnectionResult.reject()
      }
    }
    session = MediaSession.Builder(this, exo)
      .setCallback(callback)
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

  override fun onGetSession(controllerInfo: MediaSession.ControllerInfo): MediaSession? = session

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

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    // MediaSessionService owns foregrounding: without this call the platform sees
    // `startForegroundService()` and no `startForeground()` and kills the process.
    val handled = super.onStartCommand(intent, flags, startId)
    Log.i(TAG, "cmd=${intent?.action} state=${player?.playbackState}")
    when (intent?.action) {
      ACTION_PLAY -> {
        val url = intent.getStringExtra(EXTRA_URL)
        if (!url.isNullOrBlank()) {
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
      ACTION_RESUME -> player?.play()
      ACTION_SEEK -> player?.seekTo(intent.getLongExtra(EXTRA_POSITION, 0L))
      ACTION_VOLUME -> player?.volume = intent.getFloatExtra(EXTRA_VOLUME, 1f)
      ACTION_RATE -> player?.playbackParameters =
        PlaybackParameters(intent.getFloatExtra(EXTRA_RATE, 1f))
      ACTION_STOP -> {
        player?.stop()
        player?.clearMediaItems()
        lastTrackId = null
        stopSelf()
      }
    }
    // START_STICKY while something is loaded: if the OS reclaims the process under
    // memory pressure the session comes back instead of vanishing silently.
    return if ((player?.mediaItemCount ?: 0) > 0) START_STICKY else handled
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
    Log.i(TAG, "play trackId=$trackId sameUri=${currentUri == url} sameTrack=$sameTrack state=${p.playbackState} shouldPlay=$shouldPlay pos=${p.currentPosition} url=${url.take(90)}")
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
    if (instance === this) instance = null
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
    const val TAG = "KanzhePlay"
    const val ACTION_PLAY = "ir.jamiomusic.mobile.audio.PLAY"
    const val ACTION_PAUSE = "ir.jamiomusic.mobile.audio.PAUSE"
    const val ACTION_RESUME = "ir.jamiomusic.mobile.audio.RESUME"
    const val ACTION_SEEK = "ir.jamiomusic.mobile.audio.SEEK"
    const val ACTION_STOP = "ir.jamiomusic.mobile.audio.STOP"
    const val ACTION_VOLUME = "ir.jamiomusic.mobile.audio.VOLUME"
    const val ACTION_RATE = "ir.jamiomusic.mobile.audio.RATE"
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
     * every reader must run on the main thread (JamioMediaModule posts there).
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
      instance?.player?.playerError?.let { err -> err.message ?: err.errorCodeName }
    }
    /** The row the service holds right now; null when nothing was ever handed over. */
    @Volatile
    private var lastTrackId: String? = null
    fun currentTrackId(): String? = lastTrackId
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

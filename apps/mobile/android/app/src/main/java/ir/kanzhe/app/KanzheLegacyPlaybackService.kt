package ir.kanzhe.app

import android.app.Notification
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.Handler
import android.os.Looper
import android.os.PowerManager

/**
 * Foreground service keeping audio playback alive when the screen turns off
 * or the app moves to the background on Android 8–15.
 */
class KanzheLegacyPlaybackService : Service() {
  private var wakeLock: PowerManager.WakeLock? = null
  private val handler = Handler(Looper.getMainLooper())
  /**
   * Last playback state we were told about. It survives a task swipe, which is
   * the only way `onTaskRemoved` can tell a playing session (keep the foreground
   * service and the wake lock) from a paused one (let it go).
   */
  @Volatile
  private var playingNow = false
  private val stopRunnable = Runnable { stopSelf() }

  private fun acquireWakeLock() {
    try {
      val wl = wakeLock ?: (getSystemService(Context.POWER_SERVICE) as PowerManager)
        .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "KanzheRadio::PlaybackWakeLock")
        .also {
          it.setReferenceCounted(false)
          wakeLock = it
        }
      if (!wl.isHeld) wl.acquire(60 * 60 * 1000L)
    } catch (_: Throwable) {}
  }

  private fun releaseWakeLock() {
    try {
      if (wakeLock?.isHeld == true) wakeLock?.release()
    } catch (_: Throwable) {}
  }
  companion object {
    const val NOTIF_ID = 4701

    /**
     * Mirrors [playingNow] for code that has no service instance — the Activity
     * asks this in `onDestroy` to decide whether the React host may be torn down.
     */
    @Volatile
    private var playingFlag = false

    /** True while audio should survive the activity going away. */
    fun isPlaying(): Boolean = playingFlag
    /**
     * How long the foreground service stays up after a pause.
     *
     * Immediately detaching on `isPlaying=false` is what froze the app at the end
     * of a track: expo-av reports the finish as a pause, the service dropped its
     * foreground state, the OS froze the JS thread, and the auto-advance — plus
     * every lock-screen button — died until the app was opened again. Ten minutes
     * keeps the session (and its wake lock) alive across that boundary while a
     * genuinely stopped player still shuts down on its own.
     */
    private const val PAUSE_GRACE_MS = 10 * 60 * 1000L
    private const val EXTRA_STOP = "stop"

    @Volatile
    private var pendingNotification: Notification? = null

    fun startOrUpdate(context: Context, notification: Notification, isPlaying: Boolean) {
      pendingNotification = notification
      val intent = Intent(context, KanzheLegacyPlaybackService::class.java).apply {
        putExtra(EXTRA_STOP, !isPlaying)
      }
      try {
        if (isPlaying && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
          context.startForegroundService(intent)
        } else {
          context.startService(intent)
        }
      } catch (_: Throwable) {
        // Fallback if OS temporarily restricts background service start
      }
    }

    fun stop(context: Context) {
      pendingNotification = null
      try {
        context.stopService(Intent(context, KanzheLegacyPlaybackService::class.java))
      } catch (_: Throwable) {}
    }
  }

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val shouldDetach = intent?.getBooleanExtra(EXTRA_STOP, false) ?: false
    playingNow = !shouldDetach
    playingFlag = playingNow
    val notif = pendingNotification
    if (notif != null) {
      try {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
          startForeground(NOTIF_ID, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK)
        } else {
          startForeground(NOTIF_ID, notif)
        }
        if (shouldDetach) {
          // Keep foreground status for the grace window, but let the CPU rest.
          releaseWakeLock()
          handler.removeCallbacks(stopRunnable)
          handler.postDelayed(stopRunnable, PAUSE_GRACE_MS)
        } else {
          handler.removeCallbacks(stopRunnable)
          acquireWakeLock()
        }
      } catch (_: Throwable) {}
    } else if (shouldDetach) {
      releaseWakeLock()
      stopSelf()
    }
    // While audio is playing the process must outlive a task swipe: STICKY also
    // brings the service back if the OS reclaims the process under memory
    // pressure. A paused/stopped player has nothing to protect, so it may die.
    return if (shouldDetach) START_NOT_STICKY else START_STICKY
  }

  /**
   * Swiping the app out of recents fires this. Historically the audio died with
   * the task because nothing here asked the OS to leave the service alone; the
   * notification (and the wake lock behind it) is exactly what keeps playback
   * alive, so a playing session returns `true` and stays.
   */
  override fun onTaskRemoved(rootIntent: Intent?) {
    if (playingNow) {
      acquireWakeLock()
      return
    }
    releaseWakeLock()
    stopSelf()
    super.onTaskRemoved(rootIntent)
  }

  override fun onDestroy() {
    handler.removeCallbacks(stopRunnable)
    releaseWakeLock()
    super.onDestroy()
  }
}

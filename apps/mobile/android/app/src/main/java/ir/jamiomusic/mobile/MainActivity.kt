package ir.jamiomusic.mobile

import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle

import com.facebook.react.ReactActivity
import com.facebook.react.ReactActivityDelegate
import com.facebook.react.defaults.DefaultNewArchitectureEntryPoint.fabricEnabled
import com.facebook.react.defaults.DefaultReactActivityDelegate

import expo.modules.ReactActivityDelegateWrapper

class MainActivity : ReactActivity() {
  /**
   * Turn an Android SEND (share text/link from another app) into our own
   * deep link so the JS layer can route it to the song-request flow.
   */
  private fun forwardShareIntent(intent: Intent?) {
    if (intent?.action != Intent.ACTION_SEND) return
    if (intent.type?.startsWith("text/") != true) return
    val shared = intent.getStringExtra(Intent.EXTRA_TEXT)?.trim()
      ?: intent.getStringExtra(Intent.EXTRA_SUBJECT)?.trim()
    if (shared.isNullOrEmpty()) return
    val clipped = shared.take(1000)
    getSharedPreferences("kanzhe_share", MODE_PRIVATE).edit().putString("pending_text", clipped).apply()
    intent.data = Uri.parse("kanzhe://share?text=" + Uri.encode(clipped))
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    forwardShareIntent(intent)
    // Set the theme to AppTheme BEFORE onCreate to support
    // coloring the background, status bar, and navigation bar.
    // This is required for expo-splash-screen.
    setTheme(R.style.AppTheme);
    super.onCreate(null)
  }

  override fun onNewIntent(intent: Intent) {
    forwardShareIntent(intent)
    super.onNewIntent(intent)
  }

  /**
   * Returns the name of the main component registered from JavaScript. This is used to schedule
   * rendering of the component.
   */
  override fun getMainComponentName(): String = "main"

  /**
   * Returns the instance of the [ReactActivityDelegate]. We use [DefaultReactActivityDelegate]
   * which allows you to enable New Architecture with a single boolean flags [fabricEnabled]
   */
  override fun createReactActivityDelegate(): ReactActivityDelegate {
    return ReactActivityDelegateWrapper(
          this,
          BuildConfig.IS_NEW_ARCHITECTURE_ENABLED,
          object : DefaultReactActivityDelegate(
              this,
              mainComponentName,
              fabricEnabled
          ){})
  }

  /**
    * Align the back button behavior with Android S
    * where moving root activities to background instead of finishing activities.
    * @see <a href="https://developer.android.com/reference/android/app/Activity#onBackPressed()">onBackPressed</a>
    */
  /**
   * Swiping the app out of recents destroys this Activity, and `ReactActivity`'s
   * default teardown destroys the React host with it — which takes expo-av's
   * player down, so the stream died while the foreground service and the
   * notification happily reported "playing".
   *
   * While audio is playing we deliberately skip that teardown: the process, the
   * JS context and the player stay alive behind the media notification. A paused
   * (or stopped) player takes the normal path, so nothing is kept alive for no
   * reason. The React host is re-attached to the next Activity in `onCreate`.
   */
  override fun onDestroy() {
    // Playback lifetime belongs to its Service, not an incomplete Activity lifecycle.
    super.onDestroy()
  }

  override fun invokeDefaultOnBackPressed() {
      if (Build.VERSION.SDK_INT <= Build.VERSION_CODES.R) {
          if (!moveTaskToBack(false)) {
              // For non-root activities, use the default implementation to finish them.
              super.invokeDefaultOnBackPressed()
          }
          return
      }

      // Use the default back button implementation on Android S
      // because it's doing more than [Activity.moveTaskToBack] in fact.
      super.invokeDefaultOnBackPressed()
  }
}

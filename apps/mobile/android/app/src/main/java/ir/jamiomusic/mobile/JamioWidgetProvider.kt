package ir.jamiomusic.mobile

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.widget.RemoteViews

class JamioWidgetProvider : AppWidgetProvider() {

  companion object {
    const val PREFS = "jamio_widget_prefs"
    const val ACTION_WIDGET_PREV = "ir.jamiomusic.mobile.WIDGET_PREV"
    const val ACTION_WIDGET_TOGGLE = "ir.jamiomusic.mobile.WIDGET_TOGGLE"
    const val ACTION_WIDGET_NEXT = "ir.jamiomusic.mobile.WIDGET_NEXT"

    @Volatile
    private var latestCover: Bitmap? = null

    fun saveState(context: Context, title: String, artist: String, isPlaying: Boolean, art: Bitmap? = null) {
      if (art != null) {
        latestCover = try {
          Bitmap.createScaledBitmap(art, 128, 128, true)
        } catch (_: Throwable) {
          art
        }
      }
      context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        .edit()
        .putString("title", title)
        .putString("artist", artist)
        .putBoolean("isPlaying", isPlaying)
        .apply()
      updateAll(context)
    }

    fun updateAll(context: Context) {
      val mgr = AppWidgetManager.getInstance(context)
      val ids = mgr.getAppWidgetIds(ComponentName(context, JamioWidgetProvider::class.java))
      if (ids.isEmpty()) return

      val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
      val title = prefs.getString("title", "جامیو موزیک") ?: "جامیو موزیک"
      val artist = prefs.getString("artist", "برای پخش لمس کنید") ?: "برای پخش لمس کنید"
      val isPlaying = prefs.getBoolean("isPlaying", false)

      for (id in ids) {
        val views = RemoteViews(context.packageName, R.layout.jamio_widget)
        val bmp = latestCover
        if (bmp != null) {
          views.setImageViewBitmap(R.id.widget_icon, bmp)
        } else {
          views.setImageViewResource(R.id.widget_icon, R.mipmap.ic_launcher)
        }
        views.setTextViewText(R.id.widget_title, title)
        views.setTextViewText(
          R.id.widget_artist,
          if (isPlaying) "▶ $artist" else artist
        )
        views.setImageViewResource(
          R.id.widget_toggle,
          if (isPlaying) android.R.drawable.ic_media_pause else android.R.drawable.ic_media_play
        )

        val launch = context.packageManager.getLaunchIntentForPackage(context.packageName)
        if (launch != null) {
          val launchPi = PendingIntent.getActivity(
            context,
            10,
            launch,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
          )
          views.setOnClickPendingIntent(R.id.widget_root, launchPi)
        }

        views.setOnClickPendingIntent(R.id.widget_prev, widgetActionPi(context, ACTION_WIDGET_PREV, 11))
        views.setOnClickPendingIntent(R.id.widget_toggle, widgetActionPi(context, ACTION_WIDGET_TOGGLE, 12))
        views.setOnClickPendingIntent(R.id.widget_next, widgetActionPi(context, ACTION_WIDGET_NEXT, 13))

        mgr.updateAppWidget(id, views)
      }
    }

    private fun widgetActionPi(context: Context, action: String, reqCode: Int): PendingIntent {
      val intent = Intent(context, JamioWidgetProvider::class.java).apply {
        this.action = action
      }
      return PendingIntent.getBroadcast(
        context,
        reqCode,
        intent,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
      )
    }
  }

  override fun onUpdate(context: Context, appWidgetManager: AppWidgetManager, appWidgetIds: IntArray) {
    updateAll(context)
  }

  override fun onReceive(context: Context, intent: Intent) {
    super.onReceive(context, intent)
    when (intent.action) {
      ACTION_WIDGET_PREV -> JamioMediaModule.dispatchExternalCommand("prev")
      ACTION_WIDGET_TOGGLE -> JamioMediaModule.dispatchExternalCommand("toggle")
      ACTION_WIDGET_NEXT -> JamioMediaModule.dispatchExternalCommand("next")
    }
  }
}

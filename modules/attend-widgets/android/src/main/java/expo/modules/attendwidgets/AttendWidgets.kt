package expo.modules.attendwidgets

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.text.format.DateUtils

/** What the two widgets share. */
internal object AttendWidgets {
  /**
   * Opens Attend wherever it was left. Used when a widget has nothing to show,
   * since the screen it would otherwise open may not be there for this person.
   */
  const val APP_LINK = "attend://"

  /** Redraws every placed widget from what is stored now. */
  fun redrawAll(context: Context) {
    val manager = AppWidgetManager.getInstance(context)
    CheckInWidgetProvider.redraw(
      context,
      manager,
      manager.getAppWidgetIds(ComponentName(context, CheckInWidgetProvider::class.java))
    )
    TicketWidgetProvider.redraw(
      context,
      manager,
      manager.getAppWidgetIds(ComponentName(context, TicketWidgetProvider::class.java))
    )
  }

  /**
   * Opens one of the app's own `attend://` links in its main activity, the same
   * way a link tapped anywhere else arrives. Immutable: the launcher sends it
   * exactly as built here.
   */
  fun openLink(context: Context, url: String, requestCode: Int): PendingIntent {
    val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url))
    intent.setPackage(context.packageName)
    // Name the main activity outright when it can be found, so the tap never
    // depends on how the link would otherwise be resolved.
    val mainActivity = context.packageManager
      .getLaunchIntentForPackage(context.packageName)
      ?.component
    if (mainActivity != null) {
      intent.setComponent(mainActivity)
    }
    intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    return PendingIntent.getActivity(
      context,
      requestCode,
      intent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    )
  }

  /**
   * "As of 14 Mar, 14:32". The numbers on a widget are never live, so they
   * always carry this. The date is always part of it: a widget is only redrawn
   * when the app stores something new, so a time on its own would still read
   * as today's on the day after.
   */
  fun asOfLabel(context: Context, millis: Long): String {
    val flags =
      DateUtils.FORMAT_SHOW_DATE or DateUtils.FORMAT_SHOW_TIME or DateUtils.FORMAT_ABBREV_MONTH
    return context.getString(
      R.string.attend_widget_as_of,
      DateUtils.formatDateTime(context, millis, flags)
    )
  }
}

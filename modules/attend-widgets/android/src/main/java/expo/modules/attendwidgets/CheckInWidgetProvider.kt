package expo.modules.attendwidgets

import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.Context
import android.view.View
import android.widget.RemoteViews
import org.json.JSONObject

/**
 * The staff widget: the selected event, how many people are checked in out of
 * how many, and when those numbers were last updated. Tapping it opens the
 * scanner when it is showing counts, and otherwise just opens Attend.
 *
 * It shows the event's name and totals only. Nothing about any one participant
 * is ever sent to it.
 */
class CheckInWidgetProvider : AppWidgetProvider() {
  override fun onUpdate(
    context: Context,
    appWidgetManager: AppWidgetManager,
    appWidgetIds: IntArray
  ) {
    redraw(context, appWidgetManager, appWidgetIds)
  }

  companion object {
    private const val SCANNER_LINK = "attend://scanner"
    private const val REQUEST_CODE = 1

    internal fun redraw(context: Context, manager: AppWidgetManager, appWidgetIds: IntArray) {
      if (appWidgetIds.isEmpty()) return
      manager.updateAppWidget(appWidgetIds, buildViews(context))
    }

    private class Counts(val checkedIn: Int, val total: Int, val asOf: Long)

    /**
     * The counts, when everything needed to show them is there. They never
     * appear without the time they were taken.
     */
    private fun readCounts(checkIn: JSONObject?): Counts? {
      if (checkIn == null) return null
      if (checkIn.text("eventName") == null) return null
      val checkedIn = checkIn.whole("checkedIn") ?: return null
      val total = checkIn.whole("total") ?: return null
      val asOf = checkIn.whole("asOf") ?: return null
      if (total <= 0L || total > Int.MAX_VALUE.toLong()) return null
      if (checkedIn < 0L || checkedIn > total) return null
      if (asOf <= 0L) return null
      return Counts(checkedIn.toInt(), total.toInt(), asOf)
    }

    private fun buildViews(context: Context): RemoteViews {
      val views = RemoteViews(context.packageName, R.layout.attend_widget_check_in)

      val document = WidgetStore.load(context)
      val checkIn = document?.optJSONObject("checkIn")
      val eventName = checkIn?.text("eventName")
      val counts = readCounts(checkIn)

      // The scanner is only somewhere to go for staff with an event picked,
      // which is when there are counts. Anyone else gets the app as it is.
      views.setOnClickPendingIntent(
        android.R.id.background,
        AttendWidgets.openLink(
          context,
          if (counts != null) SCANNER_LINK else AttendWidgets.APP_LINK,
          REQUEST_CODE
        )
      )

      if (eventName != null) {
        views.setTextViewText(R.id.attend_widget_title, eventName)
        views.setViewVisibility(R.id.attend_widget_title, View.VISIBLE)
      } else {
        views.setViewVisibility(R.id.attend_widget_title, View.GONE)
      }

      if (counts != null) {
        views.setTextViewText(
          R.id.attend_widget_counts,
          context.getString(R.string.attend_widget_check_in_counts, counts.checkedIn, counts.total)
        )
        views.setProgressBar(R.id.attend_widget_progress, counts.total, counts.checkedIn, false)
        views.setTextViewText(
          R.id.attend_widget_as_of,
          AttendWidgets.asOfLabel(context, counts.asOf)
        )
        views.setViewVisibility(R.id.attend_widget_counts, View.VISIBLE)
        views.setViewVisibility(R.id.attend_widget_progress, View.VISIBLE)
        views.setViewVisibility(R.id.attend_widget_as_of, View.VISIBLE)
        views.setViewVisibility(R.id.attend_widget_message, View.GONE)
      } else {
        val message = when {
          // Nothing stored: signed out, or Attend has not been opened yet.
          document == null -> context.getString(R.string.attend_widget_check_in_signed_out)
          else -> checkIn?.text("message")
            ?: context.getString(R.string.attend_widget_check_in_empty)
        }
        views.setTextViewText(R.id.attend_widget_message, message)
        views.setViewVisibility(R.id.attend_widget_message, View.VISIBLE)
        views.setViewVisibility(R.id.attend_widget_counts, View.GONE)
        views.setViewVisibility(R.id.attend_widget_progress, View.GONE)
        views.setViewVisibility(R.id.attend_widget_as_of, View.GONE)
      }

      return views
    }
  }
}

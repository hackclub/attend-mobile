package expo.modules.attendwidgets

import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.Context
import android.view.View
import android.widget.RemoteViews
import org.json.JSONObject

/**
 * The participant widget: the signed-in person's next event, its date and
 * venue, and whether they are checked in as of when that was last known.
 * Tapping it opens their tickets, or just Attend when there is no ticket to
 * show.
 *
 * It never shows a QR code, a ticket code, or anyone's name.
 */
class TicketWidgetProvider : AppWidgetProvider() {
  override fun onUpdate(
    context: Context,
    appWidgetManager: AppWidgetManager,
    appWidgetIds: IntArray
  ) {
    redraw(context, appWidgetManager, appWidgetIds)
  }

  companion object {
    private const val TICKETS_LINK = "attend://my-tickets"
    private const val REQUEST_CODE = 2

    internal fun redraw(context: Context, manager: AppWidgetManager, appWidgetIds: IntArray) {
      if (appWidgetIds.isEmpty()) return
      manager.updateAppWidget(appWidgetIds, buildViews(context))
    }

    /**
     * The first ticket whose event has not ended. The app sends them soonest
     * first, so the widget can move on to the next one without the app running.
     */
    private fun currentTicket(tickets: JSONObject?, now: Long): JSONObject? {
      val items = tickets?.optJSONArray("items") ?: return null
      for (index in 0 until items.length()) {
        val item = items.optJSONObject(index) ?: continue
        if (item.text("eventName") == null) continue
        val expiresAt = item.whole("expiresAt") ?: 0L
        if (expiresAt <= 0L || expiresAt > now) return item
      }
      return null
    }

    private fun buildViews(context: Context): RemoteViews {
      val views = RemoteViews(context.packageName, R.layout.attend_widget_ticket)

      val tickets = WidgetStore.load(context)?.optJSONObject("tickets")
      val ticket = currentTicket(tickets, System.currentTimeMillis())
      val asOf = tickets?.whole("asOf") ?: 0L

      // With no ticket to show there may be no tickets screen to open.
      views.setOnClickPendingIntent(
        android.R.id.background,
        AttendWidgets.openLink(
          context,
          if (ticket != null) TICKETS_LINK else AttendWidgets.APP_LINK,
          REQUEST_CODE
        )
      )

      if (ticket != null) {
        val details = listOfNotNull(ticket.text("dateLabel"), ticket.text("venue"))
          .joinToString(" · ")
        // Whether someone is checked in is a snapshot too. Without the time it
        // was taken it is not shown at all.
        val status = if (asOf > 0L) ticket.text("status") else null

        views.setTextViewText(R.id.attend_widget_title, ticket.text("eventName"))
        views.setViewVisibility(R.id.attend_widget_title, View.VISIBLE)

        views.setTextViewText(R.id.attend_widget_details, details)
        views.setViewVisibility(
          R.id.attend_widget_details,
          if (details.isNotEmpty()) View.VISIBLE else View.GONE
        )

        views.setTextViewText(R.id.attend_widget_status, status)
        // The tick sits beside the words and is never the only sign.
        views.setViewVisibility(
          R.id.attend_widget_status_icon,
          if (status != null && ticket.flag("checkedIn")) View.VISIBLE else View.GONE
        )
        views.setViewVisibility(
          R.id.attend_widget_status_row,
          if (status != null) View.VISIBLE else View.GONE
        )
        views.setViewVisibility(R.id.attend_widget_message, View.GONE)
      } else {
        val message = when {
          // No ticket list stored: signed out, or tickets not opened yet.
          tickets == null -> context.getString(R.string.attend_widget_ticket_signed_out)
          else -> tickets.text("message")
            ?: context.getString(R.string.attend_widget_ticket_empty)
        }
        views.setTextViewText(R.id.attend_widget_message, message)
        views.setViewVisibility(R.id.attend_widget_message, View.VISIBLE)
        views.setViewVisibility(R.id.attend_widget_title, View.GONE)
        views.setViewVisibility(R.id.attend_widget_details, View.GONE)
        views.setViewVisibility(R.id.attend_widget_status_row, View.GONE)
      }

      if (ticket != null && asOf > 0L) {
        views.setTextViewText(R.id.attend_widget_as_of, AttendWidgets.asOfLabel(context, asOf))
        views.setViewVisibility(R.id.attend_widget_as_of, View.VISIBLE)
      } else {
        views.setViewVisibility(R.id.attend_widget_as_of, View.GONE)
      }

      return views
    }
  }
}

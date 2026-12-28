package expo.modules.attendwidgets

import android.content.Context
import android.content.SharedPreferences
import org.json.JSONException
import org.json.JSONObject

/**
 * Where the widget data lives: one JSON string, written by the app through
 * [AttendWidgetsModule] and read by the two widget providers.
 */
internal object WidgetStore {
  private const val PREFERENCES = "attend_widgets"
  private const val KEY = "payload_v1"
  private const val SCHEMA_VERSION = 1L

  fun write(context: Context, json: String): Boolean =
    preferences(context).edit().putString(KEY, json).commit()

  fun read(context: Context): String? =
    preferences(context).getString(KEY, null)

  fun clear(context: Context): Boolean =
    preferences(context).edit().remove(KEY).commit()

  /**
   * The stored document, or null when there is none, it cannot be read, or it
   * is not the version this reader understands. A newer app may have changed
   * what the fields mean, so a widget shows nothing rather than misread them.
   */
  fun load(context: Context): JSONObject? {
    val json = read(context) ?: return null
    val document = try {
      JSONObject(json)
    } catch (e: JSONException) {
      return null
    }
    return if (document.whole("v") == SCHEMA_VERSION) document else null
  }

  private fun preferences(context: Context): SharedPreferences =
    context.applicationContext.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE)
}

// The document comes from a newer or older version of the app as often as
// from this one, so nothing in it is taken for granted. Each reader below
// gives a value only when the field holds exactly that kind of value: a number
// or an object is never turned into text, nor text into a number.

/** A string field, or null when it is missing, blank, or not a string. */
internal fun JSONObject.text(key: String): String? =
  (opt(key) as? String)?.trim()?.takeIf { it.isNotEmpty() }

/** A whole-number field, or null when it is missing or anything else. */
internal fun JSONObject.whole(key: String): Long? =
  when (val value = opt(key)) {
    is Int -> value.toLong()
    is Long -> value
    else -> null
  }

/** True only when the field is the boolean `true`. */
internal fun JSONObject.flag(key: String): Boolean =
  (opt(key) as? Boolean) ?: false

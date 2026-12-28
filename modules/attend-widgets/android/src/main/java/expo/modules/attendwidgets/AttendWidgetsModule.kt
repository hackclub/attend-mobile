package expo.modules.attendwidgets

import android.content.Context
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * Stores the one JSON document the home-screen widgets draw from, and redraws
 * them when it changes. The document's shape is described in
 * src/services/widgets.ts; this module never looks inside it.
 */
class AttendWidgetsModule : Module() {
  private val context: Context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  override fun definition() = ModuleDefinition {
    Name("AttendWidgets")

    AsyncFunction("setWidgetData") { json: String ->
      if (!WidgetStore.write(context, json)) {
        throw WidgetStoreException()
      }
      AttendWidgets.redrawAll(context)
    }

    AsyncFunction<String?>("getWidgetData") {
      WidgetStore.read(context)
    }

    AsyncFunction<Unit>("clearWidgetData") {
      if (!WidgetStore.clear(context)) {
        throw WidgetStoreException()
      }
      AttendWidgets.redrawAll(context)
    }
  }
}

class WidgetStoreException :
  CodedException("The data for the Attend widgets could not be saved")

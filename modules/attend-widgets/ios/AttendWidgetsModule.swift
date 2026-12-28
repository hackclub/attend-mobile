import ExpoModulesCore
import WidgetKit

// Stores the one JSON document the home-screen widgets draw from, and asks
// WidgetKit to redraw them when it changes. The document's shape is described
// in src/services/widgets.ts; this module never looks inside it.
public class AttendWidgetsModule: Module {
    // Both values are repeated in targets/widget/WidgetData.swift, which reads
    // what this writes. The app group is an entitlement of the app and of the
    // widget extension.
    private static let suiteName = "group.com.hackclub.attend"
    private static let dataKey = "attend.widgets.v1"

    public func definition() -> ModuleDefinition {
        Name("AttendWidgets")

        AsyncFunction("setWidgetData") { (json: String) in
            guard let defaults = UserDefaults(suiteName: AttendWidgetsModule.suiteName) else {
                throw WidgetStoreUnavailableException()
            }
            defaults.set(json, forKey: AttendWidgetsModule.dataKey)
            WidgetCenter.shared.reloadAllTimelines()
        }

        AsyncFunction("getWidgetData") { () -> String? in
            return UserDefaults(suiteName: AttendWidgetsModule.suiteName)?.string(forKey: AttendWidgetsModule.dataKey)
        }

        AsyncFunction("clearWidgetData") {
            guard let defaults = UserDefaults(suiteName: AttendWidgetsModule.suiteName) else {
                throw WidgetStoreUnavailableException()
            }
            defaults.removeObject(forKey: AttendWidgetsModule.dataKey)
            WidgetCenter.shared.reloadAllTimelines()
        }
    }
}

internal final class WidgetStoreUnavailableException: Exception {
    override var reason: String {
        "The app group that Attend shares with its widgets is not available"
    }
}

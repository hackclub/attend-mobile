// The bridge to the home-screen widgets. It only moves one JSON string: what
// goes in it, and when, is decided in src/services/widgets.ts.
//
// iOS keeps the string in the app group's UserDefaults, where the WidgetKit
// extension (targets/widget) reads it. Android keeps it in SharedPreferences,
// where the AppWidgetProviders in this module's android/ folder read it.

interface AttendWidgetsModule {
  setWidgetData(json: string): Promise<void>;
  getWidgetData(): Promise<string | null>;
  clearWidgetData(): Promise<void>;
}

// Missing in Expo Go, in tests, and in a binary built before the widgets
// existed that has since received a newer update. Every call is then a no-op.
const AttendWidgets: AttendWidgetsModule | null = (() => {
  try {
    // Loaded here, not imported, so that a missing or unusable
    // expo-modules-core is caught along with a missing module.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { requireNativeModule } = require('expo-modules-core');
    return requireNativeModule('AttendWidgets');
  } catch {
    return null;
  }
})();

export function areWidgetsAvailable(): boolean {
  return AttendWidgets !== null;
}

// Replaces what the widgets show and asks the system to redraw them. Returns
// false when nothing was stored.
export async function setWidgetData(json: string): Promise<boolean> {
  if (!AttendWidgets) return false;
  try {
    await AttendWidgets.setWidgetData(json);
    return true;
  } catch (error) {
    console.warn('[Widgets] Failed to update the widgets:', error);
    return false;
  }
}

// What the widgets currently hold, or null when that is nothing. Rejects when
// the store could not be read: "nothing there" and "could not look" are
// different answers to whoever is about to write someone's data into it.
export async function getWidgetData(): Promise<string | null> {
  if (!AttendWidgets) return null;
  return (await AttendWidgets.getWidgetData()) ?? null;
}

// Removes everything, leaving the widgets on their signed-out state. Returns
// false when the data may still be there.
export async function clearWidgetData(): Promise<boolean> {
  if (!AttendWidgets) return true;
  try {
    await AttendWidgets.clearWidgetData();
    return true;
  } catch (error) {
    console.warn('[Widgets] Failed to clear the widgets:', error);
    return false;
  }
}

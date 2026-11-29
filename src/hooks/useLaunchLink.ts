import { useEffect } from 'react';
import * as Linking from 'expo-linking';

// Once per process: a sign-out and sign-in later doesn't reopen it.
let opened = false;

/**
 * Opens the attend:// link that started the app (a tapped notification, a
 * launcher shortcut) once the app can route it. Until then the session is
 * still loading, so only the sign-in screen exists and the navigation
 * container would drop the link; its getInitialURL hands it nothing for that
 * reason. This re-opens the URL through Linking, so it's handled like a link
 * that arrives while the app runs.
 *
 * expo-linking's getLinkingURL has the link whichever way it came: in the
 * launch intent, or (when Android recreates an activity the system killed in
 * the background) as a new intent delivered before JS was listening, which
 * React Native's getInitialURL misses. Other URLs (the dev client's launch
 * URL) are left alone.
 */
export function useLaunchLink(ready: boolean): void {
  useEffect(() => {
    if (!ready || opened) return;
    opened = true;
    void (async () => {
      const url = Linking.getLinkingURL() ?? (await Linking.getInitialURL());
      if (!url?.startsWith('attend://')) return;
      Linking.clearInitialURL();
      await Linking.openURL(url);
    })().catch(() => undefined);
  }, [ready]);
}

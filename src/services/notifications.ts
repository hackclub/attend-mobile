import * as Notifications from 'expo-notifications';
import * as Device from 'expo-device';
import { Platform } from 'react-native';
import { api, ApiError } from './api';
import { asyncStorage, STORAGE_KEYS } from './storage';

const EXPO_PROJECT_ID = '1eae2e71-70e1-49b2-8b6a-6aeda7e22b93';
// How long signing out waits for each thing it can't time out itself.
const SIGN_OUT_WAIT_MS = 3_000;

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowAlert: true,
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: true,
    shouldSetBadge: true,
  }),
});

// Bumped whenever a session ends, so a registration begun in it stops.
let session = 0;
let registering: Promise<boolean> | null = null;
// The last sign-out's server calls. A new registration waits for them, or
// they could take away the token it had just registered.
let signingOut: Promise<void> = Promise.resolve();

async function within<T>(ms: number, work: Promise<T>): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>(resolve => {
    timer = setTimeout(() => resolve(null), ms);
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

// The token to hand back on sign-out. Never asks for permission.
async function registeredToken(): Promise<string | null> {
  const stored = await asyncStorage.get<string>(STORAGE_KEYS.PUSH_TOKEN);
  if (stored) return stored;
  // Registered by a version of the app that didn't keep it.
  if (!Device.isDevice) return null;
  const { status } = await Notifications.getPermissionsAsync();
  if (status !== 'granted') return null;
  return (await Notifications.getExpoPushTokenAsync({ projectId: EXPO_PROJECT_ID })).data;
}

async function register(): Promise<boolean> {
  const startedIn = session;
  try {
    await signingOut;
    const token = await notificationService.registerForPushNotifications();
    if (!token || startedIn !== session) return false;

    // Before sending it: signing out has to know about it even if the answer
    // never arrives.
    await asyncStorage.set(STORAGE_KEYS.PUSH_TOKEN, token);
    if (startedIn !== session) return false;

    await api.registerPushToken(token);
    console.log('Push token registered with server');
    return true;
  } catch (error) {
    if (error instanceof ApiError && error.status === 422) {
      // Older servers refuse a token last used by another account. Nothing
      // the person using the app can do about it.
      console.warn('Push token refused by server:', error.message);
      return false;
    }
    console.error('Failed to register push token:', error);
    return false;
  }
}

async function releaseDevice(
  sessionToken: string,
  inFlight: Promise<boolean> | null
): Promise<void> {
  try {
    // Let a registration already on its way land first, so it's undone here
    // rather than arriving afterwards.
    if (inFlight) await within(SIGN_OUT_WAIT_MS, inFlight);
    const token = await within(SIGN_OUT_WAIT_MS, registeredToken());
    if (token) await api.unregisterPushToken(token, sessionToken);
    await asyncStorage.remove(STORAGE_KEYS.PUSH_TOKEN);
  } catch (error) {
    console.warn('[Logout] Could not unregister push token:', error);
  }
  try {
    // Also stops a registration slower than the wait above: from here on
    // Attend refuses anything sent in this session.
    await api.endSession(sessionToken);
  } catch (error) {
    console.warn('[Logout] Could not end the session on the server:', error);
  }
}

export const notificationService = {
  async registerForPushNotifications(): Promise<string | null> {
    if (!Device.isDevice) {
      console.log('Push notifications require a physical device');
      return null;
    }

    const { status: existingStatus } = await Notifications.getPermissionsAsync();
    let finalStatus = existingStatus;

    if (existingStatus !== 'granted') {
      const { status } = await Notifications.requestPermissionsAsync();
      finalStatus = status;
    }

    if (finalStatus !== 'granted') {
      console.log('Push notification permission not granted');
      return null;
    }

    if (Platform.OS === 'android') {
      await Notifications.setNotificationChannelAsync('default', {
        name: 'default',
        importance: Notifications.AndroidImportance.MAX,
        vibrationPattern: [0, 250, 250, 250],
        lightColor: '#EC3750',
      });
    }

    const token = await Notifications.getExpoPushTokenAsync({
      projectId: EXPO_PROJECT_ID,
    });

    return token.data;
  },

  registerTokenWithServer(): Promise<boolean> {
    if (registering) return registering;
    const current = register().finally(() => {
      if (registering === current) registering = null;
    });
    registering = current;
    return current;
  },

  /** For a session Attend has already ended: nothing left to tell it. */
  stopRegistering(): void {
    session += 1;
    registering = null;
  },

  /**
   * Stops this device's alerts for the person signing out, then ends their
   * session on the server. Best effort, never rejects, and safe to leave
   * running: it works from the session it's given, not the stored one.
   */
  signOut(sessionToken: string): Promise<void> {
    const inFlight = registering;
    this.stopRegistering();
    signingOut = releaseDevice(sessionToken, inFlight);
    return signingOut;
  },

  addNotificationReceivedListener(
    callback: (notification: Notifications.Notification) => void
  ) {
    return Notifications.addNotificationReceivedListener(callback);
  },

  addNotificationResponseListener(
    callback: (response: Notifications.NotificationResponse) => void
  ) {
    return Notifications.addNotificationResponseReceivedListener(callback);
  },
};

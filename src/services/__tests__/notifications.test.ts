import AsyncStorage from '@react-native-async-storage/async-storage';

jest.mock('react-native', () => ({ Platform: { OS: 'ios' } }));
jest.mock('expo-device', () => ({ isDevice: true }));
jest.mock('expo-notifications', () => ({
  setNotificationHandler: jest.fn(),
  getPermissionsAsync: jest.fn(),
  requestPermissionsAsync: jest.fn(),
  getExpoPushTokenAsync: jest.fn(),
}));
jest.mock('expo-secure-store', () => ({}));
jest.mock('../api', () => ({
  api: {
    registerPushToken: jest.fn(),
    unregisterPushToken: jest.fn(),
    endSession: jest.fn(),
  },
  ApiError: class ApiError extends Error {
    constructor(message: string, public status: number) { super(message); }
  },
}));

import * as Notifications from 'expo-notifications';
import { api, ApiError } from '../api';
import { notificationService } from '../notifications';
import { asyncStorage, STORAGE_KEYS } from '../storage';

const PUSH_TOKEN = 'ExponentPushToken[abc]';
const register = jest.mocked(api.registerPushToken);
const unregister = jest.mocked(api.unregisterPushToken);
const endSession = jest.mocked(api.endSession);

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

const settle = () => new Promise(resolve => setImmediate(resolve));

beforeEach(async () => {
  // Not resetAllMocks: that would empty the AsyncStorage mock too.
  jest.clearAllMocks();
  [register, unregister, endSession].forEach(mock => mock.mockReset());
  jest.spyOn(console, 'log').mockImplementation();
  jest.spyOn(console, 'warn').mockImplementation();
  await AsyncStorage.clear();
  jest.mocked(Notifications.getPermissionsAsync).mockResolvedValue({ status: 'granted' } as never);
  jest.mocked(Notifications.getExpoPushTokenAsync).mockResolvedValue({ data: PUSH_TOKEN } as never);
});

describe('registering', () => {
  it('shares one request between callers', async () => {
    expect(await Promise.all([
      notificationService.registerTokenWithServer(),
      notificationService.registerTokenWithServer(),
    ])).toEqual([true, true]);
    expect(register).toHaveBeenCalledTimes(1);
  });

  it('reports a 422 as not registered, without throwing', async () => {
    register.mockRejectedValue(new ApiError('Token has already been taken', 422));
    expect(await notificationService.registerTokenWithServer()).toBe(false);
  });
});

describe('signing out', () => {
  it('unregisters the token it registered, then ends the session', async () => {
    await notificationService.registerTokenWithServer();
    jest.mocked(Notifications.getExpoPushTokenAsync).mockClear();

    await notificationService.signOut('session-1');

    expect(unregister).toHaveBeenCalledWith(PUSH_TOKEN, 'session-1');
    expect(endSession).toHaveBeenCalledWith('session-1');
    expect(unregister.mock.invocationCallOrder[0]).toBeLessThan(endSession.mock.invocationCallOrder[0]);
    expect(Notifications.getExpoPushTokenAsync).not.toHaveBeenCalled();
    expect(await asyncStorage.get(STORAGE_KEYS.PUSH_TOKEN)).toBeNull();
  });

  it('finds a token registered before the app kept it', async () => {
    await notificationService.signOut('session-1');
    expect(unregister).toHaveBeenCalledWith(PUSH_TOKEN, 'session-1');
  });

  it('never asks for permission', async () => {
    jest.mocked(Notifications.getPermissionsAsync).mockResolvedValue({ status: 'undetermined' } as never);

    await notificationService.signOut('session-1');

    expect(Notifications.requestPermissionsAsync).not.toHaveBeenCalled();
    expect(Notifications.getExpoPushTokenAsync).not.toHaveBeenCalled();
    expect(unregister).not.toHaveBeenCalled();
    expect(endSession).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['offline', new TypeError('Network request failed')],
    ['a 404', new ApiError('Token not found', 404)],
    ['a 401', new ApiError('Unauthorized', 401)],
  ])('still finishes when the server calls fail: %s', async (_name, error) => {
    unregister.mockRejectedValue(error);
    endSession.mockRejectedValue(error);

    await expect(notificationService.signOut('session-1')).resolves.toBeUndefined();
    expect(endSession).toHaveBeenCalledTimes(1);
  });
});

describe('a registration still under way when the session ends', () => {
  it.each([
    ['signing out', () => notificationService.signOut('session-1')],
    ['the session expiring', async () => notificationService.stopRegistering()],
  ])('is dropped if it was not sent yet: %s', async (_name, end) => {
    const token = deferred<never>();
    jest.mocked(Notifications.getExpoPushTokenAsync).mockReturnValue(token.promise);
    const registering = notificationService.registerTokenWithServer();
    await settle();

    const ended = end();
    token.resolve({ data: PUSH_TOKEN } as never);

    expect(await registering).toBe(false);
    await ended;
    expect(register).not.toHaveBeenCalled();
  });

  it('is undone after it lands, if it was already sent', async () => {
    const sent = deferred<void>();
    register.mockReturnValue(sent.promise);
    void notificationService.registerTokenWithServer();
    await settle();
    expect(register).toHaveBeenCalledTimes(1);

    const signedOut = notificationService.signOut('session-1');
    await settle();
    expect(unregister).not.toHaveBeenCalled();

    sent.resolve();
    await signedOut;
    expect(unregister).toHaveBeenCalledWith(PUSH_TOKEN, 'session-1');
  });

  it('does not hold up ending the session if it never lands', async () => {
    register.mockReturnValue(new Promise(() => {}));
    void notificationService.registerTokenWithServer();
    await settle();

    jest.useFakeTimers();
    try {
      const signedOut = notificationService.signOut('session-1');
      await jest.advanceTimersByTimeAsync(3_000);
      await signedOut;
    } finally {
      jest.useRealTimers();
    }
    expect(unregister).toHaveBeenCalledTimes(1);
    expect(endSession).toHaveBeenCalledTimes(1);
  });
});

it('registers the next person only once the last sign-out is done', async () => {
  const ended = deferred<void>();
  endSession.mockReturnValue(ended.promise);
  void notificationService.signOut('session-1');
  const next = notificationService.registerTokenWithServer();
  await settle();
  expect(register).not.toHaveBeenCalled();

  ended.resolve();
  expect(await next).toBe(true);
  expect(register).toHaveBeenCalledTimes(1);
  expect(await asyncStorage.get(STORAGE_KEYS.PUSH_TOKEN)).toBe(PUSH_TOKEN);
});

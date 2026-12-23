jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn().mockResolvedValue(null),
  setItemAsync: jest.fn(),
  deleteItemAsync: jest.fn(),
}));

import { api } from '../api';
import { secureStorage } from '../storage';

const mockFetch = jest.fn();
global.fetch = mockFetch as unknown as typeof fetch;

const refusal = (status: number) => ({
  ok: false,
  status,
  text: async () => JSON.stringify({ error: 'Refused' }),
});

const onExpired = jest.fn();
let unsubscribe: () => void;

beforeEach(() => {
  mockFetch.mockReset();
  onExpired.mockReset();
  unsubscribe = api.onSessionExpired(onExpired);
});

afterEach(() => unsubscribe());

describe('api.onSessionExpired', () => {
  it('fires once for a burst of 401s, and each request still fails', async () => {
    await secureStorage.setToken('burst');
    mockFetch.mockResolvedValue(refusal(401));

    const results = await Promise.allSettled([
      api.getEvents(),
      api.getScanContexts('evt-1'),
      api.registerPushToken('push-token'),
    ]);

    expect(results.map(result => result.status)).toEqual(['rejected', 'rejected', 'rejected']);
    expect(onExpired).toHaveBeenCalledTimes(1);
  });

  it('fires again for the next session', async () => {
    mockFetch.mockResolvedValue(refusal(401));
    await secureStorage.setToken('first');
    await expect(api.getEvents()).rejects.toMatchObject({ status: 401 });
    await secureStorage.setToken('second');
    await expect(api.getEvents()).rejects.toMatchObject({ status: 401 });

    expect(onExpired).toHaveBeenCalledTimes(2);
  });

  it.each([403, 422, 500])('ignores a %i', async status => {
    await secureStorage.setToken(`status-${status}`);
    mockFetch.mockResolvedValue(refusal(status));

    await expect(api.getEvents()).rejects.toMatchObject({ status });
    expect(onExpired).not.toHaveBeenCalled();
  });

  it('ignores a refused sign-in', async () => {
    await secureStorage.clear();
    mockFetch.mockResolvedValue(refusal(401));

    await expect(api.exchangeCodeForToken('bad-code')).rejects.toMatchObject({ status: 401 });
    expect(onExpired).not.toHaveBeenCalled();
  });

  it('acts for the session being signed out of, and ignores its refusal', async () => {
    await secureStorage.setToken('next-person');
    mockFetch.mockResolvedValue(refusal(401));

    await expect(api.unregisterPushToken('ExponentPushToken[abc]', 'leaving'))
      .rejects.toMatchObject({ status: 401 });
    await expect(api.endSession('leaving')).rejects.toMatchObject({ status: 401 });

    const calls = mockFetch.mock.calls.map(([url, options]) => [
      options.method, new URL(url).pathname, options.headers.Authorization,
    ]);
    expect(calls).toEqual([
      ['DELETE', '/api/v1/push_tokens/ExponentPushToken%5Babc%5D', 'Bearer leaving'],
      ['DELETE', '/api/v1/session', 'Bearer leaving'],
    ]);
    expect(onExpired).not.toHaveBeenCalled();
  });

  it('gives up quickly on a sign-out call that gets no answer', async () => {
    jest.useFakeTimers();
    try {
      mockFetch.mockImplementation((_url, { signal }) => new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(new Error('aborted')));
      }));
      const ending = expect(api.endSession('leaving')).rejects.toMatchObject({ status: 0 });
      await jest.advanceTimersByTimeAsync(4_000);
      await ending;
    } finally {
      jest.useRealTimers();
    }
  });

  it('ignores a late refusal of an earlier session', async () => {
    await secureStorage.setToken('old');
    let answer: (response: unknown) => void = () => {};
    const asked = new Promise<void>(resolve => {
      mockFetch.mockImplementationOnce(() => {
        resolve();
        return new Promise(done => { answer = done; });
      });
    });
    const late = api.getEvents();
    await asked;
    await secureStorage.setToken('new');
    answer(refusal(401));

    await expect(late).rejects.toMatchObject({ status: 401 });
    expect(onExpired).not.toHaveBeenCalled();
  });
});

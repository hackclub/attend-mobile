import { api } from '../api';
import { authService } from '../auth';
import { KeychainLockedError, secureStorage } from '../storage';
import type { User } from '../../types';

jest.mock('expo-web-browser', () => ({ maybeCompleteAuthSession: jest.fn() }));
jest.mock('expo-auth-session', () => {
  throw new Error('The OAuth client must not load to restore a session');
});
jest.mock('../storage', () => {
  class KeychainLockedError extends Error {}
  return {
    KeychainLockedError,
    secureStorage: {
      getToken: jest.fn(),
      getUser: jest.fn(),
      setUser: jest.fn().mockResolvedValue(undefined),
      clear: jest.fn().mockResolvedValue(undefined),
      upgradeKeychainAccessibility: jest.fn().mockResolvedValue(undefined),
    },
  };
});
jest.mock('../api', () => ({
  api: { validateToken: jest.fn(), getCurrentUser: jest.fn() },
}));

const user = { id: 'user-1', email: 'organizer@example.com' } as User;

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.mocked(secureStorage.getToken).mockResolvedValue('token');
  jest.mocked(secureStorage.getUser).mockResolvedValue(user);
  jest.mocked(api.validateToken).mockResolvedValue(true);
});

afterEach(() => jest.restoreAllMocks());

describe('authService.restoreSession', () => {
  it('answers from the device without waiting for Attend, and still checks the token', async () => {
    jest.mocked(api.validateToken).mockReturnValue(new Promise(() => {}));

    await expect(authService.restoreSession()).resolves.toMatchObject({ success: true, user });
    expect(api.validateToken).toHaveBeenCalledTimes(1);
  });

  it('says so once Attend has confirmed the saved session', async () => {
    const result = await authService.restoreSession();

    await expect(result.sessionCheck).resolves.toBe('confirmed');
  });

  it('leaves a refused token to the session-expired report, not a second sign-out here', async () => {
    jest.mocked(api.validateToken).mockResolvedValue(false);

    const result = await authService.restoreSession();
    expect(result).toMatchObject({ success: true, user });
    await expect(result.sessionCheck).resolves.toBe('refused');
    expect(secureStorage.clear).not.toHaveBeenCalled();
  });

  it('keeps the cached session when the check cannot reach Attend', async () => {
    jest.mocked(api.validateToken).mockRejectedValue(new Error('Network request failed'));

    const result = await authService.restoreSession();
    expect(result).toMatchObject({ success: true, user });
    await expect(result.sessionCheck).resolves.toBe('unreachable');
    expect(secureStorage.clear).not.toHaveBeenCalled();
  });

  it('is signed out with no token, without asking Attend', async () => {
    jest.mocked(secureStorage.getToken).mockResolvedValue(null);

    await expect(authService.restoreSession()).resolves.toEqual({ success: false });
    expect(api.validateToken).not.toHaveBeenCalled();
  });

  it('reports a locked keychain as locked, never as signed out', async () => {
    jest.mocked(secureStorage.getToken).mockRejectedValue(new KeychainLockedError('locked'));

    await expect(authService.restoreSession()).resolves.toEqual({ success: false, locked: true });
    expect(secureStorage.clear).not.toHaveBeenCalled();
  });

  it('reports a keychain that locks between the two reads as locked too', async () => {
    jest.mocked(secureStorage.getUser).mockRejectedValue(new KeychainLockedError('locked'));

    await expect(authService.restoreSession()).resolves.toEqual({ success: false, locked: true });
  });

  describe('with a token but nobody saved to show', () => {
    beforeEach(() => jest.mocked(secureStorage.getUser).mockResolvedValue(null));

    it('waits for Attend and saves who it says is signed in', async () => {
      jest.mocked(api.getCurrentUser).mockResolvedValue(user);

      await expect(authService.restoreSession()).resolves.toEqual({ success: true, user });
      expect(secureStorage.setUser).toHaveBeenCalledWith(user);
    });

    it('signs out when Attend refuses the token', async () => {
      jest.mocked(api.validateToken).mockResolvedValue(false);

      await expect(authService.restoreSession()).resolves.toMatchObject({ success: false, error: 'Session expired' });
      expect(secureStorage.clear).toHaveBeenCalledTimes(1);
    });

    it('fails without clearing the token when Attend cannot be reached', async () => {
      jest.mocked(api.validateToken).mockRejectedValue(new Error('Network request failed'));

      await expect(authService.restoreSession()).resolves.toMatchObject({ success: false, error: 'Unable to verify session' });
      expect(secureStorage.clear).not.toHaveBeenCalled();
    });
  });
});

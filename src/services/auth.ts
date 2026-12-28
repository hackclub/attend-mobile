import type * as AuthSessionModule from 'expo-auth-session';
import * as WebBrowser from 'expo-web-browser';
import { secureStorage, KeychainLockedError } from './storage';
import { api } from './api';
import type { User } from '../types';

WebBrowser.maybeCompleteAuthSession();

const OAUTH_CONFIG = {
  clientId: process.env.EXPO_PUBLIC_OAUTH_CLIENT_ID!,
  // Client secret is kept server-side - token exchange goes through Rails backend
  authorizationEndpoint: 'https://auth.hackclub.com/oauth/authorize',
  scopes: ['email'],
};

// Only signing in needs the OAuth client, so it loads when someone does
// rather than on every launch of an already signed-in app.
function authSession(): typeof AuthSessionModule {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return require('expo-auth-session') as typeof AuthSessionModule;
}

let cachedRedirectUri: string | undefined;
function getRedirectUri(): string {
  cachedRedirectUri ??= authSession().makeRedirectUri({
    scheme: 'attend',
    path: 'oauth/callback',
  });
  return cachedRedirectUri;
}

export interface AuthResult {
  success: boolean;
  user?: User;
  error?: string;
  // Keychain unreadable (background launch while locked); retry once active.
  locked?: boolean;
  /**
   * Set when a session was restored from the device before Attend answered
   * about it. Never rejects. `unreachable` is the offline case: the saved
   * session stands, as it always has without a connection.
   */
  sessionCheck?: Promise<SessionCheck>;
}

export type SessionCheck = 'confirmed' | 'refused' | 'unreachable';

export const authService = {
  getRedirectUri(): string {
    return getRedirectUri();
  },

  createAuthRequest(): AuthSessionModule.AuthRequest {
    const AuthSession = authSession();
    return new AuthSession.AuthRequest({
      clientId: OAUTH_CONFIG.clientId,
      scopes: OAUTH_CONFIG.scopes,
      redirectUri: getRedirectUri(),
      responseType: AuthSession.ResponseType.Code,
      usePKCE: true,
    });
  },

  async authenticate(): Promise<AuthResult> {
    try {
      const request = this.createAuthRequest();
      const redirectUri = getRedirectUri();
      
      console.log('=== OAuth Debug ===');
      console.log('Client ID:', OAUTH_CONFIG.clientId);
      console.log('Redirect URI:', redirectUri);
      console.log('Auth Endpoint:', OAUTH_CONFIG.authorizationEndpoint);
      
      const authUrl = await request.makeAuthUrlAsync({
        authorizationEndpoint: OAUTH_CONFIG.authorizationEndpoint,
      });
      console.log('Full Auth URL:', authUrl);
      console.log('===================');
      
      const result = await request.promptAsync({
        authorizationEndpoint: OAUTH_CONFIG.authorizationEndpoint,
      });

      console.log('=== OAuth Result ===');
      console.log('Result type:', result.type);
      if ('params' in result) {
        console.log('Result params:', JSON.stringify(result.params, null, 2));
      }
      console.log('====================');

      if (result.type === 'success' && result.params.code) {
        console.log('Got auth code, exchanging for token...');
        try {
          // Pass code_verifier to backend for PKCE verification
          const codeVerifier = request.codeVerifier;
          const { token, user } = await api.exchangeCodeForToken(result.params.code, redirectUri, codeVerifier);
          console.log('Token exchange successful, user:', user?.email);
          
          await secureStorage.setToken(token);
          await secureStorage.setUser(user);
          
          return { success: true, user };
        } catch (exchangeError) {
          console.error('Token exchange failed:', exchangeError);
          throw exchangeError;
        }
      }

      if (result.type === 'cancel') {
        console.log('Auth cancelled by user');
        return { success: false, error: 'Authentication cancelled' };
      }

      if (result.type === 'error') {
        console.error('Auth error:', result.params?.error, result.params?.error_description);
        return { 
          success: false, 
          error: result.params?.error_description || 'Authentication failed' 
        };
      }

      console.error('Unknown auth result:', result);
      return { success: false, error: 'Unknown authentication error' };
    } catch (error) {
      console.error('Auth exception:', error);
      const message = error instanceof Error ? error.message : 'Authentication failed';
      return { success: false, error: message };
    }
  },

  // Dev-only sign-in that bypasses OAuth by exchanging a known user_id or
  // email for a token. Only wired up behind __DEV__ in the UI.
  async devLogin(identifier: { userId: string } | { email: string }): Promise<AuthResult> {
    try {
      const { token, user } = await api.devSession(identifier);
      await secureStorage.setToken(token);
      await secureStorage.setUser(user);
      return { success: true, user };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Dev login failed';
      return { success: false, error: message };
    }
  },

  /**
   * Restores the saved session without waiting for the network when it can.
   *
   * With both a token and the signed-in person's details on the device, it
   * answers straight away and asks Attend about the token in the background.
   * A refusal there (401) is reported by the API client like any other, which
   * signs the person out exactly as a session ending mid-use does. Only a
   * token with no saved details still waits, since there is nobody to show.
   *
   * The answer comes back as `sessionCheck`, so whatever must not be shown to
   * someone whose session has ended (participant records) can wait for it.
   */
  async restoreSession(): Promise<AuthResult> {
    try {
      const [token, user] = await Promise.all([
        secureStorage.getToken(),
        secureStorage.getUser<User>(),
      ]);
      if (!token) {
        return { success: false };
      }

      void secureStorage.upgradeKeychainAccessibility();

      if (user) {
        // A network failure leaves the cached session in place, as before.
        const sessionCheck = api.validateToken().then(
          (valid): SessionCheck => (valid ? 'confirmed' : 'refused'),
          (): SessionCheck => {
            console.log('Network error during token validation, using cached session');
            return 'unreachable';
          }
        );
        return { success: true, user, sessionCheck };
      }

      // Try to validate token, but don't logout on network errors
      try {
        const isValid = await api.validateToken();
        if (!isValid) {
          // Token is explicitly invalid (401), logout
          await this.logout();
          return { success: false, error: 'Session expired' };
        }

        // A valid token but no cached user: fetch a fresh one
        const freshUser = await api.getCurrentUser();
        await secureStorage.setUser(freshUser);
        return { success: true, user: freshUser };
      } catch {
        // No cached user and can't validate - fail but don't clear token
        return { success: false, error: 'Unable to verify session' };
      }
    } catch (error) {
      if (error instanceof KeychainLockedError) {
        return { success: false, locked: true };
      }
      // Only logout on explicit auth failures, not storage errors
      console.error('Session restore error:', error);
      return { success: false, error: 'Failed to restore session' };
    }
  },

  async logout(): Promise<void> {
    await secureStorage.clear();
  },

  async isAuthenticated(): Promise<boolean> {
    const token = await secureStorage.getToken();
    return !!token;
  },

  async getToken(): Promise<string | null> {
    return secureStorage.getToken();
  },

  async getUser(): Promise<User | null> {
    return secureStorage.getUser<User>();
  },
};

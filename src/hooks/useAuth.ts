import { useCallback } from 'react';
import { useAppActions, useAuthState } from '../context/AppContext';

export function useAuth() {
  const { login, devLogin, logout } = useAppActions();
  const auth = useAuthState();

  const handleLogin = useCallback(async () => {
    return await login();
  }, [login]);

  const handleLogout = useCallback(async () => {
    await logout();
  }, [logout]);

  return {
    isAuthenticated: auth.isAuthenticated,
    isLoading: auth.isLoading,
    user: auth.user,
    login: handleLogin,
    devLogin,
    logout: handleLogout,
  };
}

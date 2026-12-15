import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import { apiUrl, clearAccessToken, setAccessToken } from '../lib/api';
// The old managed «email account» session key, cleared on load and logout so
// browsers that used one before 2026-12-14 do not keep a stale copy.
const LEGACY_MANAGED_SESSION_KEY = 'lynx_managed_auth_session';

// Since 2026-12-14 the only way in is a wallet signature: no email accounts.
export interface AuthUser {
  id: string;
  displayName?: string;
  role?: 'admin' | 'user';
  authMethod?: 'wallet';
  walletAddress?: string;
}

interface AuthContextType {
  user: AuthUser | null;
  token: string | null;
  loginWithWallet: (wallet: string, signatureMessage: string, signature: string) => Promise<void>;
  logout: () => void;
  refreshUser: () => Promise<void>;
  isAuthenticated: boolean;
  isAdmin: boolean;
  isLoading: boolean;
}

const AUTH_FETCH_TIMEOUT_MS = 30_000;

// This file predates apiFetch() in lib/api.ts and still calls fetch()
// directly, so it never got that helper's AbortController timeout — a
// hung backend left login/register/etc. spinning forever. This mirrors
// the same abort+timeout pattern (and the same timeout error message)
// without switching these calls over to apiFetch() itself, which would
// also pull in apiFetch's automatic Authorization header and 401
// refresh-retry behavior — a bigger behavior change than this fix calls for.
async function fetchWithTimeout(url: string, init?: RequestInit, timeoutMs = AUTH_FETCH_TIMEOUT_MS): Promise<Response> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error('Request timed out. Please check your connection and try again.', { cause: err });
    }
    throw err;
  } finally {
    clearTimeout(timeoutId);
  }
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

const STORAGE_KEY_USER = 'lynx_auth_user';
const LEGACY_STORAGE_KEY_TOKEN = 'lynx_auth_token';
const LEGACY_STORAGE_KEY_REFRESH = 'lynx_refresh_token';

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  // Memoized so their identities are stable across renders: they participate in
  // hook dependency arrays below (and in the context value), and unstable
  // closures here would either re-run effects on every render or force
  // exhaustive-deps suppressions.
  const rememberUser = useCallback((nextUser: AuthUser) => {
    setUser(nextUser);
    // Only store minimal data needed for UI state - reload sensitive data from backend
    localStorage.setItem(STORAGE_KEY_USER, JSON.stringify({
      id: nextUser.id,
      displayName: nextUser.displayName,
      authMethod: nextUser.authMethod,
      // Intentionally NOT storing: role, walletAddress
    }));
  }, []);

  const clearSession = useCallback(() => {
    setUser(null);
    setToken(null);
    clearAccessToken();
    localStorage.removeItem(STORAGE_KEY_USER);
    localStorage.removeItem(LEGACY_STORAGE_KEY_TOKEN);
    localStorage.removeItem(LEGACY_STORAGE_KEY_REFRESH);
    localStorage.removeItem(LEGACY_MANAGED_SESSION_KEY);
  }, []);

  const applySession = useCallback((data: { user: AuthUser; token: string }) => {
    setToken(data.token);
    setAccessToken(data.token);
    rememberUser(data.user);
  }, [rememberUser]);

  const refreshUser = useCallback(async () => {
    try {
      const response = await fetchWithTimeout(apiUrl('/auth/refresh'), {
        method: 'POST',
        credentials: 'include',
      });
      // Only a 401 means the refresh token is gone or invalid. A 429 (rate
      // limit), a 5xx or a network blip says nothing about the session:
      // treating those as "logged out" turned a busy server into a surprise
      // logout. Keep the remembered user; the next API call refreshes again.
      if (response.status === 401) {
        clearSession();
        return;
      }
      if (!response.ok) return;
      const data = await response.json();
      applySession(data);
    } catch {
      // Network error: same reasoning — not evidence the session is invalid.
    }
  }, [applySession, clearSession]);

  useEffect(() => {
    localStorage.removeItem(LEGACY_STORAGE_KEY_TOKEN);
    localStorage.removeItem(LEGACY_STORAGE_KEY_REFRESH);
    localStorage.removeItem(LEGACY_MANAGED_SESSION_KEY);

    const storedUser = localStorage.getItem(STORAGE_KEY_USER);
    if (storedUser) {
      try {
        setUser(JSON.parse(storedUser));
      } catch {
        localStorage.removeItem(STORAGE_KEY_USER);
      }
    }

    // refreshUser is memoized with stable deps, so this still runs exactly once.
    refreshUser().finally(() => setIsLoading(false));
  }, [refreshUser]);

  const loginWithWallet = async (wallet: string, signatureMessage: string, signature: string) => {
    const response = await fetchWithTimeout(apiUrl('/auth/wallet-login'), {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ wallet, signatureMessage, signature }),
    });

    if (!response.ok) {
      const error = await response.json();
      throw new Error(error.error || 'Wallet login failed');
    }

    applySession(await response.json());
  };

  const logout = () => {
    fetchWithTimeout(apiUrl('/auth/logout'), {
      method: 'POST',
      credentials: 'include',
    }).catch(() => undefined);
    clearSession();
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        token,
        loginWithWallet,
        logout,
        refreshUser,
        isAuthenticated: !!user && !!token,
        isAdmin: user?.role === 'admin',
        isLoading
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within AuthProvider');
  }
  return context;
}

import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import type { AuthUser } from '../shared/types.ts';
import { apiFetch } from '../lib/api.ts';

interface AuthContextValue {
  user: AuthUser | null;
  isLoading: boolean;
  refreshUser: () => Promise<void>;
  setUser: (user: AuthUser | null) => void;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue>({
  user: null,
  isLoading: true,
  refreshUser: async () => {},
  setUser: () => {},
  logout: async () => {}
});

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  const refreshUser = useCallback(async () => {
    try {
      const data = await apiFetch<{ user: AuthUser | null }>('/auth/me');
      setUser(data.user);
    } catch {
      setUser(null);
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    refreshUser();
  }, [refreshUser]);

  const logout = useCallback(async () => {
    await apiFetch('/auth/logout', { method: 'POST' }).catch(() => {});
    setUser(null);
  }, []);

  return (
    <AuthContext.Provider value={{ user, isLoading, refreshUser, setUser, logout }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  return useContext(AuthContext);
}

export function isWorkerPhoneVerificationPending(
  user: Pick<AuthUser, 'role' | 'emailVerified' | 'phoneVerified' | 'isLegacyAccount'> | null | undefined
): boolean {
  if (!user) return false;
  return (
    user.role === 'USER' &&
    !user.isLegacyAccount &&
    Boolean(user.emailVerified) &&
    !user.phoneVerified
  );
}

export function getDefaultDashboardPath(user: AuthUser | null): string {
  if (!user) return '/auth';
  if (user.role === 'COMPANY') return '/company/dashboard';
  if (user.role === 'ADMIN' || user.role === 'SUPER_ADMIN') return '/admin/dashboard';
  if (!user.emailVerified && !user.isLegacyAccount) return '/verify-email';
  if (isWorkerPhoneVerificationPending(user)) return '/verify-phone';
  return '/dashboard';
}

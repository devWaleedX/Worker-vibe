import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import {
  isRegistrationFeeExemptAccount,
  isRegistrationFeePaid,
  type AuthUser
} from '../shared/types.ts';
import { apiFetch } from '../lib/api.ts';

interface AuthContextValue {
  user: AuthUser | null;
  isLoading: boolean;
  refreshUser: () => Promise<AuthUser | null>;
  setUser: (user: AuthUser | null) => void;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue>({
  user: null,
  isLoading: true,
  refreshUser: async () => null,
  setUser: () => {},
  logout: async () => {}
});

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  const refreshUser = useCallback(async (): Promise<AuthUser | null> => {
    try {
      const data = await apiFetch<{ user: AuthUser | null }>('/auth/me');
      setUser(data.user);
      return data.user;
    } catch {
      setUser(null);
      return null;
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

/**
 * Returns true for non-legacy, email- and phone-verified Workers whose
 * registration fee is neither DEMO_COMPLETED nor real PAID/LIVE.
 */
export function isWorkerRegistrationFeePending(
  user:
    | Pick<
        AuthUser,
        | 'role'
        | 'emailVerified'
        | 'phoneVerified'
        | 'isLegacyAccount'
        | 'registrationFeeStatus'
        | 'registrationFeeMode'
      >
    | null
    | undefined
): boolean {
  if (!user) return false;
  return (
    !isRegistrationFeeExemptAccount(user) &&
    Boolean(user.emailVerified) &&
    Boolean(user.phoneVerified) &&
    user.registrationFeeStatus !== 'DEMO_COMPLETED' &&
    !isRegistrationFeePaid(user.registrationFeeStatus, user.registrationFeeMode)
  );
}

/**
 * Returns true for non-legacy, email- and phone-verified Workers who completed
 * only the DEMO registration fee step (DEMO_COMPLETED / DEMO is never PAID).
 * These users are NOT redirected back to /registration-fee, and dashboard access
 * remains restricted until future Identity Verification & Onboarding steps exist.
 */
export function isWorkerDemoOnboardingPending(
  user:
    | Pick<
        AuthUser,
        | 'role'
        | 'emailVerified'
        | 'phoneVerified'
        | 'isLegacyAccount'
        | 'registrationFeeStatus'
        | 'registrationFeeMode'
      >
    | null
    | undefined
): boolean {
  if (!user) return false;
  return (
    !isRegistrationFeeExemptAccount(user) &&
    Boolean(user.emailVerified) &&
    Boolean(user.phoneVerified) &&
    user.registrationFeeStatus === 'DEMO_COMPLETED' &&
    user.registrationFeeMode === 'DEMO' &&
    !isRegistrationFeePaid(user.registrationFeeStatus, user.registrationFeeMode)
  );
}

export function getDefaultDashboardPath(user: AuthUser | null): string {
  if (!user) return '/auth';
  if (user.role === 'COMPANY') return '/company/dashboard';
  if (user.role === 'ADMIN' || user.role === 'SUPER_ADMIN') return '/admin/dashboard';
  if (!user.emailVerified && !user.isLegacyAccount) return '/verify-email';
  if (isWorkerPhoneVerificationPending(user)) return '/verify-phone';
  if (isWorkerRegistrationFeePending(user)) return '/registration-fee';
  return '/dashboard';
}

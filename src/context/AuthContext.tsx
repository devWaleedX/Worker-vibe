import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import {
  buildOnboardingDeadlineInfo,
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

type WorkerFlowUser = Pick<
  AuthUser,
  | 'role'
  | 'emailVerified'
  | 'phoneVerified'
  | 'isLegacyAccount'
  | 'registrationFeeStatus'
  | 'registrationFeeMode'
  | 'identityVerificationStatus'
  | 'registrationFeePaidAt'
  | 'onboardingDeadlineAt'
  | 'onboardingCompletedAt'
>;

/**
 * Returns true only when a non-legacy, email- & phone-verified, real PAID/LIVE
 * Worker has an expired 30-day onboarding window with incomplete onboarding.
 * DEMO_COMPLETED strictly never starts the 30-day clock or triggers expiry.
 */
export function isWorkerOnboardingDeadlineExpired(
  user: WorkerFlowUser | null | undefined,
  now?: Date
): boolean {
  if (!user) return false;
  if (
    isRegistrationFeeExemptAccount(user) ||
    !Boolean(user.emailVerified) ||
    !Boolean(user.phoneVerified) ||
    !isRegistrationFeePaid(user.registrationFeeStatus, user.registrationFeeMode)
  ) {
    return false;
  }
  return buildOnboardingDeadlineInfo({
    registrationFeeStatus: user.registrationFeeStatus,
    registrationFeeMode: user.registrationFeeMode,
    registrationFeePaidAt: user.registrationFeePaidAt,
    onboardingDeadlineAt: user.onboardingDeadlineAt,
    onboardingCompletedAt: user.onboardingCompletedAt,
    now
  }).isExpired;
}

/**
 * Returns true for non-legacy, email- & phone-verified, real PAID/LIVE Workers
 * whose identity verification status is not APPROVED yet (NOT_STARTED,
 * PENDING_REVIEW, REJECTED, or RESUBMISSION_REQUIRED).
 */
export function isWorkerIdentityVerificationPending(
  user: WorkerFlowUser | null | undefined
): boolean {
  if (!user) return false;
  return (
    !isRegistrationFeeExemptAccount(user) &&
    Boolean(user.emailVerified) &&
    Boolean(user.phoneVerified) &&
    isRegistrationFeePaid(user.registrationFeeStatus, user.registrationFeeMode) &&
    (user.identityVerificationStatus ?? 'NOT_STARTED') !== 'APPROVED'
  );
}

/**
 * Returns true for non-legacy, email- & phone-verified, real PAID/LIVE Workers
 * whose identity is APPROVED but Professional Onboarding is not yet completed.
 */
export function isWorkerProfessionalOnboardingPending(
  user: WorkerFlowUser | null | undefined
): boolean {
  if (!user) return false;
  return (
    !isRegistrationFeeExemptAccount(user) &&
    Boolean(user.emailVerified) &&
    Boolean(user.phoneVerified) &&
    isRegistrationFeePaid(user.registrationFeeStatus, user.registrationFeeMode) &&
    user.identityVerificationStatus === 'APPROVED' &&
    !user.onboardingCompletedAt
  );
}

export type WorkerOnboardingAccessDecision =
  | { allowed: true; redirectTo: null; denialCode: null; denialMessage: null; isExpired: boolean }
  | {
      allowed: false;
      redirectTo: string | null;
      denialCode:
        | 'AUTH_REQUIRED'
        | 'WORKER_ONLY'
        | 'IDENTITY_LEGACY_EXEMPT'
        | 'EMAIL_VERIFICATION_REQUIRED'
        | 'PHONE_VERIFICATION_REQUIRED'
        | 'DEMO_FEE_NOT_PAID'
        | 'FEE_UNPAID'
        | 'IDENTITY_VERIFICATION_REQUIRED'
        | 'ONBOARDING_ALREADY_COMPLETED';
      denialMessage: string;
      isExpired: boolean;
    };

/**
 * Guards /onboarding (Professional Onboarding placeholder).
 * - UNPAID and DEMO_COMPLETED are strictly denied.
 * - Real PAID/LIVE Workers without APPROVED identity are redirected to /identity-verification.
 * - APPROVED + incomplete onboarding are allowed (with isExpired flag for the 30-day deadline).
 * - Legacy Workers, Company, Admin, Super Admin, and completed Workers redirect safely.
 */
export function getWorkerOnboardingAccessDecision(
  user: WorkerFlowUser | null | undefined,
  now?: Date
): WorkerOnboardingAccessDecision {
  if (!user) {
    return {
      allowed: false,
      redirectTo: '/auth?mode=login',
      denialCode: 'AUTH_REQUIRED',
      denialMessage: 'Please sign in to continue onboarding.',
      isExpired: false
    };
  }
  if (user.role !== 'USER') {
    return {
      allowed: false,
      redirectTo:
        user.role === 'COMPANY'
          ? '/company/dashboard'
          : user.role === 'ADMIN' || user.role === 'SUPER_ADMIN'
            ? '/admin/dashboard'
            : '/auth?mode=login',
      denialCode: 'WORKER_ONLY',
      denialMessage: 'Professional onboarding is available only for Worker accounts.',
      isExpired: false
    };
  }
  if (Boolean(user.isLegacyAccount)) {
    return {
      allowed: false,
      redirectTo: '/dashboard',
      denialCode: 'IDENTITY_LEGACY_EXEMPT',
      denialMessage: 'Legacy Worker accounts are exempt from this onboarding workflow.',
      isExpired: false
    };
  }
  if (!Boolean(user.emailVerified)) {
    return {
      allowed: false,
      redirectTo: '/verify-email',
      denialCode: 'EMAIL_VERIFICATION_REQUIRED',
      denialMessage: 'Verify your email address before continuing onboarding.',
      isExpired: false
    };
  }
  if (!Boolean(user.phoneVerified)) {
    return {
      allowed: false,
      redirectTo: '/verify-phone',
      denialCode: 'PHONE_VERIFICATION_REQUIRED',
      denialMessage: 'Verify your phone number before continuing onboarding.',
      isExpired: false
    };
  }
  if (!isRegistrationFeePaid(user.registrationFeeStatus, user.registrationFeeMode)) {
    const isDemo =
      user.registrationFeeStatus === 'DEMO_COMPLETED' ||
      user.registrationFeeMode === 'DEMO';
    return {
      allowed: false,
      redirectTo: null,
      denialCode: isDemo ? 'DEMO_FEE_NOT_PAID' : 'FEE_UNPAID',
      denialMessage: isDemo
        ? 'Demo registration fee confirmation does not qualify as a real payment. Complete the real $1 USD registration fee before accessing Professional Onboarding.'
        : 'Complete the real $1 USD registration fee payment before accessing Professional Onboarding.',
      isExpired: false
    };
  }
  if ((user.identityVerificationStatus ?? 'NOT_STARTED') !== 'APPROVED') {
    return {
      allowed: false,
      redirectTo: '/identity-verification',
      denialCode: 'IDENTITY_VERIFICATION_REQUIRED',
      denialMessage: 'Complete and receive approval for identity verification before Professional Onboarding.',
      isExpired: false
    };
  }
  if (user.onboardingCompletedAt) {
    return {
      allowed: false,
      redirectTo: '/dashboard',
      denialCode: 'ONBOARDING_ALREADY_COMPLETED',
      denialMessage: 'Professional onboarding is already complete.',
      isExpired: false
    };
  }
  return {
    allowed: true,
    redirectTo: null,
    denialCode: null,
    denialMessage: null,
    isExpired: isWorkerOnboardingDeadlineExpired(user, now)
  };
}

export function getDefaultDashboardPath(user: AuthUser | null): string {
  if (!user) return '/auth';
  if (user.role === 'COMPANY') return '/company/dashboard';
  if (user.role === 'ADMIN' || user.role === 'SUPER_ADMIN') return '/admin/dashboard';
  if (!user.emailVerified && !user.isLegacyAccount) return '/verify-email';
  if (isWorkerPhoneVerificationPending(user)) return '/verify-phone';
  if (isWorkerRegistrationFeePending(user)) return '/registration-fee';
  if (isWorkerDemoOnboardingPending(user)) {
    return user.devIdentityTestingAllowed === true
      ? '/identity-verification'
      : '/dashboard';
  }
  if (isWorkerIdentityVerificationPending(user)) return '/identity-verification';
  if (isWorkerProfessionalOnboardingPending(user)) return '/onboarding';
  return '/dashboard';
}

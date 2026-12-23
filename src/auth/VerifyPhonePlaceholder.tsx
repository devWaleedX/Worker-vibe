import React, { useEffect, useState } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { LockKeyhole, LogOut } from 'lucide-react';
import {
  getDefaultDashboardPath,
  isWorkerPhoneVerificationPending,
  useAuth
} from '../context/AuthContext.tsx';
import { apiFetch } from '../lib/api.ts';

interface PhoneStatusProbe {
  phoneVerified: boolean;
  verificationOptional: boolean;
  maskedPhone: string | null;
}

interface HandoffNavState {
  fromEmailVerification?: boolean;
  message?: string;
}

/**
 * Temporary loop-safe placeholder route for Phase 3, Steps 4 and 4A.
 * Accepts either an authenticated phone-pending Worker or the short-lived
 * restricted phone-verification handoff cookie issued after email verification.
 * The full SMS OTP verification UI will replace this component in Step 5.
 */
export function VerifyPhonePlaceholder() {
  const { user, isLoading, logout } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const navState = (location.state as HandoffNavState | null) ?? null;

  const [handoffState, setHandoffState] = useState<'checking' | 'valid' | 'invalid'>('checking');
  const [maskedPhone, setMaskedPhone] = useState<string | null>(null);

  useEffect(() => {
    if (isLoading || user) return;

    let cancelled = false;
    setHandoffState('checking');

    apiFetch<PhoneStatusProbe>('/auth/phone/status')
      .then((status) => {
        if (cancelled) return;
        if (!status.phoneVerified && !status.verificationOptional) {
          setMaskedPhone(status.maskedPhone ?? null);
          setHandoffState('valid');
        } else {
          setHandoffState('invalid');
        }
      })
      .catch(() => {
        if (!cancelled) {
          setHandoffState('invalid');
        }
      });

    return () => {
      cancelled = true;
    };
  }, [isLoading, user]);

  if (isLoading || (!user && handoffState === 'checking')) {
    return (
      <div className="min-h-screen bg-[#F5F7FA] flex items-center justify-center">
        <div className="text-sm font-medium text-[#64748B]">Checking account status...</div>
      </div>
    );
  }

  if (!user && handoffState === 'invalid') {
    return <Navigate to="/auth?mode=login" replace />;
  }

  if (user && user.role === 'USER' && !user.emailVerified && !user.isLegacyAccount) {
    return <Navigate to="/verify-email" replace />;
  }

  // Verified Workers, legacy Workers, Company, Admin, and Super Admin leave cleanly without looping.
  if (user && !isWorkerPhoneVerificationPending(user)) {
    return <Navigate to={getDefaultDashboardPath(user)} replace />;
  }

  const handleSignOut = async () => {
    await logout();
    navigate('/auth?mode=login', { replace: true });
  };

  const isRestrictedHandoff = !user && handoffState === 'valid';

  return (
    <main className="min-h-screen bg-[#F5F7FA] flex items-center justify-center p-6">
      <div className="w-full max-w-md rounded-2xl border border-[#E5E7EB] bg-white p-8 text-center shadow-sm">
        <span className="mx-auto mb-4 flex h-11 w-11 items-center justify-center rounded-xl bg-teal-50 text-teal-700">
          <LockKeyhole className="h-5 w-5" />
        </span>
        <h1 className="text-lg font-bold text-[#111827] mb-2">Phone Verification Required</h1>
        {navState?.fromEmailVerification && (
          <p className="mb-3 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-900">
            {navState.message || 'Email address verified successfully.'}
          </p>
        )}
        <p className="text-xs leading-5 text-[#64748B] mb-4">
          Your email address is verified. Access to your Worker dashboard, job applications, and
          project proposals is paused until phone verification is completed. The phone verification
          screen is coming in the next step.
        </p>
        {maskedPhone && (
          <p className="mb-5 text-xs font-medium text-[#111827]">
            Pending phone: <span className="font-mono">{maskedPhone}</span>
          </p>
        )}
        <div className="flex flex-col sm:flex-row items-center justify-center gap-3">
          {isRestrictedHandoff ? (
            <Link
              to="/auth?mode=login"
              className="w-full sm:w-auto px-4 py-2 rounded-lg border border-[#E5E7EB] text-xs font-semibold text-[#111827] hover:bg-slate-50"
            >
              Go to Sign In
            </Link>
          ) : (
            <Link
              to="/"
              className="w-full sm:w-auto px-4 py-2 rounded-lg border border-[#E5E7EB] text-xs font-semibold text-[#111827] hover:bg-slate-50"
            >
              Return to Website
            </Link>
          )}
          <button
            type="button"
            onClick={handleSignOut}
            className="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-slate-950 text-white text-xs font-semibold hover:bg-slate-800"
          >
            <LogOut className="h-3.5 w-3.5" />
            {isRestrictedHandoff ? 'End Session' : 'Sign Out'}
          </button>
        </div>
      </div>
    </main>
  );
}


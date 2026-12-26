import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  BadgeCheck,
  CheckCircle2,
  Loader2,
  LockKeyhole,
  LogOut,
  RefreshCw,
  ShieldCheck
} from 'lucide-react';
import { getDefaultDashboardPath, useAuth } from '../context/AuthContext.tsx';
import { useToast } from '../context/ToastContext.tsx';
import { ApiError, syncDocumentMeta } from '../lib/api.ts';
import authImage from '../assets/images/hero_modern_tech_office_1794298134147.jpg';
import {
  canSubmitDemoConfirmation,
  executeDemoFeeConfirmationFlow,
  fetchRegistrationFeeStatus,
  formatRegistrationFee,
  getFriendlyRegistrationFeeError,
  getPostDemoConfirmationRedirect,
  getRegistrationFeeAccessDecision,
  isFeeReallyPaid,
  type RegistrationFeeStatusResponse
} from './registrationFeeUtils.ts';

type BannerState = {
  tone: 'success' | 'warning' | 'error' | 'info';
  text: string;
};

export function RegistrationFeePage() {
  const { user, isLoading: authLoading, refreshUser, logout } = useAuth();
  const { showToast } = useToast();
  const navigate = useNavigate();

  const isMountedRef = useRef(true);
  const submittingRef = useRef(false);

  const [statusLoading, setStatusLoading] = useState(true);
  const [statusError, setStatusError] = useState('');
  const [feeStatus, setFeeStatus] = useState<RegistrationFeeStatusResponse | null>(null);
  const [redirectOverride, setRedirectOverride] = useState<string | null>(null);

  const [submitting, setSubmitting] = useState(false);
  const [banner, setBanner] = useState<BannerState | null>(null);

  const access = getRegistrationFeeAccessDecision(user);

  useEffect(() => {
    syncDocumentMeta('Complete Your Registration – Worker Vibes');
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const loadStatus = useCallback(async () => {
    if (!access.allowed) {
      setStatusLoading(false);
      return;
    }

    setStatusLoading(true);
    setStatusError('');
    try {
      const snapshot = await fetchRegistrationFeeStatus();
      if (!isMountedRef.current) return;
      if (snapshot.isExempt) {
        setRedirectOverride('/dashboard');
        return;
      }
      if (isFeeReallyPaid(snapshot) && user) {
        setRedirectOverride(
          getDefaultDashboardPath({
            ...user,
            registrationFeeStatus: snapshot.status,
            registrationFeeMode: snapshot.mode
          })
        );
        return;
      }
      setFeeStatus(snapshot);
    } catch (err) {
      if (!isMountedRef.current) return;
      const apiErr = err instanceof ApiError ? err : null;
      if (apiErr?.status === 401) {
        setRedirectOverride('/auth?mode=login');
        return;
      }
      if (apiErr?.status === 403) {
        setRedirectOverride(getDefaultDashboardPath(user));
        return;
      }
      setStatusError(
        apiErr?.message || 'Unable to load registration fee status right now.'
      );
    } finally {
      if (isMountedRef.current) {
        setStatusLoading(false);
      }
    }
  }, [access.allowed, user]);

  useEffect(() => {
    if (authLoading) return;
    if (!access.allowed) {
      setStatusLoading(false);
      return;
    }
    loadStatus();
  }, [authLoading, access.allowed, loadStatus]);

  const handleContinueDemo = async () => {
    if (submittingRef.current || submitting || !canSubmitDemoConfirmation(feeStatus)) {
      return;
    }

    submittingRef.current = true;
    setSubmitting(true);
    setBanner(null);

    try {
      const result = await executeDemoFeeConfirmationFlow();
      if (!isMountedRef.current) return;

      if (result.outcome === 'EXEMPT') {
        setRedirectOverride('/dashboard');
        return;
      }

      setFeeStatus(result.status);

      if (result.outcome === 'CONFIRMED') {
        const msg = 'Demo registration fee step completed. No real payment was made.';
        setBanner({ tone: 'success', text: msg });
        showToast(msg, 'success');
        const refreshedUser = await refreshUser().catch(() => null);

        const nextRoute = getPostDemoConfirmationRedirect({
          devIdentityTestingAllowed:
            result.confirmation.devIdentityTestingAllowed === true ||
            result.status.devIdentityTestingAllowed === true,
          user: refreshedUser ?? user
        });
        if (nextRoute) {
          navigate(nextRoute, { replace: true });
        }
        return;
      }

      if (result.outcome === 'ALREADY_DEMO_COMPLETED') {
        const refreshedUser = await refreshUser().catch(() => null);
        const nextRoute = getPostDemoConfirmationRedirect({
          devIdentityTestingAllowed: result.status.devIdentityTestingAllowed === true,
          user: refreshedUser ?? user
        });
        if (nextRoute) {
          navigate(nextRoute, { replace: true });
          return;
        }
        setBanner({
          tone: 'success',
          text: 'Demo registration fee step completed. No real payment was made.'
        });
        return;
      }

      if (result.outcome === 'ALREADY_PAID') {
        setBanner({
          tone: 'info',
          text: 'Your registration fee has already been paid.'
        });
        return;
      }

      if (result.outcome === 'DEMO_DISABLED') {
        setBanner({
          tone: 'warning',
          text: getFriendlyRegistrationFeeError('DEMO_MODE_DISABLED')
        });
        return;
      }

      setBanner({
        tone: 'error',
        text: 'Registration fee cannot be confirmed from the current account state.'
      });
    } catch (err) {
      if (!isMountedRef.current) return;
      const apiErr = err instanceof ApiError ? err : null;
      if (apiErr?.status === 401) {
        setRedirectOverride('/auth?mode=login');
        return;
      }
      if (apiErr?.code === 'REGISTRATION_FEE_EXEMPT') {
        setRedirectOverride('/dashboard');
        return;
      }
      if (apiErr?.code === 'EMAIL_VERIFICATION_REQUIRED') {
        setRedirectOverride('/verify-email');
        return;
      }
      if (apiErr?.code === 'PHONE_VERIFICATION_REQUIRED') {
        setRedirectOverride('/verify-phone');
        return;
      }

      const friendly = getFriendlyRegistrationFeeError(
        apiErr?.code,
        (err as Error)?.message
      );
      const tone: BannerState['tone'] =
        apiErr?.code === 'DEMO_MODE_DISABLED' ? 'warning' : 'error';
      setBanner({ tone, text: friendly });
      showToast(friendly, 'error');
    } finally {
      submittingRef.current = false;
      if (isMountedRef.current) {
        setSubmitting(false);
      }
    }
  };

  const handleSignOut = async () => {
    await logout();
    navigate('/auth?mode=login', { replace: true });
  };

  if (redirectOverride) {
    return <Navigate to={redirectOverride} replace />;
  }

  if (authLoading) {
    return (
      <main className="auth-page min-h-screen flex items-center justify-center px-4 py-10">
        <div className="flex items-center gap-3 text-sm font-medium text-slate-600" role="status">
          <Loader2 className="h-5 w-5 animate-spin text-teal-700" />
          <span>Checking account access...</span>
        </div>
      </main>
    );
  }

  if (!access.allowed && access.redirectTo) {
    return <Navigate to={access.redirectTo} replace />;
  }

  if (statusLoading) {
    return (
      <main className="auth-page min-h-screen flex items-center justify-center px-4 py-10">
        <div className="flex items-center gap-3 text-sm font-medium text-slate-600" role="status">
          <Loader2 className="h-5 w-5 animate-spin text-teal-700" />
          <span>Loading registration fee status...</span>
        </div>
      </main>
    );
  }

  const bannerClasses: Record<BannerState['tone'], string> = {
    success: 'border-emerald-200 bg-emerald-50 text-emerald-900',
    warning: 'border-amber-200 bg-amber-50 text-amber-900',
    error: 'border-red-200 bg-red-50 text-red-900',
    info: 'border-sky-200 bg-sky-50 text-sky-900'
  };

  const isDemoCompleted =
    feeStatus?.status === 'DEMO_COMPLETED' && feeStatus?.mode === 'DEMO';
  const isReallyPaid = isFeeReallyPaid(feeStatus);
  const demoDisabled =
    feeStatus !== null &&
    feeStatus.status === 'UNPAID' &&
    feeStatus.mode === 'NONE' &&
    !feeStatus.demoModeEnabled;
  const allowSubmit = canSubmitDemoConfirmation(feeStatus) && !submitting;
  const formattedFee = formatRegistrationFee(
    feeStatus?.amountCents ?? 100,
    feeStatus?.currency ?? 'USD'
  );
  const nextRoute = getPostDemoConfirmationRedirect({
    devIdentityTestingAllowed: feeStatus?.devIdentityTestingAllowed === true,
    user
  });

  return (
    <main className="auth-page min-h-screen px-4 py-6 sm:px-6 lg:py-10">
      <div className="auth-layout mx-auto grid w-full max-w-7xl overflow-hidden rounded-[2rem] border border-white/80 bg-white shadow-[0_36px_110px_-42px_rgba(15,35,60,.32)] lg:min-h-[min(760px,calc(100vh-5rem))] lg:grid-cols-[.94fr_1.06fr]">
        <aside
          className="auth-story relative hidden min-h-[560px] flex-col justify-between overflow-hidden p-10 text-white lg:flex xl:p-14"
          style={{ backgroundImage: `url(${authImage})` }}
        >
          <div className="auth-story-shade absolute inset-0" />
          <div className="auth-story-orbit auth-story-orbit-one" />
          <div className="auth-story-orbit auth-story-orbit-two" />
          <div className="relative z-10">
            <Link to="/" className="inline-flex items-center gap-3">
              <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-white text-lg font-extrabold text-slate-950 shadow-lg">
                W
              </span>
              <span className="font-display text-xl font-extrabold tracking-tight">
                Worker <span className="text-teal-300">Vibes</span>
              </span>
            </Link>

            <div className="mt-24 max-w-xl">
              <p className="inline-flex items-center gap-2 text-xs font-semibold tracking-wide text-teal-200">
                <ShieldCheck className="h-4 w-4" />
                <span>Worker Onboarding</span>
                <span aria-hidden="true">·</span>
                <span>Registration Fee</span>
              </p>
              <h2 className="mt-5 font-display text-4xl font-extrabold leading-[1.08] tracking-tight xl:text-5xl">
                One-time step before <span className="text-teal-300">identity verification.</span>
              </h2>
              <p className="mt-5 max-w-md text-sm leading-7 text-slate-200">
                Your email and phone number are verified. Complete this temporary demo registration
                fee step to proceed toward Worker onboarding without entering any payment details.
              </p>
            </div>
          </div>

          <div className="relative z-10 mt-12 max-w-lg rounded-2xl border border-white/15 bg-slate-950/45 p-5 backdrop-blur-xl">
            <div className="flex items-start gap-3">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-teal-300/15 text-teal-200">
                <BadgeCheck className="h-5 w-5" />
              </span>
              <div>
                <p className="text-xs font-bold text-white">No card or bank details collected</p>
                <p className="mt-1 text-[11px] leading-5 text-slate-300">
                  Demo confirmations are recorded strictly in demo mode and are never marked as a
                  completed real payment.
                </p>
              </div>
            </div>
          </div>
          <p className="relative z-10 mt-8 text-[11px] font-medium tracking-wide text-white/60">
            Worker Vibes Onboarding
          </p>
        </aside>

        <section className="flex min-w-0 items-center justify-center px-1 py-2 sm:px-5 lg:px-10 xl:px-16">
          <div className="w-full max-w-xl py-4 sm:py-8">
            <div className="mb-7 flex items-center justify-between lg:hidden">
              <Link to="/" className="inline-flex items-center gap-2.5">
                <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-slate-950 font-extrabold text-white">
                  W
                </span>
                <span className="font-display text-lg font-extrabold text-slate-950">
                  Worker <span className="text-teal-700">Vibes</span>
                </span>
              </Link>
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500">
                <LockKeyhole className="h-3.5 w-3.5 text-teal-700" />
                Demo Step
              </span>
            </div>

            <div className="auth-card rounded-[1.6rem] border border-slate-200/80 bg-white p-6 shadow-[0_16px_50px_-40px_rgba(15,23,42,.35)] sm:p-8">
              {statusError ? (
                <div className="space-y-5" role="alert">
                  <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-red-50 text-red-700">
                    <AlertTriangle className="h-6 w-6" />
                  </div>
                  <div>
                    <h1 className="font-display text-2xl font-extrabold text-slate-950">
                      Complete Your Registration
                    </h1>
                    <p className="mt-2 text-sm leading-6 text-slate-600">{statusError}</p>
                  </div>
                  <div className="flex flex-col gap-3 sm:flex-row">
                    <button
                      type="button"
                      onClick={loadStatus}
                      className="auth-submit inline-flex min-h-[44px] items-center justify-center gap-2"
                    >
                      <RefreshCw className="h-4 w-4" />
                      Try Again
                    </button>
                    <Link
                      to="/dashboard"
                      className="inline-flex min-h-[44px] items-center justify-center rounded-xl border border-slate-200 px-5 py-2.5 text-xs font-semibold text-slate-700 transition hover:bg-slate-50"
                    >
                      Back to Dashboard
                    </Link>
                  </div>
                </div>
              ) : isDemoCompleted ? (
                <div className="space-y-5" role="status" aria-live="polite">
                  <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-emerald-50 text-emerald-700">
                    <CheckCircle2 className="h-6 w-6" />
                  </div>

                  <div>
                    <p className="text-xs font-semibold text-emerald-800">
                      Demo mode confirmation · Not a real payment
                    </p>
                    <h1 className="mt-1.5 font-display text-2xl font-extrabold tracking-tight text-slate-950">
                      Complete Your Registration
                    </h1>
                    <p className="mt-2 text-sm font-medium leading-6 text-slate-900">
                      Demo registration fee step completed. No real payment was made.
                    </p>
                  </div>

                  <div className="space-y-2 border-y border-slate-200/80 py-4 text-xs text-slate-600">
                    <div className="flex items-baseline justify-between gap-4">
                      <span>One-Time Registration Fee</span>
                      <span className="font-mono font-semibold tabular-nums text-slate-950">
                        {formattedFee}
                      </span>
                    </div>
                    <div className="flex items-baseline justify-between gap-4">
                      <span>Recorded status</span>
                      <span className="font-medium text-slate-900">
                        Demo completed (unpaid)
                      </span>
                    </div>
                  </div>

                  {nextRoute ? (
                    <Link
                      to={nextRoute}
                      className="auth-submit inline-flex min-h-[44px] w-full items-center justify-center text-center"
                    >
                      Continue to Identity Verification
                    </Link>
                  ) : (
                    <div className="space-y-4">
                      <p className="rounded-xl border border-amber-200 bg-amber-50/80 px-4 py-3 text-xs leading-5 text-amber-950">
                        Demo confirmation does not qualify as a real payment and does not unlock
                        identity verification or Professional Onboarding. No real charge occurred,
                        and a real payment gateway will be integrated in a later stage.
                      </p>
                      <Link
                        to="/dashboard"
                        className="inline-flex min-h-[44px] w-full items-center justify-center rounded-xl bg-slate-950 px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-slate-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700"
                      >
                        Return to Dashboard
                      </Link>
                    </div>
                  )}

                  <div className="flex items-center justify-between gap-3 border-t border-slate-100 pt-4">
                    <Link
                      to="/"
                      className="text-xs font-semibold text-slate-500 transition hover:text-slate-900"
                    >
                      ← Return to Website
                    </Link>
                    <button
                      type="button"
                      onClick={handleSignOut}
                      className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold text-slate-600 transition hover:bg-slate-100 hover:text-slate-950"
                    >
                      <LogOut className="h-3.5 w-3.5" />
                      Sign Out
                    </button>
                  </div>
                </div>
              ) : isReallyPaid ? (
                <div className="space-y-5" role="status" aria-live="polite">
                  <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-emerald-50 text-emerald-700">
                    <BadgeCheck className="h-6 w-6" />
                  </div>
                  <div>
                    <h1 className="font-display text-2xl font-extrabold text-slate-950">
                      Complete Your Registration
                    </h1>
                    <p className="mt-2 text-sm leading-6 text-slate-600">
                      Your one-time {formattedFee} Worker registration fee has already been paid.
                    </p>
                  </div>
                  <Link
                    to={
                      user
                        ? getDefaultDashboardPath({
                            ...user,
                            registrationFeeStatus: 'PAID',
                            registrationFeeMode: 'LIVE'
                          })
                        : '/identity-verification'
                    }
                    className="auth-submit inline-flex min-h-[44px] w-full items-center justify-center text-center"
                  >
                    {user?.identityVerificationStatus === 'APPROVED'
                      ? user.onboardingCompletedAt
                        ? 'Go to Dashboard'
                        : 'Continue to Professional Onboarding'
                      : 'Continue to Identity Verification'}
                  </Link>
                </div>
              ) : (
                <div className="space-y-6">
                  <div>
                    <p className="text-xs font-semibold text-teal-800">
                      Worker account onboarding
                    </p>
                    <h1 className="mt-1.5 font-display text-2xl font-extrabold tracking-tight text-slate-950 sm:text-[1.75rem]">
                      Complete Your Registration
                    </h1>
                    <p className="mt-2 text-sm leading-6 text-slate-600">
                      WorkerVibes requires a one-time Worker registration fee before proceeding to
                      identity verification and full professional onboarding.
                    </p>
                  </div>

                  {/* Fee summary */}
                  <div className="border-y border-slate-200/80 py-5">
                    <p className="text-xs font-medium text-slate-500">
                      One-Time Registration Fee
                    </p>
                    <div className="mt-1.5 flex flex-wrap items-baseline justify-between gap-2">
                      <span className="font-display text-4xl font-extrabold tracking-tight tabular-nums text-slate-950">
                        {formattedFee}
                      </span>
                      <span className="text-xs text-slate-500">
                        Worker accounts only · One-time
                      </span>
                    </div>
                  </div>

                  {/* Prominent Demo Mode Notice */}
                  <div
                    role="note"
                    className="rounded-xl border border-amber-300/90 bg-amber-50 px-5 py-4 text-amber-950"
                  >
                    <div className="flex items-start gap-3">
                      <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-700" />
                      <div className="min-w-0">
                        <p className="text-sm font-extrabold tracking-tight text-amber-950">
                          DEMO MODE — NO REAL PAYMENT
                        </p>
                        <ul className="mt-2 space-y-1.5 text-xs leading-5 text-amber-900">
                          <li>No money will be charged.</li>
                          <li>No card or bank details are required.</li>
                          <li>This is a temporary demo confirmation.</li>
                          <li>Real payment gateway will be integrated later.</li>
                        </ul>
                      </div>
                    </div>
                  </div>

                  {demoDisabled && !banner && (
                    <div
                      role="status"
                      className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-xs leading-5 text-slate-700"
                    >
                      Demo registration fee confirmation is currently disabled on this server. No
                      payment has been charged.
                    </div>
                  )}

                  {banner && (
                    <div
                      role={banner.tone === 'error' ? 'alert' : 'status'}
                      aria-live="polite"
                      className={`rounded-xl border px-4 py-3 text-xs leading-5 ${bannerClasses[banner.tone]}`}
                    >
                      {banner.text}
                    </div>
                  )}

                  <div className="space-y-3">
                    <button
                      type="button"
                      onClick={handleContinueDemo}
                      disabled={!allowSubmit}
                      className="auth-submit inline-flex min-h-[44px] w-full items-center justify-center gap-2 disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
                      {submitting ? 'Confirming Demo Step...' : 'Continue (Demo Mode)'}
                    </button>

                    {demoDisabled && (
                      <button
                        type="button"
                        onClick={loadStatus}
                        className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-5 py-2.5 text-xs font-semibold text-slate-700 transition hover:bg-slate-50"
                      >
                        <RefreshCw className="h-3.5 w-3.5" />
                        Refresh Status
                      </button>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-4">
                    <Link
                      to="/dashboard"
                      className="text-xs font-semibold text-slate-500 transition hover:text-slate-900"
                    >
                      ← Back to Dashboard
                    </Link>
                    <button
                      type="button"
                      onClick={handleSignOut}
                      className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold text-slate-600 transition hover:bg-slate-100 hover:text-slate-950"
                    >
                      <LogOut className="h-3.5 w-3.5" />
                      Sign Out
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </section>
      </div>
    </main>
  );
}

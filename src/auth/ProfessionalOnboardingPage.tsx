import React, { useEffect, useMemo } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import {
  CalendarClock,
  CheckCircle2,
  Loader2,
  LockKeyhole,
  LogOut,
  ShieldCheck
} from 'lucide-react';
import {
  getWorkerOnboardingAccessDecision,
  useAuth
} from '../context/AuthContext.tsx';
import { syncDocumentMeta } from '../lib/api.ts';
import { buildOnboardingDeadlineInfo } from '../shared/types.ts';
import authImage from '../assets/images/hero_modern_tech_office_1794298134147.jpg';

function formatDeadlineDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric'
  });
}

export function ProfessionalOnboardingPage() {
  const { user, isLoading: authLoading, logout } = useAuth();
  const navigate = useNavigate();

  useEffect(() => {
    syncDocumentMeta('Professional Onboarding – Worker Vibes');
  }, []);

  const decision = useMemo(() => getWorkerOnboardingAccessDecision(user), [user]);
  const deadline = useMemo(() => {
    if (!user) return null;
    return buildOnboardingDeadlineInfo({
      registrationFeeStatus: user.registrationFeeStatus,
      registrationFeeMode: user.registrationFeeMode,
      registrationFeePaidAt: user.registrationFeePaidAt,
      onboardingDeadlineAt: user.onboardingDeadlineAt,
      onboardingCompletedAt: user.onboardingCompletedAt
    });
  }, [user]);

  const handleSignOut = async () => {
    await logout();
    navigate('/auth?mode=login', { replace: true });
  };

  if (authLoading) {
    return (
      <main className="auth-page flex min-h-screen items-center justify-center px-4 py-10">
        <div className="flex items-center gap-3 text-sm font-medium text-slate-600" role="status">
          <Loader2 className="h-5 w-5 animate-spin text-teal-700" />
          <span>Loading onboarding status...</span>
        </div>
      </main>
    );
  }

  if (!decision.allowed && decision.redirectTo) {
    return <Navigate to={decision.redirectTo} replace />;
  }

  return (
    <main className="auth-page min-h-screen px-4 py-6 sm:px-6 lg:py-10">
      <div className="auth-layout mx-auto grid w-full max-w-6xl overflow-hidden rounded-[2rem] border border-white/80 bg-white shadow-[0_36px_110px_-42px_rgba(15,35,60,.32)] lg:grid-cols-[.44fr_1fr]">
        <aside
          className="auth-story relative hidden flex-col justify-between overflow-hidden p-10 text-white lg:flex"
          style={{ backgroundImage: `url(${authImage})` }}
        >
          <div className="auth-story-shade absolute inset-0" />
          <div className="auth-story-orbit auth-story-orbit-one" />
          <div className="relative z-10">
            <Link to="/" className="inline-flex items-center gap-3">
              <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-white text-lg font-extrabold text-slate-950 shadow-lg">
                W
              </span>
              <span className="font-display text-xl font-extrabold tracking-tight">
                Worker <span className="text-teal-300">Vibes</span>
              </span>
            </Link>

            <div className="mt-16 max-w-sm">
              <p className="inline-flex items-center gap-2 text-xs font-semibold tracking-wide text-teal-200">
                <ShieldCheck className="h-4 w-4" />
                <span>Worker Onboarding</span>
                <span aria-hidden="true">·</span>
                <span>Step 6 of 7</span>
              </p>
              <h2 className="mt-4 font-display text-3xl font-extrabold leading-[1.12] tracking-tight text-balance">
                Identity verified. <span className="text-teal-300">Professional onboarding next.</span>
              </h2>
              <p className="mt-4 text-sm leading-7 text-slate-200">
                Full dashboard, applications, proposals, and notifications unlock after
                Professional Onboarding is completed.
              </p>
            </div>
          </div>

          <p className="relative z-10 text-[11px] font-medium text-white/60">
            Worker Vibes Onboarding
          </p>
        </aside>

        <section className="flex min-w-0 items-center justify-center p-6 sm:p-10 lg:p-12">
          <div className="w-full max-w-xl space-y-6">
            <div className="flex items-center justify-between lg:hidden">
              <Link to="/" className="inline-flex items-center gap-2.5">
                <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-slate-950 font-extrabold text-white">
                  W
                </span>
                <span className="font-display text-lg font-extrabold text-slate-950">
                  Worker <span className="text-teal-700">Vibes</span>
                </span>
              </Link>
            </div>

            {!decision.allowed ? (
              <div className="space-y-5" role="alert">
                <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-amber-50 text-amber-700">
                  <LockKeyhole className="h-6 w-6" />
                </div>
                <div>
                  <h1 className="font-display text-2xl font-extrabold tracking-tight text-slate-950">
                    Professional Onboarding Unavailable
                  </h1>
                  <p className="mt-2.5 text-sm leading-6 text-slate-600">
                    {decision.denialMessage}
                  </p>
                  <p className="mt-2 text-xs leading-5 text-slate-500">
                    Demo registration fee confirmations are recorded strictly in demo mode and
                    never unlock identity verification or Professional Onboarding.
                  </p>
                </div>
                <div className="flex flex-col gap-3 sm:flex-row">
                  <Link
                    to="/registration-fee"
                    className="inline-flex min-h-[44px] items-center justify-center rounded-xl bg-teal-700 px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-teal-800 whitespace-nowrap"
                  >
                    View Registration Fee
                  </Link>
                  <button
                    type="button"
                    onClick={handleSignOut}
                    className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-5 py-2.5 text-sm font-semibold text-slate-700 transition hover:bg-slate-50 whitespace-nowrap"
                  >
                    <LogOut className="h-4 w-4" />
                    Sign Out
                  </button>
                </div>
              </div>
            ) : decision.isExpired ? (
              <div className="space-y-5" role="alert">
                <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-amber-50 text-amber-700">
                  <CalendarClock className="h-6 w-6" />
                </div>
                <div>
                  <p className="text-xs font-semibold text-amber-800">
                    30-day onboarding window expired
                  </p>
                  <h1 className="mt-1 font-display text-2xl font-extrabold tracking-tight text-slate-950">
                    Re-Payment Required to Resume Onboarding
                  </h1>
                  <p className="mt-2.5 text-sm leading-6 text-slate-600">
                    Your 30-day onboarding window ended on{' '}
                    <span className="font-semibold tabular-nums text-slate-900">
                      {formatDeadlineDate(deadline?.onboardingDeadlineAt)}
                    </span>
                    . Incomplete onboarding, dashboard access, applications, proposals, and
                    notifications remain restricted until a new real $1 USD registration fee
                    payment starts a fresh 30-day period.
                  </p>
                  <p className="mt-3 rounded-xl border border-emerald-200 bg-emerald-50/80 px-4 py-3 text-xs leading-5 text-emerald-950">
                    Your identity verification status remains permanently{' '}
                    <span className="font-bold">APPROVED</span>. You will not need to re-verify
                    your identity after starting a new 30-day window.
                  </p>
                  <p className="mt-3 text-xs leading-5 text-slate-500">
                    Real payment gateway integration will be enabled in a later phase.
                  </p>
                </div>
                <div className="flex flex-col gap-3 sm:flex-row">
                  <Link
                    to="/identity-verification"
                    className="inline-flex min-h-[44px] items-center justify-center rounded-xl border border-slate-200 bg-white px-5 py-2.5 text-sm font-semibold text-slate-700 transition hover:bg-slate-50 whitespace-nowrap"
                  >
                    View Approved Identity
                  </Link>
                  <button
                    type="button"
                    onClick={handleSignOut}
                    className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl px-4 py-2.5 text-sm font-semibold text-slate-600 transition hover:bg-slate-100 whitespace-nowrap"
                  >
                    <LogOut className="h-4 w-4" />
                    Sign Out
                  </button>
                </div>
              </div>
            ) : (
              <div className="space-y-5" role="status" aria-live="polite">
                <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-emerald-50 text-emerald-700">
                  <CheckCircle2 className="h-6 w-6" />
                </div>
                <div>
                  <p className="text-xs font-semibold text-emerald-800">
                    Identity verification approved · Next step
                  </p>
                  <h1 className="mt-1 font-display text-2xl font-extrabold tracking-tight text-slate-950">
                    Professional Onboarding
                  </h1>
                  <p className="mt-2.5 text-sm leading-6 text-slate-600">
                    Your identity verification has been approved. The Professional Onboarding step
                    is not yet available—your dashboard, applications, proposals, and notifications
                    remain restricted until Professional Onboarding is implemented and completed.
                  </p>
                </div>

                {deadline?.onboardingDeadlineAt && (
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-y border-slate-200/80 py-3.5 text-xs tabular-nums text-slate-600">
                    <span className="inline-flex items-center gap-1.5 font-semibold text-slate-900">
                      <CalendarClock className="h-3.5 w-3.5 text-teal-700" />
                      {deadline.daysRemaining ?? 0} days remaining in 30-day onboarding window
                    </span>
                    <span>Deadline: {formatDeadlineDate(deadline.onboardingDeadlineAt)}</span>
                  </div>
                )}

                <div className="flex flex-col gap-3 sm:flex-row">
                  <Link
                    to="/identity-verification"
                    className="inline-flex min-h-[44px] items-center justify-center rounded-xl border border-slate-200 bg-white px-5 py-2.5 text-sm font-semibold text-slate-700 transition hover:bg-slate-50 whitespace-nowrap"
                  >
                    View Verification Status
                  </Link>
                  <button
                    type="button"
                    onClick={handleSignOut}
                    className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl bg-slate-950 px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-slate-800 whitespace-nowrap"
                  >
                    <LogOut className="h-4 w-4" />
                    Sign Out
                  </button>
                </div>
              </div>
            )}
          </div>
        </section>
      </div>
    </main>
  );
}

import React, { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import {
  AlertCircle,
  BadgeCheck,
  CheckCircle2,
  Loader2,
  LockKeyhole,
  Mail,
  MailWarning,
  RefreshCw,
  ShieldCheck
} from 'lucide-react';
import { useAuth, getDefaultDashboardPath } from '../context/AuthContext.tsx';
import { useToast } from '../context/ToastContext.tsx';
import { ApiError, apiFetch, syncDocumentMeta } from '../lib/api.ts';
import { changePendingEmailSchema } from '../shared/validation.ts';
import authImage from '../assets/images/hero_modern_tech_office_1794298134147.jpg';

interface PendingNavState {
  mode?: 'pending';
  email?: string;
  emailSent?: boolean;
  deliveryStatus?: 'SENT' | 'FAILED';
  fromLogin?: boolean;
  cooldownSeconds?: number;
  message?: string;
}

interface VerifyEmailResponse {
  success: boolean;
  verified: boolean;
  onboardingStatus: 'PHONE_VERIFICATION_PENDING';
  phoneVerificationSessionIssued?: boolean;
  redirectTo?: string;
  message: string;
}

interface ResendVerificationResponse {
  success: boolean;
  emailSent: boolean;
  deliveryStatus: 'SENT';
  expiresAt: string;
  cooldownSeconds: number;
  message: string;
}

interface ChangePendingEmailResponse {
  success: boolean;
  emailUpdated: boolean;
  emailSent: boolean;
  deliveryStatus: 'SENT';
  email: string;
  expiresAt: string;
  cooldownSeconds?: number;
  message: string;
}

type VerifyStatus = 'idle' | 'verifying' | 'success' | 'error';

function getFriendlyVerifyError(code: string | undefined, fallback: string): string {
  switch (code) {
    case 'TOKEN_EXPIRED':
      return 'This verification link has expired. Sign in to request a fresh link.';
    case 'TOKEN_ALREADY_USED':
      return 'This verification link has already been used. You can sign in to your account.';
    case 'TOKEN_INVALIDATED':
      return 'This verification link is no longer valid because a newer link was issued or your email changed.';
    case 'EMAIL_MISMATCH':
      return 'This verification link does not match your current email address. Use the link sent to your latest email.';
    default:
      return fallback || 'This verification link is invalid or has expired.';
  }
}

export function VerifyEmailPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const navState = (location.state as PendingNavState | null) ?? null;
  const { user, setUser, refreshUser } = useAuth();
  const { showToast } = useToast();

  // Capture URL token once without keeping it in browser state or displaying it.
  const tokenVerifyStartedRef = useRef(false);
  const isMountedRef = useRef(true);
  const hasUrlTokenOnLoad = useRef(
    typeof window !== 'undefined' && Boolean(new URLSearchParams(window.location.search).get('token'))
  );

  const [verifyStatus, setVerifyStatus] = useState<VerifyStatus>(
    hasUrlTokenOnLoad.current ? 'verifying' : 'idle'
  );
  const [verifyMessage, setVerifyMessage] = useState('');
  const [verifyCode, setVerifyCode] = useState<string | undefined>(undefined);

  // Pending verification screen state
  const [pendingEmail, setPendingEmail] = useState(navState?.email ?? '');
  const [emailSentStatus, setEmailSentStatus] = useState<'sent' | 'failed' | 'login' | 'unknown'>(
    navState?.fromLogin
      ? 'login'
      : navState?.emailSent === false || navState?.deliveryStatus === 'FAILED'
        ? 'failed'
        : navState?.emailSent === true
          ? 'sent'
          : 'unknown'
  );
  const [statusBanner, setStatusBanner] = useState<{
    tone: 'success' | 'warning' | 'error' | 'info';
    text: string;
  } | null>(() => {
    if (!navState?.message) return null;
    if (navState.emailSent === false || navState.deliveryStatus === 'FAILED') {
      return { tone: 'warning', text: navState.message };
    }
    if (navState.fromLogin) {
      return { tone: 'info', text: navState.message };
    }
    return { tone: 'success', text: navState.message };
  });

  // Resend state synced strictly with backend cooldownSeconds / retryAfterSeconds
  const [resending, setResending] = useState(false);
  const [cooldownSeconds, setCooldownSeconds] = useState(
    typeof navState?.cooldownSeconds === 'number' && navState.cooldownSeconds > 0
      ? Math.ceil(navState.cooldownSeconds)
      : 0
  );
  const [sessionExpired, setSessionExpired] = useState(false);

  // Change pending email state
  const [showChangeEmail, setShowChangeEmail] = useState(false);
  const [newEmail, setNewEmail] = useState('');
  const [currentPassword, setCurrentPassword] = useState('');
  const [changingEmail, setChangingEmail] = useState(false);
  const [changeEmailError, setChangeEmailError] = useState('');

  useEffect(() => {
    syncDocumentMeta('Verify Your Email – Worker Vibes');
  }, []);

  useEffect(() => {
    if (cooldownSeconds <= 0) return;
    const timer = window.setInterval(() => {
      setCooldownSeconds((prev) => (prev > 1 ? prev - 1 : 0));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [cooldownSeconds]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (tokenVerifyStartedRef.current) return;
    const params = new URLSearchParams(window.location.search);
    const rawToken = params.get('token');
    if (!rawToken) return;

    tokenVerifyStartedRef.current = true;
    // Remove token from the address bar immediately to prevent accidental exposure or replay.
    window.history.replaceState({}, document.title, window.location.pathname);

    setVerifyStatus('verifying');

    (async () => {
      try {
        const res = await apiFetch<VerifyEmailResponse>('/auth/verify-email', {
          method: 'POST',
          body: JSON.stringify({ token: rawToken.trim() })
        });
        if (!isMountedRef.current) return;
        const message = res.message || 'Your email address has been verified.';
        if (res.verified && res.phoneVerificationSessionIssued) {
          setUser(null);
          navigate('/verify-phone', {
            replace: true,
            state: {
              fromEmailVerification: true,
              message
            }
          });
          return;
        }
        setVerifyStatus('success');
        setVerifyMessage(message);
        await refreshUser();
      } catch (err) {
        if (!isMountedRef.current) return;
        const apiErr = err instanceof ApiError ? err : null;
        setVerifyStatus('error');
        setVerifyCode(apiErr?.code);
        setVerifyMessage(
          getFriendlyVerifyError(apiErr?.code, (err as Error)?.message || 'Verification failed.')
        );
      }
    })();
  }, [navigate, refreshUser, setUser]);

  const handleResend = async () => {
    if (resending || cooldownSeconds > 0) return;
    setResending(true);
    setStatusBanner(null);

    try {
      const res = await apiFetch<ResendVerificationResponse>('/auth/resend-verification', {
        method: 'POST',
        body: JSON.stringify({})
      });
      setSessionExpired(false);
      setEmailSentStatus('sent');
      const nextCooldown =
        typeof res.cooldownSeconds === 'number' && res.cooldownSeconds > 0
          ? Math.ceil(res.cooldownSeconds)
          : 0;
      if (nextCooldown > 0) {
        setCooldownSeconds(nextCooldown);
      }
      setStatusBanner({
        tone: 'success',
        text: res.message || 'A new verification email has been sent. Previous links are now invalid.'
      });
      showToast('Verification email sent.', 'success');
    } catch (err) {
      const apiErr = err instanceof ApiError ? err : null;
      const retryAfter = Number(apiErr?.data?.retryAfterSeconds);
      if (Number.isFinite(retryAfter) && retryAfter > 0) {
        setCooldownSeconds(Math.ceil(retryAfter));
      }

      if (apiErr?.status === 401) {
        setSessionExpired(true);
        setStatusBanner({
          tone: 'error',
          text: 'Your temporary verification session has expired. Please sign in again to resend the email.'
        });
      } else if (apiErr?.code === 'DELIVERY_FAILED' || apiErr?.data?.deliveryStatus === 'FAILED') {
        setEmailSentStatus('failed');
        setStatusBanner({
          tone: 'warning',
          text: apiErr.message || 'We could not send the verification email right now. Please try again later.'
        });
      } else {
        setStatusBanner({
          tone: 'error',
          text: apiErr?.message || 'Unable to resend the verification email right now.'
        });
      }
      showToast(apiErr?.message || 'Unable to resend verification email.', 'error');
    } finally {
      setResending(false);
    }
  };

  const handleChangeEmail = async (e: React.FormEvent) => {
    e.preventDefault();
    if (changingEmail) return;
    setChangeEmailError('');
    setStatusBanner(null);

    const parsed = changePendingEmailSchema.safeParse({
      newEmail,
      currentPassword
    });
    if (!parsed.success) {
      setChangeEmailError(parsed.error.issues[0]?.message || 'Enter a valid email and your current password.');
      return;
    }

    setChangingEmail(true);
    try {
      const res = await apiFetch<ChangePendingEmailResponse>('/auth/change-pending-email', {
        method: 'POST',
        body: JSON.stringify({
          newEmail: parsed.data.newEmail,
          currentPassword: parsed.data.currentPassword
        })
      });

      setCurrentPassword('');
      setNewEmail('');
      setSessionExpired(false);
      setPendingEmail(res.email);
      setEmailSentStatus('sent');
      if (typeof res.cooldownSeconds === 'number' && res.cooldownSeconds > 0) {
        setCooldownSeconds(Math.ceil(res.cooldownSeconds));
      }
      setShowChangeEmail(false);
      setStatusBanner({
        tone: 'success',
        text: `Your email was updated to ${res.email}. Your previous link is now invalid, and a fresh verification link has been sent.`
      });
      showToast('Email address updated. Check your new inbox.', 'success');
    } catch (err) {
      setCurrentPassword('');
      const apiErr = err instanceof ApiError ? err : null;
      const updated = Boolean(apiErr?.data?.emailUpdated);
      const updatedEmail = typeof apiErr?.data?.email === 'string' ? apiErr.data.email : '';

      if (updated && updatedEmail) {
        setPendingEmail(updatedEmail);
        setEmailSentStatus('failed');
        setShowChangeEmail(false);
        setStatusBanner({
          tone: 'warning',
          text:
            apiErr?.message ||
            `Your email was updated to ${updatedEmail}, but we could not send the verification email yet. Please try resending it.`
        });
        showToast('Email updated, but delivery failed. Please retry resend.', 'error');
      } else if (apiErr?.status === 401 && apiErr.code !== 'INVALID_PASSWORD') {
        setSessionExpired(true);
        setChangeEmailError(
          'Your temporary verification session has expired. Please sign in again to change your email.'
        );
      } else {
        setChangeEmailError(apiErr?.message || 'Unable to update your email address.');
      }
    } finally {
      setChangingEmail(false);
    }
  };

  // Already-verified / company / admin / legacy users who visit /verify-email without a token
  const isAlreadyActiveUser =
    verifyStatus === 'idle' &&
    Boolean(user) &&
    (user!.role !== 'USER' || user!.emailVerified || Boolean(user!.isLegacyAccount));

  const bannerClasses = {
    success: 'border-emerald-200 bg-emerald-50 text-emerald-900',
    warning: 'border-amber-200 bg-amber-50 text-amber-900',
    error: 'border-red-200 bg-red-50 text-red-900',
    info: 'border-sky-200 bg-sky-50 text-sky-900'
  };

  return (
    <main className="auth-page min-h-screen px-4 py-6 sm:px-6 lg:py-10">
      <div className="auth-layout mx-auto grid w-full max-w-7xl overflow-hidden rounded-[2rem] border border-white/80 bg-white shadow-[0_36px_110px_-42px_rgba(15,35,60,.32)] lg:min-h-[min(780px,calc(100vh-5rem))] lg:grid-cols-[.94fr_1.06fr]">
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
              <span className="inline-flex items-center gap-2 rounded-full border border-white/20 bg-white/10 px-3.5 py-2 text-[10px] font-bold uppercase tracking-[.16em] text-teal-100 backdrop-blur-md">
                <ShieldCheck className="h-3.5 w-3.5" />
                Account Verification
              </span>
              <h2 className="mt-6 font-display text-4xl font-extrabold leading-[1.08] tracking-tight xl:text-5xl">
                Confirm your email to <span className="text-teal-300">unlock access.</span>
              </h2>
              <p className="mt-5 max-w-md text-sm leading-7 text-slate-200">
                Verifying your email protects your account and ensures you receive timely updates on applications and projects.
              </p>
            </div>
          </div>

          <div className="relative z-10 mt-12 max-w-lg rounded-2xl border border-white/15 bg-slate-950/45 p-4 backdrop-blur-xl">
            <div className="flex items-start gap-3">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-teal-300/15 text-teal-200">
                <BadgeCheck className="h-5 w-5" />
              </span>
              <div>
                <p className="text-xs font-bold text-white">Simple 2-step protection</p>
                <p className="mt-1 text-[11px] leading-5 text-slate-300">
                  Step 1: Verify your email address. Step 2: Complete phone verification during onboarding.
                </p>
              </div>
            </div>
          </div>
          <p className="relative z-10 mt-8 text-[10px] font-medium tracking-wide text-white/55">
            SECURE ACCOUNT ONBOARDING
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
              <span className="inline-flex items-center gap-1.5 text-[10px] font-semibold text-slate-500">
                <LockKeyhole className="h-3.5 w-3.5 text-teal-700" /> Verification
              </span>
            </div>

            <div className="auth-card rounded-[1.6rem] border border-slate-200/80 bg-white p-6 shadow-[0_16px_50px_-40px_rgba(15,23,42,.35)] sm:p-8">
              {/* Token Verification: Loading */}
              {verifyStatus === 'verifying' && (
                <div className="py-6 text-center" role="status" aria-live="polite">
                  <Loader2 className="mx-auto h-10 w-10 animate-spin text-teal-700" />
                  <h1 className="mt-4 font-display text-2xl font-extrabold text-slate-950">
                    Verifying your email...
                  </h1>
                  <p className="mt-2 text-sm text-slate-500">
                    Please wait a moment while we confirm your verification link.
                  </p>
                </div>
              )}

              {/* Token Verification: Success */}
              {verifyStatus === 'success' && (
                <div className="space-y-5" role="status" aria-live="polite">
                  <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-emerald-50 text-emerald-700">
                    <CheckCircle2 className="h-6 w-6" />
                  </div>
                  <div>
                    <h1 className="font-display text-2xl font-extrabold text-slate-950">
                      Email verified
                    </h1>
                    <p className="mt-2 text-sm leading-6 text-slate-600">
                      {verifyMessage || 'Your email address has been verified successfully.'}
                    </p>
                    <p className="mt-3 rounded-xl border border-slate-200 bg-slate-50 p-3.5 text-xs leading-5 text-slate-600">
                      <strong className="font-semibold text-slate-900">Next onboarding step:</strong>{' '}
                      Phone verification will be completed in the next step of Worker Vibes onboarding. You can sign in now to continue.
                    </p>
                  </div>
                  <div className="flex flex-col gap-3 sm:flex-row">
                    {user && (user.emailVerified || user.isLegacyAccount || user.role !== 'USER') ? (
                      <Link
                        to={getDefaultDashboardPath(user)}
                        className="auth-submit inline-flex items-center justify-center text-center"
                      >
                        Go to Dashboard
                      </Link>
                    ) : (
                      <Link
                        to="/auth?mode=login"
                        className="auth-submit inline-flex items-center justify-center text-center"
                      >
                        Sign In to Continue
                      </Link>
                    )}
                  </div>
                </div>
              )}

              {/* Token Verification: Error */}
              {verifyStatus === 'error' && (
                <div className="space-y-5" role="alert">
                  <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-red-50 text-red-700">
                    <AlertCircle className="h-6 w-6" />
                  </div>
                  <div>
                    <h1 className="font-display text-2xl font-extrabold text-slate-950">
                      Verification link couldn’t be used
                    </h1>
                    <p className="mt-2 text-sm leading-6 text-slate-600">{verifyMessage}</p>
                    {verifyCode === 'TOKEN_ALREADY_USED' && (
                      <p className="mt-2 text-xs text-slate-500">
                        If you already verified this email, sign in directly with your password.
                      </p>
                    )}
                  </div>
                  <div className="flex flex-col gap-3 sm:flex-row">
                    <Link
                      to="/auth?mode=login"
                      className="auth-submit inline-flex items-center justify-center text-center"
                    >
                      Go to Sign In
                    </Link>
                    <Link
                      to="/"
                      className="inline-flex items-center justify-center rounded-xl border border-slate-200 px-4 py-3 text-xs font-semibold text-slate-700 transition hover:bg-slate-50"
                    >
                      Return Home
                    </Link>
                  </div>
                </div>
              )}

              {/* Already verified / active user visiting /verify-email directly */}
              {isAlreadyActiveUser && (
                <div className="space-y-5">
                  <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-emerald-50 text-emerald-700">
                    <BadgeCheck className="h-6 w-6" />
                  </div>
                  <div>
                    <h1 className="font-display text-2xl font-extrabold text-slate-950">
                      Your account is already verified
                    </h1>
                    <p className="mt-2 text-sm leading-6 text-slate-600">
                      You are signed in as <span className="font-semibold text-slate-900">{user!.email}</span>. No email verification action is needed.
                    </p>
                  </div>
                  <Link
                    to={getDefaultDashboardPath(user)}
                    className="auth-submit inline-flex items-center justify-center text-center"
                  >
                    Go to Workspace
                  </Link>
                </div>
              )}

              {/* Pending Email Verification Screen */}
              {verifyStatus === 'idle' && !isAlreadyActiveUser && (
                <div className="space-y-5">
                  <div
                    className={`flex h-12 w-12 items-center justify-center rounded-2xl ${
                      emailSentStatus === 'failed'
                        ? 'bg-amber-50 text-amber-700'
                        : 'bg-teal-50 text-teal-800'
                    }`}
                  >
                    {emailSentStatus === 'failed' ? (
                      <MailWarning className="h-6 w-6" />
                    ) : (
                      <Mail className="h-6 w-6" />
                    )}
                  </div>

                  <div>
                    <p className="text-[10px] font-extrabold uppercase tracking-[.16em] text-teal-800">
                      Email Verification Pending
                    </p>
                    <h1 className="mt-1.5 font-display text-2xl font-extrabold text-slate-950">
                      {emailSentStatus === 'failed'
                        ? 'Verification email not sent yet'
                        : 'Check your email inbox'}
                    </h1>
                    <p className="mt-2 text-sm leading-6 text-slate-600">
                      {emailSentStatus === 'failed' ? (
                        <>
                          Your account is waiting for email verification
                          {pendingEmail ? (
                            <>
                              {' '}for <span className="font-semibold text-slate-900">{pendingEmail}</span>
                            </>
                          ) : null}
                          , but the verification email could not be delivered right now. Use the resend button below to try again.
                        </>
                      ) : emailSentStatus === 'login' ? (
                        <>
                          Please verify your email address
                          {pendingEmail ? (
                            <>
                              {' '}(<span className="font-semibold text-slate-900">{pendingEmail}</span>)
                            </>
                          ) : null}{' '}
                          before accessing your dashboard. Check your inbox for an active link or request a new one below.
                        </>
                      ) : (
                        <>
                          We sent a verification link
                          {pendingEmail ? (
                            <>
                              {' '}to <span className="font-semibold text-slate-900">{pendingEmail}</span>
                            </>
                          ) : null}
                          . Click the link within <span className="font-semibold text-slate-900">30 minutes</span> to verify your account.
                        </>
                      )}
                    </p>
                  </div>

                  {statusBanner && (
                    <div
                      role={statusBanner.tone === 'error' ? 'alert' : 'status'}
                      aria-live="polite"
                      className={`rounded-xl border px-4 py-3 text-xs leading-5 ${bannerClasses[statusBanner.tone]}`}
                    >
                      {statusBanner.text}
                    </div>
                  )}

                  {/* Resend Verification Button */}
                  <div className="space-y-2.5">
                    <button
                      type="button"
                      onClick={handleResend}
                      disabled={resending || cooldownSeconds > 0 || sessionExpired}
                      className="auth-submit inline-flex items-center justify-center gap-2 disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      <RefreshCw className={`h-4 w-4 ${resending ? 'animate-spin' : ''}`} />
                      {resending
                        ? 'Sending Verification Email...'
                        : cooldownSeconds > 0
                          ? `Resend Available in ${cooldownSeconds}s`
                          : 'Resend Verification Email'}
                    </button>
                    {cooldownSeconds > 0 && (
                      <p className="text-center text-[11px] text-slate-500" aria-live="polite">
                        To protect your inbox, please wait {cooldownSeconds} seconds before requesting another link.
                      </p>
                    )}
                  </div>

                  {/* Change Pending Email Toggle & Form */}
                  {!sessionExpired && (
                    <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4">
                      <div className="flex items-center justify-between gap-3">
                        <div>
                          <p className="text-xs font-semibold text-slate-900">Used the wrong email?</p>
                          <p className="text-[11px] text-slate-500">
                            Update your pending email address. Previous verification links will be invalidated.
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            setShowChangeEmail((prev) => !prev);
                            setChangeEmailError('');
                          }}
                          className="shrink-0 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-800 transition hover:bg-slate-100"
                        >
                          {showChangeEmail ? 'Cancel' : 'Change Email'}
                        </button>
                      </div>

                      {showChangeEmail && (
                        <form onSubmit={handleChangeEmail} className="mt-4 space-y-3 border-t border-slate-200 pt-4">
                          <div>
                            <label
                              htmlFor="change-pending-new-email"
                              className="mb-1 block text-xs font-semibold text-[#111827]"
                            >
                              New Email Address
                            </label>
                            <input
                              id="change-pending-new-email"
                              type="email"
                              required
                              autoComplete="email"
                              value={newEmail}
                              onChange={(e) => setNewEmail(e.target.value)}
                              placeholder="name@example.com"
                              className="auth-field"
                            />
                          </div>
                          <div>
                            <label
                              htmlFor="change-pending-current-password"
                              className="mb-1 block text-xs font-semibold text-[#111827]"
                            >
                              Current Password
                            </label>
                            <input
                              id="change-pending-current-password"
                              type="password"
                              required
                              autoComplete="current-password"
                              value={currentPassword}
                              onChange={(e) => setCurrentPassword(e.target.value)}
                              placeholder="Enter your current password"
                              className="auth-field"
                            />
                          </div>

                          {changeEmailError && (
                            <p role="alert" className="text-xs font-medium text-red-700">
                              {changeEmailError}
                            </p>
                          )}

                          <button
                            type="submit"
                            disabled={changingEmail}
                            className="w-full rounded-xl bg-slate-950 px-4 py-2.5 text-xs font-semibold text-white transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60"
                          >
                            {changingEmail ? 'Updating Email...' : 'Update Email & Send Link'}
                          </button>
                        </form>
                      )}
                    </div>
                  )}

                  {sessionExpired && (
                    <Link
                      to="/auth?mode=login"
                      className="inline-flex w-full items-center justify-center rounded-xl border border-slate-200 px-4 py-2.5 text-xs font-semibold text-slate-800 transition hover:bg-slate-50"
                    >
                      Sign In to Refresh Verification Session
                    </Link>
                  )}

                  <div className="flex items-center justify-between border-t border-slate-100 pt-4">
                    <Link
                      to="/auth?mode=login"
                      className="text-xs font-semibold text-slate-500 transition hover:text-slate-900"
                    >
                      ← Back to Sign In
                    </Link>
                    <span className="inline-flex items-center gap-1.5 text-[10px] font-medium text-slate-400">
                      <LockKeyhole className="h-3 w-3" /> Check spam folder too
                    </span>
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

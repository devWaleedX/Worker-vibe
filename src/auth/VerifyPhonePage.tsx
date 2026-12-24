import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import {
  BadgeCheck,
  CheckCircle2,
  Loader2,
  LockKeyhole,
  LogOut,
  Phone,
  RefreshCw,
  ShieldCheck
} from 'lucide-react';
import {
  getDefaultDashboardPath,
  isWorkerPhoneVerificationPending,
  useAuth
} from '../context/AuthContext.tsx';
import { useToast } from '../context/ToastContext.tsx';
import { ApiError, syncDocumentMeta } from '../lib/api.ts';
import { normalizePhoneToE164 } from '../shared/phone.ts';
import { PhoneNumberInput } from '../components/PhoneNumberInput.tsx';
import authImage from '../assets/images/hero_modern_tech_office_1794298134147.jpg';
import {
  extractRemainingAttempts,
  extractRetryAfterSeconds,
  fetchPhoneStatus,
  formatCooldownLabel,
  getFriendlyPhoneError,
  isAllowedOnVerifyPhone,
  isValidSixDigitOtp,
  requestPhoneOtp,
  sanitizeOtpInput,
  submitChangePendingPhone,
  submitPhoneOtp,
  type PhoneStatusResponse
} from './verifyPhoneUtils.ts';

interface HandoffNavState {
  fromEmailVerification?: boolean;
  message?: string;
}

type BannerState = {
  tone: 'success' | 'warning' | 'error' | 'info';
  text: string;
};

export function VerifyPhonePage() {
  const { user, isLoading: authLoading, setUser, refreshUser, logout } = useAuth();
  const { showToast } = useToast();
  const navigate = useNavigate();
  const location = useLocation();
  const navState = (location.state as HandoffNavState | null) ?? null;

  const isMountedRef = useRef(true);
  const prefilledSuggestedRef = useRef(false);
  const verificationCompletedRef = useRef(false);

  const [statusLoading, setStatusLoading] = useState(true);
  const [statusError, setStatusError] = useState('');
  const [phoneStatus, setPhoneStatus] = useState<PhoneStatusResponse | null>(null);
  const [sessionInvalid, setSessionInvalid] = useState(false);
  const [sessionExpired, setSessionExpired] = useState(false);

  // Send OTP form state (never auto-sent on mount)
  const [phoneCountry, setPhoneCountry] = useState('');
  const [phoneNumber, setPhoneNumber] = useState('');
  const [sendingOtp, setSendingOtp] = useState(false);
  const [cooldownSeconds, setCooldownSeconds] = useState(0);
  const [otpSentAtLeastOnce, setOtpSentAtLeastOnce] = useState(false);

  // Verify OTP form state
  const [otpCode, setOtpCode] = useState('');
  const [verifyingOtp, setVerifyingOtp] = useState(false);
  const [remainingAttempts, setRemainingAttempts] = useState<number | null>(null);
  const [otpLocked, setOtpLocked] = useState(false);

  // Completion state (for restricted email-to-phone handoff transitioning to login)
  const [verificationComplete, setVerificationComplete] = useState(false);
  const [verifiedMaskedPhone, setVerifiedMaskedPhone] = useState<string | null>(null);

  // Feedback banner
  const [banner, setBanner] = useState<BannerState | null>(() => {
    if (navState?.fromEmailVerification) {
      return {
        tone: 'success',
        text: navState.message || 'Email address verified successfully. Verify your phone number to continue.'
      };
    }
    return null;
  });

  // Change pending phone collapsible form state
  const [showChangePhone, setShowChangePhone] = useState(false);
  const [newPhoneCountry, setNewPhoneCountry] = useState('');
  const [newPhoneNumber, setNewPhoneNumber] = useState('');
  const [currentPassword, setCurrentPassword] = useState('');
  const [changingPhone, setChangingPhone] = useState(false);
  const [changePhoneError, setChangePhoneError] = useState('');

  useEffect(() => {
    syncDocumentMeta('Verify Your Phone Number – Worker Vibes');
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (cooldownSeconds <= 0) return;
    const timer = window.setInterval(() => {
      setCooldownSeconds((prev) => (prev > 1 ? prev - 1 : 0));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [cooldownSeconds]);

  const applyStatusSnapshot = useCallback((snapshot: PhoneStatusResponse) => {
    setPhoneStatus(snapshot);
    setCooldownSeconds(Math.max(0, Math.ceil(snapshot.resendCooldownSeconds || 0)));
    setRemainingAttempts(snapshot.remainingAttempts);
    setOtpSentAtLeastOnce(Boolean(snapshot.expiresAt));
    if (snapshot.remainingAttempts === 0 && snapshot.expiresAt) {
      setOtpLocked(true);
    }

    if (!prefilledSuggestedRef.current && snapshot.suggestedPhone) {
      prefilledSuggestedRef.current = true;
      const normalized = normalizePhoneToE164(snapshot.suggestedPhone);
      if (normalized.ok) {
        setPhoneCountry(normalized.country || '');
        setPhoneNumber(normalized.e164);
      } else {
        setPhoneNumber(snapshot.suggestedPhone);
      }
    }
  }, []);

  useEffect(() => {
    if (authLoading || verificationCompletedRef.current) return;

    // Signed-in users who are not eligible for required phone verification redirect without probing.
    if (user && !isWorkerPhoneVerificationPending(user)) {
      setStatusLoading(false);
      return;
    }

    let cancelled = false;
    setStatusLoading(true);
    setStatusError('');

    fetchPhoneStatus()
      .then((snapshot) => {
        if (cancelled || !isMountedRef.current) return;
        if (!isAllowedOnVerifyPhone(user, snapshot)) {
          setSessionInvalid(true);
          return;
        }
        applyStatusSnapshot(snapshot);
      })
      .catch((err) => {
        if (cancelled || !isMountedRef.current) return;
        const apiErr = err instanceof ApiError ? err : null;
        if (apiErr?.status === 401 || apiErr?.status === 403) {
          setSessionInvalid(true);
          return;
        }
        setStatusError(
          apiErr?.message || 'Unable to load your phone verification status right now.'
        );
      })
      .finally(() => {
        if (!cancelled && isMountedRef.current) {
          setStatusLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [authLoading, user, applyStatusSnapshot]);

  const handleSendOtp = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (sendingOtp || cooldownSeconds > 0 || sessionExpired) return;

    setSendingOtp(true);
    setBanner(null);

    try {
      const res = await requestPhoneOtp({
        phone: phoneNumber,
        phoneCountry
      });
      if (!isMountedRef.current) return;

      setOtpSentAtLeastOnce(true);
      setOtpLocked(false);
      setOtpCode('');
      setRemainingAttempts(res.remainingAttempts);
      setCooldownSeconds(Math.max(0, Math.ceil(res.cooldownSeconds || 0)));
      setPhoneStatus((prev) =>
        prev
          ? {
              ...prev,
              maskedPhone: res.maskedPhone,
              hasPendingPhone: true,
              expiresAt: res.expiresAt,
              remainingAttempts: res.remainingAttempts,
              resendCooldownSeconds: res.cooldownSeconds,
              hourlyRemaining: Math.max(0, prev.hourlyRemaining - 1),
              dailyRemaining: Math.max(0, prev.dailyRemaining - 1)
            }
          : prev
      );
      setBanner({
        tone: 'success',
        text: `Verification code sent to ${res.maskedPhone}. Enter the 6-digit code below within 10 minutes.`
      });
      showToast('Verification code sent via SMS.', 'success');
    } catch (err) {
      if (!isMountedRef.current) return;
      const apiErr = err instanceof ApiError ? err : null;
      const retryAfter = extractRetryAfterSeconds(err);
      if (retryAfter > 0) {
        setCooldownSeconds(retryAfter);
      }

      if (apiErr?.status === 401) {
        setSessionExpired(true);
        setBanner({
          tone: 'error',
          text: 'Your verification session has expired. Please sign in again to continue.'
        });
      } else if (apiErr?.code === 'PASSWORD_CONFIRMATION_REQUIRED') {
        setNewPhoneCountry(phoneCountry);
        setNewPhoneNumber(phoneNumber);
        setShowChangePhone(true);
        setChangePhoneError('');
        setBanner({
          tone: 'warning',
          text: getFriendlyPhoneError(apiErr.code, apiErr.message)
        });
      } else if (apiErr?.code === 'ALREADY_VERIFIED') {
        verificationCompletedRef.current = true;
        if (user) {
          const refreshedUser = await refreshUser();
          navigate(getDefaultDashboardPath(refreshedUser), { replace: true });
        } else {
          setVerificationComplete(true);
        }
      } else {
        const tone =
          apiErr?.code === 'DELIVERY_FAILED' || apiErr?.code === 'OTP_SECRET_NOT_CONFIGURED'
            ? 'warning'
            : 'error';
        setBanner({
          tone,
          text: getFriendlyPhoneError(
            apiErr?.code,
            (err as Error)?.message || 'Unable to send verification code.'
          )
        });
      }
      showToast(
        getFriendlyPhoneError(apiErr?.code, (err as Error)?.message || 'Could not send code.'),
        'error'
      );
    } finally {
      if (isMountedRef.current) {
        setSendingOtp(false);
      }
    }
  };

  const handleVerifyOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (verifyingOtp || sessionExpired) return;

    const cleaned = sanitizeOtpInput(otpCode);
    setOtpCode(cleaned);
    if (!isValidSixDigitOtp(cleaned)) {
      setBanner({
        tone: 'error',
        text: 'Enter the 6-digit verification code sent to your phone.'
      });
      return;
    }

    setVerifyingOtp(true);
    setBanner(null);

    try {
      const res = await submitPhoneOtp(cleaned);
      if (!isMountedRef.current) return;

      verificationCompletedRef.current = true;
      setOtpCode('');
      setVerifiedMaskedPhone(res.maskedPhone || phoneStatus?.maskedPhone || null);
      showToast('Phone number verified successfully.', 'success');

      if (res.sessionTransition === 'AUTHENTICATED') {
        const refreshedUser = await refreshUser();
        navigate(getDefaultDashboardPath(refreshedUser), { replace: true });
        return;
      }

      // Direct email-to-phone handoff completes cleanly into the normal sign-in flow.
      setUser(null);
      setVerificationComplete(true);
    } catch (err) {
      if (!isMountedRef.current) return;
      const apiErr = err instanceof ApiError ? err : null;
      const attemptsLeft = extractRemainingAttempts(err);
      if (attemptsLeft !== null) {
        setRemainingAttempts(attemptsLeft);
        if (attemptsLeft === 0) {
          setOtpLocked(true);
        }
      }

      if (apiErr?.status === 401) {
        setSessionExpired(true);
        setBanner({
          tone: 'error',
          text: 'Your verification session has expired. Please sign in again to continue.'
        });
      } else if (apiErr?.code === 'OTP_LOCKED') {
        setOtpLocked(true);
        setRemainingAttempts(0);
        setBanner({
          tone: 'error',
          text: getFriendlyPhoneError(apiErr.code, apiErr.message, 0)
        });
      } else if (apiErr?.code === 'ALREADY_VERIFIED') {
        verificationCompletedRef.current = true;
        if (user) {
          const refreshedUser = await refreshUser();
          navigate(getDefaultDashboardPath(refreshedUser), { replace: true });
        } else {
          setVerificationComplete(true);
        }
      } else {
        setBanner({
          tone: 'error',
          text: getFriendlyPhoneError(
            apiErr?.code,
            (err as Error)?.message || 'Unable to verify the code.',
            attemptsLeft
          )
        });
      }
    } finally {
      if (isMountedRef.current) {
        setVerifyingOtp(false);
      }
    }
  };

  const handleChangePhone = async (e: React.FormEvent) => {
    e.preventDefault();
    if (changingPhone || sessionExpired) return;
    setChangePhoneError('');
    setBanner(null);

    setChangingPhone(true);
    try {
      const res = await submitChangePendingPhone({
        currentPassword,
        phone: newPhoneNumber,
        phoneCountry: newPhoneCountry
      });
      if (!isMountedRef.current) return;

      setCurrentPassword('');
      setPhoneCountry(newPhoneCountry);
      setPhoneNumber(newPhoneNumber);
      setNewPhoneNumber('');
      setShowChangePhone(false);
      setOtpSentAtLeastOnce(true);
      setOtpLocked(false);
      setOtpCode('');
      setRemainingAttempts(res.remainingAttempts);
      setCooldownSeconds(Math.max(0, Math.ceil(res.cooldownSeconds || 0)));
      setPhoneStatus((prev) =>
        prev
          ? {
              ...prev,
              maskedPhone: res.maskedPhone,
              hasPendingPhone: true,
              expiresAt: res.expiresAt,
              remainingAttempts: res.remainingAttempts,
              resendCooldownSeconds: res.cooldownSeconds,
              hourlyRemaining: Math.max(0, prev.hourlyRemaining - 1),
              dailyRemaining: Math.max(0, prev.dailyRemaining - 1)
            }
          : prev
      );
      setBanner({
        tone: 'success',
        text: `Pending phone updated to ${res.maskedPhone}. Previous codes are invalid, and a fresh 6-digit code has been sent.`
      });
      showToast('Phone number updated and verification code sent.', 'success');
    } catch (err) {
      setCurrentPassword('');
      if (!isMountedRef.current) return;
      const apiErr = err instanceof ApiError ? err : null;
      const retryAfter = extractRetryAfterSeconds(err);
      if (retryAfter > 0) {
        setCooldownSeconds(retryAfter);
      }

      if (apiErr?.status === 401 && apiErr.code !== 'INVALID_PASSWORD') {
        setSessionExpired(true);
        setChangePhoneError(
          'Your verification session has expired. Please sign in again to change your phone number.'
        );
      } else {
        setChangePhoneError(
          getFriendlyPhoneError(
            apiErr?.code,
            (err as Error)?.message || 'Unable to update your phone number right now.'
          )
        );
      }
    } finally {
      if (isMountedRef.current) {
        setChangingPhone(false);
      }
    }
  };

  const handleSignOut = async () => {
    await logout();
    navigate('/auth?mode=login', { replace: true });
  };

  const handleRetryStatus = async () => {
    setStatusError('');
    setStatusLoading(true);
    try {
      const snapshot = await fetchPhoneStatus();
      if (!isMountedRef.current) return;
      if (!isAllowedOnVerifyPhone(user, snapshot)) {
        setSessionInvalid(true);
        return;
      }
      applyStatusSnapshot(snapshot);
    } catch (err) {
      if (!isMountedRef.current) return;
      const apiErr = err instanceof ApiError ? err : null;
      if (apiErr?.status === 401 || apiErr?.status === 403) {
        setSessionInvalid(true);
        return;
      }
      setStatusError(apiErr?.message || 'Unable to load phone verification status right now.');
    } finally {
      if (isMountedRef.current) {
        setStatusLoading(false);
      }
    }
  };

  // Redirect guards (skipped once verification completes on this screen)
  if (!verificationComplete) {
    if (authLoading || statusLoading) {
      return (
        <main className="auth-page min-h-screen flex items-center justify-center px-4 py-10">
          <div className="flex items-center gap-3 text-sm font-medium text-slate-600" role="status">
            <Loader2 className="h-5 w-5 animate-spin text-teal-700" />
            <span>Checking phone verification status...</span>
          </div>
        </main>
      );
    }

    if (user && user.role === 'USER' && !user.emailVerified && !user.isLegacyAccount) {
      return <Navigate to="/verify-email" replace />;
    }

    if (user && !isWorkerPhoneVerificationPending(user)) {
      return <Navigate to={getDefaultDashboardPath(user)} replace />;
    }

    if (sessionInvalid) {
      return <Navigate to="/auth?mode=login" replace />;
    }
  }

  const bannerClasses: Record<BannerState['tone'], string> = {
    success: 'border-emerald-200 bg-emerald-50 text-emerald-900',
    warning: 'border-amber-200 bg-amber-50 text-amber-900',
    error: 'border-red-200 bg-red-50 text-red-900',
    info: 'border-sky-200 bg-sky-50 text-sky-900'
  };

  const isRestrictedHandoff = !user && !verificationComplete;
  const maxAttempts = phoneStatus?.maxAttempts ?? 5;
  const maskedPhone = phoneStatus?.maskedPhone ?? null;
  const hourlyRemaining = phoneStatus?.hourlyRemaining ?? null;
  const dailyRemaining = phoneStatus?.dailyRemaining ?? null;
  const smsUnavailable = phoneStatus !== null && !phoneStatus.smsConfigured;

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
              <p className="inline-flex items-center gap-2 text-[11px] font-bold uppercase tracking-[.16em] text-teal-200">
                <ShieldCheck className="h-4 w-4" />
                <span>Account Verification</span>
                <span aria-hidden="true">·</span>
                <span>Step 2 of 2</span>
              </p>
              <h2 className="mt-5 font-display text-4xl font-extrabold leading-[1.08] tracking-tight xl:text-5xl">
                Confirm your phone to <span className="text-teal-300">unlock access.</span>
              </h2>
              <p className="mt-5 max-w-md text-sm leading-7 text-slate-200">
                A quick 6-digit SMS code confirms your mobile number so you can access your Worker
                dashboard, apply to jobs, and submit project proposals.
              </p>
            </div>
          </div>

          <div className="relative z-10 mt-12 max-w-lg rounded-2xl border border-white/15 bg-slate-950/45 p-5 backdrop-blur-xl">
            <div className="flex items-start gap-3">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-teal-300/15 text-teal-200">
                <BadgeCheck className="h-5 w-5" />
              </span>
              <div>
                <p className="text-xs font-bold text-white">Protected SMS verification</p>
                <p className="mt-1 text-[11px] leading-5 text-slate-300">
                  Codes expire after 10 minutes, work once, and never unlock your account without
                  your password.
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
              <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-slate-500">
                <LockKeyhole className="h-3.5 w-3.5 text-teal-700" />
                Step 2 of 2
              </span>
            </div>

            <div className="auth-card rounded-[1.6rem] border border-slate-200/80 bg-white p-6 shadow-[0_16px_50px_-40px_rgba(15,23,42,.35)] sm:p-8">
              {verificationComplete ? (
                <div className="space-y-5" role="status" aria-live="polite">
                  <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-emerald-50 text-emerald-700">
                    <CheckCircle2 className="h-6 w-6" />
                  </div>
                  <div>
                    <h1 className="font-display text-2xl font-extrabold text-slate-950">
                      Phone Number Verified
                    </h1>
                    <p className="mt-2 text-sm leading-6 text-slate-600">
                      {verifiedMaskedPhone ? (
                        <>
                          Your mobile number{' '}
                          <span className="font-mono font-semibold text-slate-900">
                            {verifiedMaskedPhone}
                          </span>{' '}
                          has been verified successfully.
                        </>
                      ) : (
                        'Your mobile number has been verified successfully.'
                      )}
                    </p>
                    <p className="mt-3 rounded-xl border border-slate-200 bg-slate-50 p-4 text-xs leading-5 text-slate-600">
                      Sign in with your email and password to continue to your Worker dashboard and
                      finish onboarding.
                    </p>
                  </div>
                  <Link
                    to="/auth?mode=login"
                    className="auth-submit inline-flex min-h-[44px] w-full items-center justify-center text-center"
                  >
                    Sign In to Continue
                  </Link>
                </div>
              ) : statusError ? (
                <div className="space-y-5" role="alert">
                  <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-red-50 text-red-700">
                    <LockKeyhole className="h-6 w-6" />
                  </div>
                  <div>
                    <h1 className="font-display text-2xl font-extrabold text-slate-950">
                      Verify Your Phone Number
                    </h1>
                    <p className="mt-2 text-sm leading-6 text-slate-600">{statusError}</p>
                  </div>
                  <div className="flex flex-col gap-3 sm:flex-row">
                    <button
                      type="button"
                      onClick={handleRetryStatus}
                      className="auth-submit inline-flex min-h-[44px] items-center justify-center gap-2"
                    >
                      <RefreshCw className="h-4 w-4" />
                      Try Again
                    </button>
                    <Link
                      to="/auth?mode=login"
                      className="inline-flex min-h-[44px] items-center justify-center rounded-xl border border-slate-200 px-5 py-2.5 text-xs font-semibold text-slate-700 transition hover:bg-slate-50"
                    >
                      Go to Sign In
                    </Link>
                  </div>
                </div>
              ) : (
                <div className="space-y-6">
                  <div className="flex items-start gap-4">
                    <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-teal-50 text-teal-800">
                      <Phone className="h-6 w-6" />
                    </div>
                    <div className="min-w-0">
                      <p className="text-[11px] font-bold uppercase tracking-[.14em] text-teal-800">
                        SMS Verification · Pending
                      </p>
                      <h1 className="mt-1 font-display text-2xl font-extrabold tracking-tight text-slate-950">
                        Verify Your Phone Number
                      </h1>
                      <p className="mt-1.5 text-sm leading-6 text-slate-600">
                        We will send a 6-digit one-time verification code by SMS. Your dashboard,
                        applications, and proposals remain locked until verified.
                      </p>
                    </div>
                  </div>

                  {/* Unboxed pending phone summary & quotas */}
                  <div className="rounded-xl border border-slate-200 bg-slate-50/80 px-4 py-3.5">
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <span className="text-xs font-medium text-slate-500">
                        Pending mobile number
                      </span>
                      <span className="font-mono text-sm font-bold text-slate-950">
                        {maskedPhone || 'Not provided yet'}
                      </span>
                    </div>
                    {(hourlyRemaining !== null || dailyRemaining !== null || remainingAttempts !== null) && (
                      <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 border-t border-slate-200/80 pt-2 text-[11px] text-slate-500">
                        {hourlyRemaining !== null && (
                          <span>{hourlyRemaining} sends left this hour</span>
                        )}
                        {hourlyRemaining !== null && dailyRemaining !== null && (
                          <span aria-hidden="true">·</span>
                        )}
                        {dailyRemaining !== null && (
                          <span>{dailyRemaining} left today</span>
                        )}
                        {remainingAttempts !== null && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>
                              {remainingAttempts} of {maxAttempts} code attempts remaining
                            </span>
                          </>
                        )}
                      </div>
                    )}
                  </div>

                  {smsUnavailable && (
                    <div
                      role="status"
                      className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs leading-5 text-amber-900"
                    >
                      SMS delivery is not currently available on this server. Once configured, click{' '}
                      <span className="font-semibold">Send Verification Code</span> to receive your
                      OTP.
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

                  {/* Step 1: Send / Resend Verification Code */}
                  <form onSubmit={handleSendOtp} className="space-y-3">
                    <div>
                      <label
                        htmlFor="verify-phone-number"
                        className="mb-1.5 block text-xs font-semibold text-[#111827]"
                      >
                        {phoneStatus?.hasPendingPhone
                          ? 'Confirm your pending phone number'
                          : 'Mobile phone number'}
                      </label>
                      <PhoneNumberInput
                        id="verify-phone-number"
                        countryCode={phoneCountry}
                        phoneNumber={phoneNumber}
                        onCountryCodeChange={setPhoneCountry}
                        onPhoneNumberChange={setPhoneNumber}
                        disabled={sendingOtp || sessionExpired}
                      />
                      {phoneStatus?.hasPendingPhone && (
                        <p className="mt-1.5 text-[11px] text-slate-500">
                          Enter the full number matching{' '}
                          <span className="font-mono font-medium text-slate-700">
                            {maskedPhone}
                          </span>{' '}
                          to receive an SMS code, or change it below with your password.
                        </p>
                      )}
                    </div>

                    <button
                      type="submit"
                      disabled={sendingOtp || cooldownSeconds > 0 || sessionExpired}
                      className="auth-submit inline-flex min-h-[44px] w-full items-center justify-center gap-2 disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      {sendingOtp ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <RefreshCw className="h-4 w-4" />
                      )}
                      {sendingOtp
                        ? 'Sending Code...'
                        : cooldownSeconds > 0
                          ? `Resend Code in ${formatCooldownLabel(cooldownSeconds)}`
                          : otpSentAtLeastOnce
                            ? 'Resend Verification Code'
                            : 'Send Verification Code'}
                    </button>

                    {cooldownSeconds > 0 && (
                      <p className="text-center text-[11px] text-slate-500" aria-live="polite">
                        Please wait {formatCooldownLabel(cooldownSeconds)} before requesting another
                        SMS code.
                      </p>
                    )}
                  </form>

                  {/* Step 2: Enter 6-Digit OTP */}
                  <form
                    onSubmit={handleVerifyOtp}
                    className="space-y-3 border-t border-slate-200/80 pt-5"
                  >
                    <div>
                      <div className="mb-1.5 flex items-baseline justify-between gap-2">
                        <label
                          htmlFor="verify-phone-otp"
                          className="text-xs font-semibold text-[#111827]"
                        >
                          6-digit verification code
                        </label>
                        {otpSentAtLeastOnce && (
                          <span className="text-[11px] text-slate-500">Expires in 10 minutes</span>
                        )}
                      </div>
                      <input
                        id="verify-phone-otp"
                        type="text"
                        inputMode="numeric"
                        autoComplete="one-time-code"
                        maxLength={6}
                        pattern="[0-9]{6}"
                        disabled={verifyingOtp || sessionExpired || otpLocked}
                        value={otpCode}
                        onChange={(e) => setOtpCode(sanitizeOtpInput(e.target.value))}
                        onPaste={(e) => {
                          e.preventDefault();
                          const pasted = e.clipboardData.getData('text');
                          setOtpCode(sanitizeOtpInput(pasted));
                        }}
                        placeholder="000000"
                        aria-describedby="verify-phone-otp-hint"
                        className="auth-field h-12 text-center font-mono text-xl font-bold tracking-[0.45em] tabular-nums"
                      />
                      <p id="verify-phone-otp-hint" className="mt-1.5 text-[11px] text-slate-500">
                        {otpLocked
                          ? 'This code is locked after 5 failed attempts. Request a new code above.'
                          : 'Enter the exact 6 digits from your SMS message.'}
                      </p>
                    </div>

                    <button
                      type="submit"
                      disabled={
                        verifyingOtp ||
                        sessionExpired ||
                        otpLocked ||
                        !isValidSixDigitOtp(otpCode)
                      }
                      className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl bg-slate-950 px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-slate-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700 disabled:cursor-not-allowed disabled:opacity-55"
                    >
                      {verifyingOtp && <Loader2 className="h-4 w-4 animate-spin" />}
                      {verifyingOtp ? 'Verifying...' : 'Verify Phone'}
                    </button>
                  </form>

                  {/* Change Pending Phone Number (password-confirmed) */}
                  {!sessionExpired && (
                    <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4">
                      <div className="flex items-center justify-between gap-3">
                        <div className="min-w-0">
                          <p className="text-xs font-semibold text-slate-900">
                            Need to use a different number?
                          </p>
                          <p className="text-[11px] text-slate-500">
                            Confirm your current password to update your pending number and send a
                            new code.
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            setShowChangePhone((prev) => !prev);
                            setChangePhoneError('');
                          }}
                          className="min-h-[40px] shrink-0 rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-800 transition hover:bg-slate-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700"
                        >
                          {showChangePhone ? 'Cancel' : 'Change Phone'}
                        </button>
                      </div>

                      {showChangePhone && (
                        <form
                          onSubmit={handleChangePhone}
                          className="mt-4 space-y-3 border-t border-slate-200 pt-4"
                        >
                          <div>
                            <label
                              htmlFor="change-pending-phone"
                              className="mb-1 block text-xs font-semibold text-[#111827]"
                            >
                              New mobile phone number
                            </label>
                            <PhoneNumberInput
                              id="change-pending-phone"
                              countryCode={newPhoneCountry}
                              phoneNumber={newPhoneNumber}
                              onCountryCodeChange={setNewPhoneCountry}
                              onPhoneNumberChange={setNewPhoneNumber}
                              disabled={changingPhone}
                            />
                          </div>
                          <div>
                            <label
                              htmlFor="change-pending-phone-password"
                              className="mb-1 block text-xs font-semibold text-[#111827]"
                            >
                              Current password
                            </label>
                            <input
                              id="change-pending-phone-password"
                              type="password"
                              required
                              autoComplete="current-password"
                              disabled={changingPhone}
                              value={currentPassword}
                              onChange={(e) => setCurrentPassword(e.target.value)}
                              placeholder="Enter your current password"
                              className="auth-field"
                            />
                          </div>

                          {changePhoneError && (
                            <p role="alert" className="text-xs font-medium text-red-700">
                              {changePhoneError}
                            </p>
                          )}

                          <button
                            type="submit"
                            disabled={changingPhone}
                            className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl bg-slate-950 px-5 py-2.5 text-xs font-semibold text-white transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60"
                          >
                            {changingPhone && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                            {changingPhone ? 'Updating Phone...' : 'Update Phone & Send Code'}
                          </button>
                        </form>
                      )}
                    </div>
                  )}

                  {sessionExpired && (
                    <Link
                      to="/auth?mode=login"
                      className="inline-flex min-h-[44px] w-full items-center justify-center rounded-xl border border-slate-200 px-5 py-2.5 text-xs font-semibold text-slate-800 transition hover:bg-slate-50"
                    >
                      Sign In to Refresh Verification Session
                    </Link>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-4">
                    <Link
                      to={isRestrictedHandoff ? '/auth?mode=login' : '/'}
                      className="text-xs font-semibold text-slate-500 transition hover:text-slate-900"
                    >
                      {isRestrictedHandoff ? '← Back to Sign In' : '← Return to Website'}
                    </Link>
                    <button
                      type="button"
                      onClick={handleSignOut}
                      className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold text-slate-600 transition hover:bg-slate-100 hover:text-slate-950"
                    >
                      <LogOut className="h-3.5 w-3.5" />
                      {isRestrictedHandoff ? 'End Session' : 'Sign Out'}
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

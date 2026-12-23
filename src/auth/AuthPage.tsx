import React, { useState, useEffect } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  BadgeCheck,
  BriefcaseBusiness,
  Globe2,
  GraduationCap,
  LockKeyhole,
  Sparkles
} from 'lucide-react';
import { useAuth, getDefaultDashboardPath } from '../context/AuthContext.tsx';
import { useToast } from '../context/ToastContext.tsx';
import { ApiError, apiFetch, syncDocumentMeta } from '../lib/api.ts';
import type { AuthUser } from '../shared/types.ts';
import { workerAccountCreationSchema } from '../shared/validation.ts';
import { findPhoneCountryCodeByName } from '../shared/phone.ts';
import authImage from '../assets/images/hero_modern_tech_office_1794298134147.jpg';
import { CountryCombobox } from '../components/CountryCombobox.tsx';
import { PhoneNumberInput } from '../components/PhoneNumberInput.tsx';
import { DevDeleteAllTestAccountsButton } from '../components/DevDeleteAllTestAccountsButton.tsx';

export function AuthPage() {
  const [searchParams] = useSearchParams();
  const initialMode = searchParams.get('mode') === 'register' ? 'register-applicant' : 'login';

  const [mode, setMode] = useState<
    'login' | 'register-applicant' | 'register-company' | 'forgot'
  >(initialMode);
  const [submitting, setSubmitting] = useState(false);

  // Login / Company / Forgot State (kept intact)
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [country, setCountry] = useState('Germany');

  // Isolated Applicant Register State (no preselected country or shared fields)
  const [applicantFullName, setApplicantFullName] = useState('');
  const [applicantEmail, setApplicantEmail] = useState('');
  const [applicantCountry, setApplicantCountry] = useState('');
  const [applicantPhoneCountry, setApplicantPhoneCountry] = useState('');
  const [applicantPhone, setApplicantPhone] = useState('');
  const [applicantPhoneCountryTouched, setApplicantPhoneCountryTouched] = useState(false);
  const [applicantPassword, setApplicantPassword] = useState('');
  const [applicantConfirmPassword, setApplicantConfirmPassword] = useState('');
  const [applicantErrors, setApplicantErrors] = useState<Record<string, string>>({});

  // Company Register State
  const [companyName, setCompanyName] = useState('');
  const [website, setWebsite] = useState('https://');
  const [city, setCity] = useState('');
  const [industry, setIndustry] = useState('Software & Cloud Infrastructure');
  const [description, setDescription] = useState('');

  // Password Reset State
  const [resetToken, setResetToken] = useState('');
  const [newPassword, setNewPassword] = useState('');

  const { user, setUser } = useAuth();
  const { showToast } = useToast();
  const navigate = useNavigate();

  useEffect(() => {
    syncDocumentMeta('Sign In or Create an Account – Worker Vibes');
  }, []);

  useEffect(() => {
    if (user) {
      navigate(getDefaultDashboardPath(user), { replace: true });
    }
  }, [user, navigate]);

  const handleLogin = async (e: React.FormEvent) => {
    e?.preventDefault();
    setSubmitting(true);
    try {
      const res = await apiFetch<{ user: AuthUser }>('/auth/login', {
        method: 'POST',
        body: JSON.stringify({
          email,
          password
        })
      });
      setUser(res.user);
      showToast(`Signed in as ${res.user.fullName} (${res.user.role}).`, 'success');
      navigate(getDefaultDashboardPath(res.user));
    } catch (err) {
      if (err instanceof ApiError && err.code === 'EMAIL_VERIFICATION_REQUIRED') {
        const pendingEmail =
          typeof err.data.email === 'string' && err.data.email
            ? err.data.email
            : email.trim().toLowerCase();
        showToast('Please verify your email address before signing in.', 'info');
        navigate('/verify-email', {
          replace: true,
          state: {
            mode: 'pending',
            email: pendingEmail,
            fromLogin: true,
            message: err.message
          }
        });
        return;
      }
      showToast((err as Error).message, 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleApplicantRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setApplicantErrors({});

    const parsed = workerAccountCreationSchema.safeParse({
      fullName: applicantFullName,
      email: applicantEmail,
      country: applicantCountry,
      phoneCountry: applicantPhoneCountry || undefined,
      phone: applicantPhone,
      password: applicantPassword,
      confirmPassword: applicantConfirmPassword,
      accountType: 'USER'
    });

    if (!parsed.success) {
      const nextErrors: Record<string, string> = {};
      for (const issue of parsed.error.issues) {
        const key = String(issue.path[0] || 'form');
        if (!nextErrors[key]) {
          nextErrors[key] = issue.message;
        }
      }
      setApplicantErrors(nextErrors);
      showToast(parsed.error.issues[0]?.message || 'Please check your registration details.', 'error');
      return;
    }

    setSubmitting(true);
    try {
      const res = await apiFetch<{
        verificationRequired: boolean;
        emailSent: boolean;
        deliveryStatus: 'SENT' | 'FAILED';
        cooldownSeconds?: number;
        message: string;
        user: AuthUser;
      }>('/auth/register/applicant', {
        method: 'POST',
        body: JSON.stringify({
          fullName: parsed.data.fullName,
          email: parsed.data.email,
          country: parsed.data.country,
          phone: parsed.data.phone,
          phoneCountry: parsed.data.phoneCountry,
          password: parsed.data.password,
          confirmPassword: parsed.data.confirmPassword,
          accountType: 'USER'
        })
      });

      setApplicantPassword('');
      setApplicantConfirmPassword('');
      if (res.emailSent) {
        showToast('Account created. Check your email to verify your address.', 'success');
      } else {
        showToast('Account created, but verification email could not be sent yet.', 'error');
      }
      navigate('/verify-email', {
        replace: true,
        state: {
          mode: 'pending',
          email: res.user.email,
          emailSent: res.emailSent,
          deliveryStatus: res.deliveryStatus,
          cooldownSeconds: res.cooldownSeconds ?? (res.emailSent ? 60 : 0),
          message: res.message
        }
      });
    } catch (err) {
      const message = (err as Error).message;
      setApplicantErrors({ form: message });
      showToast(message, 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCompanyRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      const res = await apiFetch<{ user: AuthUser }>('/auth/register/company', {
        method: 'POST',
        body: JSON.stringify({
          companyName,
          officialEmail: email,
          website,
          country,
          city,
          industry,
          description,
          password
        })
      });
      setUser(res.user);
      showToast('Employer workspace created. Submit roles for verification.', 'success');
      navigate('/company/dashboard');
    } catch (err) {
      showToast((err as Error).message, 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleForgot = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      const res = await apiFetch<{ message: string; demoResetToken?: string }>(
        '/auth/forgot-password',
        {
          method: 'POST',
          body: JSON.stringify({ email })
        }
      );
      if (res.demoResetToken) {
        setResetToken(res.demoResetToken);
      }
      showToast(res.message, 'info');
    } catch (err) {
      showToast((err as Error).message, 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleResetConfirm = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      await apiFetch('/auth/reset-password', {
        method: 'POST',
        body: JSON.stringify({ token: resetToken, newPassword })
      });
      showToast('Password updated. You can now sign in.', 'success');
      setResetToken('');
      setMode('login');
    } catch (err) {
      showToast((err as Error).message, 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const isCompanyMode = mode === 'register-company';

  return (
    <main className="auth-page min-h-screen px-4 py-6 sm:px-6 lg:py-10">
      <div className="auth-layout mx-auto grid w-full max-w-7xl overflow-hidden rounded-[2rem] border border-white/80 bg-white shadow-[0_36px_110px_-42px_rgba(15,35,60,.32)] lg:min-h-[min(860px,calc(100vh-5rem))] lg:grid-cols-[.94fr_1.06fr]">
        <aside
          className="auth-story relative hidden min-h-[620px] flex-col justify-between overflow-hidden p-10 text-white lg:flex xl:p-14"
          style={{ backgroundImage: `url(${authImage})` }}
        >
          <div className="auth-story-shade absolute inset-0" />
          <div className="auth-story-orbit auth-story-orbit-one" />
          <div className="auth-story-orbit auth-story-orbit-two" />
          <div className="relative z-10">
            <Link to="/" className="inline-flex items-center gap-3">
              <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-white text-lg font-extrabold text-slate-950 shadow-lg">W</span>
              <span className="font-display text-xl font-extrabold tracking-tight">Worker <span className="text-teal-300">Vibes</span></span>
            </Link>

            <div className="mt-24 max-w-xl xl:mt-32">
              <span className="inline-flex items-center gap-2 rounded-full border border-white/20 bg-white/10 px-3.5 py-2 text-[10px] font-bold uppercase tracking-[.16em] text-teal-100 backdrop-blur-md">
                <Sparkles className="h-3.5 w-3.5" />
                Your next chapter starts here
              </span>
              <h2 className="mt-6 font-display text-4xl font-extrabold leading-[1.08] tracking-tight xl:text-5xl">
                A world of opportunity, <span className="text-teal-300">within reach.</span>
              </h2>
              <p className="mt-5 max-w-md text-sm leading-7 text-slate-200">
                Find meaningful global careers, build your professional story, or bring exceptional talent into your team.
              </p>
            </div>

            <div className="mt-10 grid max-w-lg grid-cols-3 gap-3">
              <div className="auth-feature-tile">
                <Globe2 className="h-4 w-4 text-teal-300" />
                <span>Global roles</span>
              </div>
              <div className="auth-feature-tile">
                <GraduationCap className="h-4 w-4 text-teal-300" />
                <span>Funded study</span>
              </div>
              <div className="auth-feature-tile">
                <BriefcaseBusiness className="h-4 w-4 text-teal-300" />
                <span>Paid projects</span>
              </div>
            </div>
          </div>

          <div className="relative z-10 mt-12 max-w-lg rounded-2xl border border-white/15 bg-slate-950/45 p-4 backdrop-blur-xl">
            <div className="flex items-start gap-3">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-teal-300/15 text-teal-200">
                <BadgeCheck className="h-5 w-5" />
              </span>
              <div>
                <p className="text-xs font-bold text-white">More signal. Less noise.</p>
                <p className="mt-1 text-[11px] leading-5 text-slate-300">
                  Verified organizations, tailored recommendations, and one profile for your next big move.
                </p>
              </div>
            </div>
          </div>
          <p className="relative z-10 mt-8 text-[10px] font-medium tracking-wide text-white/55">
            CONNECTING AMBITION WITH OPPORTUNITY
          </p>
        </aside>

        <section className="flex min-w-0 items-center justify-center px-1 py-2 sm:px-5 lg:px-10 xl:px-16">
          <div className="w-full max-w-xl py-4 sm:py-8">
            <div className="mb-7 flex items-center justify-between lg:hidden">
              <Link to="/" className="inline-flex items-center gap-2.5">
                <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-slate-950 font-extrabold text-white">W</span>
                <span className="font-display text-lg font-extrabold text-slate-950">Worker <span className="text-teal-700">Vibes</span></span>
              </Link>
              <span className="inline-flex items-center gap-1.5 text-[10px] font-semibold text-slate-500">
                <LockKeyhole className="h-3.5 w-3.5 text-teal-700" /> Secure access
              </span>
            </div>

            <div className="mb-6">
              <p className="inline-flex items-center gap-1.5 text-[10px] font-extrabold uppercase tracking-[.16em] text-teal-800">
                <Sparkles className="h-3.5 w-3.5" />
                {mode === 'login' ? 'Welcome back' : mode === 'forgot' ? 'Account support' : 'Join the community'}
              </p>
              <h1 className="mt-2 font-display text-2xl font-extrabold tracking-tight text-slate-950 sm:text-3xl">
                {mode === 'login'
                  ? 'Sign in to Worker Vibes'
                  : mode === 'forgot'
                    ? 'Reset your password'
                    : isCompanyMode
                      ? 'Sign up your company'
                      : 'Make your next move'}
              </h1>
              <p className="mt-2 max-w-lg text-xs leading-5 text-slate-500 sm:text-sm">
                {mode === 'login'
                  ? 'Your personalized opportunities and workspace are waiting.'
                  : mode === 'forgot'
                    ? 'We’ll help you securely get back into your account.'
                    : isCompanyMode
                      ? 'Create a company account to post jobs, publish paid projects, and connect with exceptional talent.'
                      : 'Build your profile and discover work, learning, and paid projects tailored to you.'}
              </p>
            </div>

            <div className="auth-card rounded-[1.6rem] border border-slate-200/80 bg-white p-5 shadow-[0_16px_50px_-40px_rgba(15,23,42,.35)] sm:p-7">
        {/* Account Mode Tabs */}
        <div className="grid grid-cols-3 gap-1 rounded-xl border border-slate-200 bg-slate-50 p-1.5 mb-6">
          <button
            type="button"
            onClick={() => setMode('login')}
            className={`py-2 text-xs font-semibold rounded-lg transition-colors ${
              mode === 'login' || mode === 'forgot'
                ? 'bg-white text-slate-950 shadow-sm ring-1 ring-slate-200'
                : 'text-slate-500 hover:text-slate-900'
            }`}
          >
            Sign In
          </button>
          <button
            type="button"
            onClick={() => setMode('register-applicant')}
            className={`py-2 text-xs font-semibold rounded-lg transition-colors ${
              mode === 'register-applicant'
                ? 'bg-white text-slate-950 shadow-sm ring-1 ring-slate-200'
                : 'text-slate-500 hover:text-slate-900'
            }`}
          >
            Applicant Join
          </button>
          <button
            type="button"
            onClick={() => setMode('register-company')}
            className={`py-2 text-xs font-semibold rounded-lg transition-colors ${
              mode === 'register-company'
                ? 'bg-white text-slate-950 shadow-sm ring-1 ring-slate-200'
                : 'text-slate-500 hover:text-slate-900'
            }`}
          >
            Company Sign Up
          </button>
        </div>

        {/* LOGIN */}
        {mode === 'login' && (
          <div>
            <form onSubmit={(e) => handleLogin(e)} className="auth-form space-y-4">
              <div>
                <label className="block text-xs font-semibold text-[#111827] mb-1.5">
                  Email Address
                </label>
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@example.org"
                  className="auth-field"
                />
              </div>

              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="text-xs font-semibold text-[#111827]">Password</label>
                  <button
                    type="button"
                    onClick={() => setMode('forgot')}
                    className="text-xs text-[#4F46E5] font-medium hover:underline"
                  >
                    Forgot password?
                  </button>
                </div>
                <input
                  type="password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  className="auth-field"
                />
              </div>

              <button
                type="submit"
                disabled={submitting}
                className="auth-submit"
              >
                {submitting ? 'Signing In...' : 'Sign In'}
              </button>
            </form>

          </div>
        )}

        {/* APPLICANT REGISTRATION */}
        {mode === 'register-applicant' && (
          <div>
            <form onSubmit={handleApplicantRegister} noValidate className="auth-form space-y-4">
              <div>
                <label
                  htmlFor="applicant-full-name"
                  className="block text-xs font-semibold text-[#111827] mb-1.5"
                >
                  Full Name
                </label>
                <input
                  id="applicant-full-name"
                  type="text"
                  required
                  autoComplete="name"
                  value={applicantFullName}
                  onChange={(e) => setApplicantFullName(e.target.value)}
                  placeholder="e.g., Nadia El-Sayed"
                  aria-invalid={Boolean(applicantErrors.fullName)}
                  className="auth-field"
                />
                {applicantErrors.fullName && (
                  <p role="alert" className="mt-1 text-[11px] font-medium text-red-700">
                    {applicantErrors.fullName}
                  </p>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label
                    htmlFor="applicant-email"
                    className="block text-xs font-semibold text-[#111827] mb-1.5"
                  >
                    Email Address
                  </label>
                  <input
                    id="applicant-email"
                    type="email"
                    required
                    autoComplete="email"
                    value={applicantEmail}
                    onChange={(e) => setApplicantEmail(e.target.value)}
                    placeholder="nadia@university.edu"
                    aria-invalid={Boolean(applicantErrors.email)}
                    className="auth-field"
                  />
                  {applicantErrors.email && (
                    <p role="alert" className="mt-1 text-[11px] font-medium text-red-700">
                      {applicantErrors.email}
                    </p>
                  )}
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#111827] mb-1.5">
                    Country of Residence
                  </label>
                  <CountryCombobox
                    value={applicantCountry}
                    onChange={(selectedCountry) => {
                      setApplicantCountry(selectedCountry);
                      if (!applicantPhoneCountryTouched) {
                        const matchedCode = findPhoneCountryCodeByName(selectedCountry);
                        if (matchedCode) {
                          setApplicantPhoneCountry(matchedCode);
                        }
                      }
                    }}
                    ariaLabel="Country of Residence"
                  />
                  {applicantErrors.country && (
                    <p role="alert" className="mt-1 text-[11px] font-medium text-red-700">
                      {applicantErrors.country}
                    </p>
                  )}
                </div>
              </div>

              <div>
                <label
                  htmlFor="applicant-phone"
                  className="block text-xs font-semibold text-[#111827] mb-1.5"
                >
                  Mobile Phone Number
                </label>
                <PhoneNumberInput
                  id="applicant-phone"
                  countryCode={applicantPhoneCountry}
                  phoneNumber={applicantPhone}
                  onCountryCodeChange={(code) => {
                    setApplicantPhoneCountryTouched(true);
                    setApplicantPhoneCountry(code);
                  }}
                  onPhoneNumberChange={setApplicantPhone}
                  hasError={Boolean(applicantErrors.phone || applicantErrors.phoneCountry)}
                  disabled={submitting}
                />
                <p className="mt-1 text-[11px] text-slate-500">
                  Saved in international E.164 format. You will verify this number in a later step.
                </p>
                {(applicantErrors.phone || applicantErrors.phoneCountry) && (
                  <p role="alert" className="mt-1 text-[11px] font-medium text-red-700">
                    {applicantErrors.phone || applicantErrors.phoneCountry}
                  </p>
                )}
              </div>

              <div>
                <label
                  htmlFor="applicant-password"
                  className="block text-xs font-semibold text-[#111827] mb-1.5"
                >
                  Password
                </label>
                <input
                  id="applicant-password"
                  type="password"
                  required
                  minLength={8}
                  autoComplete="new-password"
                  value={applicantPassword}
                  onChange={(e) => setApplicantPassword(e.target.value)}
                  placeholder="Create a strong password"
                  aria-invalid={Boolean(applicantErrors.password)}
                  className="auth-field"
                />
                <p className="mt-1 text-[11px] text-slate-500">
                  At least 8 characters with uppercase, lowercase, a number, and a special character.
                </p>
                {applicantErrors.password && (
                  <p role="alert" className="mt-1 text-[11px] font-medium text-red-700">
                    {applicantErrors.password}
                  </p>
                )}
              </div>

              <div>
                <label
                  htmlFor="applicant-confirm-password"
                  className="block text-xs font-semibold text-[#111827] mb-1.5"
                >
                  Confirm Password
                </label>
                <input
                  id="applicant-confirm-password"
                  type="password"
                  required
                  minLength={8}
                  autoComplete="new-password"
                  value={applicantConfirmPassword}
                  onChange={(e) => setApplicantConfirmPassword(e.target.value)}
                  placeholder="Re-enter your password"
                  aria-invalid={Boolean(applicantErrors.confirmPassword)}
                  className="auth-field"
                />
                {applicantErrors.confirmPassword && (
                  <p role="alert" className="mt-1 text-[11px] font-medium text-red-700">
                    {applicantErrors.confirmPassword}
                  </p>
                )}
              </div>

              {applicantErrors.form && (
                <p
                  role="alert"
                  className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-medium text-red-800"
                >
                  {applicantErrors.form}
                </p>
              )}

              <button
                type="submit"
                disabled={submitting}
                className="auth-submit disabled:cursor-not-allowed disabled:opacity-60"
              >
                {submitting ? 'Creating Account...' : 'Create Free Applicant Account'}
              </button>
            </form>

            {import.meta.env.DEV && (
              <div className="mt-5 border-t border-dashed border-amber-200 pt-4 space-y-2">
                <p className="text-[11px] font-medium text-amber-800">
                  Local development testing utility (hidden in production)
                </p>
                <DevDeleteAllTestAccountsButton />
              </div>
            )}
          </div>
        )}

        {/* COMPANY REGISTRATION */}
        {mode === 'register-company' && (
          <div>
            <form onSubmit={handleCompanyRegister} className="auth-form space-y-3.5">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block text-xs font-semibold text-[#111827] mb-1">
                    Organization Name
                  </label>
                  <input
                    type="text"
                    required
                    value={companyName}
                    onChange={(e) => setCompanyName(e.target.value)}
                    placeholder="Zurich Quantum Labs"
                    className="auth-field"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#111827] mb-1">
                    Official Domain Email
                  </label>
                  <input
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="talent@organization.org"
                    className="auth-field"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block text-xs font-semibold text-[#111827] mb-1">
                    Official Website
                  </label>
                  <input
                    type="url"
                    required
                    value={website}
                    onChange={(e) => setWebsite(e.target.value)}
                    placeholder="https://organization.org"
                    className="auth-field"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#111827] mb-1">
                    Industry Sector
                  </label>
                  <input
                    type="text"
                    required
                    value={industry}
                    onChange={(e) => setIndustry(e.target.value)}
                    className="auth-field"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block text-xs font-semibold text-[#111827] mb-1">
                    Headquarters Country
                  </label>
                  <CountryCombobox
                    value={country}
                    onChange={setCountry}
                    ariaLabel="Headquarters Country"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#111827] mb-1">
                    City
                  </label>
                  <input
                    type="text"
                    required
                    value={city}
                    onChange={(e) => setCity(e.target.value)}
                    placeholder="Zurich"
                    className="auth-field"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#111827] mb-1">
                  Organization Overview (20+ characters)
                </label>
                <textarea
                  required
                  minLength={20}
                  rows={2}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Describe your research or engineering mission and international hiring scope..."
                  className="auth-field auth-textarea"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#111827] mb-1">
                  Password (8+ chars, 1 uppercase &amp; 1 number)
                </label>
                <input
                  type="password"
                  required
                  minLength={8}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="auth-field"
                />
              </div>

              <button
                type="submit"
                disabled={submitting}
                className="auth-submit"
              >
                {submitting ? 'Creating Company Account...' : 'Create Company Account'}
              </button>
            </form>
          </div>
        )}

        {/* PASSWORD RECOVERY */}
        {mode === 'forgot' && (
          <div className="space-y-4">
            {!resetToken ? (
              <form onSubmit={handleForgot} className="auth-form space-y-4">
                <div>
                  <label className="block text-xs font-semibold text-[#111827] mb-1.5">
                    Account Email
                  </label>
                  <input
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    className="auth-field"
                  />
                </div>
                <button
                  type="submit"
                  disabled={submitting}
                  className="auth-submit"
                >
                  Generate Recovery Token
                </button>
              </form>
            ) : (
              <form onSubmit={handleResetConfirm} className="auth-form space-y-4">
                <div>
                  <label className="block text-xs font-semibold text-[#111827] mb-1.5">
                    Recovery Token
                  </label>
                  <input
                    type="text"
                    required
                    value={resetToken}
                    onChange={(e) => setResetToken(e.target.value)}
                    className="auth-field font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#111827] mb-1.5">
                    New Password (8+ chars)
                  </label>
                  <input
                    type="password"
                    required
                    minLength={8}
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    className="auth-field"
                  />
                </div>
                <button
                  type="submit"
                  disabled={submitting}
                  className="auth-submit"
                >
                  Set New Password
                </button>
              </form>
            )}
            <button
              type="button"
              onClick={() => setMode('login')}
              className="mt-1 text-xs font-semibold text-slate-500 transition hover:text-teal-800"
            >
              ← Return to Sign In
            </button>
          </div>
        )}

        <div className="mt-6 flex items-center justify-between border-t border-slate-100 pt-4">
          <Link to="/" className="text-xs font-semibold text-slate-500 transition hover:text-slate-900">
            ← Public website
          </Link>
          <span className="inline-flex items-center gap-1.5 text-[10px] font-medium text-slate-400">
            <LockKeyhole className="h-3 w-3" /> Your data stays secure
          </span>
        </div>
      </div>
          </div>
        </section>
      </div>
    </main>
  );
}

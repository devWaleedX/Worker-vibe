import React, { useEffect, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  ArrowRight,
  BadgeCheck,
  BriefcaseBusiness,
  CalendarDays,
  CheckCircle2,
  Clock3,
  Eye,
  MapPin,
  Send,
  ShieldCheck,
  Sparkles
} from 'lucide-react';
import {
  isWorkerDemoOnboardingPending,
  isWorkerIdentityVerificationPending,
  isWorkerOnboardingDeadlineExpired,
  isWorkerPhoneVerificationPending,
  isWorkerProfessionalOnboardingPending,
  isWorkerRegistrationFeePending,
  useAuth
} from '../context/AuthContext.tsx';
import { useToast } from '../context/ToastContext.tsx';
import { ApiError, apiFetch, syncDocumentMeta } from '../lib/api.ts';
import type { PaidProjectRecord } from '../shared/types.ts';
import { SearchAutocomplete } from '../components/SearchAutocomplete.tsx';

interface PaidProjectsResponse {
  projects: PaidProjectRecord[];
  categories: string[];
  total: number;
  page: number;
  totalPages: number;
  personalized: boolean;
}

function formatBudget(project: PaidProjectRecord): string {
  const currency = project.currency || 'USD';
  const format = (amount: number) =>
    new Intl.NumberFormat(undefined, {
      style: 'currency',
      currency,
      maximumFractionDigits: 0
    }).format(amount);
  const range =
    project.budgetMin === project.budgetMax
      ? format(project.budgetMin)
      : `${format(project.budgetMin)} – ${format(project.budgetMax)}`;
  return `${range}${project.budgetType === 'HOURLY' ? ' / hr' : ''}`;
}

function PaidProjectCard({ project }: { project: PaidProjectRecord }) {
  return (
    <article className="group rounded-[1.4rem] border border-slate-200/80 bg-white p-6 shadow-[0_12px_42px_-34px_rgba(15,23,42,.35)] transition duration-300 hover:-translate-y-1 hover:border-teal-200 hover:shadow-[0_24px_60px_-34px_rgba(13,148,136,.3)]">
      <div className="flex items-start justify-between gap-4">
        <div className="flex min-w-0 items-center gap-3">
          {project.companyLogo ? (
            <img
              src={project.companyLogo}
              alt={`${project.companyName} logo`}
              className="h-12 w-12 shrink-0 rounded-2xl border border-slate-100 object-cover"
            />
          ) : (
            <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-slate-900 text-lg font-bold text-white">
              {project.companyName.slice(0, 1).toUpperCase()}
            </div>
          )}
          <div className="min-w-0">
            <p className="truncate text-sm font-bold text-slate-900">{project.companyName}</p>
            <p className="mt-0.5 truncate text-xs text-slate-500">
              {project.companyIndustry} · {project.companyCountry}
            </p>
          </div>
        </div>
        {project.companyVerified && (
          <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-teal-50 px-2.5 py-1 text-[10px] font-bold uppercase tracking-wide text-teal-800">
            <BadgeCheck className="h-3.5 w-3.5" />
            Verified
          </span>
        )}
      </div>

      <div className="mt-6">
        <span className="rounded-full bg-slate-100 px-2.5 py-1 text-[10px] font-bold uppercase tracking-[.12em] text-slate-600">
          {project.category}
        </span>
        <h2 className="mt-3 font-display text-xl font-bold leading-snug text-slate-950 transition-colors group-hover:text-teal-800">
          <Link to={`/paid-projects/${project.slug}`}>{project.title}</Link>
        </h2>
        <p className="mt-2 line-clamp-2 text-sm leading-6 text-slate-600">{project.summary}</p>
      </div>
      {typeof project.matchScore === 'number' && project.matchReasons?.length ? (
      <div className="mt-4 inline-flex max-w-full items-center gap-1.5 rounded-full bg-teal-50 px-3 py-1.5 text-[10px] font-bold text-teal-900">
        <Sparkles className="h-3.5 w-3.5 shrink-0" />
        <span className="truncate">{project.matchScore}% profile match · {project.matchReasons[0]}</span>
      </div>
      ) : null}

      <div className="mt-5 grid grid-cols-2 gap-3 rounded-2xl bg-slate-50 p-4">
        <div>
          <p className="text-[10px] font-semibold uppercase tracking-[.13em] text-slate-500">Budget</p>
          <p className="mt-1 text-sm font-extrabold text-slate-900">{formatBudget(project)}</p>
          <p className="text-[11px] text-slate-500">
            {project.budgetType === 'FIXED' ? 'Fixed price' : 'Hourly rate'}
          </p>
        </div>
        <div>
          <p className="text-[10px] font-semibold uppercase tracking-[.13em] text-slate-500">Timeline</p>
          <p className="mt-1 text-sm font-bold text-slate-900">{project.duration}</p>
          <p className="text-[11px] text-slate-500">
            {project.proposalCount} {project.proposalCount === 1 ? 'proposal' : 'proposals'}
          </p>
        </div>
      </div>

      <div className="mt-4 flex flex-wrap gap-2">
        {project.skills.slice(0, 4).map((skill) => (
          <span
            key={skill}
            className="rounded-lg border border-slate-200 px-2.5 py-1 text-[11px] font-medium text-slate-600"
          >
            {skill}
          </span>
        ))}
        {project.skills.length > 4 && (
          <span className="px-1 py-1 text-[11px] font-semibold text-slate-400">
            +{project.skills.length - 4}
          </span>
        )}
      </div>

      <div className="mt-5 flex items-center justify-between border-t border-slate-100 pt-4">
        <span className="text-xs text-slate-500">
          Posted {new Date(project.createdAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}
        </span>
        <Link
          to={`/paid-projects/${project.slug}`}
          className="inline-flex items-center gap-1.5 text-xs font-bold text-teal-800 transition group-hover:gap-2.5"
        >
          View project <ArrowRight className="h-3.5 w-3.5" />
        </Link>
      </div>
    </article>
  );
}

export function PaidProjectsDirectoryPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const { user } = useAuth();
  const [searchInput, setSearchInput] = useState(searchParams.get('q') || '');
  const query = searchParams.get('q') || '';
  const category = searchParams.get('category') || '';
  const sort = searchParams.get('sort') || (user?.role === 'USER' ? 'recommended' : 'latest');
  const page = Math.max(1, Number(searchParams.get('page') || 1));

  useEffect(() => {
    setSearchInput(query);
  }, [query]);

  useEffect(() => {
    syncDocumentMeta(
      'Paid Projects – Verified Company Work | Worker Vibes',
      'Find paid freelance projects published by verified companies. Browse clear budgets, timelines and skill requirements.'
    );
  }, []);

  const { data, isLoading, isError, error } = useQuery({
    queryKey: ['paid-projects', query, category, sort, page],
    queryFn: () => {
      const params = new URLSearchParams({ page: String(page), limit: '9', sort });
      if (query) params.set('q', query);
      if (category) params.set('category', category);
      return apiFetch<PaidProjectsResponse>(`/paid-projects?${params.toString()}`);
    }
  });
  const projects = Array.isArray(data?.projects) ? data.projects : [];
  const categories = Array.isArray(data?.categories) ? data.categories : [];
  const totalPages = data?.totalPages ?? 1;

  const updateParams = (next: Record<string, string>) => {
    const params = new URLSearchParams(searchParams);
    Object.entries(next).forEach(([key, value]) => {
      if (value) params.set(key, value);
      else params.delete(key);
    });
    params.delete('page');
    setSearchParams(params);
  };

  return (
    <div className="min-h-screen bg-[#f7faf9]">
      <section className="relative overflow-hidden bg-slate-950 text-white">
        <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_78%_10%,rgba(45,212,191,.23),transparent_35%),radial-gradient(ellipse_at_15%_100%,rgba(59,130,246,.16),transparent_38%)]" />
        <div className="relative mx-auto max-w-7xl px-6 pb-14 pt-16 sm:pb-20 sm:pt-20">
          <div className="mx-auto max-w-3xl text-center">
            <div className="inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/[.06] px-4 py-2 text-xs font-semibold text-teal-100">
              <ShieldCheck className="h-4 w-4" />
              A dedicated marketplace for verified company projects
            </div>
            <h1 className="mt-7 font-display text-4xl font-extrabold tracking-tight sm:text-6xl">
              Great work. <span className="text-teal-300">Fairly paid.</span>
            </h1>
            <p className="mx-auto mt-5 max-w-2xl text-sm leading-7 text-slate-300 sm:text-base">
              Discover real project briefs from approved companies, with transparent budgets,
              timelines and the skills they need.
            </p>
            <form
              onSubmit={(event) => {
                event.preventDefault();
                updateParams({ q: searchInput.trim() });
              }}
              className="mx-auto mt-9 flex max-w-3xl flex-col gap-2 rounded-[1.3rem] bg-white p-2 shadow-2xl shadow-black/20 sm:flex-row"
            >
              <div className="flex flex-1 items-center px-3">
                <SearchAutocomplete
                  scope="projects"
                  value={searchInput}
                  onChange={setSearchInput}
                  placeholder="Try “brand identity” or “React dashboard”"
                  ariaLabel="Search paid projects"
                  iconClassName="h-5 w-5 shrink-0 text-teal-700"
                  inputClassName="h-12 w-full min-w-0 bg-transparent text-sm text-slate-900 outline-none placeholder:text-slate-400"
                />
              </div>
              <button
                type="submit"
                className="h-12 rounded-xl bg-teal-700 px-7 text-sm font-bold text-white transition hover:bg-teal-800"
              >
                Find projects
              </button>
            </form>
            <div className="mt-5 flex flex-wrap items-center justify-center gap-x-5 gap-y-2 text-xs text-slate-300">
              <span className="inline-flex items-center gap-1.5"><CheckCircle2 className="h-4 w-4 text-teal-300" /> Verified clients</span>
              <span className="inline-flex items-center gap-1.5"><CheckCircle2 className="h-4 w-4 text-teal-300" /> Clear budgets</span>
              <span className="inline-flex items-center gap-1.5"><CheckCircle2 className="h-4 w-4 text-teal-300" /> Direct proposals</span>
            </div>
          </div>
        </div>
      </section>

      <section className="mx-auto max-w-7xl px-6 py-10 sm:py-14">
        <div className="mb-7 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <p className="inline-flex items-center gap-2 text-xs font-bold uppercase tracking-[.16em] text-teal-800">
              <Sparkles className="h-4 w-4" /> Independent project board
            </p>
            <h2 className="mt-2 font-display text-2xl font-bold text-slate-950 sm:text-3xl">
              Find your next paid project
            </h2>
            <p className="mt-2 text-sm text-slate-500">
              {data
                ? `${data.total ?? projects.length} verified ${(data.total ?? projects.length) === 1 ? 'project' : 'projects'} available`
                : 'Projects from verified organizations'}
            </p>
          </div>
          <div className="flex flex-col gap-2 sm:flex-row">
            <select
              value={category}
              onChange={(event) => updateParams({ category: event.target.value })}
              aria-label="Filter by category"
              className="h-11 rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-700 outline-none focus:border-teal-600"
            >
              <option value="">All categories</option>
              {categories.map((item) => <option key={item} value={item}>{item}</option>)}
            </select>
            <select
              value={sort}
              onChange={(event) => updateParams({ sort: event.target.value })}
              aria-label="Sort projects"
              className="h-11 rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-700 outline-none focus:border-teal-600"
            >
              {user?.role === 'USER' && <option value="recommended">Best match for my profile</option>}
              <option value="latest">Newest first</option>
              <option value="budget">Highest budget</option>
              <option value="proposals">Fewest proposals</option>
            </select>
          </div>
        </div>

        {data?.personalized && (
          <div className="mb-6 flex items-start gap-3 rounded-2xl border border-teal-100 bg-teal-50/80 p-4">
            <Sparkles className="mt-0.5 h-4 w-4 shrink-0 text-teal-800" />
            <div>
              <p className="text-xs font-bold text-teal-950">Recommended from your profile</p>
              <p className="mt-1 text-xs leading-5 text-teal-900/80">
                Projects are ranked using your saved skills, professional interests, experience summary and preferred locations.
                Update your profile anytime to refresh these matches.
                {' '}<Link to="/dashboard/profile" className="font-bold underline underline-offset-2">Edit profile</Link>
              </p>
            </div>
          </div>
        )}

        {isLoading ? (
          <div className="grid gap-5 md:grid-cols-2 xl:grid-cols-3">
            {Array.from({ length: 6 }, (_, index) => (
              <div key={index} className="h-[370px] animate-pulse rounded-[1.4rem] bg-white" />
            ))}
          </div>
        ) : isError ? (
          <div className="rounded-2xl border border-red-200 bg-red-50 p-6 text-sm text-red-800">
            {(error as Error).message || 'Paid projects could not be loaded. Please try again.'}
          </div>
        ) : projects.length ? (
          <>
            <div className="grid gap-5 md:grid-cols-2 xl:grid-cols-3">
              {projects.map((project) => <PaidProjectCard key={project.id} project={project} />)}
            </div>
            {totalPages > 1 && (
              <div className="mt-9 flex items-center justify-center gap-4">
                <button
                  type="button"
                  disabled={page <= 1}
                  onClick={() => setSearchParams((previous) => {
                    const next = new URLSearchParams(previous);
                    next.set('page', String(page - 1));
                    return next;
                  })}
                  className="inline-flex h-10 items-center gap-2 rounded-full border border-slate-200 bg-white px-4 text-xs font-semibold text-slate-700 disabled:opacity-40"
                >
                  <ArrowLeft className="h-4 w-4" /> Previous
                </button>
                <span className="text-xs font-medium text-slate-500">Page {page} of {totalPages}</span>
                <button
                  type="button"
                  disabled={page >= totalPages}
                  onClick={() => setSearchParams((previous) => {
                    const next = new URLSearchParams(previous);
                    next.set('page', String(page + 1));
                    return next;
                  })}
                  className="inline-flex h-10 items-center gap-2 rounded-full border border-slate-200 bg-white px-4 text-xs font-semibold text-slate-700 disabled:opacity-40"
                >
                  Next <ArrowRight className="h-4 w-4" />
                </button>
              </div>
            )}
          </>
        ) : (
          <div className="rounded-[1.5rem] border border-dashed border-slate-300 bg-white px-6 py-16 text-center">
            <BriefcaseBusiness className="mx-auto h-9 w-9 text-slate-400" />
            <h3 className="mt-4 font-display text-lg font-bold text-slate-900">No matching projects yet</h3>
            <p className="mt-2 text-sm text-slate-500">Try another search or check back as verified companies publish new briefs.</p>
            {(query || category) && (
              <button
                type="button"
                onClick={() => {
                  setSearchInput('');
                  setSearchParams({});
                }}
                className="mt-5 text-sm font-bold text-teal-800 hover:underline"
              >
                Clear filters
              </button>
            )}
          </div>
        )}
      </section>
    </div>
  );
}

export function PaidProjectDetailPage() {
  const { slug = '' } = useParams();
  const { user } = useAuth();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const [coverLetter, setCoverLetter] = useState('');
  const [bidAmount, setBidAmount] = useState('');
  const [deliveryDays, setDeliveryDays] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const { data, isLoading, isError, error } = useQuery({
    queryKey: ['paid-project', slug],
    queryFn: () => apiFetch<{ project: PaidProjectRecord }>(`/paid-projects/${encodeURIComponent(slug)}`)
  });
  const project = data?.project;

  useEffect(() => {
    if (project) {
      syncDocumentMeta(`${project.title} – Paid Project | Worker Vibes`, project.summary);
      setBidAmount(String(project.budgetMin));
    }
  }, [project]);

  const submitProposal = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!user) {
      navigate('/auth?mode=login');
      return;
    }
    if (user.role !== 'USER') {
      showToast('Only freelancer accounts can submit project proposals.', 'error');
      return;
    }
    if (isWorkerPhoneVerificationPending(user)) {
      showToast('Verify your phone number before sending project proposals.', 'info');
      navigate('/verify-phone');
      return;
    }
    if (isWorkerRegistrationFeePending(user)) {
      showToast('Complete the one-time Worker registration fee before sending project proposals.', 'info');
      navigate('/registration-fee');
      return;
    }
    if (isWorkerDemoOnboardingPending(user)) {
      showToast(
        'Demo fee completed (no real payment). Proposals stay locked until Identity Verification and onboarding are completed.',
        'info'
      );
      return;
    }
    if (isWorkerOnboardingDeadlineExpired(user)) {
      showToast(
        'Your 30-day onboarding window has expired. Re-payment is required to resume onboarding and unlock proposals.',
        'info'
      );
      navigate(
        user.identityVerificationStatus === 'APPROVED'
          ? '/onboarding'
          : '/identity-verification'
      );
      return;
    }
    if (isWorkerIdentityVerificationPending(user)) {
      showToast(
        user.identityVerificationStatus === 'PENDING_REVIEW'
          ? 'Your identity verification is pending review. Proposals stay locked until approval and onboarding.'
          : 'Complete identity verification before sending project proposals.',
        'info'
      );
      navigate('/identity-verification');
      return;
    }
    if (isWorkerProfessionalOnboardingPending(user)) {
      showToast('Complete Professional Onboarding before sending project proposals.', 'info');
      navigate('/onboarding');
      return;
    }
    setSubmitting(true);
    try {
      await apiFetch(`/paid-projects/${project?.id}/proposals`, {
        method: 'POST',
        body: JSON.stringify({
          coverLetter,
          bidAmount: Number(bidAmount),
          deliveryDays: Number(deliveryDays)
        })
      });
      showToast('Your proposal has been sent to the company.', 'success');
      setCoverLetter('');
      queryClient.invalidateQueries({ queryKey: ['paid-project', slug] });
      queryClient.invalidateQueries({ queryKey: ['paid-projects'] });
    } catch (submitError) {
      if (submitError instanceof ApiError && submitError.code === 'PHONE_VERIFICATION_REQUIRED') {
        showToast('Verify your phone number before sending project proposals.', 'info');
        navigate('/verify-phone');
        return;
      }
      showToast((submitError as Error).message, 'error');
    } finally {
      setSubmitting(false);
    }
  };

  if (isLoading) {
    return <div className="mx-auto min-h-[65vh] max-w-7xl animate-pulse px-6 py-14"><div className="h-80 rounded-3xl bg-slate-100" /></div>;
  }
  if (isError || !project) {
    return (
      <div className="mx-auto max-w-3xl px-6 py-20 text-center">
        <h1 className="font-display text-2xl font-bold text-slate-900">Project unavailable</h1>
        <p className="mt-3 text-sm text-slate-500">{(error as Error)?.message || 'This project may have closed or been removed.'}</p>
        <Link to="/paid-projects" className="mt-6 inline-flex items-center gap-2 text-sm font-bold text-teal-800">
          <ArrowLeft className="h-4 w-4" /> Back to Paid Projects
        </Link>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#f7faf9]">
      <div className="mx-auto max-w-7xl px-6 py-8 sm:py-12">
        <Link to="/paid-projects" className="inline-flex items-center gap-2 text-xs font-bold text-slate-500 hover:text-teal-800">
          <ArrowLeft className="h-4 w-4" /> All paid projects
        </Link>
        <div className="mt-6 grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_360px]">
          <main className="rounded-[1.6rem] border border-slate-200 bg-white p-6 shadow-sm sm:p-9">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-full bg-teal-50 px-3 py-1 text-[10px] font-bold uppercase tracking-[.13em] text-teal-800">{project.category}</span>
              {project.companyVerified && (
                <span className="inline-flex items-center gap-1 rounded-full bg-blue-50 px-3 py-1 text-[10px] font-bold uppercase tracking-wide text-blue-800">
                  <BadgeCheck className="h-3.5 w-3.5" /> Verified company
                </span>
              )}
            </div>
            <h1 className="mt-4 font-display text-3xl font-extrabold leading-tight text-slate-950 sm:text-4xl">{project.title}</h1>
            <p className="mt-4 max-w-3xl text-base leading-7 text-slate-600">{project.summary}</p>

            <div className="mt-7 flex flex-wrap gap-x-6 gap-y-3 border-y border-slate-100 py-4 text-xs text-slate-500">
              <span className="inline-flex items-center gap-2"><Clock3 className="h-4 w-4 text-teal-700" />{project.duration}</span>
              <span className="inline-flex items-center gap-2"><MapPin className="h-4 w-4 text-teal-700" />{project.companyCountry}</span>
              <span className="inline-flex items-center gap-2"><Eye className="h-4 w-4 text-teal-700" />{project.viewsCount} views</span>
              {project.deadline && (
                <span className="inline-flex items-center gap-2"><CalendarDays className="h-4 w-4 text-teal-700" />Proposal deadline {new Date(project.deadline).toLocaleDateString()}</span>
              )}
            </div>

            <section className="mt-8">
              <h2 className="font-display text-lg font-bold text-slate-900">Project scope</h2>
              <div className="mt-3 whitespace-pre-wrap text-sm leading-7 text-slate-600">{project.description}</div>
            </section>

            <section className="mt-8">
              <h2 className="font-display text-lg font-bold text-slate-900">Skills and expertise</h2>
              <div className="mt-3 flex flex-wrap gap-2">
                {project.skills.map((skill) => (
                  <span key={skill} className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-700">{skill}</span>
                ))}
              </div>
            </section>

            <section className="mt-9 rounded-2xl bg-slate-50 p-5">
              <h2 className="text-sm font-bold text-slate-900">About the client</h2>
              <div className="mt-4 flex items-center gap-3">
                {project.companyLogo ? (
                  <img src={project.companyLogo} alt="" className="h-12 w-12 rounded-xl object-cover" />
                ) : (
                  <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-slate-900 font-bold text-white">{project.companyName.slice(0, 1)}</div>
                )}
                <div>
                  <p className="flex items-center gap-1.5 text-sm font-bold text-slate-900">{project.companyName}{project.companyVerified && <BadgeCheck className="h-4 w-4 text-teal-700" />}</p>
                  <p className="mt-1 text-xs text-slate-500">{project.companyIndustry} · {project.companyCountry}</p>
                </div>
              </div>
            </section>
          </main>

          <aside className="space-y-5 lg:sticky lg:top-28">
            <div className="rounded-[1.5rem] bg-slate-950 p-6 text-white shadow-xl shadow-slate-900/10">
              <p className="text-[10px] font-bold uppercase tracking-[.16em] text-teal-300">
                {project.budgetType === 'FIXED' ? 'Fixed project budget' : 'Hourly budget range'}
              </p>
              <p className="mt-2 font-display text-2xl font-extrabold">{formatBudget(project)}</p>
              <div className="mt-5 grid grid-cols-2 gap-3 border-t border-white/10 pt-4">
                <div><p className="text-[10px] uppercase tracking-wider text-slate-400">Timeline</p><p className="mt-1 text-xs font-semibold">{project.duration}</p></div>
                <div><p className="text-[10px] uppercase tracking-wider text-slate-400">Proposals</p><p className="mt-1 text-xs font-semibold">{project.proposalCount}</p></div>
              </div>
            </div>

            <form onSubmit={submitProposal} className="rounded-[1.5rem] border border-slate-200 bg-white p-6 shadow-sm">
              <h2 className="font-display text-lg font-bold text-slate-950">Send a proposal</h2>
              <p className="mt-1 text-xs leading-5 text-slate-500">Share how you’d deliver this work. Payment is arranged directly with the company.</p>
              <label className="mt-5 block text-xs font-bold text-slate-700">
                Your proposal
                <textarea
                  required
                  minLength={50}
                  maxLength={5000}
                  value={coverLetter}
                  onChange={(event) => setCoverLetter(event.target.value)}
                  placeholder="Introduce yourself and explain how you would approach the project..."
                  className="mt-2 min-h-36 w-full resize-y rounded-xl border border-slate-200 p-3 text-sm font-normal leading-6 text-slate-800 outline-none focus:border-teal-600"
                />
              </label>
              <div className="mt-4 grid grid-cols-2 gap-3">
                <label className="text-xs font-bold text-slate-700">
                  Bid ({project.currency})
                  <input
                    type="number"
                    min={project.budgetMin}
                    max={project.budgetMax}
                    step="any"
                    required
                    value={bidAmount}
                    onChange={(event) => setBidAmount(event.target.value)}
                    className="mt-2 h-11 w-full rounded-xl border border-slate-200 px-3 text-sm font-medium outline-none focus:border-teal-600"
                  />
                </label>
                <label className="text-xs font-bold text-slate-700">
                  Delivery (days)
                  <input
                    type="number"
                    min="1"
                    max="3650"
                    required
                    value={deliveryDays}
                    onChange={(event) => setDeliveryDays(event.target.value)}
                    className="mt-2 h-11 w-full rounded-xl border border-slate-200 px-3 text-sm font-medium outline-none focus:border-teal-600"
                  />
                </label>
              </div>
              {user?.role === 'COMPANY' ? (
                <p className="mt-4 rounded-xl bg-amber-50 p-3 text-xs leading-5 text-amber-800">Company accounts can browse projects but cannot submit freelancer proposals.</p>
              ) : (
                <button
                  type="submit"
                  disabled={submitting}
                  className="mt-5 inline-flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-teal-700 text-sm font-bold text-white transition hover:bg-teal-800 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  <Send className="h-4 w-4" />{submitting ? 'Sending proposal…' : user ? 'Submit proposal' : 'Sign in to propose'}
                </button>
              )}
              <p className="mt-3 text-center text-[10px] leading-4 text-slate-400">
                No platform escrow or payment processing. You and the client agree on payment directly.
              </p>
            </form>
          </aside>
        </div>
      </div>
    </div>
  );
}

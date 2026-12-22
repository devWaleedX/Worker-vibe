import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowUpRight,
  BadgeCheck,
  BriefcaseBusiness,
  Check,
  Clock3,
  Eye,
  Plus,
  Send,
  ShieldAlert,
  Users,
  X
} from 'lucide-react';
import { DashboardLayout } from './DashboardLayout.tsx';
import { useToast } from '../context/ToastContext.tsx';
import { apiFetch } from '../lib/api.ts';
import type { PaidProjectRecord, ProjectProposalRecord } from '../shared/types.ts';

interface CompanyProjectsData {
  isVerified: boolean;
  projects: PaidProjectRecord[];
  proposals: ProjectProposalRecord[];
}

const initialForm = {
  title: '',
  summary: '',
  description: '',
  category: '',
  budgetType: 'FIXED' as 'FIXED' | 'HOURLY',
  budgetMin: '',
  budgetMax: '',
  currency: 'USD',
  duration: '',
  deadline: '',
  skills: ''
};

function formatProjectBudget(project: PaidProjectRecord): string {
  const currency = project.currency || 'USD';
  const fmt = (amount: number) =>
    new Intl.NumberFormat(undefined, { style: 'currency', currency, maximumFractionDigits: 0 }).format(amount);
  const range = project.budgetMin === project.budgetMax
    ? fmt(project.budgetMin)
    : `${fmt(project.budgetMin)} – ${fmt(project.budgetMax)}`;
  return `${range}${project.budgetType === 'HOURLY' ? ' / hr' : ''}`;
}

export function CompanyProjectsPage() {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const [form, setForm] = useState(initialForm);
  const [showCreate, setShowCreate] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [updatingProposal, setUpdatingProposal] = useState<string | null>(null);

  const { data, isLoading, isError, error } = useQuery({
    queryKey: ['company-paid-projects'],
    queryFn: () => apiFetch<CompanyProjectsData>('/company/paid-projects')
  });

  const updateForm = (key: keyof typeof initialForm, value: string) => {
    setForm((current) => ({ ...current, [key]: value }));
  };

  const publishProject = async (event: React.FormEvent) => {
    event.preventDefault();
    setSubmitting(true);
    try {
      await apiFetch('/company/paid-projects', {
        method: 'POST',
        body: JSON.stringify({
          title: form.title,
          summary: form.summary,
          description: form.description,
          category: form.category,
          budgetType: form.budgetType,
          budgetMin: Number(form.budgetMin),
          budgetMax: Number(form.budgetMax),
          currency: form.currency.toUpperCase(),
          duration: form.duration,
          deadline: form.deadline ? new Date(`${form.deadline}T23:59:59.000Z`).toISOString() : null,
          skills: form.skills.split(',').map((skill) => skill.trim()).filter(Boolean)
        })
      });
      setForm(initialForm);
      setShowCreate(false);
      await queryClient.invalidateQueries({ queryKey: ['company-paid-projects'] });
      await queryClient.invalidateQueries({ queryKey: ['paid-projects'] });
      showToast('Paid project published to the verified marketplace.', 'success');
    } catch (submitError) {
      showToast((submitError as Error).message, 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const updateProposalStatus = async (
    proposal: ProjectProposalRecord,
    status: 'SHORTLISTED' | 'ACCEPTED' | 'DECLINED'
  ) => {
    setUpdatingProposal(proposal.id);
    try {
      await apiFetch(`/company/project-proposals/${proposal.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status })
      });
      await queryClient.invalidateQueries({ queryKey: ['company-paid-projects'] });
      showToast(`Proposal marked ${status.toLowerCase()}.`, 'success');
    } catch (updateError) {
      showToast((updateError as Error).message, 'error');
    } finally {
      setUpdatingProposal(null);
    }
  };

  return (
    <DashboardLayout
      allowedRoles={['COMPANY']}
      title="Paid Projects"
      subtitle="Publish scoped project briefs and review proposals from freelancers."
    >
      <div className="space-y-7">
        {data?.isVerified ? (
          <div className="flex flex-col gap-4 rounded-2xl border border-teal-200 bg-gradient-to-r from-teal-50 to-white p-5 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-start gap-3">
              <div className="rounded-xl bg-teal-100 p-2.5 text-teal-800"><BadgeCheck className="h-5 w-5" /></div>
              <div>
                <p className="text-sm font-bold text-slate-900">Verified publisher access</p>
                <p className="mt-1 text-xs leading-5 text-slate-600">Your projects are attributed to your organization and appear in the public Paid Projects marketplace.</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setShowCreate((current) => !current)}
              className="inline-flex h-11 items-center justify-center gap-2 rounded-xl bg-slate-950 px-5 text-xs font-bold text-white transition hover:bg-teal-800"
            >
              {showCreate ? <X className="h-4 w-4" /> : <Plus className="h-4 w-4" />}
              {showCreate ? 'Close form' : 'Publish a project'}
            </button>
          </div>
        ) : !isLoading && !isError ? (
          <div className="flex items-start gap-3 rounded-2xl border border-amber-200 bg-amber-50 p-5">
            <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-amber-700" />
            <div>
              <p className="text-sm font-bold text-amber-950">Verification required to publish</p>
              <p className="mt-1 text-xs leading-5 text-amber-800">Only platform-approved and verified organizations can publish paid projects. Your existing projects and proposals remain available below.</p>
              <Link to="/contact" className="mt-2 inline-flex items-center gap-1 text-xs font-bold text-amber-900 hover:underline">Contact verification support <ArrowUpRight className="h-3 w-3" /></Link>
            </div>
          </div>
        ) : null}

        {showCreate && data?.isVerified && (
          <form onSubmit={publishProject} className="space-y-5 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-7">
            <div>
              <h2 className="font-display text-lg font-bold text-slate-950">Create a paid project</h2>
              <p className="mt-1 text-xs text-slate-500">A specific scope and transparent budget help freelancers send stronger proposals.</p>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="text-xs font-semibold text-slate-700 sm:col-span-2">
                Project title
                <input required minLength={8} maxLength={160} value={form.title} onChange={(e) => updateForm('title', e.target.value)} placeholder="e.g. Build a multilingual customer portal" className="mt-1.5 h-11 w-full rounded-xl border border-slate-200 px-3 text-sm font-normal outline-none focus:border-teal-600" />
              </label>
              <label className="text-xs font-semibold text-slate-700 sm:col-span-2">
                Short summary
                <input required minLength={25} maxLength={400} value={form.summary} onChange={(e) => updateForm('summary', e.target.value)} placeholder="Describe the outcome in one or two sentences." className="mt-1.5 h-11 w-full rounded-xl border border-slate-200 px-3 text-sm font-normal outline-none focus:border-teal-600" />
              </label>
              <label className="text-xs font-semibold text-slate-700 sm:col-span-2">
                Scope and deliverables
                <textarea required minLength={80} maxLength={12000} value={form.description} onChange={(e) => updateForm('description', e.target.value)} placeholder="Explain the work, deliverables, collaboration needs and what success looks like." className="mt-1.5 min-h-36 w-full rounded-xl border border-slate-200 p-3 text-sm font-normal leading-6 outline-none focus:border-teal-600" />
              </label>
              <label className="text-xs font-semibold text-slate-700">
                Category
                <input required minLength={2} maxLength={80} value={form.category} onChange={(e) => updateForm('category', e.target.value)} placeholder="Design, Engineering, Marketing…" className="mt-1.5 h-11 w-full rounded-xl border border-slate-200 px-3 text-sm font-normal outline-none focus:border-teal-600" />
              </label>
              <label className="text-xs font-semibold text-slate-700">
                Project duration
                <input required minLength={2} maxLength={80} value={form.duration} onChange={(e) => updateForm('duration', e.target.value)} placeholder="2–4 weeks" className="mt-1.5 h-11 w-full rounded-xl border border-slate-200 px-3 text-sm font-normal outline-none focus:border-teal-600" />
              </label>
              <label className="text-xs font-semibold text-slate-700">
                Budget type
                <select value={form.budgetType} onChange={(e) => updateForm('budgetType', e.target.value)} className="mt-1.5 h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm font-normal outline-none focus:border-teal-600">
                  <option value="FIXED">Fixed project budget</option>
                  <option value="HOURLY">Hourly rate range</option>
                </select>
              </label>
              <label className="text-xs font-semibold text-slate-700">
                Currency
                <input required pattern="[A-Za-z]{3}" maxLength={3} value={form.currency} onChange={(e) => updateForm('currency', e.target.value)} className="mt-1.5 h-11 w-full rounded-xl border border-slate-200 px-3 text-sm font-normal uppercase outline-none focus:border-teal-600" />
              </label>
              <label className="text-xs font-semibold text-slate-700">
                Minimum budget
                <input required type="number" min="0.01" step="any" value={form.budgetMin} onChange={(e) => updateForm('budgetMin', e.target.value)} className="mt-1.5 h-11 w-full rounded-xl border border-slate-200 px-3 text-sm font-normal outline-none focus:border-teal-600" />
              </label>
              <label className="text-xs font-semibold text-slate-700">
                Maximum budget
                <input required type="number" min={form.budgetMin || '0.01'} step="any" value={form.budgetMax} onChange={(e) => updateForm('budgetMax', e.target.value)} className="mt-1.5 h-11 w-full rounded-xl border border-slate-200 px-3 text-sm font-normal outline-none focus:border-teal-600" />
              </label>
              <label className="text-xs font-semibold text-slate-700">
                Proposal deadline <span className="font-normal text-slate-400">(optional)</span>
                <input type="date" value={form.deadline} onChange={(e) => updateForm('deadline', e.target.value)} min={new Date().toISOString().slice(0, 10)} className="mt-1.5 h-11 w-full rounded-xl border border-slate-200 px-3 text-sm font-normal outline-none focus:border-teal-600" />
              </label>
              <label className="text-xs font-semibold text-slate-700">
                Required skills <span className="font-normal text-slate-400">(comma separated)</span>
                <input required value={form.skills} onChange={(e) => updateForm('skills', e.target.value)} placeholder="React, UX research, Figma" className="mt-1.5 h-11 w-full rounded-xl border border-slate-200 px-3 text-sm font-normal outline-none focus:border-teal-600" />
              </label>
            </div>
            <div className="flex flex-col-reverse justify-end gap-2 border-t border-slate-100 pt-4 sm:flex-row">
              <button type="button" onClick={() => setShowCreate(false)} className="h-11 rounded-xl border border-slate-200 px-5 text-xs font-bold text-slate-600 hover:bg-slate-50">Cancel</button>
              <button type="submit" disabled={submitting} className="inline-flex h-11 items-center justify-center gap-2 rounded-xl bg-teal-700 px-5 text-xs font-bold text-white hover:bg-teal-800 disabled:opacity-60">
                <Send className="h-4 w-4" />{submitting ? 'Publishing…' : 'Publish project'}
              </button>
            </div>
            <p className="text-[11px] leading-5 text-slate-400">Worker Vibes helps connect you with freelancers; payment and contracting are arranged directly between both parties.</p>
          </form>
        )}

        {isLoading ? (
          <div className="h-48 animate-pulse rounded-2xl bg-white" />
        ) : isError ? (
          <div className="rounded-2xl border border-red-200 bg-red-50 p-5 text-sm text-red-800">{(error as Error).message || 'Could not load paid projects.'}</div>
        ) : (
          <>
            <section>
              <div className="mb-4 flex items-end justify-between">
                <div>
                  <h2 className="font-display text-lg font-bold text-slate-950">Your projects</h2>
                  <p className="mt-1 text-xs text-slate-500">Project postings stay separate from your job listings.</p>
                </div>
                <span className="text-xs font-semibold text-slate-500">{data?.projects.length || 0} total</span>
              </div>
              {data?.projects.length ? (
                <div className="space-y-3">
                  {data.projects.map((project) => (
                    <article key={project.id} className="rounded-2xl border border-slate-200 bg-white p-5">
                      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className={`rounded-full px-2.5 py-1 text-[10px] font-bold uppercase tracking-wide ${project.status === 'PUBLISHED' ? 'bg-teal-50 text-teal-800' : 'bg-slate-100 text-slate-600'}`}>{project.status}</span>
                            <span className="text-[11px] text-slate-400">{project.category}</span>
                          </div>
                          <h3 className="mt-2 font-display text-base font-bold text-slate-900">{project.title}</h3>
                          <p className="mt-1 line-clamp-2 text-xs leading-5 text-slate-500">{project.summary}</p>
                          <div className="mt-3 flex flex-wrap gap-x-4 gap-y-2 text-[11px] text-slate-500">
                            <span className="inline-flex items-center gap-1"><BriefcaseBusiness className="h-3.5 w-3.5" />{formatProjectBudget(project)}</span>
                            <span className="inline-flex items-center gap-1"><Clock3 className="h-3.5 w-3.5" />{project.duration}</span>
                            <span className="inline-flex items-center gap-1"><Eye className="h-3.5 w-3.5" />{project.viewsCount} views</span>
                            <span className="inline-flex items-center gap-1"><Users className="h-3.5 w-3.5" />{project.proposalCount} proposals</span>
                          </div>
                        </div>
                        <Link to={`/paid-projects/${project.slug}`} className="inline-flex shrink-0 items-center gap-1 text-xs font-bold text-teal-800 hover:underline">View public page <ArrowUpRight className="h-3.5 w-3.5" /></Link>
                      </div>
                    </article>
                  ))}
                </div>
              ) : (
                <div className="rounded-2xl border border-dashed border-slate-300 bg-white px-6 py-12 text-center">
                  <BriefcaseBusiness className="mx-auto h-8 w-8 text-slate-400" />
                  <p className="mt-3 text-sm font-bold text-slate-800">No paid projects published yet</p>
                  <p className="mt-1 text-xs text-slate-500">Create a clear brief to invite freelancer proposals.</p>
                </div>
              )}
            </section>

            <section>
              <div className="mb-4">
                <h2 className="font-display text-lg font-bold text-slate-950">Freelancer proposals</h2>
                <p className="mt-1 text-xs text-slate-500">Review offers sent to your project listings.</p>
              </div>
              {data?.proposals.length ? (
                <div className="space-y-4">
                  {data.proposals.map((proposal) => (
                    <article key={proposal.id} className="rounded-2xl border border-slate-200 bg-white p-5 sm:p-6">
                      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
                        <div>
                          <p className="text-[10px] font-bold uppercase tracking-[.13em] text-teal-800">{proposal.projectTitle}</p>
                          <h3 className="mt-1 font-display text-base font-bold text-slate-900">{proposal.freelancerName}</h3>
                          <p className="mt-1 text-xs text-slate-500">{proposal.freelancerHeadline || 'Freelancer'} · {proposal.freelancerCountry}</p>
                          <p className="mt-4 whitespace-pre-wrap text-sm leading-6 text-slate-600">{proposal.coverLetter}</p>
                        </div>
                        <div className="shrink-0 rounded-xl bg-slate-50 p-4 sm:min-w-40">
                          <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">Proposed bid</p>
                          <p className="mt-1 text-lg font-extrabold text-slate-900">{new Intl.NumberFormat(undefined, { style: 'currency', currency: proposal.currency, maximumFractionDigits: 0 }).format(proposal.bidAmount)}</p>
                          <p className="mt-1 text-xs text-slate-500">{proposal.deliveryDays} day delivery</p>
                          <span className="mt-3 inline-flex rounded-full bg-white px-2.5 py-1 text-[10px] font-bold text-slate-600">{proposal.status.replace('_', ' ')}</span>
                        </div>
                      </div>
                      <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-4">
                        <p className="text-[11px] text-slate-400">Received {new Date(proposal.createdAt).toLocaleDateString()}</p>
                        {proposal.status === 'SUBMITTED' ? (
                          <div className="flex flex-wrap gap-2">
                            <button type="button" disabled={updatingProposal === proposal.id} onClick={() => updateProposalStatus(proposal, 'SHORTLISTED')} className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-200 px-3 text-[11px] font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50"><Users className="h-3.5 w-3.5" />Shortlist</button>
                            <button type="button" disabled={updatingProposal === proposal.id} onClick={() => updateProposalStatus(proposal, 'ACCEPTED')} className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-teal-700 px-3 text-[11px] font-bold text-white hover:bg-teal-800 disabled:opacity-50"><Check className="h-3.5 w-3.5" />Accept</button>
                            <button type="button" disabled={updatingProposal === proposal.id} onClick={() => updateProposalStatus(proposal, 'DECLINED')} className="inline-flex h-9 items-center gap-1.5 rounded-lg px-3 text-[11px] font-bold text-red-700 hover:bg-red-50 disabled:opacity-50"><X className="h-3.5 w-3.5" />Decline</button>
                          </div>
                        ) : null}
                      </div>
                    </article>
                  ))}
                </div>
              ) : (
                <div className="rounded-2xl border border-dashed border-slate-300 bg-white px-6 py-10 text-center">
                  <Send className="mx-auto h-7 w-7 text-slate-400" />
                  <p className="mt-3 text-sm font-bold text-slate-800">No proposals to review</p>
                  <p className="mt-1 text-xs text-slate-500">Proposals will appear here as freelancers respond to your briefs.</p>
                </div>
              )}
            </section>
          </>
        )}
      </div>
    </DashboardLayout>
  );
}

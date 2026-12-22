import React, { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { BadgeCheck, Plus, Search, Archive, Trash2, X, FileText } from 'lucide-react';
import type {
  CompanyRecord,
  OpportunityRecord,
  FullApplicantProfile
} from '../shared/types.ts';
import { apiFetch, getOpportunityPath } from '../lib/api.ts';
import { DashboardLayout } from './DashboardLayout.tsx';
import { useToast } from '../context/ToastContext.tsx';

// ============================================================================
// 1. COMPANY OVERVIEW & PROFILE (/company/dashboard)
// ============================================================================
export function CompanyOverviewPage() {
  const queryClient = useQueryClient();
  const { showToast } = useToast();

  const { data, isLoading } = useQuery({
    queryKey: ['company-dashboard'],
    queryFn: () =>
      apiFetch<{
        company: CompanyRecord;
        opportunities: OpportunityRecord[];
        analytics: {
          totalListings: number;
          publishedListings: number;
          pendingListings: number;
          totalViews: number;
          totalApplications: number;
          shortlistedCandidates: number;
        };
      }>('/company/dashboard')
  });

  const [name, setName] = useState('');
  const [website, setWebsite] = useState('');
  const [city, setCity] = useState('');
  const [industry, setIndustry] = useState('');
  const [description, setDescription] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (data?.company) {
      setName(data.company.name);
      setWebsite(data.company.website);
      setCity(data.company.city);
      setIndustry(data.company.industry);
      setDescription(data.company.description);
    }
  }, [data]);

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await apiFetch('/company/profile', {
        method: 'PUT',
        body: JSON.stringify({ name, website, city, industry, description })
      });
      queryClient.invalidateQueries({ queryKey: ['company-dashboard'] });
      showToast('Organization profile updated.', 'success');
    } catch (err) {
      showToast((err as Error).message, 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <DashboardLayout
      allowedRoles={['COMPANY']}
      title="Employer Recruitment Console"
      subtitle="Manage verified organization credentials, international listings, and candidate funnel"
    >
      {isLoading || !data ? (
        <div className="h-64 bg-white border border-[#E5E7EB] rounded-2xl animate-pulse" />
      ) : (
        <div className="space-y-8">
          {/* Organization Status Banner */}
          <div className="bg-white border border-[#E5E7EB] rounded-2xl p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <div className="flex items-center gap-2">
                <h2 className="font-display text-xl font-bold text-[#111827]">
                  {data.company.name}
                </h2>
                {data.company.isVerified && (
                  <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#0EA5E9]">
                    <BadgeCheck className="w-4 h-4" />
                    <span>Verified Partner</span>
                  </span>
                )}
              </div>
              <p className="text-xs text-[#64748B] mt-1">
                Moderation Status: <strong>{data.company.approvalStatus}</strong> ·{' '}
                {data.company.isVerified
                  ? 'New roles publish immediately to the global directory.'
                  : 'New roles undergo quick editorial review prior to publication.'}
              </p>
            </div>
            <div className="flex flex-wrap gap-2 self-start">
              <Link
                to="/company/jobs"
                className="inline-flex items-center gap-1.5 px-4 py-2.5 bg-[#4F46E5] hover:bg-indigo-700 text-white text-xs font-semibold rounded-lg"
              >
                <Plus className="w-4 h-4" />
                <span>Post New Role</span>
              </Link>
              <Link
                to="/company/projects"
                className="inline-flex items-center gap-1.5 px-4 py-2.5 bg-teal-700 hover:bg-teal-800 text-white text-xs font-semibold rounded-lg"
              >
                <Plus className="w-4 h-4" />
                <span>Publish Paid Project</span>
              </Link>
            </div>
          </div>

          {/* Analytics KPI Strip */}
          <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
            <div className="bg-white border border-[#E5E7EB] rounded-xl p-4">
              <p className="text-xs text-[#64748B]">Active Listings</p>
              <p className="font-mono tabular-nums text-2xl font-bold text-[#111827] mt-1">
                {data.analytics.publishedListings}
              </p>
            </div>
            <div className="bg-white border border-[#E5E7EB] rounded-xl p-4">
              <p className="text-xs text-[#64748B]">Pending Moderation</p>
              <p className="font-mono tabular-nums text-2xl font-bold text-[#F59E0B] mt-1">
                {data.analytics.pendingListings}
              </p>
            </div>
            <div className="bg-white border border-[#E5E7EB] rounded-xl p-4">
              <p className="text-xs text-[#64748B]">Total Listing Views</p>
              <p className="font-mono tabular-nums text-2xl font-bold text-[#111827] mt-1">
                {data.analytics.totalViews}
              </p>
            </div>
            <div className="bg-white border border-[#E5E7EB] rounded-xl p-4">
              <p className="text-xs text-[#64748B]">Candidate Applications</p>
              <p className="font-mono tabular-nums text-2xl font-bold text-[#4F46E5] mt-1">
                {data.analytics.totalApplications}
              </p>
            </div>
            <div className="bg-white border border-[#E5E7EB] rounded-xl p-4">
              <p className="text-xs text-[#64748B]">Shortlisted</p>
              <p className="font-mono tabular-nums text-2xl font-bold text-[#16A34A] mt-1">
                {data.analytics.shortlistedCandidates}
              </p>
            </div>
          </div>

          {/* Organization Profile Editor */}
          <form
            onSubmit={handleSaveProfile}
            className="bg-white border border-[#E5E7EB] rounded-2xl p-6 space-y-4"
          >
            <h3 className="text-sm font-bold text-[#111827]">
              Public Organization Profile
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-semibold text-[#111827] mb-1">
                  Organization Name
                </label>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="w-full border border-[#E5E7EB] rounded-lg px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#111827] mb-1">
                  Official Website
                </label>
                <input
                  type="url"
                  required
                  value={website}
                  onChange={(e) => setWebsite(e.target.value)}
                  className="w-full border border-[#E5E7EB] rounded-lg px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#111827] mb-1">
                  Headquarters City
                </label>
                <input
                  type="text"
                  value={city}
                  onChange={(e) => setCity(e.target.value)}
                  className="w-full border border-[#E5E7EB] rounded-lg px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#111827] mb-1">
                  Industry Sector
                </label>
                <input
                  type="text"
                  value={industry}
                  onChange={(e) => setIndustry(e.target.value)}
                  className="w-full border border-[#E5E7EB] rounded-lg px-3 py-2 text-sm"
                />
              </div>
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#111827] mb-1">
                Organization Mission &amp; Relocation Support Description
              </label>
              <textarea
                rows={3}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                className="w-full border border-[#E5E7EB] rounded-xl p-3 text-sm"
              />
            </div>
            <div className="flex justify-end">
              <button
                type="submit"
                disabled={saving}
                className="px-5 py-2 bg-[#111827] text-white text-xs font-semibold rounded-lg"
              >
                {saving ? 'Saving...' : 'Save Organization Profile'}
              </button>
            </div>
          </form>
        </div>
      )}
    </DashboardLayout>
  );
}

// ============================================================================
// 2. COMPANY JOB & INTERNSHIP MANAGEMENT (/company/jobs)
// ============================================================================
export function CompanyJobsPage() {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const [showCreate, setShowCreate] = useState(false);

  const { data } = useQuery({
    queryKey: ['company-dashboard'],
    queryFn: () =>
      apiFetch<{ company: CompanyRecord; opportunities: OpportunityRecord[] }>(
        '/company/dashboard'
      )
  });

  const [title, setTitle] = useState('');
  const [type, setType] = useState<'INTERNATIONAL_JOB' | 'REMOTE_JOB' | 'INTERNATIONAL_INTERNSHIP'>(
    'INTERNATIONAL_JOB'
  );
  const [country, setCountry] = useState('Germany');
  const [city, setCity] = useState('Munich');
  const [workMode, setWorkMode] = useState<'ON_SITE' | 'HYBRID' | 'REMOTE'>('HYBRID');
  const [compensationText, setCompensationText] = useState('€85,000 – €105,000 / year + Relocation');
  const [duration, setDuration] = useState('Permanent Full-Time');
  const [deadline, setDeadline] = useState('2027-03-31');
  const [skillsCsv, setSkillsCsv] = useState('TypeScript, Node.js, PostgreSQL');
  const [summary, setSummary] = useState('');
  const [description, setDescription] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const handleCreateJob = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      const res = await apiFetch<{ status: string }>('/company/opportunities', {
        method: 'POST',
        body: JSON.stringify({
          title,
          type,
          country,
          city,
          workMode,
          fundingType: type === 'INTERNATIONAL_INTERNSHIP' ? 'PAID_STIPEND' : 'PAID_SALARY',
          compensationText,
          duration,
          deadline: `${deadline}T23:59:59.000Z`,
          applicationMethod: 'INTERNAL',
          requiredDegree: 'BACHELORS',
          minExperienceYears: type === 'INTERNATIONAL_INTERNSHIP' ? 0 : 2,
          summary,
          description,
          responsibilities: ['Design and ship resilient international software systems.'],
          eligibility: ['Relevant STEM degree or equivalent practical engineering track record.'],
          benefits: ['Visa sponsorship and relocation support included.'],
          requiredDocuments: ['Digital CV or PDF Resume', 'Cover Statement'],
          applicationInstructions: 'Apply directly via Global Opportunity Hub.',
          skills: skillsCsv
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean),
          mandatorySkills: []
        })
      });
      setShowCreate(false);
      setTitle('');
      setSummary('');
      setDescription('');
      queryClient.invalidateQueries({ queryKey: ['company-dashboard'] });
      queryClient.invalidateQueries({ queryKey: ['public-stats'] });
      showToast(
        res.status === 'PUBLISHED'
          ? 'Role published live to the Global Opportunity Hub directory!'
          : 'Role submitted and queued for editorial verification.',
        'success'
      );
    } catch (err) {
      showToast((err as Error).message, 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleArchive = async (id: string) => {
    await apiFetch(`/company/opportunities/${id}/archive`, { method: 'PATCH' });
    queryClient.invalidateQueries({ queryKey: ['company-dashboard'] });
    showToast('Listing archived.', 'info');
  };

  const handleDelete = async (id: string) => {
    await apiFetch(`/company/opportunities/${id}`, { method: 'DELETE' });
    queryClient.invalidateQueries({ queryKey: ['company-dashboard'] });
    showToast('Listing removed.', 'info');
  };

  return (
    <DashboardLayout
      allowedRoles={['COMPANY']}
      title="Job & Internship Listings"
      subtitle="Create, edit, archive, and track performance of your organization’s opportunities"
    >
      <div className="space-y-6">
        <div className="flex justify-end">
          <button
            type="button"
            onClick={() => setShowCreate((prev) => !prev)}
            className="inline-flex items-center gap-1.5 px-4 py-2.5 bg-[#4F46E5] hover:bg-indigo-700 text-white text-xs font-semibold rounded-lg"
          >
            <Plus className="w-4 h-4" />
            <span>{showCreate ? 'Close Form' : 'Create New Listing'}</span>
          </button>
        </div>

        {showCreate && (
          <form
            onSubmit={handleCreateJob}
            className="bg-white border border-[#E5E7EB] rounded-2xl p-6 space-y-4"
          >
            <h2 className="text-base font-bold text-[#111827]">Publish New Opportunity</h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-semibold text-[#111827] mb-1">
                  Role Title
                </label>
                <input
                  type="text"
                  required
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="e.g., Staff Grid Security Engineer (Visa Sponsored)"
                  className="w-full border border-[#E5E7EB] rounded-lg px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#111827] mb-1">
                  Opportunity Category
                </label>
                <select
                  value={type}
                  onChange={(e) =>
                    setType(
                      e.target.value as
                        | 'INTERNATIONAL_JOB'
                        | 'REMOTE_JOB'
                        | 'INTERNATIONAL_INTERNSHIP'
                    )
                  }
                  className="w-full border border-[#E5E7EB] rounded-lg px-3 py-2 text-sm bg-white"
                >
                  <option value="INTERNATIONAL_JOB">International Job (Relocation)</option>
                  <option value="REMOTE_JOB">Remote Global Job</option>
                  <option value="INTERNATIONAL_INTERNSHIP">International Internship</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#111827] mb-1">
                  Country
                </label>
                <input
                  type="text"
                  required
                  value={country}
                  onChange={(e) => setCountry(e.target.value)}
                  className="w-full border border-[#E5E7EB] rounded-lg px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#111827] mb-1">
                  City &amp; Work Mode
                </label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    required
                    value={city}
                    onChange={(e) => setCity(e.target.value)}
                    className="flex-1 border border-[#E5E7EB] rounded-lg px-3 py-2 text-sm"
                  />
                  <select
                    value={workMode}
                    onChange={(e) =>
                      setWorkMode(e.target.value as 'ON_SITE' | 'HYBRID' | 'REMOTE')
                    }
                    className="border border-[#E5E7EB] rounded-lg px-3 py-2 text-xs font-semibold bg-[#F8FAFC]"
                  >
                    <option value="HYBRID">Hybrid</option>
                    <option value="ON_SITE">On-Site</option>
                    <option value="REMOTE">Remote</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#111827] mb-1">
                  Salary / Compensation Package
                </label>
                <input
                  type="text"
                  required
                  value={compensationText}
                  onChange={(e) => setCompensationText(e.target.value)}
                  className="w-full border border-[#E5E7EB] rounded-lg px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#111827] mb-1">
                  Application Deadline
                </label>
                <input
                  type="date"
                  required
                  value={deadline}
                  onChange={(e) => setDeadline(e.target.value)}
                  className="w-full border border-[#E5E7EB] rounded-lg px-3 py-2 text-sm font-mono"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-[#111827] mb-1">
                Target Skills (Comma-separated)
              </label>
              <input
                type="text"
                value={skillsCsv}
                onChange={(e) => setSkillsCsv(e.target.value)}
                className="w-full border border-[#E5E7EB] rounded-lg px-3 py-2 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-[#111827] mb-1">
                Executive Summary (20+ chars)
              </label>
              <textarea
                required
                minLength={20}
                rows={2}
                value={summary}
                onChange={(e) => setSummary(e.target.value)}
                placeholder="Concise summary displayed on directory search cards..."
                className="w-full border border-[#E5E7EB] rounded-xl p-3 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-[#111827] mb-1">
                Full Role Specification (40+ chars)
              </label>
              <textarea
                required
                minLength={40}
                rows={4}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Detailed engineering scope, team structure, and international relocation support..."
                className="w-full border border-[#E5E7EB] rounded-xl p-3 text-sm"
              />
            </div>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowCreate(false)}
                className="px-4 py-2 text-xs font-semibold border border-[#E5E7EB] rounded-lg"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="px-5 py-2 bg-[#4F46E5] text-white text-xs font-semibold rounded-lg"
              >
                {submitting ? 'Publishing...' : 'Publish Listing'}
              </button>
            </div>
          </form>
        )}

        {/* Listings Table */}
        <div className="bg-white border border-[#E5E7EB] rounded-2xl overflow-hidden">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-[#E5E7EB] bg-[#F8FAFC] text-[11px] font-bold text-[#64748B] uppercase">
                <th className="py-3.5 px-5">Listing Title</th>
                <th className="py-3.5 px-5">Status</th>
                <th className="py-3.5 px-5 text-right">Views</th>
                <th className="py-3.5 px-5 text-right">Applicants</th>
                <th className="py-3.5 px-5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E5E7EB] text-xs">
              {(data?.opportunities || []).map((opp) => (
                <tr key={opp.id} className="hover:bg-[#F8FAFC]">
                  <td className="py-4 px-5">
                    <Link
                      to={getOpportunityPath(opp.type, opp.slug)}
                      className="font-bold text-[#111827] hover:text-[#4F46E5] block"
                    >
                      {opp.title}
                    </Link>
                    <span className="text-[#64748B]">
                      {opp.city}, {opp.country} · {opp.compensationText}
                    </span>
                  </td>
                  <td className="py-4 px-5 font-semibold">
                    <span
                      className={
                        opp.status === 'PUBLISHED'
                          ? 'text-[#16A34A]'
                          : opp.status === 'PENDING_APPROVAL'
                          ? 'text-[#F59E0B]'
                          : 'text-[#64748B]'
                      }
                    >
                      {opp.status}
                    </span>
                  </td>
                  <td className="py-4 px-5 text-right font-mono tabular-nums">
                    {opp.viewsCount}
                  </td>
                  <td className="py-4 px-5 text-right font-mono tabular-nums font-bold">
                    {opp.applicationsCount || 0}
                  </td>
                  <td className="py-4 px-5 text-right">
                    <div className="inline-flex items-center gap-2">
                      {opp.status !== 'ARCHIVED' && (
                        <button
                          type="button"
                          onClick={() => handleArchive(opp.id)}
                          title="Archive Listing"
                          className="p-1.5 text-[#64748B] hover:text-[#111827]"
                        >
                          <Archive className="w-4 h-4" />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => handleDelete(opp.id)}
                        title="Delete Listing"
                        className="p-1.5 text-[#64748B] hover:text-[#DC2626]"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </DashboardLayout>
  );
}

// ============================================================================
// 3. COMPANY CANDIDATE ATS (/company/applications)
// ============================================================================
interface CompanyApplicantRow {
  id: string;
  opportunityTitle: string;
  applicantName: string;
  applicantEmail: string;
  applicantHeadline: string;
  applicantCountry: string;
  applicantDegree: string | null;
  applicantSkills: string[];
  applicantFullCv: FullApplicantProfile | null;
  coverLetter: string;
  cvVersionTitle: string;
  status: string;
  companyNotes: string;
  documents: { id: string; fileName: string; fileSize: number }[];
  createdAt: string;
}

export function CompanyApplicationsPage() {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const [search, setSearch] = useState('');
  const [selectedCandidate, setSelectedCandidate] = useState<CompanyApplicantRow | null>(null);
  const [notesInput, setNotesInput] = useState('');

  const { data, isLoading } = useQuery({
    queryKey: ['company-applications', search],
    queryFn: () =>
      apiFetch<{ applications: CompanyApplicantRow[] }>(
        `/company/applications?q=${encodeURIComponent(search)}`
      )
  });

  const handleStatusUpdate = async (id: string, status: string, notes?: string) => {
    await apiFetch(`/company/applications/${id}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ status, companyNotes: notes })
    });
    queryClient.invalidateQueries({ queryKey: ['company-applications'] });
    queryClient.invalidateQueries({ queryKey: ['company-dashboard'] });
    showToast(`Candidate status updated to ${status.replace('_', ' ')}.`, 'success');
    if (selectedCandidate && selectedCandidate.id === id) {
      setSelectedCandidate({ ...selectedCandidate, status });
    }
  };

  return (
    <DashboardLayout
      allowedRoles={['COMPANY']}
      title="Candidate Applicant Tracking (ATS)"
      subtitle="Review private Digital CVs, shortlist international talent, and trigger status updates"
    >
      <div className="space-y-6">
        <div className="bg-white border border-[#E5E7EB] rounded-xl px-4 py-2.5 flex items-center gap-2.5 max-w-md">
          <Search className="w-4 h-4 text-[#64748B]" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search candidates by name, role, or skill..."
            className="w-full text-sm focus:outline-none"
          />
        </div>

        {isLoading ? (
          <div className="h-56 bg-white border border-[#E5E7EB] rounded-2xl animate-pulse" />
        ) : (data?.applications || []).length === 0 ? (
          <div className="bg-white border border-[#E5E7EB] rounded-2xl p-10 text-center text-sm text-[#64748B]">
            No matching candidate applications found.
          </div>
        ) : (
          <div className="space-y-4">
            {(data?.applications || []).map((app) => (
              <div
                key={app.id}
                className="bg-white border border-[#E5E7EB] rounded-2xl p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-6"
              >
                <div className="space-y-2 flex-1">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-[#64748B]">
                    <span className="font-semibold text-[#4F46E5]">{app.opportunityTitle}</span>
                    <span>·</span>
                    <span>{app.applicantCountry}</span>
                    <span>·</span>
                    <span>{app.applicantDegree || 'Not specified'}</span>
                  </div>
                  <h3 className="text-base font-bold text-[#111827]">
                    {app.applicantName}{' '}
                    <span className="text-xs font-normal text-[#64748B]">
                      ({app.applicantEmail})
                    </span>
                  </h3>
                  <p className="text-xs text-[#64748B] line-clamp-2">{app.coverLetter}</p>
                  {app.applicantSkills.length > 0 && (
                    <p className="text-xs text-[#111827]">
                      <strong>Skills:</strong> {app.applicantSkills.join(' · ')}
                    </p>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedCandidate(app);
                      setNotesInput(app.companyNotes || '');
                    }}
                    className="px-3.5 py-2 bg-[#F8FAFC] hover:bg-indigo-50 border border-[#E5E7EB] text-xs font-semibold text-[#111827] rounded-lg"
                  >
                    Inspect Digital CV
                  </button>

                  <select
                    value={app.status}
                    onChange={(e) => handleStatusUpdate(app.id, e.target.value)}
                    aria-label="Update application status"
                    className="border border-[#E5E7EB] rounded-lg px-3 py-2 text-xs font-semibold bg-white"
                  >
                    <option value="SUBMITTED">Submitted</option>
                    <option value="UNDER_REVIEW">Under Review</option>
                    <option value="SHORTLISTED">Shortlisted</option>
                    <option value="INTERVIEW">Interview Stage</option>
                    <option value="ACCEPTED">Offer Extended</option>
                    <option value="REJECTED">Rejected</option>
                  </select>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Private Candidate Digital CV Inspector Modal */}
      {selectedCandidate && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-white border border-[#E5E7EB] rounded-2xl max-w-2xl w-full p-6 max-h-[90vh] overflow-y-auto space-y-5">
            <div className="flex items-start justify-between pb-4 border-b border-[#E5E7EB]">
              <div>
                <h3 className="font-display text-xl font-bold text-[#111827]">
                  {selectedCandidate.applicantName}
                </h3>
                <p className="text-xs text-[#64748B]">
                  {selectedCandidate.applicantHeadline} · {selectedCandidate.applicantCountry}
                </p>
                <a
                  href={`mailto:${selectedCandidate.applicantEmail}`}
                  className="text-xs font-semibold text-[#4F46E5] hover:underline"
                >
                  Contact Candidate ({selectedCandidate.applicantEmail})
                </a>
              </div>
              <button
                type="button"
                onClick={() => setSelectedCandidate(null)}
                className="p-1.5 rounded-lg hover:bg-[#F8FAFC]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div>
              <h4 className="text-xs font-bold uppercase text-[#64748B] mb-1">
                Cover Statement ({selectedCandidate.cvVersionTitle})
              </h4>
              <p className="text-sm text-[#111827] leading-relaxed bg-[#F8FAFC] p-4 rounded-xl border border-[#E5E7EB]">
                {selectedCandidate.coverLetter}
              </p>
            </div>

            {selectedCandidate.applicantFullCv && (
              <div className="space-y-4">
                <div>
                  <h4 className="text-xs font-bold uppercase text-[#64748B] mb-1">
                    Education &amp; GPA
                  </h4>
                  {selectedCandidate.applicantFullCv.educations.map((e) => (
                    <p key={e.id} className="text-xs text-[#111827]">
                      <strong>{e.institution}</strong> — {e.degree} in {e.major} ({e.graduationYear}){' '}
                      {e.gpa ? `· GPA ${e.gpa}` : ''}
                    </p>
                  ))}
                </div>
                <div>
                  <h4 className="text-xs font-bold uppercase text-[#64748B] mb-1">
                    Experience
                  </h4>
                  {selectedCandidate.applicantFullCv.experiences.map((x) => (
                    <div key={x.id} className="mb-2">
                      <p className="text-xs font-bold text-[#111827]">
                        {x.jobTitle} · {x.company} ({x.startDate} – {x.endDate})
                      </p>
                      <p className="text-xs text-[#64748B]">{x.description}</p>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {selectedCandidate.documents.length > 0 && (
              <div>
                <h4 className="text-xs font-bold uppercase text-[#64748B] mb-1.5">
                  Attached Secure Documents
                </h4>
                <div className="flex flex-wrap gap-2">
                  {selectedCandidate.documents.map((d) => (
                    <span
                      key={d.id}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#F8FAFC] border border-[#E5E7EB] rounded-lg text-xs text-[#111827]"
                    >
                      <FileText className="w-3.5 h-3.5 text-[#4F46E5]" />
                      <span>{d.fileName}</span>
                    </span>
                  ))}
                </div>
              </div>
            )}

            <div className="pt-4 border-t border-[#E5E7EB] space-y-3">
              <label className="block text-xs font-semibold text-[#111827]">
                Internal Hiring Panel Notes
              </label>
              <textarea
                rows={2}
                value={notesInput}
                onChange={(e) => setNotesInput(e.target.value)}
                className="w-full border border-[#E5E7EB] rounded-lg p-2.5 text-xs"
              />
              <div className="flex flex-wrap justify-end gap-2">
                <button
                  type="button"
                  onClick={() =>
                    handleStatusUpdate(selectedCandidate.id, 'REJECTED', notesInput)
                  }
                  className="px-3.5 py-2 border border-red-200 text-[#DC2626] text-xs font-semibold rounded-lg"
                >
                  Reject
                </button>
                <button
                  type="button"
                  onClick={() =>
                    handleStatusUpdate(selectedCandidate.id, 'SHORTLISTED', notesInput)
                  }
                  className="px-4 py-2 bg-[#16A34A] text-white text-xs font-semibold rounded-lg"
                >
                  Shortlist Candidate
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </DashboardLayout>
  );
}

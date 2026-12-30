import React, { useState, useEffect } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Plus,
  Trash2,
  Printer,
  Download,
  CheckCircle2,
  AlertCircle,
  Clock,
  ArrowUpRight
} from 'lucide-react';
import type {
  FullApplicantProfile,
  OpportunityRecord,
  RecommendationMatch,
  ApplicationRecord,
  NotificationRecord
} from '../shared/types.ts';
import {
  apiFetch,
  formatOpportunityType,
  getDeadlineInfo,
  getOpportunityPath
} from '../lib/api.ts';
import { DashboardLayout } from './DashboardLayout.tsx';
import { OpportunityCard } from '../components/OpportunityCard.tsx';
import { useToast } from '../context/ToastContext.tsx';
import { useAuth } from '../context/AuthContext.tsx';

// ============================================================================
// 1. APPLICANT OVERVIEW (/dashboard)
// ============================================================================
export function ApplicantOverviewPage() {
  const { data, isLoading } = useQuery({
    queryKey: ['applicant-overview'],
    queryFn: () =>
      apiFetch<{
        profile: FullApplicantProfile;
        saved: OpportunityRecord[];
        recentlyViewed: OpportunityRecord[];
        applicationsCount: number;
        shortlistedCount: number;
        topRecommendations: RecommendationMatch[];
        upcomingDeadlines: OpportunityRecord[];
      }>('/applicant/overview')
  });

  return (
    <DashboardLayout
      allowedRoles={['USER']}
      title="Applicant Workspace"
      subtitle="Personalized global matches, Digital CV readiness, and live application tracker"
    >
      {isLoading || !data ? (
        <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((n) => (
            <div key={n} className="h-28 bg-white border border-[#E5E7EB] rounded-xl animate-pulse" />
          ))}
        </div>
      ) : (
        <div className="space-y-8">
          {/* Welcome & Profile Completion Bar */}
          <div className="bg-white border border-[#E5E7EB] rounded-2xl p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-6">
            <div>
              <h2 className="font-display text-xl font-bold text-[#111827]">
                Welcome back, {data.profile.user.fullName}
              </h2>
              <p className="text-xs text-[#64748B] mt-1">
                {data.profile.headline || 'Add a professional headline in your Digital CV to boost employer visibility.'}
              </p>
            </div>

            <div className="w-full lg:w-80">
              <div className="flex items-center justify-between text-xs mb-1.5">
                <span className="font-semibold text-[#111827]">Digital CV Readiness</span>
                <span className="font-mono tabular-nums font-bold text-[#4F46E5]">
                  {data.profile.completionPercentage}%
                </span>
              </div>
              <div className="h-2 w-full bg-[#F8FAFC] border border-[#E5E7EB] rounded-full overflow-hidden">
                <div
                  className="h-full bg-[#4F46E5] transition-all duration-300"
                  style={{ width: `${data.profile.completionPercentage}%` }}
                />
              </div>
              <div className="mt-2 flex justify-end">
                <Link
                  to="/dashboard/cv"
                  className="text-[11px] font-semibold text-[#4F46E5] hover:underline"
                >
                  Open Digital CV Builder →
                </Link>
              </div>
            </div>
          </div>

          {/* 4-Column Metric Strip */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white border border-[#E5E7EB] rounded-xl p-5">
              <p className="text-xs text-[#64748B]">Eligible Smart Matches</p>
              <p className="font-mono tabular-nums text-2xl font-bold text-[#111827] mt-1">
                {data.topRecommendations.length}
              </p>
            </div>
            <div className="bg-white border border-[#E5E7EB] rounded-xl p-5">
              <p className="text-xs text-[#64748B]">Saved Shortlist</p>
              <p className="font-mono tabular-nums text-2xl font-bold text-[#111827] mt-1">
                {data.saved.length}
              </p>
            </div>
            <div className="bg-white border border-[#E5E7EB] rounded-xl p-5">
              <p className="text-xs text-[#64748B]">Submitted Applications</p>
              <p className="font-mono tabular-nums text-2xl font-bold text-[#111827] mt-1">
                {data.applicationsCount}
              </p>
            </div>
            <div className="bg-white border border-[#E5E7EB] rounded-xl p-5">
              <p className="text-xs text-[#64748B]">Shortlisted / Interview</p>
              <p className="font-mono tabular-nums text-2xl font-bold text-[#16A34A] mt-1">
                {data.shortlistedCount}
              </p>
            </div>
          </div>

          {/* Top Smart Matches */}
          <div>
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-base font-bold text-[#111827]">
                Top Recommended Opportunities for Your Profile
              </h3>
              <Link
                to="/dashboard/recommendations"
                className="text-xs font-semibold text-[#4F46E5] hover:underline"
              >
                Inspect Full Match Analysis →
              </Link>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
              {data.topRecommendations.slice(0, 3).map((m) => (
                <OpportunityCard
                  key={m.opportunity.id}
                  opportunity={m.opportunity}
                  matchScore={m.score}
                />
              ))}
            </div>
          </div>

          {/* Two-Column Deadlines & Recently Viewed */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="bg-white border border-[#E5E7EB] rounded-2xl p-6">
              <h3 className="text-sm font-bold text-[#111827] mb-4">
                Upcoming Application Deadlines
              </h3>
              <div className="divide-y divide-[#E5E7EB]">
                {data.upcomingDeadlines.map((opp) => {
                  const dl = getDeadlineInfo(opp.deadline, opp.status);
                  return (
                    <div key={opp.id} className="py-3 flex items-center justify-between gap-4">
                      <div className="min-w-0">
                        <Link
                          to={getOpportunityPath(opp.type, opp.slug)}
                          className="text-xs font-semibold text-[#111827] hover:text-[#4F46E5] block truncate"
                        >
                          {opp.title}
                        </Link>
                        <p className="text-[11px] text-[#64748B]">
                          {opp.organizationName} · {opp.country}
                        </p>
                      </div>
                      <span className="font-mono tabular-nums text-xs font-semibold text-[#111827] shrink-0">
                        {dl.label}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="bg-white border border-[#E5E7EB] rounded-2xl p-6">
              <h3 className="text-sm font-bold text-[#111827] mb-4">
                Recently Viewed Opportunities
              </h3>
              {data.recentlyViewed.length === 0 ? (
                <p className="text-xs text-[#64748B]">
                  Opportunities you inspect in the directory appear here automatically.
                </p>
              ) : (
                <div className="divide-y divide-[#E5E7EB]">
                  {data.recentlyViewed.map((opp) => (
                    <div key={opp.id} className="py-3 flex items-center justify-between gap-4">
                      <div className="min-w-0">
                        <Link
                          to={getOpportunityPath(opp.type, opp.slug)}
                          className="text-xs font-semibold text-[#111827] hover:text-[#4F46E5] block truncate"
                        >
                          {opp.title}
                        </Link>
                        <p className="text-[11px] text-[#64748B]">
                          {formatOpportunityType(opp.type)} · {opp.country}
                        </p>
                      </div>
                      <ArrowUpRight className="w-3.5 h-3.5 text-[#64748B] shrink-0" />
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </DashboardLayout>
  );
}

// ============================================================================
// 2. APPLICANT PROFILE, PREFERENCES & PRIVACY (/dashboard/profile)
// ============================================================================
export function ApplicantProfilePage() {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const { setUser } = useAuth();
  const navigate = useNavigate();

  const { data } = useQuery({
    queryKey: ['applicant-profile'],
    queryFn: () => apiFetch<{ profile: FullApplicantProfile }>('/applicant/profile')
  });

  const [headline, setHeadline] = useState('');
  const [phone, setPhone] = useState('');
  const [city, setCity] = useState('');
  const [nationality, setNationality] = useState('');
  const [summary, setSummary] = useState('');
  const [gpa, setGpa] = useState('');
  const [highestDegree, setHighestDegree] = useState('');
  const [fieldOfStudy, setFieldOfStudy] = useState('');
  const [yearsOfExperience, setYearsOfExperience] = useState('');
  const [portfolioUrl, setPortfolioUrl] = useState('');
  const [linkedinUrl, setLinkedinUrl] = useState('');
  const [githubUrl, setGithubUrl] = useState('');
  const [visibility, setVisibility] = useState('COMPANIES_ONLY');
  const [preferredCountries, setPreferredCountries] = useState('');
  const [remoteOnly, setRemoteOnly] = useState(false);
  const [emailAlerts, setEmailAlerts] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (data?.profile) {
      const p = data.profile;
      setHeadline(p.headline);
      setPhone(p.phone);
      setCity(p.city);
      setNationality(p.nationality ?? '');
      setSummary(p.summary);
      setGpa(p.gpa !== null ? String(p.gpa) : '');
      setHighestDegree(p.highestDegree ?? '');
      setFieldOfStudy(p.fieldOfStudy ?? '');
      setYearsOfExperience(p.yearsOfExperience !== null ? String(p.yearsOfExperience) : '');
      setPortfolioUrl(p.portfolioUrl);
      setLinkedinUrl(p.linkedinUrl);
      setGithubUrl(p.githubUrl);
      setVisibility(p.visibility);
      setPreferredCountries(p.preferences.preferredCountries.join(', '));
      setRemoteOnly(p.preferences.remoteOnly);
      setEmailAlerts(p.preferences.emailAlerts);
    }
  }, [data]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!data?.profile) return;
    setSaving(true);
    try {
      await apiFetch('/applicant/profile', {
        method: 'PUT',
        body: JSON.stringify({
          headline,
          phone,
          city,
          nationality: nationality.trim() || null,
          summary,
          gpa: gpa ? Number(gpa) : null,
          highestDegree: highestDegree || null,
          fieldOfStudy: fieldOfStudy.trim() || null,
          yearsOfExperience: yearsOfExperience.trim() !== '' ? Number(yearsOfExperience) : null,
          portfolioUrl,
          linkedinUrl,
          githubUrl,
          visibility,
          projects: data.profile.projects,
          awards: data.profile.awards,
          publications: data.profile.publications,
          preferences: {
            ...data.profile.preferences,
            preferredCountries: preferredCountries
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean),
            remoteOnly,
            emailAlerts
          }
        })
      });
      queryClient.invalidateQueries({ queryKey: ['applicant-profile'] });
      queryClient.invalidateQueries({ queryKey: ['applicant-overview'] });
      queryClient.invalidateQueries({ queryKey: ['applicant-recommendations'] });
      queryClient.invalidateQueries({ queryKey: ['paid-projects'] });
      showToast('Profile, eligibility inputs, and privacy settings updated.', 'success');
    } catch (err) {
      showToast((err as Error).message, 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleExportData = async () => {
    try {
      const exported = await apiFetch<Record<string, unknown>>('/applicant/export-data');
      const blob = new Blob([JSON.stringify(exported, null, 2)], {
        type: 'application/json'
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'global_opportunity_hub_data_export.json';
      a.click();
      URL.revokeObjectURL(url);
      showToast('Personal data archive downloaded.', 'success');
    } catch (err) {
      showToast((err as Error).message, 'error');
    }
  };

  const handleDeleteAccount = async () => {
    try {
      const res = await apiFetch<{
        deleted: boolean;
        storageCleanupComplete?: boolean;
        pendingStorageDeletions?: number;
        warning?: string;
      }>('/applicant/account', { method: 'DELETE' });
      queryClient.clear();
      setUser(null);
      if (res.storageCleanupComplete === false) {
        showToast(
          res.warning ||
            `Your account was deleted, but ${res.pendingStorageDeletions ?? 1} identity file(s) remain queued for cleanup retry.`,
          'error'
        );
      } else {
        showToast('Your account and personal identity records have been permanently deleted.', 'info');
      }
      navigate('/');
    } catch (err) {
      showToast((err as Error).message || 'Unable to delete account right now.', 'error');
    }
  };

  return (
    <DashboardLayout
      allowedRoles={['USER']}
      title="Profile, Eligibility & Privacy Settings"
      subtitle="Control the academic metrics and destination preferences used by the matching engine"
    >
      <form onSubmit={handleSave} className="space-y-6">
        <div className="bg-white border border-[#E5E7EB] rounded-2xl p-6 space-y-4">
          <h2 className="text-sm font-bold text-[#111827]">
            Personal &amp; Academic Eligibility Parameters
          </h2>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold text-[#111827] mb-1">
                Professional Headline
              </label>
              <input
                type="text"
                value={headline}
                onChange={(e) => setHeadline(e.target.value)}
                className="w-full border border-[#E5E7EB] rounded-lg px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#111827] mb-1">
                Nationality (Used for Citizenship Eligibility Gates)
              </label>
              <input
                type="text"
                value={nationality}
                onChange={(e) => setNationality(e.target.value)}
                className="w-full border border-[#E5E7EB] rounded-lg px-3 py-2 text-sm"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
            <div>
              <label className="block text-xs font-semibold text-[#111827] mb-1">
                Highest Degree
              </label>
              <select
                value={highestDegree}
                onChange={(e) => setHighestDegree(e.target.value)}
                className="w-full border border-[#E5E7EB] rounded-lg px-3 py-2 text-xs font-medium bg-[#F8FAFC]"
              >
                <option value="">Not specified</option>
                <option value="HIGH_SCHOOL">High School</option>
                <option value="BACHELORS">Bachelor&apos;s Degree</option>
                <option value="MASTERS">Master&apos;s Degree</option>
                <option value="PHD">PhD / Doctorate</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold text-[#111827] mb-1">
                Cumulative GPA (4.0 Scale)
              </label>
              <input
                type="number"
                step="0.01"
                min="0"
                max="4"
                value={gpa}
                onChange={(e) => setGpa(e.target.value)}
                className="w-full border border-[#E5E7EB] rounded-lg px-3 py-2 text-sm font-mono tabular-nums"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-[#111827] mb-1">
                Primary Field of Study
              </label>
              <input
                type="text"
                value={fieldOfStudy}
                onChange={(e) => setFieldOfStudy(e.target.value)}
                className="w-full border border-[#E5E7EB] rounded-lg px-3 py-2 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-[#111827] mb-1">
                Years of Experience
              </label>
              <input
                type="number"
                min="0"
                max="40"
                value={yearsOfExperience}
                onChange={(e) => setYearsOfExperience(e.target.value)}
                className="w-full border border-[#E5E7EB] rounded-lg px-3 py-2 text-sm font-mono tabular-nums"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-[#111827] mb-1">
              Executive Summary
            </label>
            <textarea
              rows={3}
              value={summary}
              onChange={(e) => setSummary(e.target.value)}
              className="w-full border border-[#E5E7EB] rounded-xl p-3 text-sm"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-semibold text-[#111827] mb-1">
                Portfolio URL
              </label>
              <input
                type="text"
                value={portfolioUrl}
                onChange={(e) => setPortfolioUrl(e.target.value)}
                className="w-full border border-[#E5E7EB] rounded-lg px-3 py-2 text-xs"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#111827] mb-1">
                LinkedIn URL
              </label>
              <input
                type="text"
                value={linkedinUrl}
                onChange={(e) => setLinkedinUrl(e.target.value)}
                className="w-full border border-[#E5E7EB] rounded-lg px-3 py-2 text-xs"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#111827] mb-1">
                GitHub URL
              </label>
              <input
                type="text"
                value={githubUrl}
                onChange={(e) => setGithubUrl(e.target.value)}
                className="w-full border border-[#E5E7EB] rounded-lg px-3 py-2 text-xs"
              />
            </div>
          </div>
        </div>

        {/* Preferences & Visibility */}
        <div className="bg-white border border-[#E5E7EB] rounded-2xl p-6 space-y-4">
          <h2 className="text-sm font-bold text-[#111827]">
            Destination Preferences &amp; Privacy Controls
          </h2>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold text-[#111827] mb-1">
                Preferred Destination Countries (Comma-separated)
              </label>
              <input
                type="text"
                value={preferredCountries}
                onChange={(e) => setPreferredCountries(e.target.value)}
                placeholder="Germany, Switzerland, Canada, Sweden"
                className="w-full border border-[#E5E7EB] rounded-lg px-3 py-2 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-[#111827] mb-1">
                CV Visibility Control
              </label>
              <select
                value={visibility}
                onChange={(e) => setVisibility(e.target.value)}
                className="w-full border border-[#E5E7EB] rounded-lg px-3 py-2 text-xs font-medium bg-[#F8FAFC]"
              >
                <option value="COMPANIES_ONLY">Verified Employers You Apply To Only (Recommended)</option>
                <option value="PRIVATE">Strictly Private Draft</option>
                <option value="PUBLIC">Discoverable by Verified Partner Recruiters</option>
              </select>
            </div>
          </div>

          <div className="flex flex-wrap gap-6 pt-2">
            <label className="flex items-center gap-2 text-xs font-medium text-[#111827]">
              <input
                type="checkbox"
                checked={remoteOnly}
                onChange={(e) => setRemoteOnly(e.target.checked)}
              />
              <span>Prioritize 100% remote opportunities</span>
            </label>
            <label className="flex items-center gap-2 text-xs font-medium text-[#111827]">
              <input
                type="checkbox"
                checked={emailAlerts}
                onChange={(e) => setEmailAlerts(e.target.checked)}
              />
              <span>Enable new match &amp; deadline reminder notifications</span>
            </label>
          </div>

          <div className="pt-3 flex justify-end">
            <button
              type="submit"
              disabled={saving}
              className="px-5 py-2.5 bg-[#4F46E5] hover:bg-indigo-700 text-white text-xs font-semibold rounded-lg"
            >
              {saving ? 'Saving Profile...' : 'Save Profile & Recalculate Matches'}
            </button>
          </div>
        </div>

        {/* Data Portability & Account Deletion */}
        <div className="bg-white border border-[#E5E7EB] rounded-2xl p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h3 className="text-sm font-bold text-[#111827]">
              GDPR Data Export &amp; Account Control
            </h3>
            <p className="text-xs text-[#64748B] mt-0.5">
              Download a full JSON archive of your profile and applications, or close your account.
            </p>
          </div>
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={handleExportData}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 border border-[#E5E7EB] rounded-lg text-xs font-semibold text-[#111827] hover:bg-[#F8FAFC]"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Export JSON</span>
            </button>
            <button
              type="button"
              onClick={handleDeleteAccount}
              className="px-3.5 py-2 border border-red-200 text-[#DC2626] hover:bg-red-50 rounded-lg text-xs font-semibold"
            >
              Delete Account
            </button>
          </div>
        </div>
      </form>
    </DashboardLayout>
  );
}

// ============================================================================
// 3. DIGITAL CV BUILDER & MULTI-VERSION GENERATOR (/dashboard/cv)
// ============================================================================
export function ApplicantCvBuilderPage() {
  const queryClient = useQueryClient();
  const { showToast } = useToast();

  const { data } = useQuery({
    queryKey: ['applicant-profile'],
    queryFn: () => apiFetch<{ profile: FullApplicantProfile }>('/applicant/profile')
  });

  // Add Education Form
  const [inst, setInst] = useState('');
  const [deg, setDeg] = useState("Bachelor's Degree");
  const [major, setMajor] = useState('');
  const [gradYear, setGradYear] = useState(2025);
  const [eduGpa, setEduGpa] = useState('');

  // Add Experience Form
  const [expComp, setExpComp] = useState('');
  const [expTitle, setExpTitle] = useState('');
  const [expStart, setExpStart] = useState('2024-01');
  const [expEnd, setExpEnd] = useState('Present');
  const [expDesc, setExpDesc] = useState('');

  // Add Skill Form
  const [newSkill, setNewSkill] = useState('');

  // Add CV Version Form
  const [cvTitle, setCvTitle] = useState('');
  const [cvTrack, setCvTrack] = useState('International Engineering Roles');
  const [cvSummary, setCvSummary] = useState('');
  const [cvSkills, setCvSkills] = useState('');
  const [activePreviewCvId, setActivePreviewCvId] = useState<string>('PRIMARY');

  const profile = data?.profile;

  const handleAddEdu = async (e: React.FormEvent) => {
    e.preventDefault();
    await apiFetch('/applicant/education', {
      method: 'POST',
      body: JSON.stringify({
        institution: inst,
        degree: deg,
        major,
        fieldOfStudy: major,
        graduationYear: gradYear,
        gpa: eduGpa
      })
    });
    setInst('');
    setMajor('');
    setEduGpa('');
    queryClient.invalidateQueries({ queryKey: ['applicant-profile'] });
    showToast('Academic record added to Digital CV.', 'success');
  };

  const handleDeleteEdu = async (id: string) => {
    await apiFetch(`/applicant/education/${id}`, { method: 'DELETE' });
    queryClient.invalidateQueries({ queryKey: ['applicant-profile'] });
  };

  const handleAddExp = async (e: React.FormEvent) => {
    e.preventDefault();
    await apiFetch('/applicant/experience', {
      method: 'POST',
      body: JSON.stringify({
        company: expComp,
        jobTitle: expTitle,
        startDate: expStart,
        endDate: expEnd,
        description: expDesc
      })
    });
    setExpComp('');
    setExpTitle('');
    setExpDesc('');
    queryClient.invalidateQueries({ queryKey: ['applicant-profile'] });
    queryClient.invalidateQueries({ queryKey: ['paid-projects'] });
    showToast('Professional experience added to Digital CV.', 'success');
  };

  const handleDeleteExp = async (id: string) => {
    await apiFetch(`/applicant/experience/${id}`, { method: 'DELETE' });
    queryClient.invalidateQueries({ queryKey: ['applicant-profile'] });
    queryClient.invalidateQueries({ queryKey: ['paid-projects'] });
  };

  const handleAddSkill = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!profile || !newSkill.trim()) return;
    const updatedSkills = [
      ...profile.skills,
      { id: 'new', name: newSkill.trim(), category: 'TECHNICAL', proficiency: 'ADVANCED' }
    ];
    await apiFetch('/applicant/profile', {
      method: 'PUT',
      body: JSON.stringify({
        ...profile,
        skills: updatedSkills
      })
    });
    setNewSkill('');
    queryClient.invalidateQueries({ queryKey: ['applicant-profile'] });
    queryClient.invalidateQueries({ queryKey: ['paid-projects'] });
    showToast(`Skill "${newSkill.trim()}" added.`, 'success');
  };

  const handleRemoveSkill = async (nameToRemove: string) => {
    if (!profile) return;
    const updatedSkills = profile.skills.filter((s) => s.name !== nameToRemove);
    await apiFetch('/applicant/profile', {
      method: 'PUT',
      body: JSON.stringify({
        ...profile,
        skills: updatedSkills
      })
    });
    queryClient.invalidateQueries({ queryKey: ['applicant-profile'] });
    queryClient.invalidateQueries({ queryKey: ['paid-projects'] });
  };

  const handleCreateCvVersion = async (e: React.FormEvent) => {
    e.preventDefault();
    await apiFetch('/applicant/cv-versions', {
      method: 'POST',
      body: JSON.stringify({
        title: cvTitle,
        targetTrack: cvTrack,
        summary: cvSummary,
        skillsCsv: cvSkills,
        isDefault: false
      })
    });
    setCvTitle('');
    setCvSummary('');
    setCvSkills('');
    queryClient.invalidateQueries({ queryKey: ['applicant-profile'] });
    queryClient.invalidateQueries({ queryKey: ['paid-projects'] });
    showToast('New tailored CV version saved.', 'success');
  };

  const handleDeleteCvVersion = async (id: string) => {
    await apiFetch(`/applicant/cv-versions/${id}`, { method: 'DELETE' });
    if (activePreviewCvId === id) setActivePreviewCvId('PRIMARY');
    queryClient.invalidateQueries({ queryKey: ['applicant-profile'] });
    queryClient.invalidateQueries({ queryKey: ['paid-projects'] });
  };

  const selectedVersion = profile?.cvVersions.find((v) => v.id === activePreviewCvId);

  return (
    <DashboardLayout
      allowedRoles={['USER']}
      title="Digital CV Builder & Multi-Track Versions"
      subtitle="Structure education, experience, skills, and print-ready PDF CVs for global applications"
    >
      {!profile ? (
        <div className="h-64 bg-white border border-[#E5E7EB] rounded-2xl animate-pulse" />
      ) : (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-8 items-start">
          {/* Left Editor Column */}
          <div className="xl:col-span-6 space-y-6">
            {/* Skills Editor */}
            <div className="bg-white border border-[#E5E7EB] rounded-2xl p-6">
              <h2 className="text-sm font-bold text-[#111827] mb-3">
                Verified Competencies &amp; Skills
              </h2>
              <div className="flex flex-wrap gap-2 mb-4">
                {profile.skills.map((sk) => (
                  <span
                    key={sk.name}
                    className="inline-flex items-center gap-1.5 text-xs bg-[#F8FAFC] border border-[#E5E7EB] rounded-lg px-2.5 py-1 text-[#111827]"
                  >
                    <span>{sk.name}</span>
                    <button
                      type="button"
                      onClick={() => handleRemoveSkill(sk.name)}
                      className="text-[#64748B] hover:text-[#DC2626]"
                    >
                      ×
                    </button>
                  </span>
                ))}
              </div>
              <form onSubmit={handleAddSkill} className="flex gap-2">
                <input
                  type="text"
                  value={newSkill}
                  onChange={(e) => setNewSkill(e.target.value)}
                  placeholder="Add skill (e.g., Go, Econometrics, Kubernetes)..."
                  className="flex-1 border border-[#E5E7EB] rounded-lg px-3 py-2 text-xs"
                />
                <button
                  type="submit"
                  className="inline-flex items-center gap-1 px-3.5 py-2 bg-[#111827] text-white text-xs font-semibold rounded-lg"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Add</span>
                </button>
              </form>
            </div>

            {/* Education Manager */}
            <div className="bg-white border border-[#E5E7EB] rounded-2xl p-6 space-y-4">
              <h2 className="text-sm font-bold text-[#111827]">Academic History</h2>
              <div className="divide-y divide-[#E5E7EB]">
                {profile.educations.map((edu) => (
                  <div key={edu.id} className="py-3 flex items-start justify-between gap-3">
                    <div>
                      <p className="text-xs font-bold text-[#111827]">
                        {edu.degree} in {edu.major}
                      </p>
                      <p className="text-xs text-[#64748B]">
                        {edu.institution} · Class of {edu.graduationYear}{' '}
                        {edu.gpa ? `· GPA ${edu.gpa}` : ''}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleDeleteEdu(edu.id)}
                      className="text-[#64748B] hover:text-[#DC2626] p-1"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>

              <form onSubmit={handleAddEdu} className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-3 border-t border-[#E5E7EB]">
                <input
                  type="text"
                  required
                  value={inst}
                  onChange={(e) => setInst(e.target.value)}
                  placeholder="University / Institution"
                  className="border border-[#E5E7EB] rounded-lg px-3 py-2 text-xs"
                />
                <input
                  type="text"
                  required
                  value={major}
                  onChange={(e) => setMajor(e.target.value)}
                  placeholder="Major / Field of Study"
                  className="border border-[#E5E7EB] rounded-lg px-3 py-2 text-xs"
                />
                <input
                  type="text"
                  value={deg}
                  onChange={(e) => setDeg(e.target.value)}
                  placeholder="Degree Title"
                  className="border border-[#E5E7EB] rounded-lg px-3 py-2 text-xs"
                />
                <div className="flex gap-2">
                  <input
                    type="number"
                    value={gradYear}
                    onChange={(e) => setGradYear(Number(e.target.value))}
                    placeholder="Year"
                    className="w-24 border border-[#E5E7EB] rounded-lg px-3 py-2 text-xs font-mono"
                  />
                  <input
                    type="text"
                    value={eduGpa}
                    onChange={(e) => setEduGpa(e.target.value)}
                    placeholder="GPA"
                    className="flex-1 border border-[#E5E7EB] rounded-lg px-3 py-2 text-xs font-mono"
                  />
                </div>
                <button
                  type="submit"
                  className="sm:col-span-2 py-2 bg-[#F8FAFC] hover:bg-indigo-50 border border-[#E5E7EB] text-xs font-semibold text-[#111827] rounded-lg"
                >
                  + Add Academic Record
                </button>
              </form>
            </div>

            {/* Experience Manager */}
            <div className="bg-white border border-[#E5E7EB] rounded-2xl p-6 space-y-4">
              <h2 className="text-sm font-bold text-[#111827]">Work &amp; Research Experience</h2>
              <div className="divide-y divide-[#E5E7EB]">
                {profile.experiences.map((ex) => (
                  <div key={ex.id} className="py-3 flex items-start justify-between gap-3">
                    <div>
                      <p className="text-xs font-bold text-[#111827]">
                        {ex.jobTitle} · {ex.company}
                      </p>
                      <p className="text-[11px] text-[#64748B] font-mono">
                        {ex.startDate} – {ex.endDate}
                      </p>
                      <p className="text-xs text-[#64748B] mt-1">{ex.description}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleDeleteExp(ex.id)}
                      className="text-[#64748B] hover:text-[#DC2626] p-1"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>

              <form onSubmit={handleAddExp} className="space-y-3 pt-3 border-t border-[#E5E7EB]">
                <div className="grid grid-cols-2 gap-3">
                  <input
                    type="text"
                    required
                    value={expComp}
                    onChange={(e) => setExpComp(e.target.value)}
                    placeholder="Organization / Lab"
                    className="border border-[#E5E7EB] rounded-lg px-3 py-2 text-xs"
                  />
                  <input
                    type="text"
                    required
                    value={expTitle}
                    onChange={(e) => setExpTitle(e.target.value)}
                    placeholder="Role Title"
                    className="border border-[#E5E7EB] rounded-lg px-3 py-2 text-xs"
                  />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <input
                    type="text"
                    value={expStart}
                    onChange={(e) => setExpStart(e.target.value)}
                    placeholder="Start (YYYY-MM)"
                    className="border border-[#E5E7EB] rounded-lg px-3 py-2 text-xs font-mono"
                  />
                  <input
                    type="text"
                    value={expEnd}
                    onChange={(e) => setExpEnd(e.target.value)}
                    placeholder="End or Present"
                    className="border border-[#E5E7EB] rounded-lg px-3 py-2 text-xs font-mono"
                  />
                </div>
                <textarea
                  rows={2}
                  required
                  value={expDesc}
                  onChange={(e) => setExpDesc(e.target.value)}
                  placeholder="Quantified responsibilities & impact..."
                  className="w-full border border-[#E5E7EB] rounded-lg p-2.5 text-xs"
                />
                <button
                  type="submit"
                  className="w-full py-2 bg-[#F8FAFC] hover:bg-indigo-50 border border-[#E5E7EB] text-xs font-semibold text-[#111827] rounded-lg"
                >
                  + Add Experience Entry
                </button>
              </form>
            </div>

            {/* Multiple CV Versions Manager */}
            <div className="bg-white border border-[#E5E7EB] rounded-2xl p-6 space-y-4">
              <div>
                <h2 className="text-sm font-bold text-[#111827]">
                  Tailored Multi-Track CV Versions
                </h2>
                <p className="text-xs text-[#64748B]">
                  Maintain separate summaries and skill emphasis for Industry Jobs vs. Academic Scholarships.
                </p>
              </div>

              <div className="space-y-2">
                {profile.cvVersions.map((v) => (
                  <div
                    key={v.id}
                    className="p-3 rounded-xl border border-[#E5E7EB] flex items-center justify-between gap-2"
                  >
                    <div>
                      <p className="text-xs font-bold text-[#111827]">{v.title}</p>
                      <p className="text-[11px] text-[#64748B]">{v.targetTrack}</p>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setActivePreviewCvId(v.id)}
                        className="px-2.5 py-1 text-[11px] font-semibold bg-indigo-50 text-[#4F46E5] rounded-md"
                      >
                        Preview
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteCvVersion(v.id)}
                        className="text-[#64748B] hover:text-[#DC2626] p-1"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>

              <form onSubmit={handleCreateCvVersion} className="space-y-2.5 pt-3 border-t border-[#E5E7EB]">
                <input
                  type="text"
                  required
                  value={cvTitle}
                  onChange={(e) => setCvTitle(e.target.value)}
                  placeholder="Version Title (e.g., European PhD & Fellowship CV)"
                  className="w-full border border-[#E5E7EB] rounded-lg px-3 py-2 text-xs"
                />
                <input
                  type="text"
                  value={cvTrack}
                  onChange={(e) => setCvTrack(e.target.value)}
                  placeholder="Target Track"
                  className="w-full border border-[#E5E7EB] rounded-lg px-3 py-2 text-xs"
                />
                <textarea
                  rows={2}
                  required
                  value={cvSummary}
                  onChange={(e) => setCvSummary(e.target.value)}
                  placeholder="Tailored executive summary for this track..."
                  className="w-full border border-[#E5E7EB] rounded-lg p-2.5 text-xs"
                />
                <input
                  type="text"
                  value={cvSkills}
                  onChange={(e) => setCvSkills(e.target.value)}
                  placeholder="Highlighted skills (comma-separated)"
                  className="w-full border border-[#E5E7EB] rounded-lg px-3 py-2 text-xs"
                />
                <button
                  type="submit"
                  className="w-full py-2 bg-[#4F46E5] text-white text-xs font-semibold rounded-lg"
                >
                  Save New CV Version
                </button>
              </form>
            </div>
          </div>

          {/* Right Live Printable / PDF Digital CV Sheet */}
          <div className="xl:col-span-6 sticky top-24 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 bg-white border border-[#E5E7EB] rounded-xl p-4">
              <select
                value={activePreviewCvId}
                onChange={(e) => setActivePreviewCvId(e.target.value)}
                className="border border-[#E5E7EB] rounded-lg px-3 py-1.5 text-xs font-semibold bg-[#F8FAFC]"
              >
                <option value="PRIMARY">Primary Master Digital CV</option>
                {profile.cvVersions.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.title}
                  </option>
                ))}
              </select>

              <button
                type="button"
                onClick={() => window.print()}
                className="inline-flex items-center gap-1.5 px-4 py-2 bg-[#111827] hover:bg-slate-800 text-white text-xs font-semibold rounded-lg"
              >
                <Printer className="w-3.5 h-3.5" />
                <span>Print / Save as PDF</span>
              </button>
            </div>

            {/* Clean Typographic International Academic & Industry CV Document */}
            <div className="bg-white border border-[#E5E7EB] rounded-2xl p-8 space-y-6 shadow-xs print:shadow-none print:border-none">
              <div className="border-b border-[#E5E7EB] pb-5">
                <h2 className="font-display text-2xl font-extrabold text-[#111827]">
                  {profile.user.fullName}
                </h2>
                <p className="text-xs font-semibold text-[#4F46E5] mt-1">
                  {selectedVersion ? selectedVersion.targetTrack : profile.headline}
                </p>
                <p className="text-xs text-[#64748B] mt-2">
                  {profile.city ? `${profile.city}, ` : ''}
                  {profile.user.country} · {profile.user.email}
                  {profile.phone ? ` · ${profile.phone}` : ''}
                </p>
              </div>

              <div>
                <h3 className="text-xs font-bold uppercase tracking-wider text-[#64748B] mb-2">
                  Profile Summary
                </h3>
                <p className="text-xs text-[#111827] leading-relaxed">
                  {selectedVersion ? selectedVersion.summary : profile.summary}
                </p>
              </div>

              <div>
                <h3 className="text-xs font-bold uppercase tracking-wider text-[#64748B] mb-2.5">
                  Education
                </h3>
                <div className="space-y-3">
                  {profile.educations.map((edu) => (
                    <div key={edu.id}>
                      <div className="flex items-baseline justify-between gap-2">
                        <p className="text-xs font-bold text-[#111827]">
                          {edu.institution}
                        </p>
                        <span className="text-[11px] font-mono text-[#64748B]">
                          {edu.graduationYear}
                        </span>
                      </div>
                      <p className="text-xs text-[#111827]">
                        {edu.degree} — {edu.major}{' '}
                        {edu.gpa ? `(GPA: ${edu.gpa})` : ''}
                      </p>
                      {edu.achievements && (
                        <p className="text-[11px] text-[#64748B] mt-0.5">{edu.achievements}</p>
                      )}
                    </div>
                  ))}
                </div>
              </div>

              <div>
                <h3 className="text-xs font-bold uppercase tracking-wider text-[#64748B] mb-2.5">
                  Experience
                </h3>
                <div className="space-y-3.5">
                  {profile.experiences.map((ex) => (
                    <div key={ex.id}>
                      <div className="flex items-baseline justify-between gap-2">
                        <p className="text-xs font-bold text-[#111827]">
                          {ex.jobTitle} · {ex.company}
                        </p>
                        <span className="text-[11px] font-mono text-[#64748B]">
                          {ex.startDate} – {ex.endDate}
                        </span>
                      </div>
                      <p className="text-xs text-[#111827] mt-1 leading-relaxed">
                        {ex.description}
                      </p>
                      {ex.achievements && (
                        <p className="text-[11px] text-[#64748B] mt-0.5">{ex.achievements}</p>
                      )}
                    </div>
                  ))}
                </div>
              </div>

              <div>
                <h3 className="text-xs font-bold uppercase tracking-wider text-[#64748B] mb-1.5">
                  Technical &amp; Research Skills
                </h3>
                <p className="text-xs text-[#111827] leading-relaxed">
                  {selectedVersion && selectedVersion.skillsCsv
                    ? selectedVersion.skillsCsv
                    : profile.skills.map((s) => s.name).join(' · ')}
                </p>
              </div>

              {profile.languages.length > 0 && (
                <div>
                  <h3 className="text-xs font-bold uppercase tracking-wider text-[#64748B] mb-1.5">
                    Languages
                  </h3>
                  <p className="text-xs text-[#111827]">
                    {profile.languages.map((l) => `${l.name} (${l.proficiency})`).join(' · ')}
                  </p>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </DashboardLayout>
  );
}

// ============================================================================
// 4. SMART RECOMMENDATION ENGINE (/dashboard/recommendations)
// ============================================================================
export function ApplicantRecommendationsPage() {
  const [activeBucket, setActiveBucket] = useState<
    'best' | 'education' | 'skills' | 'international' | 'excluded'
  >('best');

  const { data, isLoading } = useQuery({
    queryKey: ['applicant-recommendations'],
    queryFn: () =>
      apiFetch<{
        bestMatches: RecommendationMatch[];
        educationMatches: RecommendationMatch[];
        skillMatches: RecommendationMatch[];
        internationalMatches: RecommendationMatch[];
        excludedMatches: RecommendationMatch[];
      }>('/applicant/recommendations')
  });

  const currentList =
    activeBucket === 'best'
      ? data?.bestMatches || []
      : activeBucket === 'education'
      ? data?.educationMatches || []
      : activeBucket === 'skills'
      ? data?.skillMatches || []
      : activeBucket === 'international'
      ? data?.internationalMatches || []
      : data?.excludedMatches || [];

  return (
    <DashboardLayout
      allowedRoles={['USER']}
      title="Weighted Opportunity Matching Engine"
      subtitle="Transparent 0–100 deterministic alignment scores with strict mandatory eligibility gates"
    >
      <div className="space-y-6">
        {/* Bucket Switcher */}
        <div className="flex flex-wrap items-center gap-1 p-1 bg-white border border-[#E5E7EB] rounded-xl self-start">
          {[
            { id: 'best', label: `Best Matches (${data?.bestMatches.length ?? 0})` },
            { id: 'education', label: `For Your Education (${data?.educationMatches.length ?? 0})` },
            { id: 'skills', label: `Based on Your Skills (${data?.skillMatches.length ?? 0})` },
            { id: 'international', label: `International (${data?.internationalMatches.length ?? 0})` },
            { id: 'excluded', label: `Eligibility Exclusions (${data?.excludedMatches.length ?? 0})` }
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() =>
                setActiveBucket(
                  tab.id as 'best' | 'education' | 'skills' | 'international' | 'excluded'
                )
              }
              className={`px-3.5 py-2 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap ${
                activeBucket === tab.id
                  ? 'bg-[#4F46E5] text-white'
                  : 'text-[#64748B] hover:text-[#111827]'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {isLoading ? (
          <div className="space-y-4">
            {[1, 2, 3].map((n) => (
              <div key={n} className="h-44 bg-white border border-[#E5E7EB] rounded-2xl animate-pulse" />
            ))}
          </div>
        ) : currentList.length === 0 ? (
          <div className="bg-white border border-[#E5E7EB] rounded-2xl p-10 text-center">
            <p className="text-sm font-semibold text-[#111827]">
              No listings in this specific match bucket right now.
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            {currentList.map((m) => (
              <div
                key={m.opportunity.id}
                className="bg-white border border-[#E5E7EB] rounded-2xl p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-6"
              >
                <div className="space-y-2.5 flex-1">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-[#64748B]">
                    <span className="font-semibold text-[#4F46E5]">
                      {formatOpportunityType(m.opportunity.type)}
                    </span>
                    <span>·</span>
                    <span>
                      {m.opportunity.organizationName} ({m.opportunity.country})
                    </span>
                    <span>·</span>
                    <span>{m.opportunity.compensationText}</span>
                  </div>

                  <h3 className="text-lg font-bold text-[#111827]">
                    <Link
                      to={getOpportunityPath(m.opportunity.type, m.opportunity.slug)}
                      className="hover:text-[#4F46E5]"
                    >
                      {m.opportunity.title}
                    </Link>
                  </h3>

                  {m.eligible ? (
                    <div className="space-y-1.5 text-xs">
                      <p className="text-[#16A34A] font-medium flex items-center gap-1.5">
                        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                        <span>Why it matches: {m.matchReasons.join(' · ')}</span>
                      </p>
                      {m.matchingSkills.length > 0 && (
                        <p className="text-[#111827]">
                          <strong>Matching Skills:</strong> {m.matchingSkills.join(', ')}
                        </p>
                      )}
                      {m.missingRequirements.length > 0 && (
                        <p className="text-[#64748B]">
                          <strong>Skills to highlight or add:</strong>{' '}
                          {m.missingRequirements.join(', ')}
                        </p>
                      )}
                      {m.eligibilityWarnings.map((w, idx) => (
                        <p key={idx} className="text-[#F59E0B]">
                          Note: {w}
                        </p>
                      ))}
                      {m.nextSteps.length > 0 && (
                        <p className="text-[#64748B]">
                          <strong>Recommended Next Step:</strong> {m.nextSteps[0]}
                        </p>
                      )}
                    </div>
                  ) : (
                    <div className="space-y-1 text-xs text-[#DC2626]">
                      {m.exclusionReasons.map((reason, idx) => (
                        <p key={idx} className="flex items-center gap-1.5 font-medium">
                          <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                          <span>Mandatory Exclusion: {reason}</span>
                        </p>
                      ))}
                    </div>
                  )}
                </div>

                <div className="flex sm:flex-col items-center sm:items-end justify-between gap-3 shrink-0 border-t lg:border-t-0 pt-4 lg:pt-0 border-[#E5E7EB]">
                  <div className="text-right">
                    <span
                      className={`font-mono tabular-nums text-2xl font-extrabold ${
                        !m.eligible
                          ? 'text-[#DC2626]'
                          : m.score >= 85
                          ? 'text-[#16A34A]'
                          : 'text-[#4F46E5]'
                      }`}
                    >
                      {m.eligible ? `${m.score}%` : 'Excluded'}
                    </span>
                    <p className="text-[11px] text-[#64748B]">
                      {m.eligible ? 'Weighted Alignment' : 'Hard Gate'}
                    </p>
                  </div>

                  <Link
                    to={getOpportunityPath(m.opportunity.type, m.opportunity.slug)}
                    className="px-4 py-2 bg-[#111827] hover:bg-slate-800 text-white text-xs font-semibold rounded-lg whitespace-nowrap"
                  >
                    Inspect Listing →
                  </Link>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </DashboardLayout>
  );
}

// ============================================================================
// 5. SAVED OPPORTUNITIES (/dashboard/saved)
// ============================================================================
export function ApplicantSavedPage() {
  const queryClient = useQueryClient();
  const { data, isLoading } = useQuery({
    queryKey: ['applicant-saved'],
    queryFn: () => apiFetch<{ items: OpportunityRecord[] }>('/applicant/saved')
  });

  return (
    <DashboardLayout
      allowedRoles={['USER']}
      title="Saved Opportunity Shortlist"
      subtitle="Track deadlines across your bookmarked jobs, scholarships, and certifications"
    >
      {isLoading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          {[1, 2].map((n) => (
            <div key={n} className="h-56 bg-white border border-[#E5E7EB] rounded-2xl animate-pulse" />
          ))}
        </div>
      ) : (data?.items || []).length === 0 ? (
        <div className="bg-white border border-[#E5E7EB] rounded-2xl p-12 text-center">
          <h2 className="text-base font-bold text-[#111827] mb-2">No Saved Opportunities Yet</h2>
          <p className="text-xs text-[#64748B] mb-5">
            Bookmark opportunities while browsing the public directory to compare deadlines here.
          </p>
          <Link
            to="/opportunities"
            className="px-4 py-2 bg-[#4F46E5] text-white text-xs font-semibold rounded-lg"
          >
            Explore Directory
          </Link>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          {(data?.items || []).map((opp) => (
            <OpportunityCard
              key={opp.id}
              opportunity={opp}
              onSavedToggle={() => {
                queryClient.invalidateQueries({ queryKey: ['applicant-saved'] });
                queryClient.invalidateQueries({ queryKey: ['applicant-overview'] });
              }}
            />
          ))}
        </div>
      )}
    </DashboardLayout>
  );
}

// ============================================================================
// 6. APPLICANT APPLICATIONS TRACKER (/dashboard/applications)
// ============================================================================
export function ApplicantApplicationsPage() {
  const { data, isLoading } = useQuery({
    queryKey: ['applicant-applications'],
    queryFn: () => apiFetch<{ applications: ApplicationRecord[] }>('/applicant/applications')
  });

  return (
    <DashboardLayout
      allowedRoles={['USER']}
      title="Submitted Internal Applications"
      subtitle="Real-time status tracking for direct employer & residency applications"
    >
      {isLoading ? (
        <div className="h-56 bg-white border border-[#E5E7EB] rounded-2xl animate-pulse" />
      ) : (data?.applications || []).length === 0 ? (
        <div className="bg-white border border-[#E5E7EB] rounded-2xl p-12 text-center">
          <h2 className="text-base font-bold text-[#111827] mb-2">
            No Internal Applications Submitted Yet
          </h2>
          <p className="text-xs text-[#64748B] mb-5">
            Roles from verified partner employers allow direct 1-click Digital CV applications.
          </p>
          <Link
            to="/jobs"
            className="px-4 py-2 bg-[#4F46E5] text-white text-xs font-semibold rounded-lg"
          >
            Browse Partner Roles
          </Link>
        </div>
      ) : (
        <div className="bg-white border border-[#E5E7EB] rounded-2xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[#E5E7EB] bg-[#F8FAFC] text-[11px] font-bold text-[#64748B] uppercase">
                  <th className="py-3.5 px-5">Opportunity &amp; Organization</th>
                  <th className="py-3.5 px-5">CV Version Used</th>
                  <th className="py-3.5 px-5">Submitted</th>
                  <th className="py-3.5 px-5">Current Stage</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E5E7EB] text-xs">
                {(data?.applications || []).map((app) => (
                  <tr key={app.id} className="hover:bg-[#F8FAFC]">
                    <td className="py-4 px-5">
                      <Link
                        to={getOpportunityPath(app.opportunityType, app.opportunitySlug)}
                        className="font-bold text-[#111827] hover:text-[#4F46E5] block"
                      >
                        {app.opportunityTitle}
                      </Link>
                      <span className="text-[#64748B]">
                        {app.organizationName} · {app.country}
                      </span>
                    </td>
                    <td className="py-4 px-5 text-[#111827]">{app.cvVersionTitle}</td>
                    <td className="py-4 px-5 font-mono tabular-nums text-[#64748B]">
                      {new Date(app.createdAt).toLocaleDateString('en-US', {
                        month: 'short',
                        day: 'numeric',
                        year: 'numeric'
                      })}
                    </td>
                    <td className="py-4 px-5">
                      <span
                        className={`font-semibold ${
                          app.status === 'SHORTLISTED' ||
                          app.status === 'INTERVIEW' ||
                          app.status === 'ACCEPTED'
                            ? 'text-[#16A34A]'
                            : app.status === 'REJECTED'
                            ? 'text-[#DC2626]'
                            : 'text-[#4F46E5]'
                        }`}
                      >
                        {app.status.replace('_', ' ')}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </DashboardLayout>
  );
}

// ============================================================================
// 7. APPLICANT NOTIFICATIONS HISTORY (/dashboard/notifications)
// ============================================================================
export function ApplicantNotificationsPage() {
  const queryClient = useQueryClient();
  const { data } = useQuery({
    queryKey: ['user-notifications'],
    queryFn: () => apiFetch<{ notifications: NotificationRecord[] }>('/notifications')
  });

  const markRead = async () => {
    await apiFetch('/notifications/read-all', { method: 'POST' });
    queryClient.invalidateQueries({ queryKey: ['user-notifications'] });
  };

  return (
    <DashboardLayout
      allowedRoles={['USER']}
      title="Notification Center"
      subtitle="Application updates, deadline reminders, and new high-scoring matches"
    >
      <div className="bg-white border border-[#E5E7EB] rounded-2xl p-6">
        <div className="flex items-center justify-between pb-4 border-b border-[#E5E7EB]">
          <h2 className="text-sm font-bold text-[#111827]">Activity Stream</h2>
          <button
            type="button"
            onClick={markRead}
            className="text-xs font-semibold text-[#4F46E5] hover:underline"
          >
            Mark all as read
          </button>
        </div>
        <div className="divide-y divide-[#E5E7EB]">
          {(data?.notifications || []).map((n) => (
            <div key={n.id} className="py-4 flex items-start justify-between gap-4">
              <div>
                <p className="text-sm font-semibold text-[#111827]">{n.title}</p>
                <p className="text-xs text-[#64748B] mt-1">{n.message}</p>
                {n.actionUrl && (
                  <Link
                    to={n.actionUrl}
                    className="inline-block text-xs font-semibold text-[#4F46E5] mt-1.5"
                  >
                    View Details →
                  </Link>
                )}
              </div>
              <span className="font-mono tabular-nums text-[11px] text-[#64748B] inline-flex items-center gap-1 shrink-0">
                <Clock className="w-3 h-3" />
                {new Date(n.createdAt).toLocaleDateString()}
              </span>
            </div>
          ))}
        </div>
      </div>
    </DashboardLayout>
  );
}

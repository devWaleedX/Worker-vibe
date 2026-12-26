import React, { useState, useEffect } from 'react';
import { Link, useParams, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  BadgeCheck,
  Bookmark,
  Share2,
  Flag,
  ExternalLink,
  CheckCircle2,
  AlertTriangle,
  Clock,
  FileText,
  X
} from 'lucide-react';
import type { OpportunityRecord, FullApplicantProfile } from '../shared/types.ts';
import {
  ApiError,
  apiFetch,
  formatFundingType,
  formatOpportunityType,
  formatWorkMode,
  getDeadlineInfo,
  syncDocumentMeta
} from '../lib/api.ts';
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
import { OpportunityCard } from '../components/OpportunityCard.tsx';

export function OpportunityDetailPage() {
  const { slug } = useParams<{ slug: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const { showToast } = useToast();

  const [applyModalOpen, setApplyModalOpen] = useState(false);
  const [reportModalOpen, setReportModalOpen] = useState(false);

  // Internal Application Form State
  const [coverLetter, setCoverLetter] = useState('');
  const [selectedCvId, setSelectedCvId] = useState('');
  const [attachedDocs, setAttachedDocs] = useState<
    { fileName: string; fileType: string; fileSize: number }[]
  >([]);
  const [submittingApp, setSubmittingApp] = useState(false);

  // Report Form State
  const [reportReason, setReportReason] = useState('EXPIRED_LISTING');
  const [reportDetails, setReportDetails] = useState('');
  const [submittingReport, setSubmittingReport] = useState(false);

  const { data, isLoading, error } = useQuery({
    queryKey: ['opportunity-detail', slug],
    queryFn: () =>
      apiFetch<{
        opportunity: OpportunityRecord;
        related: OpportunityRecord[];
        hasApplied: boolean;
      }>(`/opportunities/${slug}`),
    enabled: Boolean(slug)
  });

  const { data: applicantProfileData } = useQuery({
    queryKey: ['applicant-profile-for-apply'],
    queryFn: () => apiFetch<{ profile: FullApplicantProfile }>('/applicant/profile'),
    enabled: Boolean(
      user &&
        user.role === 'USER' &&
        !isWorkerPhoneVerificationPending(user) &&
        !isWorkerRegistrationFeePending(user) &&
        !isWorkerDemoOnboardingPending(user) &&
        !isWorkerIdentityVerificationPending(user) &&
        !isWorkerProfessionalOnboardingPending(user) &&
        !isWorkerOnboardingDeadlineExpired(user) &&
        applyModalOpen
    )
  });

  useEffect(() => {
    if (data?.opportunity) {
      const opp = data.opportunity;
      syncDocumentMeta(
        `${opp.title} at ${opp.organizationName} (${opp.country}) – Global Opportunity Hub`,
        opp.summary
      );
    }
  }, [data]);

  if (isLoading) {
    return (
      <div className="max-w-[1120px] mx-auto px-6 py-14 space-y-6">
        <div className="h-10 w-2/3 bg-[#F8FAFC] rounded-xl animate-pulse" />
        <div className="h-72 bg-[#F8FAFC] border border-[#E5E7EB] rounded-2xl animate-pulse" />
      </div>
    );
  }

  if (error || !data?.opportunity) {
    return (
      <div className="max-w-[960px] mx-auto px-6 py-20 text-center">
        <h1 className="text-2xl font-bold text-[#111827] mb-2">Opportunity Not Found</h1>
        <p className="text-sm text-[#64748B] mb-6">
          This listing may have been removed or its URL may have changed.
        </p>
        <Link
          to="/opportunities"
          className="px-5 py-2.5 bg-[#4F46E5] text-white text-xs font-semibold rounded-lg"
        >
          Browse Active Opportunities
        </Link>
      </div>
    );
  }

  const { opportunity: opp, related, hasApplied } = data;
  const deadline = getDeadlineInfo(opp.deadline, opp.status);

  const handleSaveToggle = async () => {
    if (!user) {
      showToast('Sign in as an applicant to save opportunities.', 'info');
      navigate('/auth?mode=login');
      return;
    }
    if (user.role !== 'USER') {
      showToast('Bookmarks are available for Applicant accounts.', 'info');
      return;
    }
    try {
      const res = await apiFetch<{ saved: boolean }>(`/applicant/saved/${opp.id}`, {
        method: 'POST'
      });
      queryClient.invalidateQueries({ queryKey: ['opportunity-detail', slug] });
      showToast(res.saved ? 'Saved to your shortlist.' : 'Removed from saved list.', 'success');
    } catch (err) {
      showToast((err as Error).message, 'error');
    }
  };

  const handleCopyLink = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      showToast('Canonical opportunity link copied to clipboard.', 'success');
    } catch {
      showToast('Copy the URL directly from your browser address bar.', 'info');
    }
  };

  const handleExternalClick = () => {
    // Record outbound click asynchronously without falsely marking as submitted
    apiFetch(`/opportunities/${opp.id}/external-click`, {
      method: 'POST',
      body: JSON.stringify({ referrerPath: window.location.pathname })
    }).catch(() => {});
    showToast('Redirecting to verified official application portal.', 'info');
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    const validTypes = [
      'application/pdf',
      'application/msword',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    ];
    const nextDocs: { fileName: string; fileType: string; fileSize: number }[] = [];

    for (const file of files) {
      if (!validTypes.includes(file.type)) {
        showToast(`${file.name}: Only PDF or Word (.doc/.docx) documents are permitted.`, 'error');
        continue;
      }
      if (file.size > 5 * 1024 * 1024) {
        showToast(`${file.name} exceeds the 5MB security limit.`, 'error');
        continue;
      }
      nextDocs.push({
        fileName: file.name,
        fileType: file.type,
        fileSize: file.size
      });
    }
    setAttachedDocs((prev) => [...prev, ...nextDocs].slice(0, 5));
  };

  const handleInternalApplySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmittingApp(true);
    try {
      await apiFetch(`/opportunities/${opp.id}/apply`, {
        method: 'POST',
        body: JSON.stringify({
          coverLetter,
          cvVersionId: selectedCvId || undefined,
          documents: attachedDocs
        })
      });
      setApplyModalOpen(false);
      queryClient.invalidateQueries({ queryKey: ['opportunity-detail', slug] });
      showToast('Application submitted! Track live progress in your dashboard.', 'success');
    } catch (err) {
      if (err instanceof ApiError && err.code === 'PHONE_VERIFICATION_REQUIRED') {
        setApplyModalOpen(false);
        showToast('Verify your phone number before submitting applications.', 'info');
        navigate('/verify-phone');
        return;
      }
      showToast((err as Error).message, 'error');
    } finally {
      setSubmittingApp(false);
    }
  };

  const handleReportSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmittingReport(true);
    try {
      await apiFetch(`/opportunities/${opp.id}/report`, {
        method: 'POST',
        body: JSON.stringify({
          reason: reportReason,
          details: reportDetails
        })
      });
      setReportModalOpen(false);
      setReportDetails('');
      showToast('Report logged for moderation review. Thank you.', 'success');
    } catch (err) {
      showToast((err as Error).message, 'error');
    } finally {
      setSubmittingReport(false);
    }
  };

  return (
    <div className="bg-white">
      {/* Header Surface */}
      <section className="bg-[#F8FAFC] border-b border-[#E5E7EB] py-10 lg:py-12">
        <div className="max-w-[1120px] mx-auto px-6">
          {/* Breadcrumbs */}
          <nav aria-label="Breadcrumb" className="flex flex-wrap items-center gap-2 text-xs text-[#64748B] mb-4">
            <Link to="/" className="hover:text-[#111827]">
              Home
            </Link>
            <span>/</span>
            <Link to={`/categories/${opp.categorySlug}`} className="hover:text-[#111827]">
              {formatOpportunityType(opp.type)}
            </Link>
            <span>/</span>
            <span className="text-[#111827] font-medium truncate max-w-xs">{opp.title}</span>
          </nav>

          {/* Expired Banner Safeguard */}
          {deadline.isExpired && (
            <div className="mb-5 flex items-center gap-3 bg-red-50 border border-red-200 text-[#DC2626] rounded-xl px-4 py-3 text-xs font-medium">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>
                This opportunity closed on {deadline.formattedDate}. Active applications are disabled; details remain archived for future cohort preparation.
              </span>
            </div>
          )}

          {/* Unboxed Metadata Line */}
          <div className="flex flex-wrap items-center gap-2 text-xs text-[#64748B] mb-3">
            <span className="font-semibold text-[#4F46E5]">{formatOpportunityType(opp.type)}</span>
            <span aria-hidden="true">·</span>
            <span>
              {opp.city}, {opp.country}
            </span>
            <span aria-hidden="true">·</span>
            <span>{formatWorkMode(opp.workMode)}</span>
            <span aria-hidden="true">·</span>
            <span>{formatFundingType(opp.fundingType)}</span>
            <span aria-hidden="true">·</span>
            <span>
              Published{' '}
              {new Date(opp.publishedAt).toLocaleDateString('en-US', {
                month: 'short',
                day: 'numeric',
                year: 'numeric'
              })}
            </span>
          </div>

          <h1 className="font-display text-2xl sm:text-4xl font-extrabold text-[#111827] leading-tight mb-4">
            {opp.title}
          </h1>

          {/* Organization & Utility Actions */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pt-2">
            <div className="flex items-center gap-2 text-sm">
              {opp.companySlug ? (
                <Link
                  to={`/companies/${opp.companySlug}`}
                  className="font-semibold text-[#111827] hover:text-[#4F46E5]"
                >
                  {opp.organizationName}
                </Link>
              ) : (
                <span className="font-semibold text-[#111827]">{opp.organizationName}</span>
              )}
              {opp.organizationVerified && (
                <span className="inline-flex items-center gap-1 text-xs font-medium text-[#0EA5E9]">
                  <BadgeCheck className="w-4 h-4 shrink-0" />
                  <span>Verified Institution</span>
                </span>
              )}
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleSaveToggle}
                className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold border rounded-lg transition-colors whitespace-nowrap ${
                  opp.isSaved
                    ? 'bg-indigo-50 border-indigo-200 text-[#4F46E5]'
                    : 'bg-white border-[#E5E7EB] text-[#111827] hover:bg-[#F8FAFC]'
                }`}
              >
                <Bookmark className={`w-3.5 h-3.5 ${opp.isSaved ? 'fill-current' : ''}`} />
                <span>{opp.isSaved ? 'Saved' : 'Save'}</span>
              </button>

              <button
                type="button"
                onClick={handleCopyLink}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold bg-white border border-[#E5E7EB] text-[#111827] hover:bg-[#F8FAFC] rounded-lg transition-colors whitespace-nowrap"
              >
                <Share2 className="w-3.5 h-3.5" />
                <span>Copy Link</span>
              </button>

              <button
                type="button"
                onClick={() => setReportModalOpen(true)}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-[#64748B] hover:text-[#DC2626] rounded-lg transition-colors whitespace-nowrap"
              >
                <Flag className="w-3.5 h-3.5" />
                <span>Report</span>
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* Two-Column Factual Specification & Content */}
      <section className="max-w-[1120px] mx-auto px-6 py-12">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-start">
          {/* Left Main Content */}
          <div className="lg:col-span-8 space-y-10">
            {/* Key Factual Summary Grid (GEO Crawlable Structured Facts) */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 p-5 bg-[#F8FAFC] border border-[#E5E7EB] rounded-2xl">
              <div>
                <p className="text-xs text-[#64748B]">Compensation / Funding</p>
                <p className="text-xs font-semibold text-[#111827] mt-1">
                  {opp.compensationText}
                </p>
              </div>
              <div>
                <p className="text-xs text-[#64748B]">Duration</p>
                <p className="text-xs font-semibold text-[#111827] mt-1">{opp.duration}</p>
              </div>
              <div>
                <p className="text-xs text-[#64748B]">Degree Threshold</p>
                <p className="text-xs font-semibold text-[#111827] mt-1">
                  {opp.requiredDegree === 'ANY' ? 'Open / Any Level' : opp.requiredDegree}
                </p>
              </div>
              <div>
                <p className="text-xs text-[#64748B]">Eligible Nationalities</p>
                <p className="text-xs font-semibold text-[#111827] mt-1">
                  {opp.eligibleNationalities === 'ALL'
                    ? 'All Nationalities'
                    : opp.eligibleNationalities}
                </p>
              </div>
            </div>

            {/* Overview */}
            <div>
              <h2 className="text-lg font-bold text-[#111827] mb-3">Opportunity Overview</h2>
              <div className="space-y-3 text-sm text-[#111827] leading-relaxed whitespace-pre-line">
                {opp.description}
              </div>
            </div>

            {/* Responsibilities */}
            {opp.responsibilities.length > 0 && (
              <div className="pt-6 border-t border-[#E5E7EB]">
                <h2 className="text-lg font-bold text-[#111827] mb-3">
                  Key Responsibilities &amp; Scope
                </h2>
                <ul className="space-y-2 text-sm text-[#111827] list-disc pl-5">
                  {opp.responsibilities.map((item, i) => (
                    <li key={i} className="leading-relaxed">
                      {item}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {/* Eligibility Requirements */}
            {opp.eligibility.length > 0 && (
              <div className="pt-6 border-t border-[#E5E7EB]">
                <h2 className="text-lg font-bold text-[#111827] mb-3">
                  Eligibility &amp; Academic Requirements
                </h2>
                <ul className="space-y-2 text-sm text-[#111827] list-disc pl-5">
                  {opp.eligibility.map((item, i) => (
                    <li key={i} className="leading-relaxed">
                      {item}
                    </li>
                  ))}
                </ul>
                {opp.minimumGpa !== null && (
                  <p className="text-xs text-[#64748B] mt-3 font-mono tabular-nums">
                    Minimum GPA Benchmark: {opp.minimumGpa.toFixed(2)} / 4.00 · Target Fields: {opp.fieldOfStudy}
                  </p>
                )}
              </div>
            )}

            {/* Skills */}
            {opp.skills.length > 0 && (
              <div className="pt-6 border-t border-[#E5E7EB]">
                <h2 className="text-lg font-bold text-[#111827] mb-2">
                  Target Skills &amp; Competencies
                </h2>
                <p className="text-sm text-[#111827]">
                  {opp.skills.map((s, idx) => (
                    <React.Fragment key={s}>
                      <span className={opp.mandatorySkills.includes(s) ? 'font-semibold' : ''}>
                        {s}
                        {opp.mandatorySkills.includes(s) ? ' (Required)' : ''}
                      </span>
                      {idx < opp.skills.length - 1 && (
                        <span className="text-[#64748B] mx-2">·</span>
                      )}
                    </React.Fragment>
                  ))}
                </p>
              </div>
            )}

            {/* Benefits */}
            {opp.benefits.length > 0 && (
              <div className="pt-6 border-t border-[#E5E7EB]">
                <h2 className="text-lg font-bold text-[#111827] mb-3">
                  Financial Coverage &amp; Benefits
                </h2>
                <ul className="space-y-2 text-sm text-[#111827] list-disc pl-5">
                  {opp.benefits.map((item, i) => (
                    <li key={i} className="leading-relaxed">
                      {item}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {/* Required Documents & Instructions */}
            <div className="pt-6 border-t border-[#E5E7EB]">
              <h2 className="text-lg font-bold text-[#111827] mb-3">
                Required Dossier &amp; Application Instructions
              </h2>
              {opp.requiredDocuments.length > 0 && (
                <ul className="space-y-1.5 text-sm text-[#111827] list-disc pl-5 mb-4">
                  {opp.requiredDocuments.map((doc, i) => (
                    <li key={i}>{doc}</li>
                  ))}
                </ul>
              )}
              <p className="text-sm text-[#64748B] leading-relaxed">
                {opp.applicationInstructions}
              </p>
            </div>
          </div>

          {/* Right Sticky Application Card */}
          <aside className="lg:col-span-4 bg-white border border-[#E5E7EB] rounded-2xl p-6 sticky top-24 space-y-5">
            <div>
              <p className="text-xs text-[#64748B] mb-1">Application Deadline</p>
              <div className="flex items-center justify-between">
                <span className="font-mono tabular-nums text-base font-bold text-[#111827]">
                  {deadline.formattedDate}
                </span>
                <span
                  className={`inline-flex items-center gap-1 font-mono tabular-nums text-xs font-semibold ${
                    deadline.isExpired
                      ? 'text-[#DC2626]'
                      : deadline.daysLeft <= 14
                      ? 'text-[#F59E0B]'
                      : 'text-[#16A34A]'
                  }`}
                >
                  <Clock className="w-3.5 h-3.5" />
                  <span>{deadline.label}</span>
                </span>
              </div>
            </div>

            <div className="pt-4 border-t border-[#E5E7EB]">
              <p className="text-xs text-[#64748B] mb-1">Application Channel</p>
              <p className="text-xs font-semibold text-[#111827]">
                {opp.applicationMethod === 'INTERNAL'
                  ? 'Direct Internal Application (Tracked on Hub)'
                  : 'Official External Institution Portal'}
              </p>
            </div>

            {/* Active / Expired / External / Internal Handling */}
            {deadline.isExpired ? (
              <button
                type="button"
                disabled
                className="w-full py-3 px-4 bg-[#F8FAFC] border border-[#E5E7EB] text-[#64748B] text-xs font-semibold rounded-xl cursor-not-allowed"
              >
                Applications Closed ({deadline.formattedDate})
              </button>
            ) : opp.applicationMethod === 'INTERNAL' ? (
              hasApplied ? (
                <div className="p-3.5 bg-emerald-50 border border-emerald-200 rounded-xl flex items-center gap-2 text-xs font-semibold text-[#16A34A]">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  <span>Application Submitted — Track in Dashboard</span>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    if (!user) {
                      showToast('Sign in or create a free applicant account to apply.', 'info');
                      navigate('/auth?mode=login');
                      return;
                    }
                    if (user.role !== 'USER') {
                      showToast('Switch to an Applicant account to submit candidate applications.', 'info');
                      return;
                    }
                    if (isWorkerPhoneVerificationPending(user)) {
                      showToast('Verify your phone number before submitting applications.', 'info');
                      navigate('/verify-phone');
                      return;
                    }
                    if (isWorkerRegistrationFeePending(user)) {
                      showToast('Complete the one-time Worker registration fee before submitting applications.', 'info');
                      navigate('/registration-fee');
                      return;
                    }
                    if (isWorkerDemoOnboardingPending(user)) {
                      showToast(
                        'Demo fee completed (no real payment). Applications stay locked until Identity Verification and onboarding are completed.',
                        'info'
                      );
                      return;
                    }
                    if (isWorkerOnboardingDeadlineExpired(user)) {
                      showToast(
                        'Your 30-day onboarding window has expired. Re-payment is required to resume onboarding and unlock applications.',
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
                          ? 'Your identity verification is pending review. Applications stay locked until approval and onboarding.'
                          : 'Complete identity verification before submitting applications.',
                        'info'
                      );
                      navigate('/identity-verification');
                      return;
                    }
                    if (isWorkerProfessionalOnboardingPending(user)) {
                      showToast(
                        'Complete Professional Onboarding before submitting applications.',
                        'info'
                      );
                      navigate('/onboarding');
                      return;
                    }
                    setApplyModalOpen(true);
                  }}
                  className="w-full py-3 px-4 bg-[#4F46E5] hover:bg-indigo-700 text-white text-sm font-semibold rounded-xl transition-colors"
                >
                  Apply Now on Platform
                </button>
              )
            ) : (
              <div className="space-y-2">
                <a
                  href={opp.externalUrl || '#'}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={handleExternalClick}
                  className="w-full inline-flex items-center justify-center gap-2 py-3 px-4 bg-[#4F46E5] hover:bg-indigo-700 text-white text-sm font-semibold rounded-xl transition-colors"
                >
                  <span>Apply on Official Website</span>
                  <ExternalLink className="w-4 h-4" />
                </a>
                <p className="text-[11px] text-[#64748B] leading-snug">
                  Opens the official {opp.organizationName} portal in a new tab. Outbound visit is logged for your reference; complete submission on the official portal.
                </p>
              </div>
            )}

            <div className="pt-4 border-t border-[#E5E7EB] text-xs text-[#64748B] flex items-center justify-between font-mono tabular-nums">
              <span>{opp.viewsCount} total views</span>
              <span>
                {opp.applicationMethod === 'INTERNAL'
                  ? `${opp.applicationsCount || 0} applicants`
                  : `${opp.externalClicksCount || 0} portal visits`}
              </span>
            </div>
          </aside>
        </div>

        {/* Similar / Related Opportunities */}
        {related.length > 0 && (
          <div className="mt-16 pt-12 border-t border-[#E5E7EB]">
            <h2 className="font-display text-xl font-bold text-[#111827] mb-6">
              Similar Verified Opportunities
            </h2>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
              {related.map((item) => (
                <OpportunityCard key={item.id} opportunity={item} />
              ))}
            </div>
          </div>
        )}
      </section>

      {/* Internal Company Application Modal */}
      {applyModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-white border border-[#E5E7EB] rounded-2xl max-w-lg w-full p-6 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between pb-4 border-b border-[#E5E7EB]">
              <div>
                <h3 className="text-base font-bold text-[#111827]">
                  Submit Internal Application
                </h3>
                <p className="text-xs text-[#64748B]">{opp.organizationName}</p>
              </div>
              <button
                type="button"
                onClick={() => setApplyModalOpen(false)}
                className="p-1.5 rounded-lg hover:bg-[#F8FAFC]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleInternalApplySubmit} className="space-y-4 pt-4">
              <div>
                <label className="block text-xs font-semibold text-[#111827] mb-1.5">
                  Select Digital CV Version
                </label>
                <select
                  value={selectedCvId}
                  onChange={(e) => setSelectedCvId(e.target.value)}
                  className="w-full border border-[#E5E7EB] rounded-lg px-3 py-2 text-xs font-medium bg-[#F8FAFC]"
                >
                  <option value="">Primary Digital Profile CV</option>
                  {(applicantProfileData?.profile?.cvVersions || []).map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.title} ({v.targetTrack})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#111827] mb-1.5">
                  Supporting PDF / Word Documents (Max 5MB each)
                </label>
                <input
                  type="file"
                  accept=".pdf,.doc,.docx"
                  multiple
                  onChange={handleFileChange}
                  className="w-full text-xs text-[#64748B] file:mr-3 file:py-1.5 file:px-3 file:rounded-lg file:border file:border-[#E5E7EB] file:text-xs file:font-semibold file:bg-[#F8FAFC] file:text-[#111827]"
                />
                {attachedDocs.length > 0 && (
                  <ul className="mt-2 space-y-1">
                    {attachedDocs.map((d, idx) => (
                      <li
                        key={idx}
                        className="flex items-center justify-between text-xs bg-[#F8FAFC] px-2.5 py-1.5 rounded-lg"
                      >
                        <span className="inline-flex items-center gap-1.5 truncate">
                          <FileText className="w-3.5 h-3.5 text-[#4F46E5]" />
                          {d.fileName}
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            setAttachedDocs((prev) => prev.filter((_, i) => i !== idx))
                          }
                          className="text-[#DC2626] text-[11px] font-medium ml-2"
                        >
                          Remove
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#111827] mb-1.5">
                  Cover Statement &amp; Technical Motivation (30+ characters)
                </label>
                <textarea
                  required
                  minLength={30}
                  rows={5}
                  value={coverLetter}
                  onChange={(e) => setCoverLetter(e.target.value)}
                  placeholder="Outline your relevant experience, projects, and timeline availability..."
                  className="w-full border border-[#E5E7EB] rounded-xl p-3 text-sm text-[#111827] focus:outline-none focus:border-[#4F46E5]"
                />
              </div>

              <div className="flex justify-end gap-2.5 pt-2">
                <button
                  type="button"
                  onClick={() => setApplyModalOpen(false)}
                  className="px-4 py-2 text-xs font-semibold border border-[#E5E7EB] rounded-lg"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submittingApp}
                  className="px-5 py-2 text-xs font-semibold text-white bg-[#4F46E5] hover:bg-indigo-700 rounded-lg"
                >
                  {submittingApp ? 'Submitting...' : 'Submit Application'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Report Opportunity Modal */}
      {reportModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-white border border-[#E5E7EB] rounded-2xl max-w-md w-full p-6">
            <div className="flex items-center justify-between pb-3 border-b border-[#E5E7EB]">
              <h3 className="text-base font-bold text-[#111827]">Report Listing Issue</h3>
              <button
                type="button"
                onClick={() => setReportModalOpen(false)}
                className="p-1.5 rounded-lg hover:bg-[#F8FAFC]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleReportSubmit} className="space-y-4 pt-4">
              <div>
                <label className="block text-xs font-semibold text-[#111827] mb-1.5">
                  Issue Category
                </label>
                <select
                  value={reportReason}
                  onChange={(e) => setReportReason(e.target.value)}
                  className="w-full border border-[#E5E7EB] rounded-lg px-3 py-2 text-xs font-medium bg-[#F8FAFC]"
                >
                  <option value="EXPIRED_LISTING">Listing Closed Early / Expired</option>
                  <option value="INACCURATE_FUNDING_OR_SALARY">Inaccurate Funding or Salary Info</option>
                  <option value="BROKEN_OFFICIAL_LINK">Broken Official Application Link</option>
                  <option value="DUPLICATE_OPPORTUNITY">Duplicate Listing</option>
                  <option value="SUSPICIOUS_OR_FRAUDULENT">Suspicious Fee Request</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#111827] mb-1.5">
                  Verification Notes
                </label>
                <textarea
                  required
                  minLength={10}
                  rows={3}
                  value={reportDetails}
                  onChange={(e) => setReportDetails(e.target.value)}
                  placeholder="Provide specific details for our editorial compliance team..."
                  className="w-full border border-[#E5E7EB] rounded-xl p-3 text-sm focus:outline-none focus:border-[#4F46E5]"
                />
              </div>

              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setReportModalOpen(false)}
                  className="px-4 py-2 text-xs font-semibold border border-[#E5E7EB] rounded-lg"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submittingReport}
                  className="px-4 py-2 text-xs font-semibold text-white bg-[#DC2626] rounded-lg"
                >
                  {submittingReport ? 'Submitting...' : 'Submit Report'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

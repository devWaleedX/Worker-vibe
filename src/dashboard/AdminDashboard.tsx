import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, BadgeCheck, Search } from 'lucide-react';
import type { OpportunityRecord, CompanyRecord } from '../shared/types.ts';
import { apiFetch, formatOpportunityType, getOpportunityPath } from '../lib/api.ts';
import { DashboardLayout } from './DashboardLayout.tsx';
import { useToast } from '../context/ToastContext.tsx';

interface AdminOverviewResponse {
  metrics: {
    totalUsers: number;
    totalCompanies: number;
    totalJobs: number;
    totalScholarships: number;
    totalInternships: number;
    totalCertifications: number;
    activeOpportunities: number;
    pendingApprovals: number;
    totalApplications: number;
    externalClicks: number;
    newsletterSubscribers: number;
  };
  reports: {
    id: string;
    opp_title: string;
    opp_slug: string;
    reason: string;
    details: string;
    status: string;
    created_at: string;
  }[];
  auditLogs: {
    id: string;
    actor_name: string;
    actor_role: string;
    action: string;
    target_type: string;
    target_id: string;
    created_at: string;
  }[];
  duplicates: { norm_title: string; organization_name: string; cnt: number }[];
}

// ============================================================================
// 1. ADMIN GOVERNANCE OVERVIEW (/admin/dashboard)
// ============================================================================
export function AdminOverviewPage() {
  const { data, isLoading } = useQuery({
    queryKey: ['admin-overview'],
    queryFn: () => apiFetch<AdminOverviewResponse>('/admin/overview')
  });

  const m = data?.metrics;

  return (
    <DashboardLayout
      allowedRoles={['ADMIN', 'SUPER_ADMIN']}
      title="Platform Governance & Moderation Console"
      subtitle="Live SQL metrics, verification queues, outbound portal telemetry, and audit compliance"
    >
      {isLoading || !m ? (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          {[1, 2, 3, 4, 5, 6, 7, 8].map((n) => (
            <div key={n} className="h-24 bg-white border border-[#E5E7EB] rounded-xl animate-pulse" />
          ))}
        </div>
      ) : (
        <div className="space-y-8">
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4">
            {[
              { label: 'Registered Applicants', value: m.totalUsers },
              { label: 'Registered Organizations', value: m.totalCompanies },
              { label: 'Active Published Listings', value: m.activeOpportunities },
              { label: 'Pending Approvals', value: m.pendingApprovals, highlight: m.pendingApprovals > 0 },
              { label: 'Jobs (Intl & Remote)', value: m.totalJobs },
              { label: 'Scholarships & Fellowships', value: m.totalScholarships },
              { label: 'Internships', value: m.totalInternships },
              { label: 'Free Certifications & Courses', value: m.totalCertifications },
              { label: 'Internal Applications', value: m.totalApplications },
              { label: 'Tracked Outbound Clicks', value: m.externalClicks },
              { label: 'Newsletter Subscribers', value: m.newsletterSubscribers }
            ].map((kpi) => (
              <div key={kpi.label} className="bg-white border border-[#E5E7EB] rounded-xl p-4">
                <p className="text-xs text-[#64748B]">{kpi.label}</p>
                <p
                  className={`font-mono tabular-nums text-2xl font-bold mt-1 ${
                    kpi.highlight ? 'text-[#F59E0B]' : 'text-[#111827]'
                  }`}
                >
                  {kpi.value}
                </p>
              </div>
            ))}
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="bg-white border border-[#E5E7EB] rounded-2xl p-6">
              <div className="flex items-center justify-between mb-4">
                <h2 className="text-sm font-bold text-[#111827]">Recent User Listing Reports</h2>
                <Link to="/admin/users" className="text-xs font-semibold text-[#4F46E5]">
                  Manage All →
                </Link>
              </div>
              {data.reports.length === 0 ? (
                <p className="text-xs text-[#64748B]">Zero open compliance reports.</p>
              ) : (
                <div className="divide-y divide-[#E5E7EB]">
                  {data.reports.slice(0, 5).map((r) => (
                    <div key={r.id} className="py-3 text-xs">
                      <p className="font-bold text-[#111827]">
                        {r.opp_title} · <span className="text-[#DC2626]">{r.reason}</span>
                      </p>
                      <p className="text-[#64748B] mt-0.5">{r.details}</p>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="bg-white border border-[#E5E7EB] rounded-2xl p-6">
              <div className="flex items-center justify-between mb-4">
                <h2 className="text-sm font-bold text-[#111827]">Recent Governance Audit Trail</h2>
                <Link to="/admin/analytics" className="text-xs font-semibold text-[#4F46E5]">
                  Full Log →
                </Link>
              </div>
              <div className="divide-y divide-[#E5E7EB]">
                {data.auditLogs.slice(0, 5).map((log) => (
                  <div key={log.id} className="py-2.5 flex items-center justify-between text-xs">
                    <div>
                      <span className="font-semibold text-[#111827]">{log.actor_name}</span>{' '}
                      <span className="text-[#64748B]">executed</span>{' '}
                      <span className="font-mono text-[#4F46E5]">{log.action}</span>
                    </div>
                    <span className="font-mono tabular-nums text-[11px] text-[#64748B]">
                      {new Date(log.created_at).toLocaleDateString()}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}
    </DashboardLayout>
  );
}

// ============================================================================
// 2. ADMIN OPPORTUNITY MANAGEMENT (/admin/opportunities)
// ============================================================================
export function AdminOpportunitiesPage() {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const [showCreate, setShowCreate] = useState(false);

  const [title, setTitle] = useState('');
  const [orgName, setOrgName] = useState('');
  const [type, setType] = useState('FULLY_FUNDED_SCHOLARSHIP');
  const [country, setCountry] = useState('Switzerland');
  const [city, setCity] = useState('Geneva');
  const [compensationText, setCompensationText] = useState('Full Tuition + CHF 24,000 / year Stipend');
  const [deadline, setDeadline] = useState('2027-04-15');
  const [externalUrl, setExternalUrl] = useState('https://');
  const [summary, setSummary] = useState('');
  const [description, setDescription] = useState('');

  const { data, isLoading } = useQuery({
    queryKey: ['admin-opportunities'],
    queryFn: () => apiFetch<{ opportunities: OpportunityRecord[] }>('/admin/opportunities')
  });

  const handleModerate = async (id: string, payload: Record<string, unknown>, msg: string) => {
    await apiFetch(`/admin/opportunities/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload)
    });
    queryClient.invalidateQueries({ queryKey: ['admin-opportunities'] });
    queryClient.invalidateQueries({ queryKey: ['admin-overview'] });
    queryClient.invalidateQueries({ queryKey: ['public-stats'] });
    showToast(msg, 'success');
  };

  const handleAdminCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiFetch('/admin/opportunities', {
        method: 'POST',
        body: JSON.stringify({
          title,
          organizationName: orgName,
          type,
          country,
          city,
          workMode: 'ON_SITE',
          fundingType: 'FULLY_FUNDED',
          compensationText,
          duration: 'Full Academic Programme',
          deadline: `${deadline}T23:59:59.000Z`,
          applicationMethod: 'EXTERNAL',
          externalUrl,
          requiredDegree: 'BACHELORS',
          summary,
          description,
          responsibilities: ['Engage in full-time academic study or research.'],
          eligibility: ['Open to qualified international applicants.'],
          benefits: [compensationText],
          requiredDocuments: ['Academic CV', 'Transcripts', 'Letters of Reference'],
          applicationInstructions: 'Submit via the official university portal before the deadline.',
          skills: ['Research Methodology', 'Academic Writing'],
          isFeatured: true
        })
      });
      setShowCreate(false);
      setTitle('');
      setOrgName('');
      setSummary('');
      setDescription('');
      queryClient.invalidateQueries({ queryKey: ['admin-opportunities'] });
      queryClient.invalidateQueries({ queryKey: ['public-stats'] });
      showToast('Verified opportunity published and indexed in XML Sitemap.', 'success');
    } catch (err) {
      showToast((err as Error).message, 'error');
    }
  };

  return (
    <DashboardLayout
      allowedRoles={['ADMIN', 'SUPER_ADMIN']}
      title="Global Opportunity Moderation"
      subtitle="Publish, unpublish, feature, expire, and audit all platform listings"
    >
      <div className="space-y-6">
        <div className="flex justify-end">
          <button
            type="button"
            onClick={() => setShowCreate((prev) => !prev)}
            className="inline-flex items-center gap-1.5 px-4 py-2.5 bg-[#4F46E5] text-white text-xs font-semibold rounded-lg"
          >
            <Plus className="w-4 h-4" />
            <span>{showCreate ? 'Close Editor' : 'Add Curated Opportunity'}</span>
          </button>
        </div>

        {showCreate && (
          <form
            onSubmit={handleAdminCreate}
            className="bg-white border border-[#E5E7EB] rounded-2xl p-6 space-y-4"
          >
            <h2 className="text-sm font-bold text-[#111827]">
              Add Verified Scholarship, Certification, or Global Listing
            </h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <input
                type="text"
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Opportunity Title"
                className="border border-[#E5E7EB] rounded-lg px-3 py-2 text-sm"
              />
              <input
                type="text"
                required
                value={orgName}
                onChange={(e) => setOrgName(e.target.value)}
                placeholder="Institution / Organization Name"
                className="border border-[#E5E7EB] rounded-lg px-3 py-2 text-sm"
              />
              <select
                value={type}
                onChange={(e) => setType(e.target.value)}
                className="border border-[#E5E7EB] rounded-lg px-3 py-2 text-sm bg-white"
              >
                <option value="FULLY_FUNDED_SCHOLARSHIP">Fully Funded Scholarship</option>
                <option value="MASTERS_SCHOLARSHIP">Master&apos;s Scholarship</option>
                <option value="PHD_SCHOLARSHIP">PhD Scholarship</option>
                <option value="UNDERGRADUATE_SCHOLARSHIP">Undergraduate Scholarship</option>
                <option value="FELLOWSHIP">Fellowship</option>
                <option value="EXCHANGE_PROGRAM">Exchange Program</option>
                <option value="FREE_CERTIFICATION">Free Certification</option>
                <option value="FREE_COURSE">Free Professional Course</option>
                <option value="INTERNATIONAL_INTERNSHIP">International Internship</option>
                <option value="INTERNATIONAL_JOB">International Job</option>
              </select>
              <div className="flex gap-2">
                <input
                  type="text"
                  required
                  value={country}
                  onChange={(e) => setCountry(e.target.value)}
                  placeholder="Country"
                  className="w-1/2 border border-[#E5E7EB] rounded-lg px-3 py-2 text-sm"
                />
                <input
                  type="text"
                  required
                  value={city}
                  onChange={(e) => setCity(e.target.value)}
                  placeholder="City"
                  className="w-1/2 border border-[#E5E7EB] rounded-lg px-3 py-2 text-sm"
                />
              </div>
              <input
                type="text"
                required
                value={compensationText}
                onChange={(e) => setCompensationText(e.target.value)}
                placeholder="Funding / Stipend / Salary"
                className="border border-[#E5E7EB] rounded-lg px-3 py-2 text-sm"
              />
              <input
                type="date"
                required
                value={deadline}
                onChange={(e) => setDeadline(e.target.value)}
                className="border border-[#E5E7EB] rounded-lg px-3 py-2 text-sm font-mono"
              />
              <input
                type="url"
                required
                value={externalUrl}
                onChange={(e) => setExternalUrl(e.target.value)}
                placeholder="Official Application URL (https://...)"
                className="sm:col-span-2 border border-[#E5E7EB] rounded-lg px-3 py-2 text-sm"
              />
            </div>
            <textarea
              required
              minLength={20}
              rows={2}
              value={summary}
              onChange={(e) => setSummary(e.target.value)}
              placeholder="Concise SEO summary (20+ chars)..."
              className="w-full border border-[#E5E7EB] rounded-xl p-3 text-sm"
            />
            <textarea
              required
              minLength={40}
              rows={3}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Detailed factual description (40+ chars)..."
              className="w-full border border-[#E5E7EB] rounded-xl p-3 text-sm"
            />
            <div className="flex justify-end">
              <button
                type="submit"
                className="px-5 py-2 bg-[#16A34A] text-white text-xs font-semibold rounded-lg"
              >
                Publish Verified Opportunity
              </button>
            </div>
          </form>
        )}

        {isLoading ? (
          <div className="h-64 bg-white border border-[#E5E7EB] rounded-2xl animate-pulse" />
        ) : (
          <div className="bg-white border border-[#E5E7EB] rounded-2xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-[#E5E7EB] bg-[#F8FAFC] text-[11px] font-bold text-[#64748B] uppercase">
                    <th className="py-3.5 px-4">Opportunity</th>
                    <th className="py-3.5 px-4">Category</th>
                    <th className="py-3.5 px-4">Status</th>
                    <th className="py-3.5 px-4">Featured</th>
                    <th className="py-3.5 px-4 text-right">Moderation Controls</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E5E7EB] text-xs">
                  {(data?.opportunities || []).map((o) => (
                    <tr key={o.id} className="hover:bg-[#F8FAFC]">
                      <td className="py-3.5 px-4">
                        <Link
                          to={getOpportunityPath(o.type, o.slug)}
                          className="font-bold text-[#111827] hover:text-[#4F46E5] block"
                        >
                          {o.title}
                        </Link>
                        <span className="text-[#64748B]">
                          {o.organizationName} · {o.country}
                        </span>
                      </td>
                      <td className="py-3.5 px-4 text-[#64748B]">
                        {formatOpportunityType(o.type)}
                      </td>
                      <td className="py-3.5 px-4 font-semibold">
                        <span
                          className={
                            o.status === 'PUBLISHED'
                              ? 'text-[#16A34A]'
                              : o.status === 'PENDING_APPROVAL'
                              ? 'text-[#F59E0B]'
                              : 'text-[#DC2626]'
                          }
                        >
                          {o.status}
                        </span>
                      </td>
                      <td className="py-3.5 px-4">
                        <button
                          type="button"
                          onClick={() =>
                            handleModerate(
                              o.id,
                              { isFeatured: !o.isFeatured },
                              o.isFeatured ? 'Removed featured flag.' : 'Marked as featured.'
                            )
                          }
                          className={`text-xs font-semibold ${
                            o.isFeatured ? 'text-[#4F46E5]' : 'text-[#64748B]'
                          }`}
                        >
                          {o.isFeatured ? 'Featured ★' : 'Standard'}
                        </button>
                      </td>
                      <td className="py-3.5 px-4 text-right space-x-2 whitespace-nowrap">
                        {o.status !== 'PUBLISHED' && (
                          <button
                            type="button"
                            onClick={() =>
                              handleModerate(o.id, { status: 'PUBLISHED' }, 'Listing published.')
                            }
                            className="px-2.5 py-1 bg-emerald-50 text-[#16A34A] font-semibold rounded-md"
                          >
                            Publish
                          </button>
                        )}
                        {o.status === 'PUBLISHED' && (
                          <button
                            type="button"
                            onClick={() =>
                              handleModerate(o.id, { status: 'DRAFT' }, 'Listing unpublished.')
                            }
                            className="px-2.5 py-1 bg-[#F8FAFC] border border-[#E5E7EB] text-[#111827] font-semibold rounded-md"
                          >
                            Unpublish
                          </button>
                        )}
                        {o.status !== 'EXPIRED' && (
                          <button
                            type="button"
                            onClick={() =>
                              handleModerate(
                                o.id,
                                { status: 'EXPIRED' },
                                'Listing marked expired & removed from XML sitemap.'
                              )
                            }
                            className="px-2.5 py-1 bg-amber-50 text-[#F59E0B] font-semibold rounded-md"
                          >
                            Expire
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() =>
                            handleModerate(o.id, { deleted: true }, 'Listing deleted.')
                          }
                          className="px-2.5 py-1 text-[#DC2626] hover:bg-red-50 font-semibold rounded-md"
                        >
                          Delete
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </DashboardLayout>
  );
}

// ============================================================================
// 3. ADMIN COMPANY VERIFICATION (/admin/companies)
// ============================================================================
export function AdminCompaniesPage() {
  const queryClient = useQueryClient();
  const { showToast } = useToast();

  const { data } = useQuery({
    queryKey: ['admin-companies'],
    queryFn: () => apiFetch<{ companies: CompanyRecord[] }>('/admin/companies')
  });

  const updateCompany = async (id: string, body: Record<string, unknown>, msg: string) => {
    await apiFetch(`/admin/companies/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(body)
    });
    queryClient.invalidateQueries({ queryKey: ['admin-companies'] });
    queryClient.invalidateQueries({ queryKey: ['admin-overview'] });
    showToast(msg, 'success');
  };

  return (
    <DashboardLayout
      allowedRoles={['ADMIN', 'SUPER_ADMIN']}
      title="Organization Verification & Approval"
      subtitle="Verify institutional domains, approve employer accounts, or suspend bad actors"
    >
      <div className="space-y-4">
        {(data?.companies || []).map((c) => (
          <div
            key={c.id}
            className="bg-white border border-[#E5E7EB] rounded-2xl p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-6"
          >
            <div className="space-y-1.5">
              <div className="flex items-center gap-2">
                <h3 className="text-base font-bold text-[#111827]">{c.name}</h3>
                {c.isVerified && <BadgeCheck className="w-4 h-4 text-[#0EA5E9]" />}
                <span className="text-xs text-[#64748B]">
                  · {c.approvalStatus} {c.isSuspended ? '· SUSPENDED' : ''}
                </span>
              </div>
              <p className="text-xs text-[#64748B]">
                {c.officialEmail} · {c.website} · {c.city}, {c.country}
              </p>
              <p className="text-xs text-[#111827] max-w-2xl">{c.description}</p>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() =>
                  updateCompany(
                    c.id,
                    { approvalStatus: 'APPROVED', isVerified: true },
                    `${c.name} approved and verified.`
                  )
                }
                className="px-3.5 py-2 bg-[#16A34A] text-white text-xs font-semibold rounded-lg"
              >
                Verify &amp; Approve
              </button>

              {c.isVerified && (
                <button
                  type="button"
                  onClick={() =>
                    updateCompany(c.id, { isVerified: false }, 'Verification badge revoked.')
                  }
                  className="px-3 py-2 border border-[#E5E7EB] text-xs font-semibold rounded-lg"
                >
                  Revoke Badge
                </button>
              )}

              <button
                type="button"
                onClick={() =>
                  updateCompany(
                    c.id,
                    { isSuspended: !c.isSuspended },
                    c.isSuspended ? 'Organization restored.' : 'Organization suspended.'
                  )
                }
                className="px-3 py-2 border border-red-200 text-[#DC2626] text-xs font-semibold rounded-lg"
              >
                {c.isSuspended ? 'Restore' : 'Suspend'}
              </button>
            </div>
          </div>
        ))}
      </div>
    </DashboardLayout>
  );
}

// ============================================================================
// 4. ADMIN USERS & REPORTS MANAGEMENT (/admin/users)
// ============================================================================
export function AdminUsersPage() {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const [q, setQ] = useState('');

  const { data: usersData } = useQuery({
    queryKey: ['admin-users', q],
    queryFn: () =>
      apiFetch<{
        users: {
          id: string;
          email: string;
          fullName: string;
          role: string;
          country: string;
          isSuspended: boolean;
          createdAt: string;
        }[];
      }>(`/admin/users?q=${encodeURIComponent(q)}`)
  });

  const { data: overviewData } = useQuery({
    queryKey: ['admin-overview'],
    queryFn: () => apiFetch<AdminOverviewResponse>('/admin/overview')
  });

  const toggleUserSuspend = async (id: string, isSuspended: boolean) => {
    try {
      await apiFetch(`/admin/users/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ isSuspended })
      });
      queryClient.invalidateQueries({ queryKey: ['admin-users'] });
      showToast(isSuspended ? 'Account suspended.' : 'Account restored.', 'info');
    } catch (err) {
      showToast((err as Error).message, 'error');
    }
  };

  const resolveReport = async (id: string) => {
    await apiFetch(`/admin/reports/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ status: 'RESOLVED' })
    });
    queryClient.invalidateQueries({ queryKey: ['admin-overview'] });
    showToast('Report marked resolved.', 'success');
  };

  return (
    <DashboardLayout
      allowedRoles={['ADMIN', 'SUPER_ADMIN']}
      title="User Accounts & Compliance Reports"
      subtitle="Search platform accounts, enforce community standards, and resolve flagged listings"
    >
      <div className="space-y-8">
        <div className="bg-white border border-[#E5E7EB] rounded-xl px-4 py-2.5 flex items-center gap-2.5 max-w-md">
          <Search className="w-4 h-4 text-[#64748B]" />
          <input
            type="text"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search users by name, email, or country..."
            className="w-full text-sm focus:outline-none"
          />
        </div>

        <div className="bg-white border border-[#E5E7EB] rounded-2xl overflow-hidden">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-[#E5E7EB] bg-[#F8FAFC] text-[11px] font-bold text-[#64748B] uppercase">
                <th className="py-3.5 px-5">Name &amp; Email</th>
                <th className="py-3.5 px-5">Role</th>
                <th className="py-3.5 px-5">Country</th>
                <th className="py-3.5 px-5">Status</th>
                <th className="py-3.5 px-5 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E5E7EB] text-xs">
              {(usersData?.users || []).map((u) => (
                <tr key={u.id} className="hover:bg-[#F8FAFC]">
                  <td className="py-3.5 px-5">
                    <p className="font-bold text-[#111827]">{u.fullName}</p>
                    <p className="text-[#64748B]">{u.email}</p>
                  </td>
                  <td className="py-3.5 px-5 font-mono text-[#4F46E5]">{u.role}</td>
                  <td className="py-3.5 px-5">{u.country}</td>
                  <td className="py-3.5 px-5 font-semibold">
                    {u.isSuspended ? (
                      <span className="text-[#DC2626]">Suspended</span>
                    ) : (
                      <span className="text-[#16A34A]">Active</span>
                    )}
                  </td>
                  <td className="py-3.5 px-5 text-right">
                    {u.role !== 'SUPER_ADMIN' && (
                      <button
                        type="button"
                        onClick={() => toggleUserSuspend(u.id, !u.isSuspended)}
                        className="px-3 py-1.5 border border-[#E5E7EB] rounded-lg font-semibold hover:bg-[#F8FAFC]"
                      >
                        {u.isSuspended ? 'Restore' : 'Suspend'}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* Reports Queue */}
        <div className="bg-white border border-[#E5E7EB] rounded-2xl p-6">
          <h2 className="text-sm font-bold text-[#111827] mb-4">Flagged Opportunity Reports</h2>
          {(overviewData?.reports || []).length === 0 ? (
            <p className="text-xs text-[#64748B]">No flagged listings submitted.</p>
          ) : (
            <div className="divide-y divide-[#E5E7EB]">
              {(overviewData?.reports || []).map((r) => (
                <div key={r.id} className="py-3 flex items-center justify-between gap-4 text-xs">
                  <div>
                    <p className="font-bold text-[#111827]">
                      {r.opp_title} · <span className="text-[#DC2626]">{r.reason}</span> (
                      {r.status})
                    </p>
                    <p className="text-[#64748B]">{r.details}</p>
                  </div>
                  {r.status !== 'RESOLVED' && (
                    <button
                      type="button"
                      onClick={() => resolveReport(r.id)}
                      className="px-3 py-1.5 bg-[#16A34A] text-white font-semibold rounded-lg shrink-0"
                    >
                      Mark Resolved
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </DashboardLayout>
  );
}

// ============================================================================
// 5. ADMIN ANALYTICS & IMMUTABLE AUDIT LOGS (/admin/analytics)
// ============================================================================
export function AdminAnalyticsPage() {
  const { data } = useQuery({
    queryKey: ['admin-overview'],
    queryFn: () => apiFetch<AdminOverviewResponse>('/admin/overview')
  });

  const m = data?.metrics;
  const maxBar = Math.max(
    1,
    m?.totalJobs || 0,
    m?.totalScholarships || 0,
    m?.totalInternships || 0,
    m?.totalCertifications || 0
  );

  return (
    <DashboardLayout
      allowedRoles={['ADMIN', 'SUPER_ADMIN']}
      title="Platform Analytics & Security Audit Logs"
      subtitle="Category distribution, outbound portal engagement, and administrative audit records"
    >
      <div className="space-y-8">
        {m && (
          <div className="bg-white border border-[#E5E7EB] rounded-2xl p-6 space-y-4">
            <h2 className="text-sm font-bold text-[#111827]">
              Opportunity Distribution by Track
            </h2>
            <div className="space-y-3">
              {[
                { label: 'Scholarships & Fellowships', count: m.totalScholarships, color: '#4F46E5' },
                { label: 'International & Remote Jobs', count: m.totalJobs, color: '#0EA5E9' },
                { label: 'Free Certifications & Courses', count: m.totalCertifications, color: '#7C3AED' },
                { label: 'International Internships', count: m.totalInternships, color: '#16A34A' }
              ].map((row) => (
                <div key={row.label}>
                  <div className="flex justify-between text-xs mb-1">
                    <span className="font-medium text-[#111827]">{row.label}</span>
                    <span className="font-mono tabular-nums font-bold">{row.count}</span>
                  </div>
                  <div className="h-2.5 bg-[#F8FAFC] border border-[#E5E7EB] rounded-full overflow-hidden">
                    <div
                      className="h-full rounded-full"
                      style={{
                        width: `${Math.round((row.count / maxBar) * 100)}%`,
                        backgroundColor: row.color
                      }}
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="bg-white border border-[#E5E7EB] rounded-2xl overflow-hidden">
          <div className="px-6 py-4 border-b border-[#E5E7EB]">
            <h2 className="text-sm font-bold text-[#111827]">
              Permission-Checked Administrative Audit Log
            </h2>
          </div>
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-[#E5E7EB] bg-[#F8FAFC] text-[11px] font-bold text-[#64748B] uppercase">
                <th className="py-3 px-5">Timestamp</th>
                <th className="py-3 px-5">Actor</th>
                <th className="py-3 px-5">Action</th>
                <th className="py-3 px-5">Target</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E5E7EB] text-xs">
              {(data?.auditLogs || []).map((log) => (
                <tr key={log.id}>
                  <td className="py-3 px-5 font-mono tabular-nums text-[#64748B]">
                    {new Date(log.created_at).toLocaleString()}
                  </td>
                  <td className="py-3 px-5 font-semibold text-[#111827]">
                    {log.actor_name} ({log.actor_role})
                  </td>
                  <td className="py-3 px-5 font-mono text-[#4F46E5]">{log.action}</td>
                  <td className="py-3 px-5 font-mono text-[#64748B]">
                    {log.target_type}:{log.target_id}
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

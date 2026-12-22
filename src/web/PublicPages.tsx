import React, { useState, useEffect } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { BadgeCheck, ExternalLink, ArrowUpRight, CheckCircle2 } from 'lucide-react';
import type {
  CompanyRecord,
  OpportunityRecord,
  BlogGuideRecord
} from '../shared/types.ts';
import { apiFetch, syncDocumentMeta } from '../lib/api.ts';
import { OpportunityCard } from '../components/OpportunityCard.tsx';
import { MediaAsset } from '../components/MediaAsset.tsx';
import { useToast } from '../context/ToastContext.tsx';

export function CompaniesDirectoryPage() {
  useEffect(() => {
    syncDocumentMeta(
      'Verified International Employers & Institutions – Global Opportunity Hub',
      'Explore verified employers sponsoring visas and hiring international candidates directly.'
    );
  }, []);

  const { data, isLoading } = useQuery({
    queryKey: ['public-companies'],
    queryFn: () => apiFetch<{ companies: CompanyRecord[] }>('/companies')
  });

  return (
    <div className="max-w-[1200px] mx-auto px-6 py-12">
      <div className="mb-10">
        <p className="text-xs font-semibold text-[#4F46E5] mb-2">Verified Partner Directory</p>
        <h1 className="font-display text-3xl font-extrabold text-[#111827] mb-3">
          International Employers &amp; Research Organizations
        </h1>
        <p className="text-sm text-[#64748B] max-w-2xl">
          Every organization listed below has passed corporate domain and international recruitment verification.
        </p>
      </div>

      {isLoading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          {[1, 2].map((n) => (
            <div key={n} className="h-48 rounded-2xl bg-[#F8FAFC] animate-pulse" />
          ))}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          {(data?.companies || []).map((c) => (
            <Link
              key={c.id}
              to={`/companies/${c.slug}`}
              className="group bg-white border border-[#E5E7EB] hover:border-indigo-300 rounded-2xl p-6 transition-all flex flex-col justify-between"
            >
              <div>
                <div className="flex items-center justify-between gap-2 mb-2">
                  <div className="flex items-center gap-1.5">
                    <h2 className="text-lg font-bold text-[#111827] group-hover:text-[#4F46E5]">
                      {c.name}
                    </h2>
                    {c.isVerified && <BadgeCheck className="w-4 h-4 text-[#0EA5E9]" />}
                  </div>
                  <span className="font-mono tabular-nums text-xs text-[#64748B]">
                    {c.activeOpportunitiesCount || 0} active roles
                  </span>
                </div>
                <p className="text-xs text-[#64748B] mb-3">
                  {c.city}, {c.country} · {c.industry}
                </p>
                <p className="text-sm text-[#64748B] leading-relaxed">{c.description}</p>
              </div>
              <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#4F46E5] mt-5">
                <span>View Organization &amp; Open Roles</span>
                <ArrowUpRight className="w-3.5 h-3.5" />
              </span>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}

export function CompanyProfilePage() {
  const { slug } = useParams<{ slug: string }>();
  const { data, isLoading } = useQuery({
    queryKey: ['company-public', slug],
    queryFn: () =>
      apiFetch<{ company: CompanyRecord; opportunities: OpportunityRecord[] }>(
        `/companies/${slug}`
      ),
    enabled: Boolean(slug)
  });

  useEffect(() => {
    if (data?.company) {
      syncDocumentMeta(
        `${data.company.name} Careers & Open Roles – Global Opportunity Hub`,
        data.company.description.slice(0, 155)
      );
    }
  }, [data]);

  if (isLoading) {
    return <div className="max-w-[1120px] mx-auto px-6 py-14 h-64 animate-pulse" />;
  }

  if (!data?.company) {
    return (
      <div className="max-w-[960px] mx-auto px-6 py-20 text-center">
        <h1 className="text-xl font-bold text-[#111827]">Organization Not Found</h1>
      </div>
    );
  }

  const { company, opportunities } = data;

  return (
    <div className="max-w-[1120px] mx-auto px-6 py-12 space-y-12">
      <div className="bg-[#F8FAFC] border border-[#E5E7EB] rounded-2xl p-8">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-4">
          <div>
            <div className="flex items-center gap-2">
              <h1 className="font-display text-2xl sm:text-3xl font-extrabold text-[#111827]">
                {company.name}
              </h1>
              {company.isVerified && (
                <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#0EA5E9]">
                  <BadgeCheck className="w-4 h-4" />
                  <span>Verified</span>
                </span>
              )}
            </div>
            <p className="text-xs text-[#64748B] mt-1">
              {company.city}, {company.country} · {company.industry}
            </p>
          </div>
          <a
            href={company.website}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 px-4 py-2 bg-white border border-[#E5E7EB] rounded-lg text-xs font-semibold text-[#111827] hover:bg-[#F8FAFC] self-start"
          >
            <span>Official Website</span>
            <ExternalLink className="w-3.5 h-3.5" />
          </a>
        </div>
        <p className="text-sm text-[#111827] leading-relaxed max-w-3xl">{company.description}</p>
      </div>

      <div>
        <h2 className="font-display text-xl font-bold text-[#111827] mb-6">
          Active Published Opportunities ({opportunities.length})
        </h2>
        {opportunities.length === 0 ? (
          <p className="text-sm text-[#64748B]">No active public roles at this moment.</p>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            {opportunities.map((o) => (
              <OpportunityCard key={o.id} opportunity={o} />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export function GuidesDirectoryPage() {
  useEffect(() => {
    syncDocumentMeta(
      'Career Guides & Scholarship Playbooks – Global Opportunity Hub',
      'Authoritative editorial guides on winning fully funded scholarships, visa-sponsored engineering interviews, and global remote work.'
    );
  }, []);

  const { data, isLoading } = useQuery({
    queryKey: ['public-guides'],
    queryFn: () => apiFetch<{ guides: BlogGuideRecord[] }>('/guides')
  });

  return (
    <div className="max-w-[1200px] mx-auto px-6 py-12">
      <div className="mb-10 max-w-2xl">
        <p className="text-xs font-semibold text-[#4F46E5] mb-2">Editorial Knowledge Base</p>
        <h1 className="font-display text-3xl font-extrabold text-[#111827] mb-3">
          International Career &amp; Scholarship Playbooks
        </h1>
        <p className="text-sm text-[#64748B] leading-relaxed">
          Evidence-backed guides written by former academic fellowship panelists and international engineering leaders.
        </p>
      </div>

      {isLoading ? (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          {[1, 2, 3].map((n) => (
            <div key={n} className="h-72 rounded-2xl bg-[#F8FAFC] animate-pulse" />
          ))}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          {(data?.guides || []).map((g) => (
            <Link
              key={g.id}
              to={`/guides/${g.slug}`}
              className="group bg-white border border-[#E5E7EB] hover:border-indigo-300 rounded-2xl overflow-hidden flex flex-col transition-all"
            >
              <div className="aspect-[4/3] bg-[#F8FAFC] border-b border-[#E5E7EB] overflow-hidden">
                <MediaAsset
                  src={g.coverImage}
                  alt={g.title}
                  className="w-full h-full object-cover group-hover:scale-[1.02] transition-transform duration-200"
                />
              </div>
              <div className="p-6 flex-1 flex flex-col justify-between">
                <div>
                  <p className="text-xs text-[#64748B] mb-2">
                    {g.categoryName} · {g.readingTime} min read
                  </p>
                  <h2 className="text-base font-bold text-[#111827] group-hover:text-[#4F46E5] mb-2 leading-snug">
                    {g.title}
                  </h2>
                  <p className="text-xs text-[#64748B] leading-relaxed">{g.excerpt}</p>
                </div>
                <p className="text-xs font-medium text-[#111827] pt-4 mt-4 border-t border-[#E5E7EB]">
                  {g.authorName} · <span className="text-[#64748B]">{g.authorRole}</span>
                </p>
              </div>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}

export function GuideDetailPage() {
  const { slug } = useParams<{ slug: string }>();
  const { data, isLoading } = useQuery({
    queryKey: ['guide-detail', slug],
    queryFn: () => apiFetch<{ guide: BlogGuideRecord }>(`/guides/${slug}`),
    enabled: Boolean(slug)
  });

  useEffect(() => {
    if (data?.guide) {
      syncDocumentMeta(`${data.guide.title} – Global Opportunity Hub`, data.guide.excerpt);
    }
  }, [data]);

  if (isLoading) {
    return <div className="max-w-[820px] mx-auto px-6 py-16 h-64 animate-pulse" />;
  }

  if (!data?.guide) {
    return (
      <div className="max-w-[820px] mx-auto px-6 py-20 text-center">
        <h1 className="text-xl font-bold text-[#111827]">Guide Not Found</h1>
      </div>
    );
  }

  const g = data.guide;

  return (
    <article className="max-w-[820px] mx-auto px-6 py-12">
      <nav className="text-xs text-[#64748B] mb-4 flex items-center gap-2">
        <Link to="/" className="hover:text-[#111827]">
          Home
        </Link>
        <span>/</span>
        <Link to="/guides" className="hover:text-[#111827]">
          Career Guides
        </Link>
      </nav>

      <p className="text-xs text-[#4F46E5] font-semibold mb-2">
        {g.categoryName} · {g.readingTime} min read
      </p>
      <h1 className="font-display text-2xl sm:text-4xl font-extrabold text-[#111827] leading-tight mb-4">
        {g.title}
      </h1>
      <p className="text-xs text-[#64748B] mb-8">
        By <strong className="text-[#111827]">{g.authorName}</strong> ({g.authorRole}) · Published{' '}
        {new Date(g.publishedAt).toLocaleDateString('en-US', {
          month: 'long',
          day: 'numeric',
          year: 'numeric'
        })}
      </p>

      <div className="aspect-[16/9] rounded-2xl overflow-hidden border border-[#E5E7EB] mb-8">
        <MediaAsset src={g.coverImage} alt={g.title} className="w-full h-full object-cover" />
      </div>

      <div className="space-y-4 text-base text-[#111827] leading-relaxed whitespace-pre-line">
        {g.content}
      </div>

      <div className="mt-12 pt-8 border-t border-[#E5E7EB] flex items-center justify-between">
        <Link to="/guides" className="text-xs font-semibold text-[#4F46E5]">
          ← Back to All Guides
        </Link>
        <Link
          to="/opportunities"
          className="px-4 py-2 bg-[#4F46E5] text-white text-xs font-semibold rounded-lg"
        >
          Browse Active Opportunities
        </Link>
      </div>
    </article>
  );
}

export function AboutPage() {
  useEffect(() => {
    syncDocumentMeta(
      'About & Verification Methodology – Global Opportunity Hub',
      'Learn how Global Opportunity Hub audits international scholarships, fellowships, and visa-sponsored career opportunities.'
    );
  }, []);

  return (
    <div className="max-w-[920px] mx-auto px-6 py-14 space-y-8">
      <div>
        <p className="text-xs font-semibold text-[#4F46E5] mb-2">Institutional Governance</p>
        <h1 className="font-display text-3xl font-extrabold text-[#111827] mb-3">
          Built for Transparent Global Mobility
        </h1>
        <p className="text-base text-[#64748B] leading-relaxed">
          Global Opportunity Hub connects students, researchers, and professionals worldwide with audited international career roles, fully funded university scholarships, global internships, and open-access credentials.
        </p>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
        <div className="p-6 bg-[#F8FAFC] border border-[#E5E7EB] rounded-2xl">
          <h2 className="text-sm font-bold text-[#111827] mb-2">01. Zero Application Fees</h2>
          <p className="text-xs text-[#64748B] leading-relaxed">
            We strictly prohibit fraudulent placement agencies or pay-to-apply schemes. Every listing links to official institutional portals or verified direct employers.
          </p>
        </div>
        <div className="p-6 bg-[#F8FAFC] border border-[#E5E7EB] rounded-2xl">
          <h2 className="text-sm font-bold text-[#111827] mb-2">02. Hard Eligibility Clarity</h2>
          <p className="text-xs text-[#64748B] leading-relaxed">
            Degree requirements, minimum GPAs, and nationality restrictions are structured explicitly so candidates never waste months on ineligible dossiers.
          </p>
        </div>
        <div className="p-6 bg-[#F8FAFC] border border-[#E5E7EB] rounded-2xl">
          <h2 className="text-sm font-bold text-[#111827] mb-2">03. Strict Data Privacy</h2>
          <p className="text-xs text-[#64748B] leading-relaxed">
            Applicant CVs and supporting documents are never indexed publicly and remain accessible solely to the organizations you apply to.
          </p>
        </div>
      </div>
    </div>
  );
}

export function ContactPage() {
  const { showToast } = useToast();
  const [sent, setSent] = useState(false);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [message, setMessage] = useState('');

  useEffect(() => {
    syncDocumentMeta('Contact Editorial & Partnerships – Global Opportunity Hub');
  }, []);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setSent(true);
    showToast('Inquiry received by our editorial & university partnerships desk.', 'success');
  };

  return (
    <div className="max-w-[760px] mx-auto px-6 py-14">
      <p className="text-xs font-semibold text-[#4F46E5] mb-2">Editorial &amp; Institutional Desk</p>
      <h1 className="font-display text-3xl font-extrabold text-[#111827] mb-3">
        Contact Global Opportunity Hub
      </h1>
      <p className="text-sm text-[#64748B] mb-8">
        For university scholarship listings, employer verification inquiries, or data protection requests.
      </p>

      {sent ? (
        <div className="p-6 bg-emerald-50 border border-emerald-200 rounded-2xl flex items-center gap-3 text-sm font-medium text-[#16A34A]">
          <CheckCircle2 className="w-5 h-5 shrink-0" />
          <span>Thank you, {name}. Our editorial team responds within 1–2 business days.</span>
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="bg-white border border-[#E5E7EB] rounded-2xl p-6 space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold text-[#111827] mb-1.5">Full Name</label>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-full border border-[#E5E7EB] rounded-lg px-3.5 py-2.5 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#111827] mb-1.5">Email Address</label>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full border border-[#E5E7EB] rounded-lg px-3.5 py-2.5 text-sm"
              />
            </div>
          </div>
          <div>
            <label className="block text-xs font-semibold text-[#111827] mb-1.5">Message</label>
            <textarea
              required
              rows={4}
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              className="w-full border border-[#E5E7EB] rounded-xl p-3.5 text-sm"
            />
          </div>
          <button
            type="submit"
            className="px-5 py-2.5 bg-[#4F46E5] hover:bg-indigo-700 text-white text-xs font-semibold rounded-lg"
          >
            Send Inquiry
          </button>
        </form>
      )}
    </div>
  );
}

export function LegalPage({ type }: { type: 'privacy' | 'terms' }) {
  useEffect(() => {
    syncDocumentMeta(
      type === 'privacy'
        ? 'Privacy Policy & GDPR Controls – Global Opportunity Hub'
        : 'Terms of Service – Global Opportunity Hub'
    );
  }, [type]);

  return (
    <div className="max-w-[820px] mx-auto px-6 py-14 space-y-5">
      <h1 className="font-display text-3xl font-extrabold text-[#111827]">
        {type === 'privacy' ? 'Privacy Policy & Candidate Data Protection' : 'Terms of Service'}
      </h1>
      <p className="text-xs text-[#64748B]">Last Updated: November 2026</p>
      <div className="space-y-4 text-sm text-[#111827] leading-relaxed">
        {type === 'privacy' ? (
          <>
            <p>
              Global Opportunity Hub stores candidate profiles, Digital CV versions, and application documents under strict access controls. Private candidate CVs are never publicly accessible to search engines or unverified third parties.
            </p>
            <p>
              Authenticated applicants may adjust profile visibility, download a complete portable JSON export of their personal data, or delete their account at any time from their Profile Settings panel.
            </p>
          </>
        ) : (
          <>
            <p>
              Organizations publishing opportunities on Global Opportunity Hub warrant that all compensation figures, scholarship funding terms, and visa sponsorship representations are accurate and free of candidate application fees.
            </p>
            <p>
              Platform administrators audit listings continuously and reserve the right to suspend accounts or expire listings that violate accuracy standards.
            </p>
          </>
        )}
      </div>
    </div>
  );
}

import React, { useState, useEffect } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Search, SlidersHorizontal, X, ChevronLeft, ChevronRight } from 'lucide-react';
import {
  OPPORTUNITY_CATEGORIES,
  type OpportunityRecord,
  type PlatformStats
} from '../shared/types.ts';
import { apiFetch, syncDocumentMeta } from '../lib/api.ts';
import { OpportunityCard } from '../components/OpportunityCard.tsx';

interface DirectoryProps {
  presetCategory?: string;
}

export function OpportunityDirectoryPage({ presetCategory }: DirectoryProps) {
  const { categorySlug } = useParams<{ categorySlug: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);

  const activeCategorySlug = presetCategory || categorySlug || searchParams.get('category') || 'all';

  const categoryMeta =
    OPPORTUNITY_CATEGORIES.find((c) => c.slug === activeCategorySlug) ||
    (activeCategorySlug === 'jobs-group'
      ? {
          slug: 'jobs-group',
          label: 'International & Remote Jobs',
          shortLabel: 'Jobs',
          description:
            'Explore verified visa-sponsored international positions and global remote engineering, research, and operations roles.',
          seoTitle: 'International & Remote Jobs Worldwide – Global Opportunity Hub',
          seoDescription:
            'Browse verified international and remote jobs with relocation packages and salary transparency.'
        }
      : activeCategorySlug === 'scholarships-group'
      ? {
          slug: 'scholarships-group',
          label: 'International Scholarships & Fellowships',
          shortLabel: 'Scholarships',
          description:
            'Discover fully funded undergraduate, Master’s, PhD scholarships, exchange grants, and visiting fellowships.',
          seoTitle: 'Fully Funded International Scholarships & Fellowships – Global Opportunity Hub',
          seoDescription:
            'Search verified fully funded scholarships, doctoral contracts, and international fellowships.'
        }
      : activeCategorySlug === 'certifications-group'
      ? {
          slug: 'certifications-group',
          label: 'Free Certifications, Courses & Training',
          shortLabel: 'Certifications',
          description:
            'Earn recognized university certificates, complete open courses, and join sponsored technical residencies at zero tuition cost.',
          seoTitle: 'Free Online Certifications & Professional Courses – Global Opportunity Hub',
          seoDescription:
            'Access free verified online certifications, university curricula, and technical training residencies.'
        }
      : OPPORTUNITY_CATEGORIES[0]);

  const qParam = searchParams.get('q') || '';
  const country = searchParams.get('country') || 'ALL';
  const workMode = searchParams.get('workMode') || 'ALL';
  const fundingType = searchParams.get('fundingType') || 'ALL';
  const degree = searchParams.get('degree') || 'ALL';
  const deadlineWindow = searchParams.get('deadlineWindow') || 'ALL';
  const noExperience = searchParams.get('noExperience') === 'true';
  const includeExpired = searchParams.get('includeExpired') === 'true';
  const sort = searchParams.get('sort') || 'latest';
  const page = Math.max(1, Number(searchParams.get('page') || 1));

  const [searchInput, setSearchInput] = useState(qParam);

  useEffect(() => {
    setSearchInput(qParam);
  }, [qParam]);

  // Debounced URL synchronization for keyword search
  useEffect(() => {
    const timer = setTimeout(() => {
      if (searchInput !== qParam) {
        const next = new URLSearchParams(searchParams);
        if (searchInput.trim()) next.set('q', searchInput.trim());
        else next.delete('q');
        next.set('page', '1');
        setSearchParams(next, { replace: true });
      }
    }, 280);
    return () => clearTimeout(timer);
  }, [searchInput, qParam, searchParams, setSearchParams]);

  useEffect(() => {
    syncDocumentMeta(categoryMeta.seoTitle, categoryMeta.seoDescription);
  }, [categoryMeta.seoTitle, categoryMeta.seoDescription]);

  const updateParam = (key: string, value: string) => {
    const next = new URLSearchParams(searchParams);
    if (!value || value === 'ALL' || value === 'false') {
      next.delete(key);
    } else {
      next.set(key, value);
    }
    if (key !== 'page') next.set('page', '1');
    setSearchParams(next);
  };

  const resetAllFilters = () => {
    setSearchInput('');
    setSearchParams(new URLSearchParams());
  };

  const apiQueryString = new URLSearchParams({
    category: activeCategorySlug,
    ...(qParam ? { q: qParam } : {}),
    ...(country !== 'ALL' ? { country } : {}),
    ...(workMode !== 'ALL' ? { workMode } : {}),
    ...(fundingType !== 'ALL' ? { fundingType } : {}),
    ...(degree !== 'ALL' ? { degree } : {}),
    ...(deadlineWindow !== 'ALL' ? { deadlineWindow } : {}),
    ...(noExperience ? { noExperience: 'true' } : {}),
    ...(includeExpired ? { includeExpired: 'true' } : {}),
    sort,
    page: String(page),
    limit: '9'
  }).toString();

  const { data, isLoading } = useQuery({
    queryKey: ['directory-opportunities', apiQueryString],
    queryFn: () =>
      apiFetch<{
        items: OpportunityRecord[];
        total: number;
        page: number;
        totalPages: number;
      }>(`/opportunities?${apiQueryString}`)
  });

  const { data: stats } = useQuery({
    queryKey: ['public-stats'],
    queryFn: () => apiFetch<PlatformStats>('/stats')
  });

  const countries = stats?.countryCounts.map((c) => c.country) || [
    'Germany',
    'Switzerland',
    'Canada',
    'Sweden',
    'United Kingdom',
    'United States',
    'Japan',
    'Austria',
    'Singapore'
  ];

  const filterControls = (
    <div className="space-y-6">
      <div>
        <p className="text-xs font-bold text-slate-800 flex items-center gap-2 mb-2">
          <span>🌍</span>
          <span>Destination Country</span>
        </p>
        <select
          value={country}
          onChange={(e) => updateParam('country', e.target.value)}
          className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3.5 py-2.5 text-xs font-medium text-slate-700 focus:outline-none cursor-pointer"
        >
          <option value="ALL">All Countries</option>
          {countries.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
      </div>

      <div>
        <p className="text-xs font-bold text-slate-800 flex items-center gap-2 mb-2">
          <span>💰</span>
          <span>Funding &amp; Compensation</span>
        </p>
        <select
          value={fundingType}
          onChange={(e) => updateParam('fundingType', e.target.value)}
          className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3.5 py-2.5 text-xs font-medium text-slate-700 focus:outline-none cursor-pointer"
        >
          <option value="ALL">All Funding Types</option>
          <option value="FULLY_FUNDED">Fully Funded</option>
          <option value="PAID_SALARY">Paid Salary</option>
          <option value="PAID_STIPEND">Paid Stipend</option>
          <option value="FREE_ACCESS">100% Free Access</option>
          <option value="PARTIALLY_FUNDED">Partially Funded</option>
        </select>
      </div>

      <div>
        <p className="text-xs font-bold text-slate-800 flex items-center gap-2 mb-2">
          <span>💼</span>
          <span>Work / Study Format</span>
        </p>
        <select
          value={workMode}
          onChange={(e) => updateParam('workMode', e.target.value)}
          className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3.5 py-2.5 text-xs font-medium text-slate-700 focus:outline-none cursor-pointer"
        >
          <option value="ALL">All Formats</option>
          <option value="ON_SITE">On-site / Relocation</option>
          <option value="REMOTE">100% Remote</option>
          <option value="HYBRID">Hybrid</option>
        </select>
      </div>

      <div>
        <p className="text-xs font-bold text-slate-800 flex items-center gap-2 mb-2">
          <span>🎓</span>
          <span>Degree Eligibility</span>
        </p>
        <select
          value={degree}
          onChange={(e) => updateParam('degree', e.target.value)}
          className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3.5 py-2.5 text-xs font-medium text-slate-700 focus:outline-none cursor-pointer"
        >
          <option value="ALL">Any Degree Level</option>
          <option value="HIGH_SCHOOL">High School / Secondary</option>
          <option value="BACHELORS">Bachelor&apos;s Eligible</option>
          <option value="MASTERS">Master&apos;s Eligible</option>
          <option value="PHD">Doctoral / PhD</option>
        </select>
      </div>

      <div>
        <p className="text-xs font-bold text-slate-800 flex items-center gap-2 mb-2">
          <span>🕒</span>
          <span>Application Deadline Window</span>
        </p>
        <select
          value={deadlineWindow}
          onChange={(e) => updateParam('deadlineWindow', e.target.value)}
          className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3.5 py-2.5 text-xs font-medium text-slate-700 focus:outline-none cursor-pointer"
        >
          <option value="ALL">All Upcoming Deadlines</option>
          <option value="30d">Closing within 30 days</option>
          <option value="90d">Closing within 90 days</option>
        </select>
      </div>

      <div className="pt-3 space-y-3 border-t border-slate-100">
        <label className="flex items-center gap-2.5 text-xs font-medium text-slate-700 cursor-pointer">
          <input
            type="checkbox"
            checked={noExperience}
            onChange={(e) => updateParam('noExperience', String(e.target.checked))}
            className="w-4 h-4 rounded text-[#1E293B] border-slate-300 focus:ring-slate-400"
          />
          <span>No prior work experience required</span>
        </label>

        <label className="flex items-center gap-2.5 text-xs font-medium text-slate-500 cursor-pointer">
          <input
            type="checkbox"
            checked={includeExpired}
            onChange={(e) => updateParam('includeExpired', String(e.target.checked))}
            className="w-4 h-4 rounded text-[#1E293B] border-slate-300 focus:ring-slate-400"
          />
          <span>Show archived / closed cohorts</span>
        </label>
      </div>

      <button
        type="button"
        onClick={resetAllFilters}
        className="w-full py-2.5 px-4 text-xs font-semibold text-[#EA580C] hover:bg-orange-50 rounded-full transition-colors border border-orange-200"
      >
        Clear all filters
      </button>
    </div>
  );

  return (
    <div className="bg-[#FAFBFD] min-h-screen">
      {/* Directory Header */}
      <section className="bg-white border-b border-slate-200 py-10 lg:py-12 bg-[radial-gradient(ellipse_70%_50%_at_20%_-10%,rgba(219,234,254,0.4),rgba(255,255,255,0))]">
        <div className="max-w-7xl mx-auto px-6">
          <nav aria-label="Breadcrumb" className="text-xs text-slate-400 mb-3 flex items-center gap-2">
            <Link to="/" className="hover:text-slate-900 transition">
              Home
            </Link>
            <span>/</span>
            <span className="text-slate-800 font-semibold">{categoryMeta.label}</span>
          </nav>

          <h1 className="text-3xl sm:text-4xl font-extrabold text-[#0F172A] tracking-tight mb-3">
            {categoryMeta.label}
          </h1>
          <p className="text-sm sm:text-base text-slate-500 max-w-2xl leading-relaxed">
            {categoryMeta.description}
          </p>

          {/* Search & Sort Bar in unified pill style */}
          <div className="mt-8 flex flex-col sm:flex-row gap-3">
            <div className="flex-1 flex items-center gap-3 bg-white border border-slate-200 rounded-full px-5 py-3 shadow-xs">
              <Search className="w-4 h-4 text-slate-400 shrink-0" />
              <input
                type="text"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="Filter by keyword, university, employer, city, or field..."
                aria-label="Search opportunities"
                className="w-full text-sm text-[#0F172A] placeholder:text-slate-400 focus:outline-none bg-transparent"
              />
              {searchInput && (
                <button
                  type="button"
                  onClick={() => setSearchInput('')}
                  aria-label="Clear search"
                  className="text-slate-400 hover:text-slate-800"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>

            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={() => setMobileFiltersOpen(true)}
                className="lg:hidden inline-flex items-center gap-2 bg-white border border-slate-200 rounded-full px-5 py-3 text-xs font-semibold text-slate-800 shadow-xs"
              >
                <SlidersHorizontal className="w-4 h-4" />
                <span>Filters</span>
              </button>

              <select
                value={sort}
                onChange={(e) => updateParam('sort', e.target.value)}
                aria-label="Sort results"
                className="bg-white border border-slate-200 rounded-full px-5 py-3 text-xs font-semibold text-slate-800 shadow-xs focus:outline-none cursor-pointer"
              >
                <option value="latest">Sort: Latest Published</option>
                <option value="deadline">Sort: Soonest Deadline</option>
                <option value="popular">Sort: Most Viewed</option>
              </select>
            </div>
          </div>
        </div>
      </section>

      {/* Main Directory Grid */}
      <section className="max-w-7xl mx-auto px-6 py-10">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
          {/* Desktop Sidebar Filters */}
          <aside className="hidden lg:block lg:col-span-3 bg-white border border-slate-200/90 rounded-3xl p-6 shadow-sm sticky top-24">
            <h2 className="text-sm font-bold text-[#0F172A] mb-5">Refine Opportunities</h2>
            {filterControls}
          </aside>

          {/* Results Column */}
          <div className="lg:col-span-9">
            <div className="flex items-center justify-between mb-5 text-xs text-[#64748B]">
              <p>
                Showing{' '}
                <span className="font-mono tabular-nums font-semibold text-[#111827]">
                  {data?.items.length ?? 0}
                </span>{' '}
                of{' '}
                <span className="font-mono tabular-nums font-semibold text-[#111827]">
                  {data?.total ?? 0}
                </span>{' '}
                verified listings
              </p>
            </div>

            {isLoading ? (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                {[1, 2, 3, 4].map((n) => (
                  <div
                    key={n}
                    className="h-64 rounded-2xl bg-[#F8FAFC] border border-[#E5E7EB] animate-pulse"
                  />
                ))}
              </div>
            ) : data && data.items.length > 0 ? (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                {data.items.map((opp) => (
                  <OpportunityCard key={opp.id} opportunity={opp} />
                ))}
              </div>
            ) : (
              <div className="bg-[#F8FAFC] border border-[#E5E7EB] rounded-2xl p-12 text-center">
                <h3 className="text-base font-bold text-[#111827] mb-2">
                  No opportunities match your exact filter combination
                </h3>
                <p className="text-sm text-[#64748B] max-w-md mx-auto mb-5">
                  Try clearing destination or funding filters to inspect broader international pathways.
                </p>
                <button
                  type="button"
                  onClick={resetAllFilters}
                  className="px-4 py-2 bg-[#4F46E5] text-white text-xs font-semibold rounded-lg"
                >
                  Clear All Filters
                </button>
              </div>
            )}

            {/* Pagination */}
            {data && data.totalPages > 1 && (
              <div className="flex items-center justify-between mt-10 pt-6 border-t border-[#E5E7EB]">
                <button
                  type="button"
                  disabled={page <= 1}
                  onClick={() => updateParam('page', String(page - 1))}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold border border-[#E5E7EB] rounded-lg disabled:opacity-40 hover:bg-[#F8FAFC]"
                >
                  <ChevronLeft className="w-4 h-4" />
                  <span>Previous</span>
                </button>
                <span className="text-xs text-[#64748B] font-mono tabular-nums">
                  Page {data.page} of {data.totalPages}
                </span>
                <button
                  type="button"
                  disabled={page >= data.totalPages}
                  onClick={() => updateParam('page', String(page + 1))}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold border border-[#E5E7EB] rounded-lg disabled:opacity-40 hover:bg-[#F8FAFC]"
                >
                  <span>Next</span>
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>
            )}

            {/* Related Pathways & Crawlability Links */}
            <div className="mt-14 pt-10 border-t border-[#E5E7EB]">
              <h2 className="text-base font-bold text-[#111827] mb-4">
                Explore Related Opportunity Pathways
              </h2>
              <div className="flex flex-wrap gap-2">
                {OPPORTUNITY_CATEGORIES.filter(
                  (c) => c.slug !== 'all' && c.slug !== activeCategorySlug
                )
                  .slice(0, 7)
                  .map((c) => (
                    <Link
                      key={c.slug}
                      to={`/categories/${c.slug}`}
                      className="px-3.5 py-2 text-xs font-medium text-[#111827] bg-[#F8FAFC] hover:bg-indigo-50 hover:text-[#4F46E5] border border-[#E5E7EB] rounded-lg transition-colors"
                    >
                      {c.label}
                    </Link>
                  ))}
              </div>
            </div>

            {/* Authoritative GEO FAQ Section */}
            <div className="mt-12 pt-10 border-t border-[#E5E7EB] space-y-4">
              <h2 className="text-base font-bold text-[#111827]">
                Frequently Asked Questions — {categoryMeta.shortLabel}
              </h2>
              <div className="divide-y divide-[#E5E7EB] border-t border-b border-[#E5E7EB]">
                <details className="py-4 group">
                  <summary className="text-sm font-semibold text-[#111827] cursor-pointer list-none flex items-center justify-between">
                    <span>How are listings on Global Opportunity Hub verified?</span>
                    <span className="text-[#64748B] text-xs group-open:rotate-45 transition-transform">+</span>
                  </summary>
                  <p className="text-xs text-[#64748B] leading-relaxed mt-2">
                    Every university scholarship, fellowship, and direct employer role undergoes domain and funding verification prior to publication. Expired opportunities are automatically marked closed and removed from active search sitemaps.
                  </p>
                </details>
                <details className="py-4 group">
                  <summary className="text-sm font-semibold text-[#111827] cursor-pointer list-none flex items-center justify-between">
                    <span>What is the difference between Internal and External applications?</span>
                    <span className="text-[#64748B] text-xs group-open:rotate-45 transition-transform">+</span>
                  </summary>
                  <p className="text-xs text-[#64748B] leading-relaxed mt-2">
                    Verified partner employers accept internal applications directly using your Digital CV on Global Opportunity Hub with live status tracking. University and government scholarships redirect safely to the official institutional portal.
                  </p>
                </details>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Mobile Filter Drawer */}
      {mobileFiltersOpen && (
        <div className="fixed inset-0 z-50 bg-black/40 flex justify-end lg:hidden">
          <div className="w-full max-w-xs bg-white h-full p-6 overflow-y-auto">
            <div className="flex items-center justify-between pb-4 mb-4 border-b border-[#E5E7EB]">
              <h3 className="text-base font-bold text-[#111827]">Filter Opportunities</h3>
              <button
                type="button"
                onClick={() => setMobileFiltersOpen(false)}
                className="p-1.5 rounded-lg hover:bg-[#F8FAFC]"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            {filterControls}
          </div>
        </div>
      )}
    </div>
  );
}

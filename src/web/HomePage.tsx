import React, { useState, useEffect, useMemo } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  MapPin,
  ArrowRight,
  Globe2,
  ChevronDown,
  Sparkles,
  Briefcase,
  CheckCircle2
} from 'lucide-react';
import {
  type OpportunityRecord,
  type PlatformStats,
  type CompanyRecord,
  type BlogGuideRecord
} from '../shared/types.ts';
import { apiFetch, syncDocumentMeta } from '../lib/api.ts';
import { OpportunityCard } from '../components/OpportunityCard.tsx';
import { SearchAutocomplete } from '../components/SearchAutocomplete.tsx';
import { SearchTargetCombobox } from '../components/SearchTargetCombobox.tsx';
import { ThreeGlobalGlobe } from '../components/ThreeGlobalGlobe.tsx';
import { HeroImageSlider } from '../components/HeroImageSlider.tsx';
import { MediaAsset } from '../components/MediaAsset.tsx';
import { HomeDiscoverySections } from './HomeDiscoverySections.tsx';

export function HomePage() {
  const navigate = useNavigate();

  // Search Bar State matching screenshot
  const [keyword, setKeyword] = useState('');
  const [locationInput, setLocationInput] = useState('');
  const [searchTarget, setSearchTarget] = useState('all');
  const [isSearchMenuOpen, setIsSearchMenuOpen] = useState(false);

  // Filter Sidebar State matching screenshot
  const [selectedJobTypes, setSelectedJobTypes] = useState<string[]>([]);
  const [selectedExpLevels, setSelectedExpLevels] = useState<string[]>([]);
  const [selectedCountry, setSelectedCountry] = useState('ALL');
  const [sortBy, setSortBy] = useState<'latest' | 'salary' | 'views'>('latest');

  // 3D Globe Viewer Toggle
  const [show3DGlobe, setShow3DGlobe] = useState(false);

  useEffect(() => {
    syncDocumentMeta(
      'Worker Vibes – Find Your Next International Opportunity',
      'Explore thousands of verified international jobs, remote positions, fully funded scholarships, internships and certifications.'
    );
  }, []);

  const { data: stats } = useQuery({
    queryKey: ['public-stats'],
    queryFn: () => apiFetch<PlatformStats>('/stats')
  });

  const { data: opportunitiesData, isLoading: opportunitiesLoading } = useQuery({
    queryKey: ['home-opportunities', sortBy],
    queryFn: () =>
      apiFetch<{ items: OpportunityRecord[]; total: number }>(
        `/opportunities?limit=24&sort=${sortBy}`
      )
  });

  const { data: featuredData } = useQuery({
    queryKey: ['home-featured-opportunities'],
    queryFn: () =>
      apiFetch<{ items: OpportunityRecord[]; total: number }>(
        '/opportunities?featured=true&limit=4&sort=latest'
      )
  });

  const { data: closingSoonData } = useQuery({
    queryKey: ['home-closing-soon-opportunities'],
    queryFn: () =>
      apiFetch<{ items: OpportunityRecord[]; total: number }>(
      '/opportunities?deadlineWindow=90d&limit=4&sort=deadline'
      )
  });

  const { data: companiesData } = useQuery({
    queryKey: ['public-companies'],
    queryFn: () => apiFetch<{ companies: CompanyRecord[] }>('/companies')
  });

  const { data: guidesData } = useQuery({
    queryKey: ['public-guides'],
    queryFn: () => apiFetch<{ guides: BlogGuideRecord[] }>('/guides')
  });

  const toggleJobType = (typeId: string) => {
    setSelectedJobTypes((prev) =>
      prev.includes(typeId) ? prev.filter((t) => t !== typeId) : [...prev, typeId]
    );
  };

  const toggleExpLevel = (levelId: string) => {
    setSelectedExpLevels((prev) =>
      prev.includes(levelId) ? prev.filter((l) => l !== levelId) : [...prev, levelId]
    );
  };

  const handleClearAll = () => {
    setSelectedJobTypes([]);
    setSelectedExpLevels([]);
    setSelectedCountry('ALL');
    setKeyword('');
    setLocationInput('');
    setSearchTarget('all');
  };

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const params = new URLSearchParams();
    if (keyword.trim()) params.set('q', keyword.trim());
    if (locationInput.trim()) params.set('country', locationInput.trim());
    const qs = params.toString();
    const query = qs ? `?${qs}` : '';
    if (searchTarget === 'all') {
      navigate(`/search${query}`);
    } else if (searchTarget === 'jobs') {
      navigate(`/jobs${query}`);
    } else if (searchTarget === 'projects') {
      navigate(`/paid-projects${query}`);
    } else {
      navigate(`/categories/${encodeURIComponent(searchTarget.slice('category:'.length))}${query}`);
    }
  };

  // Client-side instant filtering on top of loaded items for immediate feedback
  const filteredOpportunities = useMemo(() => {
    let list = opportunitiesData?.items || [];

    // Filter by keyword
    if (keyword.trim()) {
      const q = keyword.toLowerCase().trim();
      list = list.filter(
        (item) =>
          item.title.toLowerCase().includes(q) ||
          item.organizationName.toLowerCase().includes(q) ||
          item.tags?.some((t) => t.toLowerCase().includes(q)) ||
          item.skills?.some((s) => s.toLowerCase().includes(q))
      );
    }

    // Filter by location
    if (locationInput.trim()) {
      const loc = locationInput.toLowerCase().trim();
      list = list.filter(
        (item) =>
          item.country.toLowerCase().includes(loc) ||
          item.city.toLowerCase().includes(loc) ||
          (loc.includes('remote') && item.workMode === 'REMOTE')
      );
    }

    // Filter by Category
    if (searchTarget.startsWith('category:')) {
      const categorySlug = searchTarget.slice('category:'.length);
      list = list.filter((item) => item.categorySlug === categorySlug);
    }

    // Filter by Job Types
    if (selectedJobTypes.length > 0) {
      list = list.filter((item) => {
        if (selectedJobTypes.includes('remote') && item.workMode === 'REMOTE') return true;
        if (selectedJobTypes.includes('hybrid') && item.workMode === 'HYBRID') return true;
        if (selectedJobTypes.includes('full-time') && item.workMode !== 'REMOTE') return true;
        if (selectedJobTypes.includes('internship') && item.type.includes('INTERNSHIP')) return true;
        if (selectedJobTypes.includes('scholarship') && item.type.includes('SCHOLARSHIP')) return true;
        if (selectedJobTypes.includes('certification') && item.type.includes('CERTIFICATION')) return true;
        return false;
      });
    }

    // Filter by Experience Level
    if (selectedExpLevels.length > 0) {
      list = list.filter((item) => {
        if (selectedExpLevels.includes('entry') && item.minExperienceYears <= 1) return true;
        if (selectedExpLevels.includes('mid') && item.minExperienceYears >= 2 && item.minExperienceYears <= 4) return true;
        if (selectedExpLevels.includes('senior') && item.minExperienceYears >= 3) return true;
        if (selectedExpLevels.includes('student') && (item.type.includes('INTERNSHIP') || item.type.includes('SCHOLARSHIP'))) return true;
        return false;
      });
    }

    // Filter by Country
    if (selectedCountry !== 'ALL') {
      list = list.filter((item) => item.country.toLowerCase() === selectedCountry.toLowerCase());
    }

    return list;
  }, [
    opportunitiesData,
    keyword,
    locationInput,
    searchTarget,
    selectedJobTypes,
    selectedExpLevels,
    selectedCountry
  ]);

  return (
    <div className="bg-[#FAFBFD] min-h-screen">
      {/* 1. HERO SECTION WITH IMAGE SLIDER IN BACKGROUND */}
      <section className={`hero-stage relative px-6 pb-20 pt-14 sm:pb-24 sm:pt-20 ${isSearchMenuOpen ? 'z-20' : ''}`}>
        <div className="hero-background-layer absolute inset-0">
          <HeroImageSlider />
          <div className="hero-depth-orbit" aria-hidden="true" />
        </div>
        <div className="hero-content relative z-10 mx-auto max-w-7xl text-center">
          <div className="hero-eyebrow mx-auto mb-5">
            <Globe2 className="h-4 w-4 text-teal-700" />
            <span>Global careers, without borders</span>
            <span className="hero-eyebrow-sparkle"><Sparkles className="h-3.5 w-3.5" /></span>
          </div>

          <h1 className="hero-title mx-auto max-w-5xl text-4xl font-extrabold leading-[1.08] tracking-tight text-[#0F172A] sm:text-5xl lg:text-[68px]">
            Find your next <span>opportunity</span>
          </h1>

          <p className="mx-auto mt-5 max-w-2xl text-base leading-relaxed text-slate-600 sm:text-lg">
            Explore thousands of jobs from top companies. Find the role, scholarship, or global experience that moves you forward.
          </p>

          <div className="hero-search-stage mx-auto mt-16 max-w-6xl">
            <div className="hero-search-aura" aria-hidden="true" />
            <div className="hero-search-float hero-search-float-left" aria-hidden="true">
              <span className="hero-float-icon"><CheckCircle2 className="h-4 w-4" /></span>
              <span><strong>Verified</strong><small>opportunities</small></span>
            </div>
            <div className="hero-search-float hero-search-float-right" aria-hidden="true">
              <span className="hero-float-icon hero-float-icon-blue"><Globe2 className="h-4 w-4" /></span>
              <span><strong>Worldwide</strong><small>your next destination</small></span>
            </div>
            <form
            onSubmit={handleSearchSubmit}
            className="hero-search-form relative flex flex-col items-center gap-2 rounded-[2rem] border border-white/90 bg-white/95 p-3 shadow-[0_22px_60px_-24px_rgba(15,35,60,0.34),0_5px_16px_rgba(15,23,42,0.07)] backdrop-blur-xl transition-all duration-300 focus-within:border-teal-200 focus-within:shadow-[0_28px_70px_-24px_rgba(13,148,136,0.32),0_5px_16px_rgba(15,23,42,0.07)] md:flex-row md:rounded-full md:p-2.5"
          >
            {/* Slot 1: Job title or keyword */}
            <div className="flex-1 w-full min-w-0 px-5 py-2.5">
              <SearchAutocomplete
                scope="opportunities"
                value={keyword}
                onChange={setKeyword}
                placeholder="Job title or keyword"
                ariaLabel="Job title or keyword"
                inputClassName="w-full min-w-0 text-sm text-[#0F172A] placeholder:text-slate-400 bg-transparent focus:outline-none font-medium"
              />
            </div>

            {/* Vertical Divider */}
            <div className="hidden md:block w-px h-8 bg-slate-200" />

            {/* Slot 2: City or remote */}
            <div className="flex-1 flex items-center gap-3 px-5 py-2.5 w-full">
              <MapPin className="w-5 h-5 text-red-500 shrink-0" />
              <input
                type="text"
                value={locationInput}
                onChange={(e) => setLocationInput(e.target.value)}
                placeholder="City or remote"
                aria-label="City or remote"
                className="w-full text-sm text-[#0F172A] placeholder:text-slate-400 bg-transparent focus:outline-none font-medium"
              />
            </div>

            {/* Vertical Divider */}
            <div className="hidden md:block w-px h-8 bg-slate-200" />

            {/* Slot 3: Search type and category */}
            <div className="flex-1 flex items-center gap-3 px-5 py-2.5 w-full">
              <SearchTargetCombobox
                value={searchTarget}
                onChange={setSearchTarget}
                onOpenChange={setIsSearchMenuOpen}
              />
            </div>

            {/* Slot 4: Dark navy solid pill Search button */}
            <button
              type="submit"
              className="hero-search-button flex w-full shrink-0 cursor-pointer items-center justify-center gap-2 rounded-full bg-[#102d3a] px-9 py-3.5 text-sm font-semibold text-white shadow-[0_8px_18px_-8px_rgba(15,45,58,0.7)] transition-all duration-200 hover:-translate-y-0.5 hover:bg-[#0b222d] md:w-auto"
            >
              Search
              <ArrowRight className="h-4 w-4" />
            </button>
            </form>
          </div>

          <div className="hero-discovery-links mx-auto mt-7 flex max-w-5xl flex-col items-center justify-between gap-4 text-sm sm:flex-row">
            <div className="flex flex-wrap items-center justify-center gap-2.5 text-slate-500">
              <span className="font-semibold text-slate-700">Popular searches</span>
              <button
                type="button"
                onClick={() => setKeyword('Frontend')}
                className="hero-search-chip"
              >
                Frontend
              </button>
              <button
                type="button"
                onClick={() => setKeyword('Product Designer')}
                className="hero-search-chip"
              >
                Product Designer
              </button>
              <button
                type="button"
                onClick={() => setKeyword('Remote')}
                className="hero-search-chip"
              >
                Remote
              </button>
              <button
                type="button"
                onClick={() => setSearchTarget('category:fully-funded-scholarships')}
                className="hero-search-chip"
              >
                Scholarships
              </button>
            </div>

            <button
              type="button"
              onClick={() => setShow3DGlobe((prev) => !prev)}
              className="hero-globe-link inline-flex items-center gap-2 rounded-full px-4 py-2 font-semibold text-indigo-700 transition hover:text-indigo-900"
            >
              <Globe2 className="h-4 w-4" />
              <span>{show3DGlobe ? 'Hide 3D Global Map' : 'Explore 3D Talent Globe'}</span>
            </button>
          </div>
        </div>
      </section>

      {/* OPTIONAL INTERACTIVE 3D WEBGL GLOBE PANEL (TOGGLEABLE) */}
      {show3DGlobe && (
        <section className="max-w-7xl mx-auto px-6 mb-8 transition-all duration-300">
          <div className="bg-white rounded-3xl p-6 border border-slate-200/90 shadow-md">
            <div className="flex items-center justify-between mb-4 pb-3 border-b border-slate-100">
              <div className="flex items-center gap-2">
                <Globe2 className="w-5 h-5 text-indigo-600" />
                <h2 className="font-bold text-slate-900 text-base">
                  Interactive 3D Talent Flight Corridors
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setShow3DGlobe(false)}
                className="text-xs font-semibold text-slate-500 hover:text-slate-800"
              >
                Close Map ✕
              </button>
            </div>
            <div className="h-[420px] rounded-2xl overflow-hidden bg-slate-900/5">
              <ThreeGlobalGlobe
                onSelectHub={(hub) => {
                  setLocationInput(hub.name);
                }}
              />
            </div>
          </div>
        </section>
      )}

      <HomeDiscoverySections
        stats={stats}
        latest={opportunitiesData?.items.slice(0, 4) || []}
        featured={featuredData?.items || []}
        closingSoon={closingSoonData?.items || []}
      />

      {/* 2. MAIN SPLIT LAYOUT MATCHING SCREENSHOT */}
      <section className="max-w-7xl mx-auto px-6 py-6 pb-24">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
          {/* LEFT COLUMN: FILTER SIDEBAR CARD MATCHING SCREENSHOT */}
          <aside className="lg:col-span-3 bg-white rounded-3xl p-6 border border-slate-200/90 shadow-[0_2px_12px_-4px_rgba(0,0,0,0.03)] sticky top-24">
            {/* Filter Header with Clear All */}
            <div className="flex items-center justify-between pb-4 border-b border-slate-100 mb-6">
              <h2 className="font-bold text-[#0F172A] text-base">Filter jobs</h2>
              <button
                type="button"
                onClick={handleClearAll}
                className="text-xs font-semibold text-[#EA580C] hover:text-orange-600 transition cursor-pointer"
              >
                Clear all
              </button>
            </div>

            {/* Section 1: Job type */}
            <div className="mb-7">
              <p className="text-xs font-bold text-[#0F172A] flex items-center gap-2 mb-3.5">
                <Briefcase className="h-4 w-4 text-slate-500" />
                <span>Job type</span>
              </p>
              <div className="space-y-3">
                {[
                  { id: 'full-time', label: 'Full-time' },
                  { id: 'part-time', label: 'Part-time' },
                  { id: 'remote', label: 'Remote' },
                  { id: 'hybrid', label: 'Hybrid' },
                  { id: 'internship', label: 'Internship' },
                  { id: 'scholarship', label: 'Scholarship' },
                  { id: 'certification', label: 'Free Certificate' }
                ].map((item) => (
                  <label
                    key={item.id}
                    className="flex items-center text-xs text-slate-600 hover:text-slate-900 cursor-pointer group select-none"
                  >
                    <div className="flex items-center gap-2.5">
                      <input
                        type="checkbox"
                        checked={selectedJobTypes.includes(item.id)}
                        onChange={() => toggleJobType(item.id)}
                        className="w-4 h-4 rounded text-[#1E293B] border-slate-300 focus:ring-slate-400 cursor-pointer"
                      />
                      <span className="font-medium group-hover:text-slate-900 transition">
                        {item.label}
                      </span>
                    </div>
                  </label>
                ))}
              </div>
            </div>

            {/* Section 2: Experience level */}
            <div className="mb-7 pt-5 border-t border-slate-100">
              <p className="text-xs font-bold text-[#0F172A] flex items-center gap-2 mb-3.5">
                <Briefcase className="h-4 w-4 text-slate-500" />
                <span>Experience level</span>
              </p>
              <div className="space-y-3">
                {[
                  { id: 'entry', label: 'Entry level' },
                  { id: 'mid', label: 'Mid level' },
                  { id: 'senior', label: 'Senior' },
                  { id: 'student', label: 'Student / Graduate' }
                ].map((item) => (
                  <label
                    key={item.id}
                    className="flex items-center text-xs text-slate-600 hover:text-slate-900 cursor-pointer group select-none"
                  >
                    <div className="flex items-center gap-2.5">
                      <input
                        type="checkbox"
                        checked={selectedExpLevels.includes(item.id)}
                        onChange={() => toggleExpLevel(item.id)}
                        className="w-4 h-4 rounded text-[#1E293B] border-slate-300 focus:ring-slate-400 cursor-pointer"
                      />
                      <span className="font-medium group-hover:text-slate-900 transition">
                        {item.label}
                      </span>
                    </div>
                  </label>
                ))}
              </div>
            </div>

            {/* Section 3: Destination country */}
            <div className="pt-5 border-t border-slate-100">
              <p className="text-xs font-bold text-[#0F172A] flex items-center gap-2 mb-3.5">
                <Globe2 className="h-4 w-4 text-slate-500" />
                <span>Country or Region</span>
              </p>
              <select
                value={selectedCountry}
                onChange={(e) => setSelectedCountry(e.target.value)}
                className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-xs font-medium text-slate-700 focus:outline-none cursor-pointer"
              >
                <option value="ALL">All Destinations</option>
                {(stats?.countryCounts || []).map(({ country }) => (
                  <option key={country} value={country}>{country}</option>
                ))}
              </select>
            </div>
          </aside>

          {/* RIGHT COLUMN: RESULTS COUNT, SORT, AND 2-COL CARDS GRID */}
          <div className="lg:col-span-9">
            <div className="flex items-center justify-between mb-6 pb-2">
              <div className="text-sm">
                <span className="font-bold text-[#0F172A] text-lg sm:text-xl">
                  {filteredOpportunities.length}
                </span>{' '}
                <span className="text-slate-500 font-medium">opportunities shown</span>
              </div>

              {/* Sort by dropdown */}
              <div className="flex items-center gap-2 text-xs text-slate-500">
                <span className="font-medium">Sort by:</span>
                <div className="relative">
                  <select
                    value={sortBy}
                    onChange={(e) =>
                      setSortBy(e.target.value as 'latest' | 'salary' | 'views')
                    }
                    className="bg-white border border-slate-200 rounded-full px-4 py-2 font-medium text-slate-800 text-xs focus:outline-none cursor-pointer pr-8 shadow-2xs hover:border-slate-300 transition"
                  >
                    <option value="latest">Most recent</option>
                    <option value="salary">Highest salary</option>
                    <option value="views">Most viewed</option>
                  </select>
                  <ChevronDown className="w-3.5 h-3.5 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                </div>
              </div>
            </div>

            {/* 2-Column Cards Grid matching screenshot */}
            {opportunitiesLoading ? (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                {[1, 2, 3, 4].map((n) => (
                  <div
                    key={n}
                    className="h-64 rounded-3xl bg-white border border-slate-200/90 animate-pulse p-6"
                  />
                ))}
              </div>
            ) : filteredOpportunities.length === 0 ? (
              <div className="bg-white rounded-3xl p-12 text-center border border-slate-200/90 shadow-sm">
                <Briefcase className="w-12 h-12 text-slate-300 mx-auto mb-3" />
                <h3 className="text-base font-bold text-slate-800">
                  No opportunities match your filter combination
                </h3>
                <p className="text-xs text-slate-500 mt-1 max-w-sm mx-auto">
                  Try clearing some filter criteria to explore all available international positions.
                </p>
                <button
                  type="button"
                  onClick={handleClearAll}
                  className="mt-4 px-5 py-2 bg-[#1E293B] text-white text-xs font-semibold rounded-full hover:bg-black transition"
                >
                  Reset All Filters
                </button>
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                {filteredOpportunities.map((opp) => (
                  <OpportunityCard key={opp.id} opportunity={opp} />
                ))}
              </div>
            )}

            {/* Directory Pagination / Load More Button */}
            <div className="mt-12 flex items-center justify-center">
              <Link
                to="/opportunities"
                className="inline-flex items-center gap-2 px-8 py-3 bg-white hover:bg-slate-50 text-slate-900 border border-slate-900 text-sm font-semibold rounded-full transition-all duration-200 shadow-xs"
              >
                <span>
                  Browse all
                  {stats?.totalPublishedOpportunities
                    ? ` ${stats.totalPublishedOpportunities.toLocaleString()}`
                    : ''}{' '}
                  verified opportunities
                </span>
                <ArrowRight className="w-4 h-4" />
              </Link>
            </div>
          </div>
        </div>
      </section>

      {/* 3. VERIFIED EMPLOYERS & PLAYBOOKS (PRESERVING FULL PLATFORM DATA) */}
      <section className="bg-white border-t border-slate-200 py-16">
        <div className="max-w-7xl mx-auto px-6 space-y-16">
          {/* Verified Organizations */}
          <div>
            <div className="flex items-end justify-between gap-4 mb-8">
              <div>
                <p className="text-xs font-bold uppercase tracking-wider text-indigo-600 mb-1">
                  Global Employers
                </p>
                <h2 className="text-2xl font-bold text-[#0F172A]">
                  Top Companies &amp; Institutions Hiring Worldwide
                </h2>
              </div>
              <Link
                to="/companies"
                className="text-xs font-bold text-indigo-600 hover:text-indigo-800"
              >
                View all companies →
              </Link>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6">
              {(companiesData?.companies || []).slice(0, 4).map((comp) => (
                <Link
                  key={comp.id}
                  to={`/companies/${comp.slug}`}
                  className="group bg-slate-50/70 border border-slate-200/80 hover:border-slate-300 rounded-3xl p-6 transition-all shadow-2xs hover:shadow-md flex flex-col justify-between"
                >
                  <div>
                    <div className="w-12 h-12 rounded-2xl bg-white border border-slate-200 flex items-center justify-center font-bold text-lg text-slate-800 shadow-xs mb-4">
                      {comp.name.slice(0, 2).toUpperCase()}
                    </div>
                    <h3 className="font-bold text-base text-[#0F172A] group-hover:text-indigo-600 transition">
                      {comp.name}
                    </h3>
                    <p className="text-xs text-slate-500 mt-1">
                      {comp.city}, {comp.country}
                    </p>
                    <p className="text-xs text-slate-500 mt-2 line-clamp-2">
                      {comp.description}
                    </p>
                  </div>
                  <span className="text-xs font-semibold text-indigo-600 mt-4 inline-flex items-center gap-1">
                    <span>{comp.activeOpportunitiesCount || 3} open roles</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </span>
                </Link>
              ))}
            </div>
          </div>

          {/* Guides / Playbooks */}
          <div>
            <div className="flex items-end justify-between gap-4 mb-8">
              <div>
                <p className="text-xs font-bold uppercase tracking-wider text-indigo-600 mb-1">
                  Career Advice
                </p>
                <h2 className="text-2xl font-bold text-[#0F172A]">
                  Latest Guides &amp; Scholarship Advice
                </h2>
              </div>
              <Link
                to="/guides"
                className="text-xs font-bold text-indigo-600 hover:text-indigo-800"
              >
                Explore all guides →
              </Link>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
              {(guidesData?.guides || []).map((g) => (
                <Link
                  key={g.id}
                  to={`/guides/${g.slug}`}
                  className="group bg-white border border-slate-200/90 hover:border-slate-300 rounded-3xl overflow-hidden flex flex-col transition-all shadow-sm hover:shadow-md"
                >
                  <div className="aspect-[16/9] overflow-hidden bg-slate-100">
                    <MediaAsset
                      src={g.coverImage}
                      alt={g.title}
                      className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                    />
                  </div>
                  <div className="p-6 flex-1 flex flex-col justify-between">
                    <div>
                      <p className="text-xs text-slate-400 font-semibold mb-2">
                        {g.categoryName} · {g.readingTime} min read
                      </p>
                      <h3 className="text-base font-bold text-[#0F172A] group-hover:text-indigo-600 transition leading-snug mb-2">
                        {g.title}
                      </h3>
                      <p className="text-xs text-slate-500 line-clamp-2 leading-relaxed">
                        {g.excerpt}
                      </p>
                    </div>
                    <p className="text-xs font-semibold text-slate-800 pt-4 mt-4 border-t border-slate-100">
                      {g.authorName}
                    </p>
                  </div>
                </Link>
              ))}
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}

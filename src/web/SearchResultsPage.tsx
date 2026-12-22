import React, { useEffect } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowRight, BriefcaseBusiness, Folder, MapPin, Search } from 'lucide-react';
import { apiFetch, syncDocumentMeta } from '../lib/api.ts';
import { OPPORTUNITY_CATEGORIES, type OpportunityRecord, type PaidProjectRecord } from '../shared/types.ts';
import { OpportunityCard } from '../components/OpportunityCard.tsx';

interface SearchOpportunityResponse {
  items: OpportunityRecord[];
  total: number;
}

interface SearchProjectResponse {
  projects: PaidProjectRecord[];
  total: number;
}

export function SearchResultsPage() {
  const [searchParams] = useSearchParams();
  const query = searchParams.get('q')?.trim() || '';
  const country = searchParams.get('country')?.trim() || '';
  const params = new URLSearchParams({ page: '1', limit: '6', sort: 'latest' });
  if (query) params.set('q', query);
  if (country) params.set('country', country);

  const { data: opportunityData, isLoading: opportunitiesLoading, isError: opportunitiesError } = useQuery({
    queryKey: ['combined-search-opportunities', query, country],
    queryFn: () => apiFetch<SearchOpportunityResponse>(`/opportunities?${params.toString()}`)
  });
  const projectParams = new URLSearchParams({ page: '1', limit: '6', sort: 'latest' });
  if (query) projectParams.set('q', query);
  const { data: projectData, isLoading: projectsLoading, isError: projectsError } = useQuery({
    queryKey: ['combined-search-projects', query],
    queryFn: () => apiFetch<SearchProjectResponse>(`/paid-projects?${projectParams.toString()}`)
  });

  const matchingCategories = OPPORTUNITY_CATEGORIES.filter((category) => {
    if (category.slug === 'all') return false;
    if (!query) return true;
    const searchableText = `${category.label} ${category.shortLabel} ${category.description}`.toLowerCase();
    return searchableText.includes(query.toLowerCase());
  });

  useEffect(() => {
    syncDocumentMeta(
      query ? `Search results for ${query} | Worker Vibes` : 'Explore jobs, projects & categories | Worker Vibes',
      'Search international jobs, paid projects, and opportunity categories together.'
    );
  }, [query]);

  return (
    <main className="min-h-screen bg-[#f7faf9]">
      <section className="bg-slate-950 px-6 py-12 text-white sm:py-16">
        <div className="mx-auto max-w-7xl">
          <p className="inline-flex items-center gap-2 text-xs font-bold uppercase tracking-[.16em] text-teal-300">
            <Search className="h-4 w-4" aria-hidden="true" />
            Search everything
          </p>
          <h1 className="mt-3 font-display text-3xl font-extrabold sm:text-5xl">
            {query ? `Results for “${query}”` : 'Explore jobs, projects & categories'}
          </h1>
          {country && (
            <p className="mt-3 inline-flex items-center gap-2 text-sm text-slate-300">
              <MapPin className="h-4 w-4" /> {country}
            </p>
          )}
          <p className="mt-3 max-w-2xl text-sm leading-6 text-slate-300">
            Search jobs and opportunities, paid projects, and opportunity categories together.
          </p>
        </div>
      </section>

      <div className="mx-auto max-w-7xl space-y-12 px-6 py-10 sm:py-14">
        <section aria-labelledby="search-opportunities-title">
          <div className="mb-5 flex items-end justify-between gap-4">
            <div>
              <p className="inline-flex items-center gap-2 text-xs font-bold uppercase tracking-[.14em] text-teal-800">
                <BriefcaseBusiness className="h-4 w-4" /> Jobs & opportunities
              </p>
              <h2 id="search-opportunities-title" className="mt-2 font-display text-2xl font-bold text-slate-950">
                {opportunityData ? `${opportunityData.total} matching results` : 'Explore opportunities'}
              </h2>
            </div>
            <Link to={`/opportunities${query || country ? `?${new URLSearchParams({ ...(query ? { q: query } : {}), ...(country ? { country } : {}) }).toString()}` : ''}`} className="inline-flex shrink-0 items-center gap-1 text-sm font-bold text-teal-800 hover:text-teal-950">
              View all <ArrowRight className="h-4 w-4" />
            </Link>
          </div>
          {opportunitiesLoading ? (
            <div className="grid gap-5 md:grid-cols-2 xl:grid-cols-3">
              {Array.from({ length: 3 }, (_, index) => <div key={index} className="h-72 animate-pulse rounded-3xl bg-white" />)}
            </div>
          ) : opportunitiesError ? (
            <p className="rounded-2xl border border-red-200 bg-red-50 p-5 text-sm text-red-800">Jobs and opportunities could not be loaded. Please try again.</p>
          ) : opportunityData?.items.length ? (
            <div className="grid gap-5 md:grid-cols-2 xl:grid-cols-3">
              {opportunityData.items.map((opportunity) => <OpportunityCard key={opportunity.id} opportunity={opportunity} />)}
            </div>
          ) : (
            <p className="rounded-2xl border border-slate-200 bg-white p-5 text-sm text-slate-600">No matching jobs or opportunities found.</p>
          )}
        </section>

        <section aria-labelledby="search-projects-title">
          <div className="mb-5 flex items-end justify-between gap-4">
            <div>
              <p className="inline-flex items-center gap-2 text-xs font-bold uppercase tracking-[.14em] text-teal-800">
                <BriefcaseBusiness className="h-4 w-4" /> Paid projects
              </p>
              <h2 id="search-projects-title" className="mt-2 font-display text-2xl font-bold text-slate-950">
                {projectData ? `${projectData.total} matching projects` : 'Find paid work'}
              </h2>
            </div>
            <Link to={`/paid-projects${query ? `?q=${encodeURIComponent(query)}` : ''}`} className="inline-flex shrink-0 items-center gap-1 text-sm font-bold text-teal-800 hover:text-teal-950">
              View all <ArrowRight className="h-4 w-4" />
            </Link>
          </div>
          {projectsLoading ? (
            <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
              {Array.from({ length: 3 }, (_, index) => <div key={index} className="h-36 animate-pulse rounded-2xl bg-white" />)}
            </div>
          ) : projectsError ? (
            <p className="rounded-2xl border border-red-200 bg-red-50 p-5 text-sm text-red-800">Paid projects could not be loaded. Please try again.</p>
          ) : projectData?.projects.length ? (
            <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
              {projectData.projects.map((project) => (
                <Link
                  key={project.id}
                  to={`/paid-projects/${project.slug}`}
                  className="group rounded-2xl border border-slate-200 bg-white p-5 transition hover:-translate-y-0.5 hover:border-teal-200 hover:shadow-lg"
                >
                  <p className="text-xs font-semibold text-teal-800">{project.category} · {project.companyName}</p>
                  <h3 className="mt-2 font-display text-lg font-bold text-slate-900 group-hover:text-teal-800">{project.title}</h3>
                  <p className="mt-2 line-clamp-2 text-sm leading-6 text-slate-600">{project.summary}</p>
                  <p className="mt-4 text-sm font-bold text-slate-800">
                    {project.currency} {project.budgetMin.toLocaleString()}–{project.budgetMax.toLocaleString()}
                    {project.budgetType === 'HOURLY' ? ' / hr' : ''}
                  </p>
                </Link>
              ))}
            </div>
          ) : (
            <p className="rounded-2xl border border-slate-200 bg-white p-5 text-sm text-slate-600">No matching paid projects found.</p>
          )}
        </section>

        <section aria-labelledby="search-categories-title">
          <div className="mb-5">
            <p className="inline-flex items-center gap-2 text-xs font-bold uppercase tracking-[.14em] text-teal-800">
              <Folder className="h-4 w-4" /> Categories
            </p>
            <h2 id="search-categories-title" className="mt-2 font-display text-2xl font-bold text-slate-950">
              {matchingCategories.length} {query ? 'matching' : 'available'} categories
            </h2>
          </div>
          {matchingCategories.length ? (
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {matchingCategories.map((category) => (
                <Link
                  key={category.slug}
                  to={`/categories/${category.slug}${query || country ? `?${new URLSearchParams({ ...(query ? { q: query } : {}), ...(country ? { country } : {}) }).toString()}` : ''}`}
                  className="flex items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-4 text-sm font-semibold text-slate-800 transition hover:border-teal-200 hover:bg-teal-50"
                >
                  {category.shortLabel}
                  <ArrowRight className="h-4 w-4 shrink-0 text-teal-700" />
                </Link>
              ))}
            </div>
          ) : (
            <p className="rounded-2xl border border-slate-200 bg-white p-5 text-sm text-slate-600">No matching categories found.</p>
          )}
        </section>
      </div>
    </main>
  );
}

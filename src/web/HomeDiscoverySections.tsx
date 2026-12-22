import {
  ArrowRight,
  Award,
  BookOpen,
  BriefcaseBusiness,
  Building2,
  GraduationCap,
  Globe2,
  Handshake,
  Heart,
  Lightbulb,
  Megaphone,
  Microscope,
  Plane,
  Rocket,
  Sparkles,
  Sprout,
  Trophy,
  type LucideIcon
} from 'lucide-react';
import { Link } from 'react-router-dom';
import {
  OPPORTUNITY_CATEGORIES,
  type OpportunityRecord,
  type PlatformStats
} from '../shared/types.ts';
import { formatFundingType, getDeadlineInfo, getOpportunityPath } from '../lib/api.ts';

interface HomeDiscoverySectionsProps {
  stats?: PlatformStats;
  latest: OpportunityRecord[];
  featured: OpportunityRecord[];
  closingSoon: OpportunityRecord[];
}

const categoryIcons: Record<string, LucideIcon> = {
  'international-jobs': BriefcaseBusiness,
  'remote-jobs': Sparkles,
  internships: Building2,
  'fully-funded-scholarships': GraduationCap,
  'undergraduate-scholarships': BookOpen,
  'masters-scholarships': Award,
  'phd-scholarships': Microscope,
  'exchange-programs': Plane,
  'free-certifications': Lightbulb,
  'free-courses': BookOpen,
  fellowships: Handshake,
  'training-programs': Rocket
};

const categoryAccents = [
  'discovery-accent-teal',
  'discovery-accent-blue',
  'discovery-accent-orange',
  'discovery-accent-violet'
];

function OpportunityList({
  title,
  eyebrow,
  opportunities,
  accent
}: {
  title: string;
  eyebrow: string;
  opportunities: OpportunityRecord[];
  accent: string;
}) {
  return (
    <section className={`opportunity-shelf ${accent}`}>
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-[11px] font-bold uppercase tracking-[0.16em] text-slate-500">
            {eyebrow}
          </p>
          <h3 className="mt-1 text-lg font-bold text-slate-900">{title}</h3>
        </div>
        <Link
          to="/opportunities"
          className="shrink-0 rounded-full p-2 text-slate-500 transition hover:bg-white hover:text-slate-900 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-700"
          aria-label={`View all ${title.toLowerCase()}`}
        >
          <ArrowRight className="h-4 w-4" />
        </Link>
      </div>

      <div className="mt-4 divide-y divide-slate-200/80">
        {opportunities.length ? (
          opportunities.slice(0, 4).map((opportunity) => {
            const deadline = getDeadlineInfo(opportunity.deadline, opportunity.status);
            return (
              <Link
                key={opportunity.id}
                to={getOpportunityPath(opportunity.type, opportunity.slug)}
                className="group flex min-w-0 items-center gap-3 py-3.5 first:pt-0 last:pb-0"
              >
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-white text-slate-700 shadow-sm ring-1 ring-slate-200/70 transition group-hover:-translate-y-0.5 group-hover:shadow-md">
                  {opportunity.isFeatured ? (
                    <Sparkles className="h-4 w-4 text-amber-600" />
                  ) : (
                    <BriefcaseBusiness className="h-4 w-4 text-teal-700" />
                  )}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-semibold text-slate-900 transition group-hover:text-teal-800">
                    {opportunity.title}
                  </span>
                  <span className="mt-1 flex min-w-0 items-center gap-2 text-xs text-slate-500">
                    <span className="truncate">{opportunity.country}</span>
                    <span aria-hidden="true">·</span>
                    <span className="truncate">
                      {formatFundingType(opportunity.fundingType)}
                    </span>
                  </span>
                </span>
                <span
                  className={`shrink-0 text-[11px] font-semibold ${
                    deadline.daysLeft <= 14 && !deadline.isExpired
                      ? 'text-orange-700'
                      : 'text-slate-500'
                  }`}
                >
                  {deadline.isExpired ? deadline.formattedDate : deadline.label}
                </span>
              </Link>
            );
          })
        ) : (
          <p className="py-5 text-sm leading-6 text-slate-500">
            Nothing to show here just yet. Explore all current opportunities instead.
          </p>
        )}
      </div>
    </section>
  );
}

export function HomeDiscoverySections({
  stats,
  latest,
  featured,
  closingSoon
}: HomeDiscoverySectionsProps) {
  const categories = stats
    ? stats.categoryCounts
    : undefined;
  const countries = (stats?.countryCounts || []).slice(0, 14);

  return (
    <>
      <section className="discovery-section px-5 py-14 sm:px-8 sm:py-20">
        <div className="mx-auto grid max-w-7xl gap-10 xl:grid-cols-[minmax(0,1.8fr)_minmax(340px,0.9fr)] xl:items-start">
          <div>
            <div className="mb-7 flex flex-wrap items-end justify-between gap-4">
              <div>
                <p className="section-kicker">A world of possibility</p>
                <h2 className="mt-2 max-w-2xl text-3xl font-bold tracking-tight text-slate-950 sm:text-4xl">
                  Discover opportunities beyond borders
                </h2>
                <p className="mt-3 max-w-xl text-sm leading-6 text-slate-600 sm:text-base">
                  Learn, lead and grow with a path that takes you wherever you want to go.
                </p>
              </div>
              <Link
                to="/categories/all"
                className="inline-flex items-center gap-2 text-sm font-semibold text-teal-800 transition hover:gap-3"
              >
                Explore every path <ArrowRight className="h-4 w-4" />
              </Link>
            </div>

            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {OPPORTUNITY_CATEGORIES.filter((category) => category.slug !== 'all').map(
                (category, index) => {
                const Icon = categoryIcons[category.slug] || Sparkles;
                const count = categories?.[category.slug] || 0;
                return (
                  <Link
                    key={category.slug}
                    to={`/categories/${category.slug}`}
                    className="category-tile group"
                    style={{ animationDelay: `${Math.min(index, 9) * 35}ms` }}
                  >
                    <span className={`category-icon ${categoryAccents[index % categoryAccents.length]}`}>
                      <Icon className="h-5 w-5" strokeWidth={1.8} />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm font-semibold leading-5 text-slate-900">
                        {category.shortLabel || category.label}
                      </span>
                      <span className="mt-1 block text-xs text-slate-500">
                        {count.toLocaleString()} {count === 1 ? 'opportunity' : 'opportunities'}
                      </span>
                    </span>
                    <ArrowRight className="h-4 w-4 shrink-0 text-slate-400 transition group-hover:translate-x-1 group-hover:text-teal-800" />
                  </Link>
                );
              })}
            </div>
          </div>

          <OpportunityList
            title="Latest opportunities"
            eyebrow="Fresh from around the world"
            opportunities={latest}
            accent="discovery-accent-teal"
          />
        </div>
      </section>

      <section className="country-discovery px-5 py-14 sm:px-8 sm:py-20">
        <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">
          <span className="country-orbit country-orbit-one" />
          <span className="country-orbit country-orbit-two" />
          <span className="country-orbit country-orbit-three" />
        </div>
        <div className="relative mx-auto max-w-7xl text-center">
          <p className="section-kicker">Find your next destination</p>
          <h2 className="mt-2 text-3xl font-bold tracking-tight text-slate-950 sm:text-4xl">
            Browse opportunities by country
          </h2>
          <p className="mx-auto mt-3 max-w-2xl text-sm leading-6 text-slate-600 sm:text-base">
            Start with a place you love. Every destination opens a new set of possibilities.
          </p>

          {countries.length ? (
            <div className="mt-9 flex flex-wrap justify-center gap-2.5">
              {countries.map(({ country, count }, index) => (
                <Link
                  key={country}
                  to={`/opportunities?country=${encodeURIComponent(country)}`}
                  className="country-pill"
                  style={{ animationDelay: `${Math.min(index, 12) * 40}ms` }}
                >
                  <span className="flex h-8 w-8 items-center justify-center rounded-full bg-teal-50 text-teal-800">
                    <GlobeIcon />
                  </span>
                  <span className="font-medium text-slate-800">{country}</span>
                  <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-semibold tabular-nums text-slate-600">
                    {count}
                  </span>
                </Link>
              ))}
            </div>
          ) : (
            <Link
              to="/opportunities"
              className="mt-8 inline-flex items-center gap-2 rounded-full bg-white px-5 py-3 text-sm font-semibold text-slate-800 shadow-sm ring-1 ring-slate-200"
            >
              Explore destinations <ArrowRight className="h-4 w-4" />
            </Link>
          )}
        </div>
      </section>

      <section className="bg-white px-5 py-14 sm:px-8 sm:py-20">
        <div className="mx-auto max-w-7xl">
          <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
            <div>
              <p className="section-kicker">Curated for your next move</p>
              <h2 className="mt-2 text-3xl font-bold tracking-tight text-slate-950 sm:text-4xl">
                The right opportunity, right on time
              </h2>
            </div>
            <Link
              to="/opportunities"
              className="inline-flex items-center gap-2 text-sm font-semibold text-teal-800 transition hover:gap-3"
            >
              View all opportunities <ArrowRight className="h-4 w-4" />
            </Link>
          </div>
          <div className="grid gap-5 lg:grid-cols-3">
            <OpportunityList
              title="Latest opportunities"
              eyebrow="Just added"
              opportunities={latest}
              accent="discovery-accent-teal"
            />
            <OpportunityList
              title="Featured opportunities"
              eyebrow="Selected for you"
              opportunities={featured}
              accent="discovery-accent-orange"
            />
            <OpportunityList
              title="Closing soon"
              eyebrow="Make your next move"
              opportunities={closingSoon}
              accent="discovery-accent-red"
            />
          </div>
        </div>
      </section>

      <section className="community-panel mx-5 mb-14 overflow-hidden rounded-[2rem] px-6 py-10 sm:mx-8 sm:px-10 sm:py-14">
        <div className="community-glow" aria-hidden="true" />
        <div className="relative mx-auto flex max-w-7xl flex-col items-start justify-between gap-8 md:flex-row md:items-center">
          <div className="max-w-2xl">
            <span className="inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/5 px-3 py-1.5 text-xs font-bold uppercase tracking-[0.12em] text-orange-300">
              <Heart className="h-3.5 w-3.5" /> Community stories
            </span>
            <h2 className="mt-5 text-3xl font-bold tracking-tight text-white sm:text-4xl">
              Your next chapter could inspire someone else.
            </h2>
            <p className="mt-3 max-w-xl text-sm leading-6 text-slate-300 sm:text-base">
              Every global journey starts somewhere. When you are ready, share what helped you take your next step.
            </p>
          </div>
          <Link
            to="/contact"
            className="inline-flex shrink-0 items-center gap-2 rounded-full bg-white px-5 py-3 text-sm font-bold text-slate-950 transition hover:-translate-y-0.5 hover:bg-teal-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-white"
          >
            Share your story <ArrowRight className="h-4 w-4" />
          </Link>
        </div>
      </section>
    </>
  );
}

function GlobeIcon() {
  return <Globe2 className="h-4 w-4" aria-hidden="true" />;
}

import React, { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  ArrowUpRight,
  Bookmark,
  Clock,
  GraduationCap,
  MapPin,
  ShieldCheck
} from 'lucide-react';
import type { OpportunityRecord } from '../shared/types.ts';
import {
  apiFetch,
  formatFundingType,
  formatOpportunityType,
  getDeadlineInfo,
  getOpportunityPath
} from '../lib/api.ts';
import { useAuth } from '../context/AuthContext.tsx';
import { useToast } from '../context/ToastContext.tsx';

interface OpportunityCardProps {
  opportunity: OpportunityRecord;
  matchScore?: number;
  featuredHighlight?: boolean;
  onSavedToggle?: (id: string, saved: boolean) => void;
}

// Company Emblem Helper to match the screenshot's distinctive icons (Stripe 💳, Airbnb 🏠, etc.)
function getCompanyEmblem(name: string, type: string) {
  const lower = name.toLowerCase();
  if (lower.includes('stripe')) {
    return {
      icon: '💳',
      bgColor: 'bg-indigo-50 border-indigo-100 text-indigo-600',
      title: 'Stripe'
    };
  }
  if (lower.includes('airbnb')) {
    return {
      icon: '🏠',
      bgColor: 'bg-rose-50 border-rose-100 text-rose-600',
      title: 'Airbnb'
    };
  }
  if (lower.includes('spotify')) {
    return {
      icon: '🎧',
      bgColor: 'bg-emerald-50 border-emerald-100 text-emerald-600',
      title: 'Spotify'
    };
  }
  if (lower.includes('amazon') || lower.includes('aws')) {
    return {
      icon: '☁️',
      bgColor: 'bg-amber-50 border-amber-100 text-amber-600',
      title: 'AWS'
    };
  }
  if (lower.includes('siemens')) {
    return {
      icon: '⚡',
      bgColor: 'bg-cyan-50 border-cyan-100 text-cyan-600',
      title: 'Siemens'
    };
  }
  if (lower.includes('harvard') || lower.includes('mcgill') || lower.includes('eth') || lower.includes('oxford')) {
    return {
      icon: '🎓',
      bgColor: 'bg-violet-50 border-violet-100 text-violet-600',
      title: 'University'
    };
  }
  if (lower.includes('nordic') || lower.includes('bio')) {
    return {
      icon: '🧬',
      bgColor: 'bg-teal-50 border-teal-100 text-teal-600',
      title: 'BioLabs'
    };
  }
  if (type.includes('SCHOLARSHIP')) {
    return {
      icon: '🏛️',
      bgColor: 'bg-blue-50 border-blue-100 text-blue-600',
      title: 'Scholarship'
    };
  }
  if (type.includes('CERTIFICATION')) {
    return {
      icon: '📜',
      bgColor: 'bg-sky-50 border-sky-100 text-sky-600',
      title: 'Certification'
    };
  }

  // Fallback 2-letter clean monogram
  const initials = name
    .split(' ')
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0].toUpperCase())
    .join('');

  return {
    initials: initials || 'GH',
    bgColor: 'bg-slate-50 border-slate-200 text-slate-700',
    title: name
  };
}

// Calculate relative time like "2d ago", "1d ago"
function getTimeAgoText(publishedAt: string) {
  try {
    const pub = new Date(publishedAt).getTime();
    const now = Date.now();
    const diffHours = Math.floor((now - pub) / (1000 * 60 * 60));
    if (diffHours < 24) {
      return diffHours <= 1 ? '1h ago' : `${diffHours}h ago`;
    }
    const diffDays = Math.floor(diffHours / 24);
    if (diffDays <= 30) {
      return `${diffDays}d ago`;
    }
    const diffMonths = Math.floor(diffDays / 30);
    return `${diffMonths}mo ago`;
  } catch {
    return 'Recently';
  }
}

export function OpportunityCard({
  opportunity,
  onSavedToggle
}: OpportunityCardProps) {
  const { user } = useAuth();
  const { showToast } = useToast();
  const navigate = useNavigate();
  const [saved, setSaved] = useState(Boolean(opportunity.isSaved));
  const [saving, setSaving] = useState(false);

  const detailUrl = getOpportunityPath(opportunity.type, opportunity.slug);
  const emblem = getCompanyEmblem(opportunity.organizationName, opportunity.type);
  const timeAgo = getTimeAgoText(opportunity.publishedAt);
  const deadline = getDeadlineInfo(opportunity.deadline, opportunity.status);

  const handleToggleSave = async (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (!user) {
      showToast('Sign in as an applicant to bookmark opportunities.', 'info');
      navigate('/auth?mode=login');
      return;
    }
    if (user.role !== 'USER') {
      showToast('Saved bookmarks are available on Applicant accounts.', 'info');
      return;
    }
    setSaving(true);
    try {
      const res = await apiFetch<{ saved: boolean }>(`/applicant/saved/${opportunity.id}`, {
        method: 'POST'
      });
      setSaved(res.saved);
      onSavedToggle?.(opportunity.id, res.saved);
      showToast(res.saved ? 'Saved to your shortlist.' : 'Removed from saved list.', 'success');
    } catch (err) {
      showToast((err as Error).message, 'error');
    } finally {
      setSaving(false);
    }
  };

  // Determine work mode badge style
  const isRemote =
    opportunity.workMode === 'REMOTE' ||
    opportunity.city.toLowerCase().includes('remote') ||
    opportunity.country.toLowerCase().includes('remote');
  const isHybrid = opportunity.workMode === 'HYBRID';

  // Keep the work arrangement explicit instead of implying every listing is full-time.
  const workModeBadge = isRemote ? (
    <span className="opportunity-chip opportunity-chip-remote">
      Remote
    </span>
  ) : isHybrid ? (
    <span className="opportunity-chip opportunity-chip-hybrid">
      Hybrid
    </span>
  ) : (
    <span className="opportunity-chip opportunity-chip-onsite">
      On-site
    </span>
  );

  // Skill badge: React, Figma, Python, or category
  const secondaryTag =
    opportunity.tags?.find((t) => !['Full Time', 'Full-time', 'On-site', 'Remote', 'Hybrid'].includes(t)) ||
    opportunity.skills?.[0] ||
    (opportunity.type.includes('SCHOLARSHIP') ? 'Fully Funded' : 'Tech');

  return (
    <article className="opportunity-card group">
      <div className="opportunity-card-glow" aria-hidden="true" />
      <div className="relative flex h-full flex-col">
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0 flex-1">
            <div className="mb-3 flex flex-wrap items-center gap-2">
              {opportunity.isFeatured && (
                <span className="opportunity-featured">
                  <span className="opportunity-featured-dot" />
                  Featured
                </span>
              )}
              {opportunity.organizationVerified && (
                <span className="opportunity-verified">
                  <ShieldCheck className="h-3.5 w-3.5" />
                  Verified
                </span>
              )}
            </div>
            <h3 className="text-xl font-bold leading-snug tracking-tight text-slate-950 sm:text-[22px]">
              <Link to={detailUrl} className="focus:outline-none focus-visible:underline">
                {opportunity.title}
              </Link>
            </h3>
            <p className="mt-1.5 flex flex-wrap items-center gap-x-1.5 text-sm font-medium text-slate-500">
              <span>{opportunity.organizationName}</span>
              <span aria-hidden="true" className="text-slate-300">·</span>
              <span>{formatOpportunityType(opportunity.type)}</span>
            </p>
          </div>

          <div className={`opportunity-emblem ${emblem.bgColor}`} aria-label={emblem.title}>
            {emblem.icon ? (
              <span aria-hidden="true">{emblem.icon}</span>
            ) : (
              <span className="font-display text-sm font-bold tracking-tight">
                {emblem.initials}
              </span>
            )}
          </div>
        </div>

        <p className="opportunity-summary mt-4 line-clamp-2 text-sm leading-6 text-slate-600">
          {opportunity.summary || opportunity.description || 'Explore the details and eligibility requirements for this opportunity.'}
        </p>

        <div className="mt-4 flex flex-wrap items-center gap-2">
          {workModeBadge}
          <span className="opportunity-chip opportunity-chip-funding">
            {formatFundingType(opportunity.fundingType)}
          </span>
          {secondaryTag && secondaryTag !== formatFundingType(opportunity.fundingType) && (
            <span className="opportunity-chip opportunity-chip-skill">{secondaryTag}</span>
          )}
          {opportunity.type.includes('SCHOLARSHIP') && (
            <span className="opportunity-chip opportunity-chip-academic">
              <GraduationCap className="h-3.5 w-3.5" />
              Scholarship
            </span>
          )}
          {opportunity.type.includes('CERTIFICATION') && (
            <span className="opportunity-chip opportunity-chip-academic">Free credential</span>
          )}
        </div>

        <div className="mt-5 flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-slate-100 pt-4 text-xs font-medium text-slate-500">
          <span className="inline-flex min-w-0 items-center gap-1.5">
            <MapPin className="h-3.5 w-3.5 shrink-0 text-teal-700" />
            <span className="truncate">
              {opportunity.city && opportunity.city !== 'Remote Worldwide'
                ? `${opportunity.city}, ${opportunity.country}`
                : opportunity.country}
            </span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <Clock className="h-3.5 w-3.5 shrink-0 text-slate-400" />
            {timeAgo}
          </span>
          {opportunity.duration && (
            <span className="truncate">{opportunity.duration}</span>
          )}
        </div>

        <div className="mt-auto flex flex-wrap items-end justify-between gap-4 border-t border-slate-100 pt-5">
          <div className="min-w-0">
            <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-slate-400">
              {opportunity.compensationText ? 'Compensation' : 'Funding'}
            </p>
            <p className="mt-1 truncate text-base font-bold tracking-tight text-slate-950 sm:text-lg">
              {opportunity.compensationText || formatFundingType(opportunity.fundingType)}
            </p>
            <p
              className={`mt-1 text-xs font-semibold ${
                deadline.isExpired ? 'text-slate-400' : deadline.daysLeft <= 14 ? 'text-orange-700' : 'text-slate-500'
              }`}
            >
              {deadline.isExpired ? 'Deadline passed' : deadline.label}
            </p>
          </div>

          <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            disabled={saving}
            onClick={handleToggleSave}
            title={saved ? 'Remove bookmark' : 'Bookmark opportunity'}
            aria-label={saved ? 'Remove bookmark' : 'Save opportunity'}
            className={`opportunity-save-button ${
              saved
                ? 'is-saved'
                : ''
            }`}
          >
            <Bookmark className={`h-4 w-4 ${saved ? 'fill-current' : ''}`} />
          </button>

          <Link
            to={detailUrl}
            className="opportunity-view-button"
          >
            View details
            <ArrowUpRight className="h-4 w-4" />
          </Link>
          </div>
        </div>
      </div>
    </article>
  );
}

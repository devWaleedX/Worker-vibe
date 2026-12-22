import type { OpportunityType } from '../shared/types.ts';

export class ApiError extends Error {
  public readonly status: number;
  public readonly code?: string;
  public readonly data: Record<string, unknown>;

  constructor(message: string, status: number, data: Record<string, unknown> = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.data = data;
    this.code = typeof data.code === 'string' ? data.code : undefined;
  }
}

export async function apiFetch<T>(
  endpoint: string,
  options: RequestInit = {}
): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((options.headers as Record<string, string>) || {})
  };

  const res = await fetch(`/api${endpoint}`, {
    ...options,
    credentials: 'include',
    headers
  });

  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const errorMsg =
      typeof data.error === 'string' && data.error.trim()
        ? data.error
        : `Request failed (${res.status})`;
    throw new ApiError(errorMsg, res.status, data);
  }
  return data as T;
}

export function getOpportunityPath(type: OpportunityType | string, slug: string): string {
  if (type === 'INTERNATIONAL_JOB' || type === 'REMOTE_JOB') return `/jobs/${slug}`;
  if (type === 'INTERNATIONAL_INTERNSHIP') return `/internships/${slug}`;
  if (
    type === 'FREE_CERTIFICATION' ||
    type === 'FREE_COURSE' ||
    type === 'TRAINING_PROGRAM'
  ) {
    return `/certifications/${slug}`;
  }
  return `/scholarships/${slug}`;
}

export function formatOpportunityType(type: OpportunityType | string): string {
  const map: Record<string, string> = {
    INTERNATIONAL_JOB: 'International Job',
    REMOTE_JOB: 'Remote Job',
    INTERNATIONAL_INTERNSHIP: 'International Internship',
    FULLY_FUNDED_SCHOLARSHIP: 'Fully Funded Scholarship',
    UNDERGRADUATE_SCHOLARSHIP: 'Undergraduate Scholarship',
    MASTERS_SCHOLARSHIP: "Master's Scholarship",
    PHD_SCHOLARSHIP: 'PhD Scholarship',
    EXCHANGE_PROGRAM: 'Exchange Program',
    FREE_CERTIFICATION: 'Free Certification',
    FREE_COURSE: 'Free Course',
    FELLOWSHIP: 'Fellowship',
    TRAINING_PROGRAM: 'Training Program'
  };
  return map[type] || type;
}

export function formatFundingType(funding: string): string {
  const map: Record<string, string> = {
    FULLY_FUNDED: 'Fully Funded',
    PARTIALLY_FUNDED: 'Partially Funded',
    PAID_SALARY: 'Salaried',
    PAID_STIPEND: 'Paid Stipend',
    FREE_ACCESS: '100% Free',
    SELF_FUNDED: 'Self-Funded'
  };
  return map[funding] || funding;
}

export function formatWorkMode(mode: string): string {
  const map: Record<string, string> = {
    ON_SITE: 'On-site',
    REMOTE: 'Remote',
    HYBRID: 'Hybrid'
  };
  return map[mode] || mode;
}

export function getDeadlineInfo(deadlineIso: string, status?: string): {
  isExpired: boolean;
  daysLeft: number;
  label: string;
  formattedDate: string;
} {
  const d = new Date(deadlineIso);
  const formattedDate = d.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric'
  });
  const diffMs = d.getTime() - Date.now();
  const daysLeft = Math.ceil(diffMs / 86_400_000);
  const isExpired = status === 'EXPIRED' || daysLeft < 0;

  if (isExpired) {
    return { isExpired: true, daysLeft: 0, label: `Closed ${formattedDate}`, formattedDate };
  }
  if (daysLeft === 0) {
    return { isExpired: false, daysLeft: 0, label: 'Closes today', formattedDate };
  }
  if (daysLeft <= 14) {
    return { isExpired: false, daysLeft, label: `${daysLeft}d remaining`, formattedDate };
  }
  return { isExpired: false, daysLeft, label: `${daysLeft} days left`, formattedDate };
}

export function syncDocumentMeta(title: string, description?: string): void {
  if (typeof document === 'undefined') return;
  document.title = title;
  if (description) {
    const descEl = document.querySelector('meta[name="description"]');
    if (descEl) descEl.setAttribute('content', description);
  }
  const canonicalEl = document.getElementById('canonical-link');
  if (canonicalEl && typeof window !== 'undefined') {
    canonicalEl.setAttribute('href', `${window.location.origin}${window.location.pathname}`);
  }
}

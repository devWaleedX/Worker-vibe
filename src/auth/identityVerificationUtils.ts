import { ApiError, apiFetch } from '../lib/api.ts';
import {
  IDENTITY_MAX_RESUBMISSIONS,
  isRegistrationFeePaid,
  type AuthUser,
  type IdentityDocumentKind,
  type IdentityDocumentMimeType,
  type IdentityDocumentType,
  type IdentitySubmissionHistoryEntry,
  type IdentityVerification,
  type IdentityVerificationStatus,
  type OnboardingDeadlineInfo
} from '../shared/types.ts';

export const MAX_IDENTITY_IMAGE_BYTES = 5 * 1024 * 1024; // 5 MB

export const ALLOWED_IDENTITY_MIME_TYPES: readonly IdentityDocumentMimeType[] = [
  'image/jpeg',
  'image/png',
  'image/webp'
] as const;

export const ALLOWED_IDENTITY_EXTENSIONS: Readonly<
  Record<IdentityDocumentMimeType, readonly string[]>
> = {
  'image/jpeg': ['.jpg', '.jpeg'],
  'image/png': ['.png'],
  'image/webp': ['.webp']
};

export interface PublicIdentityDocumentSummary {
  id: string;
  kind: IdentityDocumentKind;
  mimeType: IdentityDocumentMimeType;
  byteSize: number;
  encrypted: boolean;
  createdAt: string;
}

export interface IdentityDocumentRequirementView {
  documentType: IdentityDocumentType;
  requiredKinds: IdentityDocumentKind[];
  optionalKinds: IdentityDocumentKind[];
}

export interface IdentityResubmissionInfo {
  canResubmit: boolean;
  resubmissionCount: number;
  maxResubmissions: number | null;
  remainingAttempts: number | null;
}

export interface IdentityCheckResult {
  check: string;
  outcome: 'PASS' | 'FAIL' | 'INCONCLUSIVE' | 'PROVIDER_NOT_CONFIGURED';
  severity: 'BLOCKING' | 'ADVISORY';
  reason: string;
}

export interface PaidProviderStatuses {
  faceMatch: string;
  duplicateFaceDetection: string;
  livenessDetection: string;
  documentAuthenticity: string;
}

export interface IdentityStatusResponse {
  status: IdentityVerificationStatus;
  verification: IdentityVerification | null;
  documents: PublicIdentityDocumentSummary[];
  history: IdentitySubmissionHistoryEntry[];
  latestChecks: IdentityCheckResult[];
  resubmission: IdentityResubmissionInfo;
  requiredDocuments: IdentityDocumentRequirementView[];
  deadline: OnboardingDeadlineInfo;
  paidProviders: PaidProviderStatuses;
  devTestingAccess?: boolean;
}

export interface IdentityHistoryResponse {
  status: IdentityVerificationStatus;
  history: IdentitySubmissionHistoryEntry[];
  resubmission: IdentityResubmissionInfo;
}

export interface IdentityRequirementsResponse {
  requiredDocuments: IdentityDocumentRequirementView[];
}

export interface IdentityDraftPayload {
  documentType: IdentityDocumentType;
  legalFullName: string;
  dateOfBirth: string;
  documentCountry: string;
  documentNumber: string;
}

export interface IdentityDraftResponse {
  verification: IdentityVerification;
  requiredDocuments: IdentityDocumentRequirementView;
  resubmission: IdentityResubmissionInfo;
}

export interface IdentityDocumentUploadResponse {
  document: PublicIdentityDocumentSummary;
}

export interface IdentityDeleteDocumentResponse {
  deleted: true;
  documentId: string;
}

export interface IdentitySubmitResponse {
  status: IdentityVerificationStatus;
  decisionReason: string;
  verification: IdentityVerification;
  documents: PublicIdentityDocumentSummary[];
  submissionNumber: number;
  checks: IdentityCheckResult[];
  resubmission: IdentityResubmissionInfo;
  paidProviders: PaidProviderStatuses;
}

export interface IdentityDocumentTypeOption {
  value: IdentityDocumentType;
  label: string;
  description: string;
}

export const IDENTITY_DOCUMENT_TYPE_OPTIONS: readonly IdentityDocumentTypeOption[] = [
  {
    value: 'NATIONAL_ID',
    label: 'National ID / CNIC',
    description: 'Front image, back image, and a clear selfie.'
  },
  {
    value: 'PASSPORT',
    label: 'Passport',
    description: 'Information/data page and a selfie. Back image is optional.'
  },
  {
    value: 'DRIVERS_LICENSE',
    label: 'Driving License',
    description: 'Front image, back image, and a clear selfie.'
  }
] as const;

export const IDENTITY_DOCUMENT_KIND_META: Readonly<
  Record<IdentityDocumentKind, { label: string; hint: string }>
> = {
  DOCUMENT_FRONT: {
    label: 'Front image',
    hint: 'Capture all four corners in bright, even lighting with readable text.'
  },
  DOCUMENT_BACK: {
    label: 'Back image',
    hint: 'Capture the reverse side clearly without glare or fingers covering text.'
  },
  DOCUMENT_DATA_PAGE: {
    label: 'Information / Data Page',
    hint: 'Upload the full passport bio-data page showing your photo and MRZ lines.'
  },
  SELFIE: {
    label: 'Selfie',
    hint: 'Take a clear, front-facing photo in good lighting without sunglasses.'
  }
};

export interface FuturePaidCapabilityView {
  key: keyof PaidProviderStatuses;
  title: string;
  description: string;
}

export const FUTURE_PAID_VERIFICATION_CAPABILITIES: readonly FuturePaidCapabilityView[] = [
  {
    key: 'faceMatch',
    title: 'Advanced face matching',
    description: 'Automated comparison between your selfie and government ID portrait.'
  },
  {
    key: 'duplicateFaceDetection',
    title: 'Duplicate face detection',
    description: 'Cross-account biometric check to prevent duplicate Worker profiles.'
  },
  {
    key: 'livenessDetection',
    title: 'Liveness detection',
    description: 'Automated spoof and presentation-attack protection for selfies.'
  },
  {
    key: 'documentAuthenticity',
    title: 'Government document authenticity verification',
    description: 'Authoritative checks for document security features and tampering.'
  }
] as const;

export function formatProviderStatusLabel(rawStatus: string | undefined): string {
  if (!rawStatus || rawStatus === 'PROVIDER_NOT_CONFIGURED') {
    return 'Provider Not Configured · Coming Later';
  }
  return rawStatus.replace(/_/g, ' ');
}

export type IdentityAccessDecision =
  | { allowed: true; redirectTo: null; denialCode: null; denialMessage: null }
  | {
      allowed: false;
      redirectTo: string | null;
      denialCode:
        | 'AUTH_REQUIRED'
        | 'WORKER_ONLY'
        | 'IDENTITY_LEGACY_EXEMPT'
        | 'EMAIL_VERIFICATION_REQUIRED'
        | 'PHONE_VERIFICATION_REQUIRED'
        | 'DEMO_FEE_NOT_PAID'
        | 'FEE_UNPAID';
      denialMessage: string;
    };

/**
 * Client-side navigation guard mirroring server eligibility rules.
 * The backend remains the authoritative source of truth on every API call.
 * DEMO_COMPLETED / DEMO strictly never grants access.
 */
export function getIdentityVerificationAccessDecision(
  user:
    | Pick<
        AuthUser,
        | 'role'
        | 'emailVerified'
        | 'phoneVerified'
        | 'isLegacyAccount'
        | 'registrationFeeStatus'
        | 'registrationFeeMode'
      >
    | null
    | undefined
): IdentityAccessDecision {
  if (!user) {
    return {
      allowed: false,
      redirectTo: '/auth?mode=login',
      denialCode: 'AUTH_REQUIRED',
      denialMessage: 'Please sign in to access Worker identity verification.'
    };
  }
  if (user.role !== 'USER') {
    const redirectTo =
      user.role === 'COMPANY'
        ? '/company/dashboard'
        : user.role === 'ADMIN' || user.role === 'SUPER_ADMIN'
          ? '/admin/dashboard'
          : '/auth?mode=login';
    return {
      allowed: false,
      redirectTo,
      denialCode: 'WORKER_ONLY',
      denialMessage: 'Identity verification is available only for Worker accounts.'
    };
  }
  if (Boolean(user.isLegacyAccount)) {
    return {
      allowed: false,
      redirectTo: null,
      denialCode: 'IDENTITY_LEGACY_EXEMPT',
      denialMessage: 'Legacy Worker accounts are not enrolled in this identity verification workflow.'
    };
  }
  if (!Boolean(user.emailVerified)) {
    return {
      allowed: false,
      redirectTo: '/verify-email',
      denialCode: 'EMAIL_VERIFICATION_REQUIRED',
      denialMessage: 'Verify your email address before starting identity verification.'
    };
  }
  if (!Boolean(user.phoneVerified)) {
    return {
      allowed: false,
      redirectTo: '/verify-phone',
      denialCode: 'PHONE_VERIFICATION_REQUIRED',
      denialMessage: 'Verify your phone number before starting identity verification.'
    };
  }
  if (!isRegistrationFeePaid(user.registrationFeeStatus, user.registrationFeeMode)) {
    const isDemo =
      user.registrationFeeStatus === 'DEMO_COMPLETED' ||
      user.registrationFeeMode === 'DEMO';
    return {
      allowed: false,
      redirectTo: null,
      denialCode: isDemo ? 'DEMO_FEE_NOT_PAID' : 'FEE_UNPAID',
      denialMessage: isDemo
        ? 'Demo registration fee confirmation does not qualify as a real payment. Complete the real $1 USD registration fee before identity verification.'
        : 'Complete the $1 USD registration fee payment before starting identity verification.'
    };
  }
  return { allowed: true, redirectTo: null, denialCode: null, denialMessage: null };
}

export function getDocumentRequirementForType(
  documentType: IdentityDocumentType,
  fromServer?: readonly IdentityDocumentRequirementView[]
): IdentityDocumentRequirementView {
  const match = fromServer?.find((r) => r.documentType === documentType);
  if (match) return match;

  if (documentType === 'PASSPORT') {
    return {
      documentType: 'PASSPORT',
      requiredKinds: ['DOCUMENT_DATA_PAGE', 'SELFIE'],
      optionalKinds: ['DOCUMENT_BACK']
    };
  }
  return {
    documentType,
    requiredKinds: ['DOCUMENT_FRONT', 'DOCUMENT_BACK', 'SELFIE'],
    optionalKinds: []
  };
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export interface FileLikeForValidation {
  name: string;
  type: string;
  size: number;
}

export function validateIdentityImageFile(
  file: FileLikeForValidation
): { ok: true; mimeType: IdentityDocumentMimeType } | { ok: false; error: string } {
  if (!file || file.size <= 0) {
    return { ok: false, error: 'Selected file is empty. Choose a valid JPEG, PNG, or WebP image.' };
  }
  if (file.size > MAX_IDENTITY_IMAGE_BYTES) {
    return {
      ok: false,
      error: `Image is too large (${formatFileSize(file.size)}). Maximum allowed size is 5.00 MB.`
    };
  }

  const normalizedMime = file.type.split(';')[0].trim().toLowerCase();
  if (!ALLOWED_IDENTITY_MIME_TYPES.includes(normalizedMime as IdentityDocumentMimeType)) {
    return {
      ok: false,
      error: 'Unsupported format. Upload a JPEG, PNG, or WebP image only (SVG, PDF, and GIF are rejected).'
    };
  }

  const lowerName = file.name.trim().toLowerCase();
  const dotIdx = lowerName.lastIndexOf('.');
  const ext = dotIdx >= 0 ? lowerName.slice(dotIdx) : '';
  const allowedExts = ALLOWED_IDENTITY_EXTENSIONS[normalizedMime as IdentityDocumentMimeType];
  if (!ext || !allowedExts.includes(ext)) {
    return {
      ok: false,
      error: `File extension (${ext || 'none'}) does not match the image format (${normalizedMime}).`
    };
  }

  return { ok: true, mimeType: normalizedMime as IdentityDocumentMimeType };
}

function isValidCalendarDate(dateStr: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}

function getAgeYears(dateStr: string, now: Date): number {
  const [y, m, d] = dateStr.split('-').map(Number);
  let age = now.getUTCFullYear() - y;
  const monthDiff = now.getUTCMonth() + 1 - m;
  if (monthDiff < 0 || (monthDiff === 0 && now.getUTCDate() < d)) {
    age -= 1;
  }
  return age;
}

export interface IdentityFormValidationErrors {
  documentType?: string;
  legalFullName?: string;
  dateOfBirth?: string;
  documentCountry?: string;
  documentNumber?: string;
  consentAccepted?: string;
}

export function validateIdentityForm(
  input: IdentityDraftPayload & { consentAccepted?: boolean },
  options: { requireConsent?: boolean; now?: Date } = {}
): { valid: boolean; errors: IdentityFormValidationErrors } {
  const errors: IdentityFormValidationErrors = {};
  const now = options.now ?? new Date();

  if (!['NATIONAL_ID', 'PASSPORT', 'DRIVERS_LICENSE'].includes(input.documentType)) {
    errors.documentType = 'Select a supported document type.';
  }

  const name = input.legalFullName.replace(/\s+/g, ' ').trim();
  if (name.length < 2 || name.length > 120) {
    errors.legalFullName = 'Enter your legal full name (2 to 120 characters).';
  }

  const dob = input.dateOfBirth.trim();
  if (!isValidCalendarDate(dob)) {
    errors.dateOfBirth = 'Enter a valid date of birth (YYYY-MM-DD).';
  } else {
    const age = getAgeYears(dob, now);
    if (age < 18 || age > 120) {
      errors.dateOfBirth = 'You must be at least 18 years old to verify your identity.';
    }
  }

  const country = input.documentCountry.trim();
  if (country.length < 2 || country.length > 64) {
    errors.documentCountry = 'Enter the issuing country for your document.';
  }

  const cleanedDocNum = input.documentNumber.replace(/[\s\-_./]+/g, '').toUpperCase();
  const minLen = input.documentType === 'DRIVERS_LICENSE' ? 4 : 5;
  const maxLen = input.documentType === 'PASSPORT' ? 20 : 24;
  if (!cleanedDocNum) {
    errors.documentNumber = 'Enter your document number.';
  } else if (!/^[A-Z0-9]+$/.test(cleanedDocNum)) {
    errors.documentNumber = 'Use only letters, numbers, spaces, or hyphens.';
  } else if (cleanedDocNum.length < minLen || cleanedDocNum.length > maxLen) {
    errors.documentNumber = `Document number must be between ${minLen} and ${maxLen} characters.`;
  }

  if (options.requireConsent && !input.consentAccepted) {
    errors.consentAccepted = 'Confirm consent to securely store and review your verification documents.';
  }

  return {
    valid: Object.keys(errors).length === 0,
    errors
  };
}

export interface IdentityStatusMeta {
  label: string;
  headline: string;
  description: string;
  nextAction: string;
  tone: 'neutral' | 'info' | 'success' | 'warning' | 'error';
}

export function getIdentityStatusMeta(
  status: IdentityVerificationStatus,
  remainingAttempts: number | null = IDENTITY_MAX_RESUBMISSIONS
): IdentityStatusMeta {
  switch (status) {
    case 'APPROVED':
      return {
        label: 'Approved',
        headline: 'Your identity passed automated local verification',
        description:
          'All required local identity checks passed. Note: local automated approval does not prove government document authenticity, face matching, or liveness because external verification providers are not configured. This status is permanent and cannot be reset by ordinary resubmissions.',
        nextAction: 'You can return to your dashboard and continue onboarding.',
        tone: 'success'
      };
    case 'PENDING_REVIEW':
      return {
        label: 'Pending review',
        headline: 'Previous submission recorded under legacy review status',
        description:
          'This historical submission used an earlier pending status. New submissions are evaluated automatically using local verification checks; government authenticity, face matching, and liveness providers are not configured.',
        nextAction: 'No further uploads are needed for this legacy record.',
        tone: 'info'
      };
    case 'RESUBMISSION_REQUIRED':
      return {
        label: 'Resubmission required',
        headline: 'Updates needed before review can continue',
        description:
          'One or more details or document images did not pass initial verification checks. Review the feedback below and resubmit updated information.',
        nextAction:
          remainingAttempts === null
            ? 'You can update your details or images and resubmit your verification.'
            : remainingAttempts > 0
              ? `You have ${remainingAttempts} resubmission ${remainingAttempts === 1 ? 'attempt' : 'attempts'} remaining.`
              : 'You can update your details or images and resubmit your verification.',
        tone: 'warning'
      };
    case 'REJECTED':
      return {
        label: 'Rejected',
        headline: 'Identity verification could not be approved',
        description:
          'Your verification submission was rejected. Check the reason listed below for details.',
        nextAction:
          remainingAttempts === null
            ? 'You may submit updated documents to retry identity verification.'
            : remainingAttempts > 0
              ? `You may submit updated documents (${remainingAttempts} ${remainingAttempts === 1 ? 'attempt' : 'attempts'} remaining).`
              : 'You may submit updated documents to retry identity verification.',
        tone: 'error'
      };
    case 'NOT_STARTED':
    default:
      return {
        label: 'Not started',
        headline: 'Verify your Worker identity',
        description:
          'Select an accepted government document, enter your details as printed, and upload clear images to submit for review.',
        nextAction: 'Complete your details, upload all required images, and submit for review.',
        tone: 'neutral'
      };
  }
}

export function isIdentityEditable(
  status: IdentityVerificationStatus,
  resubmission?: Pick<IdentityResubmissionInfo, 'canResubmit' | 'remainingAttempts'> | null
): boolean {
  if (status === 'APPROVED' || status === 'PENDING_REVIEW') return false;
  if (status === 'NOT_STARTED') return true;
  if (!resubmission) return false;
  if (resubmission.remainingAttempts === null) return resubmission.canResubmit;
  return resubmission.canResubmit && resubmission.remainingAttempts > 0;
}

export function getFriendlyIdentityError(
  code: string | undefined,
  fallback?: string
): string {
  switch (code) {
    case 'DUPLICATE_CNIC':
      return 'An account already exists with this CNIC. You cannot create another Worker account using the same CNIC. Please sign in to your existing account or recover your account access.';
    case 'REGISTRATION_FEE_PAYMENT_REQUIRED':
      return 'A real $1.00 USD registration fee payment is required before accessing identity verification. Demo confirmation does not qualify as paid.';
    case 'EMAIL_VERIFICATION_REQUIRED':
      return 'Please verify your email address before continuing.';
    case 'PHONE_VERIFICATION_REQUIRED':
      return 'Please verify your phone number before continuing.';
    case 'IDENTITY_LEGACY_EXEMPT':
      return 'Legacy Worker accounts are not enrolled in this identity verification workflow.';
    case 'WORKER_ONLY':
      return 'Identity verification is available only for Worker accounts.';
    case 'AUTH_REQUIRED':
      return 'Your session has expired. Please sign in again to continue.';
    case 'IDENTITY_ALREADY_APPROVED':
      return 'Your identity verification is already approved and cannot be modified.';
    case 'IDENTITY_UNDER_REVIEW':
      return 'Your submission is currently under review and cannot be changed.';
    case 'RESUBMISSION_LIMIT_REACHED':
      return 'Resubmission is currently unavailable. Please refresh and try again.';
    case 'DRAFT_REQUIRED':
      return 'Save your identity details first before uploading documents.';
    case 'FILE_TOO_LARGE':
    case 'PAYLOAD_TOO_LARGE':
      return 'Image exceeds the 5 MB limit. Compress or resize the file and try again.';
    case 'UNSUPPORTED_FORMAT':
    case 'MIME_MISMATCH':
    case 'EXTENSION_MISMATCH':
      return 'Only genuine JPEG, PNG, and WebP images are accepted.';
    case 'MALFORMED_IMAGE':
    case 'IMAGE_DIMENSIONS_INVALID':
    case 'IMAGE_QUALITY_REJECTED':
      return fallback || 'Image could not be verified. Upload a clear, uncorrupted photo.';
    case 'RATE_LIMIT_REACHED':
    case 'IP_RATE_LIMIT_REACHED':
      return 'Too many requests in a short time. Please wait a moment and try again.';
    case 'IDENTITY_HASHING_NOT_CONFIGURED':
    case 'INVALID_ENCRYPTION_KEY':
    case 'STORAGE_NOT_CONFIGURED':
      return 'Identity verification storage is temporarily unavailable. Please try again later.';
    default:
      return fallback || 'Unable to complete this identity verification request. Please try again.';
  }
}

export function formatShortDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric'
  });
}

// =============================================================================
// Backend API Integration (uses all 8 existing /api/auth/identity/* endpoints)
// =============================================================================

export function fetchIdentityStatus(): Promise<IdentityStatusResponse> {
  return apiFetch<IdentityStatusResponse>('/auth/identity/status');
}

export function fetchIdentityHistory(): Promise<IdentityHistoryResponse> {
  return apiFetch<IdentityHistoryResponse>('/auth/identity/history');
}

export function fetchIdentityRequirements(
  documentType?: IdentityDocumentType
): Promise<IdentityRequirementsResponse> {
  const query = documentType
    ? `?documentType=${encodeURIComponent(documentType)}`
    : '';
  return apiFetch<IdentityRequirementsResponse>(`/auth/identity/requirements${query}`);
}

export function saveIdentityDraft(
  payload: IdentityDraftPayload
): Promise<IdentityDraftResponse> {
  return apiFetch<IdentityDraftResponse>('/auth/identity/draft', {
    method: 'POST',
    body: JSON.stringify(payload)
  });
}

export function uploadIdentityDocument(
  params: {
    file: File;
    kind: IdentityDocumentKind;
    documentType: IdentityDocumentType;
    replace?: boolean;
  },
  onProgress?: (percent: number) => void
): Promise<IdentityDocumentUploadResponse> {
  const formData = new FormData();
  formData.append('kind', params.kind);
  formData.append('documentType', params.documentType);
  if (params.replace) {
    formData.append('replace', 'true');
  }
  formData.append('file', params.file, params.file.name);

  if (typeof XMLHttpRequest === 'undefined') {
    // Node test environment fallback
    return fetch('/api/auth/identity/documents', {
      method: 'POST',
      credentials: 'include',
      body: formData
    }).then(async (res) => {
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (!res.ok) {
        const msg =
          typeof data.error === 'string' && data.error.trim()
            ? data.error
            : `Upload failed (${res.status})`;
        throw new ApiError(msg, res.status, data);
      }
      return data as unknown as IdentityDocumentUploadResponse;
    });
  }

  return new Promise<IdentityDocumentUploadResponse>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/auth/identity/documents', true);
    xhr.withCredentials = true;

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && onProgress) {
        onProgress(Math.min(100, Math.round((event.loaded / event.total) * 100)));
      }
    };

    xhr.onload = () => {
      let data: Record<string, unknown> = {};
      try {
        data = JSON.parse(xhr.responseText || '{}') as Record<string, unknown>;
      } catch {
        data = {};
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        if (onProgress) onProgress(100);
        resolve(data as unknown as IdentityDocumentUploadResponse);
      } else {
        const msg =
          typeof data.error === 'string' && data.error.trim()
            ? data.error
            : `Upload failed (${xhr.status})`;
        reject(new ApiError(msg, xhr.status, data));
      }
    };

    xhr.onerror = () => {
      reject(new ApiError('Network error while uploading document. Please try again.', 0));
    };

    xhr.onabort = () => {
      reject(new ApiError('Document upload was cancelled.', 0));
    };

    xhr.send(formData);
  });
}

export async function fetchIdentityDocumentBlob(documentId: string): Promise<Blob> {
  const res = await fetch(
    `/api/auth/identity/documents/${encodeURIComponent(documentId)}/content`,
    {
      method: 'GET',
      credentials: 'include'
    }
  );
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    const msg =
      typeof data.error === 'string' && data.error.trim()
        ? data.error
        : `Unable to load document preview (${res.status})`;
    throw new ApiError(msg, res.status, data);
  }
  return res.blob();
}

export function deleteIdentityDocument(
  documentId: string
): Promise<IdentityDeleteDocumentResponse> {
  return apiFetch<IdentityDeleteDocumentResponse>(
    `/auth/identity/documents/${encodeURIComponent(documentId)}`,
    { method: 'DELETE' }
  );
}

export function submitIdentityVerification(
  payload?: IdentityDraftPayload
): Promise<IdentitySubmitResponse> {
  return apiFetch<IdentitySubmitResponse>('/auth/identity/submit', {
    method: 'POST',
    body: JSON.stringify(payload ?? {})
  });
}

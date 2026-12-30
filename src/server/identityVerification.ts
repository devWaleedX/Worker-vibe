import crypto from 'node:crypto';
import Busboy from 'busboy';
import type { Request } from 'express';
import type { Database } from 'sql.js';
import {
  IDENTITY_MAX_RESUBMISSIONS,
  buildOnboardingDeadlineInfo,
  canResubmitIdentityVerification,
  isRegistrationFeePaid,
  type IdentityDocumentKind,
  type IdentityDocumentMimeType,
  type IdentityDocumentType,
  type IdentitySubmissionHistoryEntry,
  type IdentityVerification,
  type IdentityVerificationStatus,
  type OnboardingDeadlineInfo,
  type RegistrationFeeMode,
  type RegistrationFeeStatus,
  type UserRole
} from '../shared/types.ts';
import { queryAll, queryOne, runStmt, runTransaction } from './db.ts';
import {
  IDENTITY_ALLOWED_KINDS,
  IDENTITY_MAX_FILE_SIZE_BYTES,
  IdentityStorageError,
  createLocalEncryptedIdentityStorage,
  detectDuplicateIdentityImageSlots,
  getIdentityDocumentKindRequirement,
  storeIdentityDocumentWithMetadata,
  validateDocumentKindSet,
  validateIdentityImage,
  type ExternalIdentityVerificationProvider,
  type IdentityDocumentStorageAdapter,
  type IdentityImageValidationInput,
  type ImageSlotChecksumInput
} from './identityStorage.ts';
import {
  compareIdentityNames,
  getDefaultLocalOcrExtractor,
  normalizeCountryCodeOrName
} from './localOcr.ts';
import {
  getCountryHashLookupVariants,
  normalizeCountryCodeOrNull,
  resolveCanonicalCountry
} from './ocr/countryRegistry.ts';
import { compareDocumentSides } from './ocr/documentSideComparator.ts';
import { isPermanentExpiryAllowed } from './ocr/documentProfiles.ts';
import { normalizeUnicodeDigits } from './ocr/multilingualNormalizer.ts';
import {
  parseSanitizedOcrDiagnostics,
  sanitizeDocumentDiagnostics,
  serializeSanitizedOcrDiagnostics
} from './ocr/diagnostics.ts';
import type {
  GlobalOcrExtractRequest,
  NormalizedIdentityOcrResult,
  OcrDocumentDiagnostics,
  OcrMrzFormat,
  OcrSideExtractionResult
} from './ocr/types.ts';

export const DUPLICATE_CNIC_ERROR_MESSAGE =
  'An account already exists with this CNIC. You cannot create another Worker account using the same CNIC. Please sign in to your existing account or recover your account access.';

export const IDENTITY_ALLOWED_DOCUMENT_TYPES: readonly IdentityDocumentType[] = [
  'NATIONAL_ID',
  'PASSPORT',
  'DRIVERS_LICENSE'
] as const;

export const IDENTITY_MAX_SINGLE_UPLOAD_REQUEST_BYTES = 6 * 1024 * 1024; // 5 MB image + multipart overhead
export const IDENTITY_MAX_SUBMIT_REQUEST_BYTES = 22 * 1024 * 1024; // up to 4 x 5 MB + multipart overhead
export const IDENTITY_MAX_MULTIPART_FIELDS = 10;
export const IDENTITY_MAX_MULTIPART_FIELD_BYTES = 2048;

const FORBIDDEN_CLIENT_FIELDS = new Set([
  'storagekey',
  'storage_key',
  'storagepath',
  'storage_path',
  'filepath',
  'file_path',
  'status',
  'resubmissioncount',
  'resubmission_count',
  'maxresubmissions',
  'max_resubmissions',
  'reviewedby',
  'reviewed_by',
  'reviewedat',
  'reviewed_at',
  'reviewreason',
  'review_reason',
  'encrypted',
  'sha256checksum',
  'sha256_checksum',
  'documentnumberhash',
  'document_number_hash',
  'userid',
  'user_id',
  'verificationid',
  'verification_id'
]);

const DOB_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const MIN_HMAC_SECRET_LENGTH = 32;

// =============================================================================
// Automated Check & Paid-Provider Interfaces
// =============================================================================

export type IdentityCheckOutcome =
  | 'PASS'
  | 'FAIL'
  | 'INCONCLUSIVE'
  | 'PROVIDER_NOT_CONFIGURED';

export interface IdentityCheckResult {
  check: string;
  outcome: IdentityCheckOutcome;
  severity: 'BLOCKING' | 'ADVISORY';
  reason: string;
}

export interface LocalOcrExtractedFields {
  legalFullName?: string | null;
  surname?: string | null;
  givenNames?: string | null;
  dateOfBirth?: string | null; // YYYY-MM-DD
  issueDate?: string | null; // YYYY-MM-DD (optional informative field)
  documentNumber?: string | null;
  expiryDate?: string | null; // YYYY-MM-DD
  documentCountry?: string | null;
  nationality?: string | null;
  sex?: 'M' | 'F' | 'X' | null;
  detectedMrzFormat?: OcrMrzFormat | null;
  mrzStatus?: 'VALID' | 'INVALID' | 'NOT_FOUND';
  permanentDocument?: boolean;
  ocrProfileId?: string;
  confidence?: number | null; // 0..1
}

export interface LocalOcrSides {
  primary: OcrSideExtractionResult;
  back?: OcrSideExtractionResult;
}

export type LocalOcrResult =
  | {
      status: 'EXTRACTED';
      fields: LocalOcrExtractedFields;
      engine: string;
      provenance?: NormalizedIdentityOcrResult['provenance'];
      sides?: LocalOcrSides;
      diagnostics?: OcrDocumentDiagnostics;
    }
  | {
      status: 'UNREADABLE';
      reason: string;
      sides?: LocalOcrSides;
      diagnostics?: OcrDocumentDiagnostics;
    }
  | {
      status: 'UNAVAILABLE';
      reason: string;
      sides?: LocalOcrSides;
      diagnostics?: OcrDocumentDiagnostics;
    }
  | {
      status: 'FAILED';
      reason: string;
      sides?: LocalOcrSides;
      diagnostics?: OcrDocumentDiagnostics;
    };

/**
 * Pluggable local/free OCR contract. No remote network calls are made by default.
 */
export interface LocalOcrExtractor {
  readonly engineName: string;
  extract(params: GlobalOcrExtractRequest): Promise<LocalOcrResult>;
}

export const REQUIRED_LOCAL_IDENTITY_CHECKS = [
  'DOCUMENT_TYPE_VALIDATION',
  'REQUIRED_IMAGES_PRESENT',
  'IMAGE_QUALITY_VALIDATION',
  'DUPLICATE_CNIC_REGISTRY_CHECK',
  'EXISTING_ACCOUNT_DUPLICATE_CHECK',
  'LOCAL_OCR_EXTRACTION',
  'DOCUMENT_EXPIRY_CHECK',
  'EXTRACTED_DETAILS_COMPARISON',
  'DOCUMENT_IMAGE_PAIRING_CHECK'
] as const;

export const PAID_PROVIDER_CHECK_NAMES = [
  'FACE_MATCH',
  'DUPLICATE_FACE_DETECTION',
  'LIVENESS_DETECTION',
  'DOCUMENT_AUTHENTICITY'
] as const;

export const unavailableLocalOcrExtractor: LocalOcrExtractor = {
  engineName: 'none',
  async extract(): Promise<LocalOcrResult> {
    return {
      status: 'UNAVAILABLE',
      reason:
        'No local OCR engine is configured. Automated verification could not be completed; please try resubmitting later.'
    };
  }
};

export interface PaidProviderStatuses {
  faceMatch: 'PROVIDER_NOT_CONFIGURED';
  duplicateFaceDetection: 'PROVIDER_NOT_CONFIGURED';
  livenessDetection: 'PROVIDER_NOT_CONFIGURED';
  documentAuthenticity: 'PROVIDER_NOT_CONFIGURED';
}

export function getInactivePaidProviderStatuses(): PaidProviderStatuses {
  return {
    faceMatch: 'PROVIDER_NOT_CONFIGURED',
    duplicateFaceDetection: 'PROVIDER_NOT_CONFIGURED',
    livenessDetection: 'PROVIDER_NOT_CONFIGURED',
    documentAuthenticity: 'PROVIDER_NOT_CONFIGURED'
  };
}

export interface IdentityVerificationDeps {
  storage?: IdentityDocumentStorageAdapter;
  hmacSecret?: string;
  ocrExtractor?: LocalOcrExtractor;
  externalProvider?: ExternalIdentityVerificationProvider | null;
  env?: Readonly<Record<string, string | undefined>>;
  now?: () => Date;
}

function getNow(deps?: IdentityVerificationDeps): Date {
  return deps?.now ? deps.now() : new Date();
}

function getStorage(deps?: IdentityVerificationDeps): IdentityDocumentStorageAdapter {
  if (deps?.storage) return deps.storage;
  return createLocalEncryptedIdentityStorage();
}

export function parseIdentityDocumentHmacSecret(
  rawSecret: string | undefined | null
): string {
  if (typeof rawSecret !== 'string') {
    throw new IdentityVerificationConfigError(
      'Identity document hashing secret is not configured.'
    );
  }
  const trimmed = rawSecret.trim();
  if (
    trimmed.length < MIN_HMAC_SECRET_LENGTH ||
    /^replace-with-/i.test(trimmed) ||
    /^(.)\1+$/.test(trimmed)
  ) {
    throw new IdentityVerificationConfigError(
      'Identity document hashing secret is missing or invalid.'
    );
  }
  return trimmed;
}

function getHmacSecret(deps?: IdentityVerificationDeps): string {
  return parseIdentityDocumentHmacSecret(
    deps?.hmacSecret ?? process.env.IDENTITY_DOCUMENT_HMAC_SECRET
  );
}

export class IdentityVerificationConfigError extends Error {
  readonly code = 'IDENTITY_CONFIG_ERROR';
  constructor(message: string) {
    super(message);
    this.name = 'IdentityVerificationConfigError';
  }
}

// =============================================================================
// Public-Safe Types (never expose storageKey, filesystem paths, HMAC, or full ID)
// =============================================================================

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

export interface IdentityStatusPayload {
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

// =============================================================================
// Eligibility Guard
// =============================================================================

interface IdentityUserRow {
  id: string;
  role: UserRole;
  is_legacy_account: number;
  email_verified: number;
  phone_verified: number;
  is_suspended: number;
  deleted_at: string | null;
  registration_fee_status: RegistrationFeeStatus;
  registration_fee_mode: RegistrationFeeMode;
  identity_verification_status: IdentityVerificationStatus;
  registration_fee_paid_at: string | null;
  onboarding_deadline_at: string | null;
  onboarding_completed_at: string | null;
}

export type EligibilityResult =
  | { ok: true; user: IdentityUserRow; devTestingAccess?: boolean }
  | { ok: false; status: 401 | 403; code: string; error: string };

/**
 * Development-only identity testing helper.
 * Strictly returns true ONLY when NODE_ENV === 'development'.
 * Production (and test/staging/unset) always require genuine PAID + LIVE.
 */
export function isDevIdentityTestingAllowed(
  env: Readonly<Record<string, string | undefined>> = process.env
): boolean {
  return env.NODE_ENV === 'development';
}

/**
 * Strictly requires:
 * - Active, non-suspended, non-deleted authenticated Worker (role = 'USER')
 * - Non-legacy Worker account
 * - Verified email AND verified phone
 * - Real PAID/LIVE registration fee (DEMO_COMPLETED / DEMO strictly rejected
 *   except when NODE_ENV === 'development' for local identity/OCR testing)
 */
export function checkIdentityVerificationEligibility(
  db: Database,
  userId: string,
  deps?: IdentityVerificationDeps
): EligibilityResult {
  const row = queryOne<IdentityUserRow>(
    db,
    `SELECT id, role, is_legacy_account, email_verified, phone_verified,
            is_suspended, deleted_at,
            registration_fee_status, registration_fee_mode,
            identity_verification_status,
            registration_fee_paid_at, onboarding_deadline_at, onboarding_completed_at
     FROM users
     WHERE id = ?`,
    [userId]
  );

  if (!row || row.deleted_at || Boolean(row.is_suspended)) {
    return {
      ok: false,
      status: 401,
      code: 'AUTH_REQUIRED',
      error: 'Authentication required.'
    };
  }

  if (row.role !== 'USER') {
    return {
      ok: false,
      status: 403,
      code: 'WORKER_ONLY',
      error: 'Identity verification is available only for Worker accounts.'
    };
  }

  if (Boolean(row.is_legacy_account)) {
    return {
      ok: false,
      status: 403,
      code: 'IDENTITY_LEGACY_EXEMPT',
      error: 'Legacy Worker accounts are not enrolled in this identity verification workflow.'
    };
  }

  if (!Boolean(row.email_verified)) {
    return {
      ok: false,
      status: 403,
      code: 'EMAIL_VERIFICATION_REQUIRED',
      error: 'Verify your email address before starting identity verification.'
    };
  }

  if (!Boolean(row.phone_verified)) {
    return {
      ok: false,
      status: 403,
      code: 'PHONE_VERIFICATION_REQUIRED',
      error: 'Verify your phone number before starting identity verification.'
    };
  }

  if (!isRegistrationFeePaid(row.registration_fee_status, row.registration_fee_mode)) {
    const isDemoCompleted =
      row.registration_fee_status === 'DEMO_COMPLETED' &&
      row.registration_fee_mode === 'DEMO';
    const env = deps?.env ?? process.env;
    if (isDemoCompleted && isDevIdentityTestingAllowed(env)) {
      return { ok: true, user: row, devTestingAccess: true };
    }
    const isDemo =
      row.registration_fee_status === 'DEMO_COMPLETED' ||
      row.registration_fee_mode === 'DEMO';
    return {
      ok: false,
      status: 403,
      code: 'REGISTRATION_FEE_PAYMENT_REQUIRED',
      error: isDemo
        ? 'Demo registration fee confirmation does not qualify as a real payment. Complete the real $1 USD registration fee before identity verification.'
        : 'Complete the $1 USD registration fee payment before starting identity verification.'
    };
  }

  return { ok: true, user: row, devTestingAccess: false };
}

function checkOnboardingDeadlineForIdentityWrite(
  user: IdentityUserRow,
  now: Date
): { ok: true } | { ok: false; status: 403; code: 'ONBOARDING_DEADLINE_EXPIRED'; error: string } {
  const deadline = buildOnboardingDeadlineInfo({
    registrationFeeStatus: user.registration_fee_status,
    registrationFeeMode: user.registration_fee_mode,
    registrationFeePaidAt: user.registration_fee_paid_at,
    onboardingDeadlineAt: user.onboarding_deadline_at,
    onboardingCompletedAt: user.onboarding_completed_at,
    now
  });
  if (deadline.isExpired) {
    return {
      ok: false,
      status: 403,
      code: 'ONBOARDING_DEADLINE_EXPIRED',
      error:
        'Your 30-day onboarding window has expired. A new real $1 USD registration fee payment is required to start a new 30-day window.'
    };
  }
  return { ok: true };
}

// =============================================================================
// Input Normalization & Hashing
// =============================================================================

export interface IdentityMetadataInput {
  documentType: unknown;
  legalFullName: unknown;
  dateOfBirth: unknown;
  documentCountry: unknown;
  documentNumber: unknown;
}

export interface NormalizedIdentityMetadata {
  documentType: IdentityDocumentType;
  legalFullName: string;
  dateOfBirth: string;
  documentCountry: string;
  normalizedDocumentNumber: string;
  documentNumberLast4: string;
}

export function normalizeDocumentNumber(
  documentType: IdentityDocumentType,
  raw: string
): string {
  const digitNormalized = normalizeUnicodeDigits(raw);
  const cleaned = digitNormalized.replace(/[\s\-_.\/]+/g, '').toUpperCase();
  if (!/^[A-Z0-9]+$/.test(cleaned)) {
    throw new Error('Document number may only contain letters, digits, spaces, or hyphens.');
  }
  const minLen = documentType === 'DRIVERS_LICENSE' ? 4 : 5;
  const maxLen = documentType === 'PASSPORT' ? 20 : 24;
  if (cleaned.length < minLen || cleaned.length > maxLen) {
    throw new Error(`Document number must be between ${minLen} and ${maxLen} characters.`);
  }
  return cleaned;
}

export function hashDocumentNumber(
  hmacSecret: string,
  documentCountry: string,
  documentType: IdentityDocumentType,
  normalizedDocumentNumber: string
): string {
  // Deterministic HMAC helper. New writes always pass canonical ISO-2 from resolveCanonicalCountry().
  // Legacy country strings are kept exact here so dual-lookup checks still match pre-Phase-1 hashes.
  const payload = `wv-idv-v1:${documentCountry.replace(/\s+/g, ' ').trim().toUpperCase()}:${documentType}:${normalizedDocumentNumber}`;
  return crypto.createHmac('sha256', hmacSecret).update(payload, 'utf8').digest('hex');
}

/**
 * Computes the canonical ISO-2 document hash plus deduplicated legacy alias hashes
 * so pre-Phase-1 records hashed under e.g. "PAKISTAN" or "PAK" remain protected against duplicates.
 */
export function computeCompatibleDocumentHashes(
  hmacSecret: string,
  canonicalCountryIso2: string,
  documentType: IdentityDocumentType,
  normalizedDocumentNumber: string,
  rawCountryInput?: string | null
): { canonicalHash: string; allHashes: string[] } {
  const canonical = normalizeCountryCodeOrNull(canonicalCountryIso2) ?? canonicalCountryIso2.trim().toUpperCase();
  const variants = getCountryHashLookupVariants(canonical, rawCountryInput);
  const allHashes: string[] = [];
  for (const variant of variants) {
    const h = hashDocumentNumber(hmacSecret, variant, documentType, normalizedDocumentNumber);
    if (!allHashes.includes(h)) {
      allHashes.push(h);
    }
  }
  return {
    canonicalHash: allHashes[0],
    allHashes
  };
}

function isValidCalendarDate(dateStr: string): boolean {
  const m = DOB_PATTERN.exec(dateStr);
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  );
}

function computeAgeYears(dobStr: string, now: Date): number {
  const [y, m, d] = dobStr.split('-').map(Number);
  let age = now.getUTCFullYear() - y;
  const monthDiff = now.getUTCMonth() + 1 - m;
  if (monthDiff < 0 || (monthDiff === 0 && now.getUTCDate() < d)) {
    age -= 1;
  }
  return age;
}

export function validateAndNormalizeIdentityMetadata(
  input: IdentityMetadataInput,
  now: Date = new Date()
):
  | { ok: true; data: NormalizedIdentityMetadata }
  | { ok: false; error: string } {
  const rawType = typeof input.documentType === 'string' ? input.documentType.trim().toUpperCase() : '';
  if (!IDENTITY_ALLOWED_DOCUMENT_TYPES.includes(rawType as IdentityDocumentType)) {
    return {
      ok: false,
      error: 'Select a valid document type: NATIONAL_ID, PASSPORT, or DRIVERS_LICENSE.'
    };
  }
  const documentType = rawType as IdentityDocumentType;

  const legalFullName =
    typeof input.legalFullName === 'string'
      ? input.legalFullName.replace(/\s+/g, ' ').trim()
      : '';
  if (legalFullName.length < 2 || legalFullName.length > 120) {
    return { ok: false, error: 'Enter your legal full name (2 to 120 characters).' };
  }

  const dateOfBirth =
    typeof input.dateOfBirth === 'string' ? input.dateOfBirth.trim() : '';
  if (!isValidCalendarDate(dateOfBirth)) {
    return { ok: false, error: 'Enter a valid date of birth in YYYY-MM-DD format.' };
  }
  const age = computeAgeYears(dateOfBirth, now);
  if (age < 18 || age > 120) {
    return { ok: false, error: 'You must be at least 18 years old to verify your identity.' };
  }

  const rawCountry =
    typeof input.documentCountry === 'string' ? input.documentCountry : '';
  const countryResult = resolveCanonicalCountry(rawCountry);
  if (!countryResult.ok) {
    return { ok: false, error: countryResult.message };
  }
  const documentCountry = countryResult.country.iso2;

  const rawDocNumber =
    typeof input.documentNumber === 'string' ? input.documentNumber.trim() : '';
  let normalizedDocumentNumber: string;
  try {
    normalizedDocumentNumber = normalizeDocumentNumber(documentType, rawDocNumber);
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Enter a valid document number.'
    };
  }

  const documentNumberLast4 = normalizedDocumentNumber.slice(-4);
  return {
    ok: true,
    data: {
      documentType,
      legalFullName,
      dateOfBirth,
      documentCountry,
      normalizedDocumentNumber,
      documentNumberLast4
    }
  };
}

// =============================================================================
// DB Row Mappers (strictly stripping internal hashes & storage keys)
// =============================================================================

interface IdentityVerificationDbRow {
  id: string;
  user_id: string;
  status: IdentityVerificationStatus;
  document_type: IdentityDocumentType;
  legal_full_name: string;
  date_of_birth: string;
  document_country: string;
  document_number_hash: string;
  document_number_last4: string;
  resubmission_count: number;
  max_resubmissions: number | null;
  review_reason: string | null;
  reviewed_by: string | null;
  reviewed_at: string | null;
  submitted_at: string | null;
  created_at: string;
  updated_at: string;
}

interface IdentityDocumentDbRow {
  id: string;
  verification_id: string;
  user_id: string;
  kind: IdentityDocumentKind;
  storage_key: string;
  mime_type: IdentityDocumentMimeType;
  byte_size: number;
  sha256_checksum: string;
  encrypted: number;
  created_at: string;
}

interface IdentityHistoryDbRow {
  id: string;
  verification_id: string;
  user_id: string;
  submission_number: number;
  document_type: IdentityDocumentType;
  document_number_last4: string;
  status: IdentityVerificationStatus;
  review_reason: string | null;
  reviewed_by: string | null;
  reviewed_at: string | null;
  submitted_at: string;
  created_at: string;
}

interface IdentityCheckDbRow {
  check_name: string;
  outcome: IdentityCheckOutcome;
  severity: 'BLOCKING' | 'ADVISORY';
  reason: string;
}

function mapVerificationPublic(row: IdentityVerificationDbRow): IdentityVerification {
  return {
    id: row.id,
    userId: row.user_id,
    status: row.status,
    documentType: row.document_type,
    legalFullName: row.legal_full_name,
    dateOfBirth: row.date_of_birth,
    documentCountry: row.document_country,
    documentNumberLast4: row.document_number_last4,
    resubmissionCount: Number(row.resubmission_count),
    maxResubmissions: IDENTITY_MAX_RESUBMISSIONS,
    reviewReason: row.review_reason ?? null,
    reviewedBy: row.reviewed_by ?? null,
    reviewedAt: row.reviewed_at ?? null,
    submittedAt: row.submitted_at ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function mapDocumentPublic(row: IdentityDocumentDbRow): PublicIdentityDocumentSummary {
  return {
    id: row.id,
    kind: row.kind,
    mimeType: row.mime_type,
    byteSize: Number(row.byte_size),
    encrypted: row.encrypted === 1,
    createdAt: row.created_at
  };
}

function mapHistoryPublic(row: IdentityHistoryDbRow): IdentitySubmissionHistoryEntry {
  return {
    id: row.id,
    verificationId: row.verification_id,
    userId: row.user_id,
    submissionNumber: Number(row.submission_number),
    documentType: row.document_type,
    documentNumberLast4: row.document_number_last4,
    status: row.status,
    reviewReason: row.review_reason ?? null,
    reviewedBy: row.reviewed_by ?? null,
    reviewedAt: row.reviewed_at ?? null,
    submittedAt: row.submitted_at,
    createdAt: row.created_at
  };
}

export function getRequiredDocumentCategories(
  documentType?: IdentityDocumentType
): IdentityDocumentRequirementView[] {
  const types = documentType ? [documentType] : IDENTITY_ALLOWED_DOCUMENT_TYPES;
  return types.map((dt) => {
    const req = getIdentityDocumentKindRequirement(dt);
    return {
      documentType: dt,
      requiredKinds: [...req.required],
      optionalKinds: [...req.optional]
    };
  });
}

function normalizeHashList(hashes: string | readonly string[]): string[] {
  const list = Array.isArray(hashes) ? hashes : [hashes];
  return Array.from(new Set(list.filter((h) => typeof h === 'string' && h.length > 0)));
}

function findDuplicateDocumentHash(
  db: Database,
  userId: string,
  documentNumberHashes: string | readonly string[]
): boolean {
  const hashes = normalizeHashList(documentNumberHashes);
  if (hashes.length === 0) return false;
  const placeholders = hashes.map(() => '?').join(', ');

  const registryHit = queryOne<{ owner_user_id: string | null; status: string }>(
    db,
    `SELECT owner_user_id, status
     FROM identity_document_registry
     WHERE document_number_hash IN (${placeholders})`,
    hashes
  );
  if (registryHit && registryHit.owner_user_id !== userId) {
    return true;
  }

  const verifHit = queryOne<{ user_id: string }>(
    db,
    `SELECT user_id
     FROM identity_verifications
     WHERE document_number_hash IN (${placeholders}) AND user_id != ?`,
    [...hashes, userId]
  );
  return Boolean(verifHit);
}

// =============================================================================
// Status, History, and Requirements Operations
// =============================================================================

export type IdentityApiResult<T> =
  | { ok: true; status: 200 | 201; data: T }
  | { ok: false; status: 400 | 401 | 403 | 404 | 409 | 413 | 422 | 500 | 503; code: string; error: string; details?: Record<string, unknown> };

function buildResubmissionInfo(
  status: IdentityVerificationStatus,
  resubmissionCount: number,
  _maxResubmissions: number | null = IDENTITY_MAX_RESUBMISSIONS
): IdentityResubmissionInfo {
  return {
    canResubmit: canResubmitIdentityVerification(status, resubmissionCount, null),
    resubmissionCount,
    maxResubmissions: null,
    remainingAttempts: null
  };
}

const LEGACY_MANUAL_REVIEW_PATTERN =
  /manual\s+(admin\s+)?review|queued for manual|awaiting manual/i;

export function sanitizeLegacyCheckReason(
  checkName: string,
  outcome: IdentityCheckOutcome,
  reason: string
): string {
  if (!reason || !LEGACY_MANUAL_REVIEW_PATTERN.test(reason)) {
    return reason;
  }
  if (outcome === 'PROVIDER_NOT_CONFIGURED') {
    return 'External verification provider is not configured. No automated face match, duplicate face, liveness, or government document authenticity check was performed.';
  }
  switch (checkName) {
    case 'DOCUMENT_EXPIRY_CHECK':
      return 'Document expiry date could not be reliably extracted. Please upload a clearer image showing the expiry date and resubmit.';
    case 'EXTRACTED_DETAILS_COMPARISON':
      return 'Detail comparison could not be completed because local OCR extraction was incomplete or unavailable. Please upload clearer images showing all printed text and resubmit.';
    case 'LOCAL_OCR_EXTRACTION':
      return 'Local OCR could not confidently read required document fields. Please upload clearer, well-lit document images and resubmit.';
    case 'DOCUMENT_IMAGE_PAIRING_CHECK':
      return 'Cross-image document pairing could not be completed. Please upload clearer front and back images of the same document and resubmit.';
    default:
      return reason
        .replace(/;?\s*manual\s+(admin\s+)?review\s+(is\s+)?required\.?/gi, '. Automated verification could not be completed; please upload clearer images and resubmit.')
        .replace(/queued for manual\s+(admin\s+)?review\.?/gi, 'could not be completed automatically; please resubmit.')
        .replace(/awaiting manual\s+(admin\s+)?review\.?/gi, 'requires automated resubmission.');
  }
}

function sanitizeActiveVerificationReason(reason: string | null): string | null {
  if (!reason || !LEGACY_MANUAL_REVIEW_PATTERN.test(reason)) {
    return reason;
  }
  return 'This legacy submission could not be completed under the current automated local verification policy. Please review your details, ensure your document images are clear and unexpired, and resubmit.';
}

export interface LegacyPendingReviewMigrationResult {
  verificationId: string;
  userId: string;
  previousStatus: 'PENDING_REVIEW';
  nextStatus: 'RESUBMISSION_REQUIRED' | 'REJECTED';
  resubmissionCount: number;
  reason: string;
  updatedCheckReasons: number;
}

function resolveSingleLegacyPendingReviewTx(
  db: Database,
  verifRow: IdentityVerificationDbRow,
  nowIso: string
): LegacyPendingReviewMigrationResult | null {
  if (verifRow.status !== 'PENDING_REVIEW') {
    return null;
  }

  const resubCount = Number(verifRow.resubmission_count);

  const latestHist = queryOne<{ submission_number: number }>(
    db,
    `SELECT submission_number
     FROM identity_verification_history
     WHERE verification_id = ? AND user_id = ?
     ORDER BY submission_number DESC
     LIMIT 1`,
    [verifRow.id, verifRow.user_id]
  );

  const latestCheckSub = latestHist
    ? Number(latestHist.submission_number)
    : Number(
        queryOne<{ max_sub: number | null }>(
          db,
          `SELECT MAX(submission_number) AS max_sub
           FROM identity_verification_checks
           WHERE verification_id = ? AND user_id = ?`,
          [verifRow.id, verifRow.user_id]
        )?.max_sub ?? 0
      );

  const storedChecks = queryAll<
    IdentityCheckDbRow & { id: string }
  >(
    db,
    `SELECT id, check_name, outcome, severity, reason
     FROM identity_verification_checks
     WHERE verification_id = ? AND user_id = ? AND submission_number = ?
     ORDER BY id ASC`,
    [verifRow.id, verifRow.user_id, latestCheckSub]
  );

  let updatedCheckReasons = 0;
  const sanitizedChecks: IdentityCheckResult[] = storedChecks.map((row) => {
    const cleanReason = sanitizeLegacyCheckReason(row.check_name, row.outcome, row.reason);
    if (cleanReason !== row.reason) {
      runStmt(
        db,
        `UPDATE identity_verification_checks SET reason = ? WHERE id = ?`,
        [cleanReason, row.id]
      );
      updatedCheckReasons += 1;
    }
    return {
      check: row.check_name,
      outcome: row.outcome,
      severity: row.severity,
      reason: cleanReason
    };
  });

  // Never auto-approve a legacy PENDING_REVIEW submission from stale stored PASS results.
  // Do NOT increment resubmission_count during migration.
  const evaluated = evaluateIdentityDecision({
    checks: sanitizedChecks,
    nextResubmissionCount: resubCount,
    maxResubmissions: null
  });

  const nextStatus: 'RESUBMISSION_REQUIRED' | 'REJECTED' =
    evaluated.decision === 'APPROVED' ? 'RESUBMISSION_REQUIRED' : evaluated.decision;

  const nextReason =
    evaluated.decision === 'APPROVED'
      ? 'This legacy submission cannot be approved automatically from stored historical check results. Please review your details and resubmit under the automated local verification policy.'
      : sanitizeActiveVerificationReason(evaluated.reason) ||
        'One or more required local checks could not be completed automatically. Please review your details, upload clearer document images, and resubmit.';

  runStmt(
    db,
    `UPDATE identity_verifications
     SET status = ?,
         review_reason = ?,
         updated_at = ?
     WHERE id = ? AND user_id = ? AND status = 'PENDING_REVIEW'`,
    [nextStatus, nextReason, nowIso, verifRow.id, verifRow.user_id]
  );

  runStmt(
    db,
    `UPDATE users
     SET identity_verification_status = ?,
         updated_at = ?
     WHERE id = ? AND identity_verification_status != 'APPROVED'`,
    [nextStatus, nowIso, verifRow.user_id]
  );

  return {
    verificationId: verifRow.id,
    userId: verifRow.user_id,
    previousStatus: 'PENDING_REVIEW',
    nextStatus,
    resubmissionCount: resubCount,
    reason: nextReason,
    updatedCheckReasons
  };
}

/**
 * Safely and idempotently resolves a single Worker's legacy PENDING_REVIEW submission
 * (without incrementing resubmission_count or altering documents/registry/history).
 */
export function resolveLegacyPendingReviewForUser(
  db: Database,
  userId: string,
  now: Date = new Date()
): LegacyPendingReviewMigrationResult | null {
  const pendingRow = queryOne<IdentityVerificationDbRow>(
    db,
    `SELECT * FROM identity_verifications WHERE user_id = ? AND status = 'PENDING_REVIEW'`,
    [userId]
  );
  if (!pendingRow) {
    // Also keep users.identity_verification_status in sync if an identity_verifications
    // row was already migrated away from PENDING_REVIEW while users remained stale.
    const existingVerif = queryOne<{ status: IdentityVerificationStatus }>(
      db,
      `SELECT status FROM identity_verifications WHERE user_id = ?`,
      [userId]
    );
    if (existingVerif && existingVerif.status !== 'PENDING_REVIEW') {
      const userStatusRow = queryOne<{ identity_verification_status: IdentityVerificationStatus }>(
        db,
        `SELECT identity_verification_status FROM users WHERE id = ?`,
        [userId]
      );
      if (userStatusRow?.identity_verification_status === 'PENDING_REVIEW') {
        runTransaction(db, () => {
          runStmt(
            db,
            `UPDATE users
             SET identity_verification_status = ?,
                 updated_at = ?
             WHERE id = ? AND identity_verification_status = 'PENDING_REVIEW'`,
            [existingVerif.status, now.toISOString(), userId]
          );
        });
      }
    }
    return null;
  }

  return runTransaction(db, () =>
    resolveSingleLegacyPendingReviewTx(db, pendingRow, now.toISOString())
  );
}

/**
 * Batch migration run on server startup (and callable directly in maintenance/tests).
 * Re-evaluates all legacy PENDING_REVIEW rows in identity_verifications idempotently.
 */
export function migrateLegacyPendingReviewSubmissions(
  db: Database,
  now: Date = new Date()
): { migratedCount: number; results: LegacyPendingReviewMigrationResult[] } {
  const pendingRows = queryAll<IdentityVerificationDbRow>(
    db,
    `SELECT * FROM identity_verifications WHERE status = 'PENDING_REVIEW' ORDER BY created_at ASC`
  );
  if (pendingRows.length === 0) {
    return { migratedCount: 0, results: [] };
  }

  const nowIso = now.toISOString();
  const results = runTransaction(db, () => {
    const out: LegacyPendingReviewMigrationResult[] = [];
    for (const row of pendingRows) {
      const res = resolveSingleLegacyPendingReviewTx(db, row, nowIso);
      if (res) out.push(res);
    }
    return out;
  });

  return { migratedCount: results.length, results };
}

export function getWorkerIdentityStatus(
  db: Database,
  userId: string,
  deps?: IdentityVerificationDeps
): IdentityApiResult<IdentityStatusPayload> {
  const elig = checkIdentityVerificationEligibility(db, userId, deps);
  if (!elig.ok) {
    return { ok: false, status: elig.status, code: elig.code, error: elig.error };
  }

  resolveLegacyPendingReviewForUser(db, userId, getNow(deps));

  const verifRow = queryOne<IdentityVerificationDbRow>(
    db,
    `SELECT * FROM identity_verifications WHERE user_id = ?`,
    [userId]
  );

  const docs = verifRow
    ? queryAll<IdentityDocumentDbRow>(
        db,
        `SELECT * FROM identity_documents WHERE verification_id = ? AND user_id = ? ORDER BY created_at ASC`,
        [verifRow.id, userId]
      ).map(mapDocumentPublic)
    : [];

  const history = verifRow
    ? queryAll<IdentityHistoryDbRow>(
        db,
        `SELECT * FROM identity_verification_history
         WHERE verification_id = ? AND user_id = ?
         ORDER BY submission_number DESC`,
        [verifRow.id, userId]
      ).map(mapHistoryPublic)
    : [];

  let latestChecks: IdentityCheckResult[] = [];
  if (verifRow && history.length > 0) {
    const latestSubmissionNum = history[0].submissionNumber;
    latestChecks = queryAll<IdentityCheckDbRow>(
      db,
      `SELECT check_name, outcome, severity, reason
       FROM identity_verification_checks
       WHERE verification_id = ? AND user_id = ? AND submission_number = ?
       ORDER BY id ASC`,
      [verifRow.id, userId, latestSubmissionNum]
    ).map((c) => ({
      check: c.check_name,
      outcome: c.outcome,
      severity: c.severity,
      reason: sanitizeLegacyCheckReason(c.check_name, c.outcome, c.reason)
    }));
  }

  const effectiveStatus: IdentityVerificationStatus = verifRow
    ? verifRow.status
    : elig.user.identity_verification_status;
  const resubCount = verifRow ? Number(verifRow.resubmission_count) : 0;

  const publicVerification = verifRow ? mapVerificationPublic(verifRow) : null;
  if (publicVerification) {
    publicVerification.reviewReason = sanitizeActiveVerificationReason(
      publicVerification.reviewReason
    );
  }

  return {
    ok: true,
    status: 200,
    data: {
      status: effectiveStatus,
      verification: publicVerification,
      documents: docs,
      history,
      latestChecks,
      resubmission: buildResubmissionInfo(effectiveStatus, resubCount),
      requiredDocuments: getRequiredDocumentCategories(verifRow?.document_type),
      deadline: buildOnboardingDeadlineInfo({
        registrationFeeStatus: elig.user.registration_fee_status,
        registrationFeeMode: elig.user.registration_fee_mode,
        registrationFeePaidAt: elig.user.registration_fee_paid_at,
        onboardingDeadlineAt: elig.user.onboarding_deadline_at,
        onboardingCompletedAt: elig.user.onboarding_completed_at,
        now: getNow(deps)
      }),
      paidProviders: getInactivePaidProviderStatuses(),
      ...(elig.devTestingAccess ? { devTestingAccess: true } : {})
    }
  };
}

export interface WorkerOcrDiagnosticsEntry {
  submissionNumber: number;
  createdAt: string;
  diagnostics: OcrDocumentDiagnostics;
}

export function getWorkerIdentityOcrDiagnostics(
  db: Database,
  userId: string,
  deps?: IdentityVerificationDeps
): IdentityApiResult<{
  entries: WorkerOcrDiagnosticsEntry[];
}> {
  const elig = checkIdentityVerificationEligibility(db, userId, deps);
  if (!elig.ok) {
    return { ok: false, status: elig.status, code: elig.code, error: elig.error };
  }

  const verifRow = queryOne<IdentityVerificationDbRow>(
    db,
    `SELECT * FROM identity_verifications WHERE user_id = ?`,
    [userId]
  );
  if (!verifRow) {
    return { ok: true, status: 200, data: { entries: [] } };
  }

  const rows = queryAll<{
    submission_number: number;
    diagnostics_json: string;
    created_at: string;
  }>(
    db,
    `SELECT submission_number, diagnostics_json, created_at
     FROM identity_verification_ocr_diagnostics
     WHERE verification_id = ? AND user_id = ?
     ORDER BY submission_number DESC`,
    [verifRow.id, userId]
  );

  const entries: WorkerOcrDiagnosticsEntry[] = [];
  for (const row of rows) {
    const sanitized = parseSanitizedOcrDiagnostics(row.diagnostics_json);
    if (sanitized) {
      entries.push({
        submissionNumber: Number(row.submission_number),
        createdAt: row.created_at,
        diagnostics: sanitized
      });
    }
  }

  return { ok: true, status: 200, data: { entries } };
}

export function getWorkerIdentityHistory(
  db: Database,
  userId: string,
  deps?: IdentityVerificationDeps
): IdentityApiResult<{
  status: IdentityVerificationStatus;
  history: IdentitySubmissionHistoryEntry[];
  resubmission: IdentityResubmissionInfo;
}> {
  const elig = checkIdentityVerificationEligibility(db, userId, deps);
  if (!elig.ok) {
    return { ok: false, status: elig.status, code: elig.code, error: elig.error };
  }

  resolveLegacyPendingReviewForUser(db, userId, getNow(deps));

  const verifRow = queryOne<IdentityVerificationDbRow>(
    db,
    `SELECT * FROM identity_verifications WHERE user_id = ?`,
    [userId]
  );

  const history = verifRow
    ? queryAll<IdentityHistoryDbRow>(
        db,
        `SELECT * FROM identity_verification_history
         WHERE verification_id = ? AND user_id = ?
         ORDER BY submission_number DESC`,
        [verifRow.id, userId]
      ).map(mapHistoryPublic)
    : [];

  const status = verifRow ? verifRow.status : elig.user.identity_verification_status;
  const resubCount = verifRow ? Number(verifRow.resubmission_count) : 0;

  return {
    ok: true,
    status: 200,
    data: {
      status,
      history,
      resubmission: buildResubmissionInfo(status, resubCount)
    }
  };
}

// =============================================================================
// Draft Initialization / Update
// =============================================================================

export function upsertWorkerIdentityDraft(
  db: Database,
  userId: string,
  input: IdentityMetadataInput,
  deps?: IdentityVerificationDeps
): IdentityApiResult<{
  verification: IdentityVerification;
  requiredDocuments: IdentityDocumentRequirementView;
  resubmission: IdentityResubmissionInfo;
}> {
  const elig = checkIdentityVerificationEligibility(db, userId, deps);
  if (!elig.ok) {
    return { ok: false, status: elig.status, code: elig.code, error: elig.error };
  }

  const now = getNow(deps);
  const nowIso = now.toISOString();
  const normalized = validateAndNormalizeIdentityMetadata(input, now);
  if (!normalized.ok) {
    return { ok: false, status: 400, code: 'INVALID_IDENTITY_INPUT', error: normalized.error };
  }

  let hmacSecret: string;
  try {
    hmacSecret = getHmacSecret(deps);
  } catch {
    return {
      ok: false,
      status: 503,
      code: 'IDENTITY_HASHING_NOT_CONFIGURED',
      error: 'Identity verification service is not fully configured right now.'
    };
  }

  const {
    documentType,
    legalFullName,
    dateOfBirth,
    documentCountry,
    normalizedDocumentNumber,
    documentNumberLast4
  } = normalized.data;
  const { canonicalHash: documentNumberHash, allHashes: compatibleHashes } =
    computeCompatibleDocumentHashes(
      hmacSecret,
      documentCountry,
      documentType,
      normalizedDocumentNumber,
      typeof input.documentCountry === 'string' ? input.documentCountry : null
    );

  resolveLegacyPendingReviewForUser(db, userId, now);

  const existing = queryOne<IdentityVerificationDbRow>(
    db,
    `SELECT * FROM identity_verifications WHERE user_id = ?`,
    [userId]
  );

  if (existing?.status === 'APPROVED') {
    return {
      ok: false,
      status: 409,
      code: 'IDENTITY_ALREADY_APPROVED',
      error: 'Your identity verification is already approved and cannot be modified.'
    };
  }
  const draftDeadlineCheck = checkOnboardingDeadlineForIdentityWrite(elig.user, now);
  if (!draftDeadlineCheck.ok) {
    return draftDeadlineCheck;
  }
  if (existing?.status === 'PENDING_REVIEW') {
    return {
      ok: false,
      status: 409,
      code: 'IDENTITY_UNDER_REVIEW',
      error: 'Your identity verification is currently under review and cannot be modified.'
    };
  }

  if (findDuplicateDocumentHash(db, userId, compatibleHashes)) {
    return {
      ok: false,
      status: 409,
      code: 'DUPLICATE_CNIC',
      error: DUPLICATE_CNIC_ERROR_MESSAGE
    };
  }

  try {
    const saved = runTransaction<IdentityVerificationDbRow>(db, () => {
      if (!existing) {
        const id = `idver_${crypto.randomBytes(12).toString('hex')}`;
        runStmt(
          db,
          `INSERT INTO identity_verifications (
            id, user_id, status, document_type, legal_full_name, date_of_birth,
            document_country, document_number_hash, document_number_last4,
            resubmission_count, max_resubmissions, created_at, updated_at
          ) VALUES (?, ?, 'NOT_STARTED', ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`,
          [
            id,
            userId,
            documentType,
            legalFullName,
            dateOfBirth,
            documentCountry,
            documentNumberHash,
            documentNumberLast4,
            IDENTITY_MAX_RESUBMISSIONS,
            nowIso,
            nowIso
          ]
        );
      } else {
        runStmt(
          db,
          `UPDATE identity_verifications
           SET document_type = ?,
               legal_full_name = ?,
               date_of_birth = ?,
               document_country = ?,
               document_number_hash = ?,
               document_number_last4 = ?,
               updated_at = ?
           WHERE id = ? AND user_id = ? AND status != 'APPROVED' AND status != 'PENDING_REVIEW'`,
          [
            documentType,
            legalFullName,
            dateOfBirth,
            documentCountry,
            documentNumberHash,
            documentNumberLast4,
            nowIso,
            existing.id,
            userId
          ]
        );
      }

      const row = queryOne<IdentityVerificationDbRow>(
        db,
        `SELECT * FROM identity_verifications WHERE user_id = ?`,
        [userId]
      );
      if (!row) {
        throw new Error('Failed to save identity verification draft.');
      }
      return row;
    });

    const req = getIdentityDocumentKindRequirement(saved.document_type);
    return {
      ok: true,
      status: existing ? 200 : 201,
      data: {
        verification: mapVerificationPublic(saved),
        requiredDocuments: {
          documentType: saved.document_type,
          requiredKinds: [...req.required],
          optionalKinds: [...req.optional]
        },
        resubmission: buildResubmissionInfo(
          saved.status,
          Number(saved.resubmission_count)
        )
      }
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    if (/UNIQUE constraint/i.test(msg) && /document_number_hash/i.test(msg)) {
      return {
        ok: false,
        status: 409,
        code: 'DUPLICATE_CNIC',
        error: DUPLICATE_CNIC_ERROR_MESSAGE
      };
    }
    return {
      ok: false,
      status: 500,
      code: 'IDENTITY_DRAFT_FAILED',
      error: 'Unable to save identity verification details right now.'
    };
  }
}

// =============================================================================
// Document Upload, Deletion, and Owner-Only Access
// =============================================================================

export async function uploadWorkerIdentityDocument(params: {
  db: Database;
  userId: string;
  kindRaw: unknown;
  documentTypeRaw?: unknown;
  replace?: boolean;
  file: IdentityImageValidationInput;
  deps?: IdentityVerificationDeps;
}): Promise<IdentityApiResult<{ document: PublicIdentityDocumentSummary }>> {
  const elig = checkIdentityVerificationEligibility(params.db, params.userId, params.deps);
  if (!elig.ok) {
    return { ok: false, status: elig.status, code: elig.code, error: elig.error };
  }

  resolveLegacyPendingReviewForUser(params.db, params.userId, getNow(params.deps));

  const verifRow = queryOne<IdentityVerificationDbRow>(
    params.db,
    `SELECT * FROM identity_verifications WHERE user_id = ?`,
    [params.userId]
  );
  if (!verifRow) {
    return {
      ok: false,
      status: 409,
      code: 'DRAFT_REQUIRED',
      error: 'Save your identity details before uploading documents.'
    };
  }
  if (verifRow.status === 'APPROVED') {
    return {
      ok: false,
      status: 409,
      code: 'IDENTITY_ALREADY_APPROVED',
      error: 'Your identity verification is already approved and documents cannot be changed.'
    };
  }
  const uploadDeadlineCheck = checkOnboardingDeadlineForIdentityWrite(elig.user, getNow(params.deps));
  if (!uploadDeadlineCheck.ok) {
    return uploadDeadlineCheck;
  }
  if (verifRow.status === 'PENDING_REVIEW') {
    return {
      ok: false,
      status: 409,
      code: 'IDENTITY_UNDER_REVIEW',
      error: 'Your identity verification is currently under review and documents cannot be changed.'
    };
  }

  if (typeof params.documentTypeRaw === 'string' && params.documentTypeRaw.trim()) {
    const suppliedType = params.documentTypeRaw.trim().toUpperCase();
    if (suppliedType !== verifRow.document_type) {
      return {
        ok: false,
        status: 400,
        code: 'DOCUMENT_TYPE_MISMATCH',
        error: 'Uploaded document type does not match your saved verification document type.'
      };
    }
  }

  const kindStr = typeof params.kindRaw === 'string' ? params.kindRaw.trim().toUpperCase() : '';
  if (!IDENTITY_ALLOWED_KINDS.includes(kindStr as IdentityDocumentKind)) {
    return {
      ok: false,
      status: 400,
      code: 'INVALID_DOCUMENT_KIND',
      error: 'Select a valid document image category.'
    };
  }
  const kind = kindStr as IdentityDocumentKind;

  const req = getIdentityDocumentKindRequirement(verifRow.document_type);
  const allowedKinds = new Set<IdentityDocumentKind>([...req.required, ...req.optional]);
  if (!allowedKinds.has(kind)) {
    return {
      ok: false,
      status: 400,
      code: 'DOCUMENT_KIND_NOT_ALLOWED',
      error: `${kind} is not accepted for document type ${verifRow.document_type}.`
    };
  }

  const existingSameKind = queryOne<IdentityDocumentDbRow>(
    params.db,
    `SELECT * FROM identity_documents
     WHERE verification_id = ? AND user_id = ? AND kind = ?`,
    [verifRow.id, params.userId, kind]
  );

  if (existingSameKind && !params.replace) {
    return {
      ok: false,
      status: 409,
      code: 'DUPLICATE_DOCUMENT_KIND',
      error: `A ${kind} image has already been uploaded. Set replace=true to replace it.`
    };
  }

  let storage: IdentityDocumentStorageAdapter;
  try {
    storage = getStorage(params.deps);
  } catch (err) {
    return {
      ok: false,
      status: 503,
      code: err instanceof IdentityStorageError ? err.code : 'STORAGE_NOT_CONFIGURED',
      error: 'Identity document storage is not configured right now.'
    };
  }

  const otherSlotRows = queryAll<IdentityDocumentDbRow>(
    params.db,
    `SELECT kind, sha256_checksum FROM identity_documents
     WHERE verification_id = ? AND user_id = ? AND kind != ?`,
    [verifRow.id, params.userId, kind]
  );
  if (
    otherSlotRows.length > 0 &&
    Buffer.isBuffer(params.file.buffer) &&
    params.file.buffer.length > 0
  ) {
    const dupCheck = detectDuplicateIdentityImageSlots([
      ...otherSlotRows.map((row) => ({
        kind: row.kind,
        sha256Checksum: row.sha256_checksum
      })),
      { kind, buffer: params.file.buffer }
    ]);
    if (dupCheck.status === 'DUPLICATE') {
      return {
        ok: false,
        status: 400,
        code: 'DUPLICATE_IMAGE_CONTENT',
        error: dupCheck.message
      };
    }
    if (dupCheck.status === 'UNAVAILABLE') {
      return {
        ok: false,
        status: 500,
        code: 'IMAGE_CHECKSUM_UNAVAILABLE',
        error: dupCheck.message
      };
    }
  }

  try {
    const storedResult = await storeIdentityDocumentWithMetadata({
      db: params.db,
      storage,
      upload: params.file,
      verificationId: verifRow.id,
      userId: params.userId,
      kind,
      now: getNow(params.deps)
    });

    if (existingSameKind && params.replace) {
      runStmt(
        params.db,
        `DELETE FROM identity_documents WHERE id = ? AND user_id = ?`,
        [existingSameKind.id, params.userId]
      );
      try {
        await storage.deleteObject(existingSameKind.storage_key);
      } catch {
        // Best-effort cleanup of replaced encrypted file
      }
    }

    return {
      ok: true,
      status: 201,
      data: {
        document: {
          id: storedResult.metadata.id,
          kind: storedResult.metadata.kind,
          mimeType: storedResult.metadata.mimeType,
          byteSize: storedResult.metadata.byteSize,
          encrypted: storedResult.metadata.encrypted,
          createdAt: storedResult.metadata.createdAt
        }
      }
    };
  } catch (err) {
    if (err instanceof IdentityStorageError) {
      const statusMap: Record<string, 400 | 413 | 500 | 503> = {
        EMPTY_FILE: 400,
        INVALID_FILE: 400,
        FILE_TOO_LARGE: 413,
        UNSUPPORTED_FORMAT: 400,
        MIME_MISMATCH: 400,
        EXTENSION_MISMATCH: 400,
        MALFORMED_IMAGE: 400,
        IMAGE_DIMENSIONS_INVALID: 400,
        IMAGE_QUALITY_REJECTED: 400,
        INVALID_ENCRYPTION_KEY: 503,
        UNSAFE_STORAGE_DIR: 503
      };
      return {
        ok: false,
        status: statusMap[err.code] ?? 500,
        code: err.code,
        error: err.message
      };
    }
    return {
      ok: false,
      status: 500,
      code: 'UPLOAD_FAILED',
      error: 'Unable to store identity document right now.'
    };
  }
}

export async function deleteWorkerIdentityDocument(
  db: Database,
  userId: string,
  documentId: string,
  deps?: IdentityVerificationDeps
): Promise<IdentityApiResult<{ deleted: true; documentId: string }>> {
  const elig = checkIdentityVerificationEligibility(db, userId, deps);
  if (!elig.ok) {
    return { ok: false, status: elig.status, code: elig.code, error: elig.error };
  }

  const doc = queryOne<IdentityDocumentDbRow>(
    db,
    `SELECT * FROM identity_documents WHERE id = ?`,
    [documentId]
  );
  if (!doc) {
    return { ok: false, status: 404, code: 'DOCUMENT_NOT_FOUND', error: 'Document not found.' };
  }
  if (doc.user_id !== userId) {
    return {
      ok: false,
      status: 403,
      code: 'FORBIDDEN_DOCUMENT_ACCESS',
      error: 'You do not have permission to access this document.'
    };
  }

  resolveLegacyPendingReviewForUser(db, userId, getNow(deps));

  const verif = queryOne<IdentityVerificationDbRow>(
    db,
    `SELECT * FROM identity_verifications WHERE id = ? AND user_id = ?`,
    [doc.verification_id, userId]
  );
  if (!verif || verif.status === 'APPROVED' || verif.status === 'PENDING_REVIEW') {
    return {
      ok: false,
      status: 409,
      code: 'DOCUMENT_LOCKED',
      error: 'Documents cannot be deleted while verification is under review or approved.'
    };
  }
  const deleteDeadlineCheck = checkOnboardingDeadlineForIdentityWrite(elig.user, getNow(deps));
  if (!deleteDeadlineCheck.ok) {
    return deleteDeadlineCheck;
  }

  let storage: IdentityDocumentStorageAdapter;
  try {
    storage = getStorage(deps);
  } catch {
    return {
      ok: false,
      status: 503,
      code: 'STORAGE_NOT_CONFIGURED',
      error: 'Identity document storage is not configured right now.'
    };
  }

  runStmt(db, `DELETE FROM identity_documents WHERE id = ? AND user_id = ?`, [doc.id, userId]);
  try {
    await storage.deleteObject(doc.storage_key);
  } catch {
    // Metadata removed; ignore orphaned delete error to avoid false 500
  }

  return {
    ok: true,
    status: 200,
    data: { deleted: true, documentId: doc.id }
  };
}

export async function readWorkerOwnIdentityDocument(
  db: Database,
  userId: string,
  documentId: string,
  deps?: IdentityVerificationDeps
): Promise<
  | { ok: true; mimeType: IdentityDocumentMimeType; buffer: Buffer }
  | { ok: false; status: 401 | 403 | 404 | 500 | 503; code: string; error: string }
> {
  const elig = checkIdentityVerificationEligibility(db, userId, deps);
  if (!elig.ok) {
    return { ok: false, status: elig.status, code: elig.code, error: elig.error };
  }

  const doc = queryOne<IdentityDocumentDbRow>(
    db,
    `SELECT * FROM identity_documents WHERE id = ?`,
    [documentId]
  );
  if (!doc) {
    return { ok: false, status: 404, code: 'DOCUMENT_NOT_FOUND', error: 'Document not found.' };
  }
  if (doc.user_id !== userId) {
    return {
      ok: false,
      status: 403,
      code: 'FORBIDDEN_DOCUMENT_ACCESS',
      error: 'You do not have permission to access this document.'
    };
  }

  try {
    const storage = getStorage(deps);
    const buffer = await storage.getDecrypted(doc.storage_key);
    return { ok: true, mimeType: doc.mime_type, buffer };
  } catch (err) {
    if (err instanceof IdentityStorageError && err.code === 'FILE_NOT_FOUND') {
      return { ok: false, status: 404, code: 'DOCUMENT_NOT_FOUND', error: 'Document not found.' };
    }
    return {
      ok: false,
      status: 500,
      code: 'DOCUMENT_READ_FAILED',
      error: 'Unable to retrieve identity document right now.'
    };
  }
}

// =============================================================================
// Free/Local Automated Checks & Decision Engine
// =============================================================================

export async function runAutomatedIdentityChecks(params: {
  db: Database;
  userId: string;
  documentType: IdentityDocumentType;
  legalFullName: string;
  dateOfBirth: string;
  documentCountry: string;
  documentNumberHash: string;
  documentNumberLast4: string;
  compatibleDocumentHashes?: readonly string[];
  hmacSecret?: string;
  documents: Array<{
    kind: IdentityDocumentKind;
    mimeType: IdentityDocumentMimeType;
    buffer: Buffer;
    sha256Checksum?: string | null;
  }>;
  deps?: IdentityVerificationDeps;
}): Promise<IdentityCheckResult[]> {
  const { checks } = await runAutomatedIdentityChecksWithDiagnostics(params);
  return checks;
}

async function runAutomatedIdentityChecksWithDiagnostics(params: {
  db: Database;
  userId: string;
  documentType: IdentityDocumentType;
  legalFullName: string;
  dateOfBirth: string;
  documentCountry: string;
  documentNumberHash: string;
  documentNumberLast4: string;
  compatibleDocumentHashes?: readonly string[];
  hmacSecret?: string;
  documents: Array<{
    kind: IdentityDocumentKind;
    mimeType: IdentityDocumentMimeType;
    buffer: Buffer;
    sha256Checksum?: string | null;
  }>;
  deps?: IdentityVerificationDeps;
}): Promise<{ checks: IdentityCheckResult[]; ocrDiagnostics: OcrDocumentDiagnostics | null }> {
  const checks: IdentityCheckResult[] = [];
  const now = getNow(params.deps);

  // 1. Document type validation
  const docTypeValid = IDENTITY_ALLOWED_DOCUMENT_TYPES.includes(params.documentType);
  checks.push({
    check: 'DOCUMENT_TYPE_VALIDATION',
    outcome: docTypeValid ? 'PASS' : 'FAIL',
    severity: 'BLOCKING',
    reason: docTypeValid
      ? `Document type ${params.documentType} is supported.`
      : `Unsupported document type: ${params.documentType}.`
  });

  // 2. Required image presence
  const presentKinds = params.documents.map((d) => d.kind);
  const kindCheck = validateDocumentKindSet(params.documentType, presentKinds);
  checks.push({
    check: 'REQUIRED_IMAGES_PRESENT',
    outcome: kindCheck.valid ? 'PASS' : 'FAIL',
    severity: 'BLOCKING',
    reason: kindCheck.valid
      ? 'All required document images are present.'
      : kindCheck.missingRequired.length > 0
        ? `Missing required document images: ${kindCheck.missingRequired.join(', ')}.`
        : `Disallowed document images attached: ${kindCheck.disallowedKinds.join(', ')}.`
  });

  // 3. Image quality, decoding, and exact cross-slot duplicate content validation
  const qualityFailures: string[] = [];
  const checksumInputs: ImageSlotChecksumInput[] = [];
  for (const doc of params.documents) {
    try {
      const validated = await validateIdentityImage({
        buffer: doc.buffer,
        declaredMimeType: doc.mimeType,
        requireDeclaredMimeType: true,
        requireFileExtension: false
      });
      checksumInputs.push({
        kind: doc.kind,
        buffer: validated.buffer,
        sha256Checksum:
          doc.sha256Checksum !== undefined ? doc.sha256Checksum : validated.sha256Checksum
      });
    } catch (err) {
      qualityFailures.push(
        `${doc.kind}: ${err instanceof Error ? err.message : 'Invalid image'}`
      );
    }
  }
  if (params.documents.length === 0 || qualityFailures.length > 0) {
    checks.push({
      check: 'IMAGE_QUALITY_VALIDATION',
      outcome: 'FAIL',
      severity: 'BLOCKING',
      reason: qualityFailures.join(' ') || 'No images provided.'
    });
  } else {
    const duplicateImageCheck = detectDuplicateIdentityImageSlots(checksumInputs);
    if (duplicateImageCheck.status === 'DUPLICATE') {
      checks.push({
        check: 'IMAGE_QUALITY_VALIDATION',
        outcome: 'FAIL',
        severity: 'BLOCKING',
        reason: duplicateImageCheck.message
      });
    } else if (duplicateImageCheck.status === 'UNAVAILABLE') {
      checks.push({
        check: 'IMAGE_QUALITY_VALIDATION',
        outcome: 'INCONCLUSIVE',
        severity: 'ADVISORY',
        reason: duplicateImageCheck.message
      });
    } else {
      checks.push({
        check: 'IMAGE_QUALITY_VALIDATION',
        outcome: 'PASS',
        severity: 'BLOCKING',
        reason:
          'All uploaded images passed format, decoding, dimension, distinct-image, and basic quality checks.'
      });
    }
  }

  const hashesToCheck = normalizeHashList(
    params.compatibleDocumentHashes && params.compatibleDocumentHashes.length > 0
      ? [params.documentNumberHash, ...params.compatibleDocumentHashes]
      : params.documentNumberHash
  );
  const hashPlaceholders = hashesToCheck.map(() => '?').join(', ');

  // 4. Duplicate CNIC / document registry check (retains deleted Worker hashes & legacy aliases)
  const registryDuplicate = queryOne<{ owner_user_id: string | null; status: string }>(
    params.db,
    `SELECT owner_user_id, status FROM identity_document_registry WHERE document_number_hash IN (${hashPlaceholders})`,
    hashesToCheck
  );
  const isRegistryDup = Boolean(registryDuplicate && registryDuplicate.owner_user_id !== params.userId);
  checks.push({
    check: 'DUPLICATE_CNIC_REGISTRY_CHECK',
    outcome: isRegistryDup ? 'FAIL' : 'PASS',
    severity: 'BLOCKING',
    reason: isRegistryDup
      ? DUPLICATE_CNIC_ERROR_MESSAGE
      : 'No duplicate government document hash found in registry.'
  });

  // 5. Existing Worker account duplicate check (canonical + legacy aliases)
  const accountDuplicate = queryOne<{ user_id: string }>(
    params.db,
    `SELECT user_id FROM identity_verifications WHERE document_number_hash IN (${hashPlaceholders}) AND user_id != ?`,
    [...hashesToCheck, params.userId]
  );
  checks.push({
    check: 'EXISTING_ACCOUNT_DUPLICATE_CHECK',
    outcome: accountDuplicate ? 'FAIL' : 'PASS',
    severity: 'BLOCKING',
    reason: accountDuplicate
      ? DUPLICATE_CNIC_ERROR_MESSAGE
      : 'No other Worker account uses this government document.'
  });

  // 6. Free/local OCR extraction (Tesseract.js running strictly locally with zero external network calls)
  const canonicalCountry = normalizeCountryCodeOrNull(params.documentCountry);
  const ocrExtractor = params.deps?.ocrExtractor ?? getDefaultLocalOcrExtractor();
  const frontOrDataPage = params.documents.find((d) =>
    params.documentType === 'PASSPORT'
      ? d.kind === 'DOCUMENT_DATA_PAGE'
      : d.kind === 'DOCUMENT_FRONT'
  );
  const backImage = params.documents.find((d) => d.kind === 'DOCUMENT_BACK');

  let ocrResult: LocalOcrResult;
  if (!frontOrDataPage) {
    ocrResult = { status: 'FAILED', reason: 'Primary document image missing for OCR.' };
  } else {
    try {
      ocrResult = await ocrExtractor.extract({
        documentType: params.documentType,
        documentCountry: canonicalCountry,
        frontOrDataPage: frontOrDataPage.buffer,
        backImage: backImage?.buffer
      });
    } catch {
      ocrResult = { status: 'FAILED', reason: 'Local OCR extraction failed.' };
    }
  }

  if (ocrResult.status === 'UNREADABLE') {
    checks.push({
      check: 'LOCAL_OCR_EXTRACTION',
      outcome: 'FAIL',
      severity: 'BLOCKING',
      reason: ocrResult.reason
    });
  } else if (ocrResult.status === 'EXTRACTED') {
    const missingCoreFields: string[] = [];
    if (!ocrResult.fields.legalFullName || ocrResult.fields.legalFullName.trim().length < 2) {
      missingCoreFields.push('legal full name');
    }
    const normalizedOcrDob = ocrResult.fields.dateOfBirth
      ? normalizeUnicodeDigits(ocrResult.fields.dateOfBirth).trim()
      : null;
    if (!normalizedOcrDob || !isValidCalendarDate(normalizedOcrDob)) {
      missingCoreFields.push('date of birth');
    }
    if (!ocrResult.fields.documentNumber || ocrResult.fields.documentNumber.trim().length < 4) {
      missingCoreFields.push('document number');
    }

    const optionalBackNote =
      params.documentType === 'PASSPORT' &&
      ocrResult.sides?.back &&
      ocrResult.sides.back.status !== 'EXTRACTED'
        ? ` The optional passport back image could not be read (${ocrResult.sides.back.status}) and was not treated as a match.`
        : '';

    if (params.documentType === 'PASSPORT' && ocrResult.fields.mrzStatus === 'INVALID') {
      checks.push({
        check: 'LOCAL_OCR_EXTRACTION',
        outcome: 'INCONCLUSIVE',
        severity: 'ADVISORY',
        reason:
          `The passport machine-readable zone (MRZ) could not be validated. Please upload a clearer, unobstructed image of the passport data page and resubmit.${optionalBackNote}`
      });
    } else if (missingCoreFields.length === 0) {
      checks.push({
        check: 'LOCAL_OCR_EXTRACTION',
        outcome: 'PASS',
        severity: 'ADVISORY',
        reason: `OCR extraction completed via ${ocrResult.engine}.${optionalBackNote} Note: OCR alone does not prove government authenticity.`
      });
    } else {
      checks.push({
        check: 'LOCAL_OCR_EXTRACTION',
        outcome: 'INCONCLUSIVE',
        severity: 'ADVISORY',
        reason: `Local OCR could not confidently read ${missingCoreFields.join(', ')}. Please upload clearer, well-lit document images and resubmit.${optionalBackNote}`
      });
    }
  } else {
    checks.push({
      check: 'LOCAL_OCR_EXTRACTION',
      outcome: 'INCONCLUSIVE',
      severity: 'ADVISORY',
      reason: ocrResult.reason
    });
  }

  // 7. Expiry checking (required valid future expiry date, or explicit high-confidence
  //    permanent/lifetime validity strictly when authorized by an active country/document profile)
  if (ocrResult.status === 'EXTRACTED' && ocrResult.fields.expiryDate) {
    const expiry = normalizeUnicodeDigits(ocrResult.fields.expiryDate).trim();
    if (isValidCalendarDate(expiry)) {
      const todayIso = now.toISOString().slice(0, 10);
      const isExpired = expiry < todayIso;
      checks.push({
        check: 'DOCUMENT_EXPIRY_CHECK',
        outcome: isExpired ? 'FAIL' : 'PASS',
        severity: 'BLOCKING',
        reason: isExpired
          ? `The submitted identity document expired on ${expiry}. Please upload a valid, unexpired document.`
          : 'Extracted document expiry date is in the future.'
      });
    } else {
      checks.push({
        check: 'DOCUMENT_EXPIRY_CHECK',
        outcome: 'INCONCLUSIVE',
        severity: 'ADVISORY',
        reason:
          'Extracted expiry date could not be parsed reliably. Please upload a clearer image showing the expiry date and resubmit.'
      });
    }
  } else if (
    ocrResult.status === 'EXTRACTED' &&
    ocrResult.fields.permanentDocument === true &&
    isPermanentExpiryAllowed(
      params.documentType,
      canonicalCountry ?? ocrResult.fields.documentCountry
    )
  ) {
    checks.push({
      check: 'DOCUMENT_EXPIRY_CHECK',
      outcome: 'PASS',
      severity: 'BLOCKING',
      reason:
        'Explicit lifetime/permanent validity marker was confidently extracted under the document expiry policy.'
    });
  } else {
    checks.push({
      check: 'DOCUMENT_EXPIRY_CHECK',
      outcome: 'INCONCLUSIVE',
      severity: 'ADVISORY',
      reason:
        'Document expiry date could not be reliably extracted. Please upload a clearer image showing the expiry date and resubmit.'
    });
  }

  // 8. Extracted vs submitted details comparison (all core fields required; full doc number hashed in memory)
  if (ocrResult.status === 'EXTRACTED') {
    const mismatches: string[] = [];
    const missingOrUnverifiedCore: string[] = [];
    const fields = ocrResult.fields;

    const normalizedExtractedDob = fields.dateOfBirth
      ? normalizeUnicodeDigits(fields.dateOfBirth).trim()
      : null;
    if (normalizedExtractedDob && isValidCalendarDate(normalizedExtractedDob)) {
      if (normalizedExtractedDob !== params.dateOfBirth) {
        mismatches.push('date of birth');
      }
    } else {
      missingOrUnverifiedCore.push('date of birth');
    }

    if (fields.legalFullName && fields.legalFullName.trim().length >= 2) {
      const nameResult = compareIdentityNames(params.legalFullName, fields.legalFullName);
      if (!nameResult.matched) {
        if (nameResult.reason === 'EMPTY') {
          missingOrUnverifiedCore.push('legal full name');
        } else {
          mismatches.push('legal full name');
        }
      }
    } else {
      missingOrUnverifiedCore.push('legal full name');
    }

    if (fields.documentNumber && fields.documentNumber.trim().length >= 4) {
      let normalizedExtractedNumber: string | null = null;
      try {
        normalizedExtractedNumber = normalizeDocumentNumber(
          params.documentType,
          fields.documentNumber
        );
      } catch {
        normalizedExtractedNumber = null;
      }

      if (!normalizedExtractedNumber) {
        missingOrUnverifiedCore.push('document number');
      } else if (!params.hmacSecret) {
        missingOrUnverifiedCore.push('document number verification');
      } else {
        const hex64 = /^[0-9a-f]{64}$/i;
        const storedHashValid = hex64.test(params.documentNumberHash);
        const storedHashBuf = storedHashValid
          ? Buffer.from(params.documentNumberHash, 'hex')
          : null;

        // Check canonical ISO-2 hash first, plus legacy stored-country alias hashes
        // strictly scoped to the same canonical issuing country.
        const candidateCountry = canonicalCountry ?? params.documentCountry;
        const candidateHashes = computeCompatibleDocumentHashes(
          params.hmacSecret,
          candidateCountry,
          params.documentType,
          normalizedExtractedNumber,
          params.documentCountry
        ).allHashes;

        const hashesMatch =
          storedHashBuf !== null &&
          candidateHashes.some(
            (candidateHex) =>
              hex64.test(candidateHex) &&
              crypto.timingSafeEqual(Buffer.from(candidateHex, 'hex'), storedHashBuf)
          );
        if (!hashesMatch) {
          mismatches.push('document number');
        }
      }
    } else {
      missingOrUnverifiedCore.push('document number');
    }

    if (fields.documentCountry && fields.documentCountry.trim().length >= 2) {
      const submittedCountry = normalizeCountryCodeOrName(params.documentCountry);
      const extractedCountry = normalizeCountryCodeOrName(fields.documentCountry);
      if (submittedCountry && extractedCountry && submittedCountry !== extractedCountry) {
        mismatches.push('issuing country');
      }
    }

    if (mismatches.length > 0) {
      checks.push({
        check: 'EXTRACTED_DETAILS_COMPARISON',
        outcome: 'FAIL',
        severity: 'BLOCKING',
        reason: `Extracted document details do not match submitted ${mismatches.join(', ')}.`
      });
    } else if (missingOrUnverifiedCore.length > 0) {
      checks.push({
        check: 'EXTRACTED_DETAILS_COMPARISON',
        outcome: 'INCONCLUSIVE',
        severity: 'ADVISORY',
        reason: `Local OCR could not verify required details (${missingOrUnverifiedCore.join(', ')}). Please upload clearer images showing all printed text and resubmit.`
      });
    } else {
      checks.push({
        check: 'EXTRACTED_DETAILS_COMPARISON',
        outcome: 'PASS',
        severity: 'ADVISORY',
        reason:
          'Extracted legal full name, date of birth, full normalized document number, and available issuing country matched submitted details. Note: local comparison does not prove government document authenticity, face matching, or liveness.'
      });
    }
  } else if (ocrResult.status === 'UNREADABLE') {
    checks.push({
      check: 'EXTRACTED_DETAILS_COMPARISON',
      outcome: 'INCONCLUSIVE',
      severity: 'ADVISORY',
      reason: 'Detail comparison could not be completed because the document image was unreadable.'
    });
  } else {
    checks.push({
      check: 'EXTRACTED_DETAILS_COMPARISON',
      outcome: 'INCONCLUSIVE',
      severity: 'ADVISORY',
      reason:
        'Detail comparison could not be completed because local OCR extraction was unavailable or failed. Please try resubmitting later.'
    });
  }

  // 9. Document-side pairing check (independent Phase 6B primary vs back results via Phase 6C comparator)
  // Strictly compares independent side results in memory — never falls back to merged ocrResult.fields.
  const primarySide = ocrResult.sides?.primary;
  const backSide = ocrResult.sides?.back;

  if (!backImage && !backSide) {
    if (params.documentType === 'PASSPORT') {
      if (primarySide) {
        const passportNoBackCmp = compareDocumentSides({
          documentType: params.documentType,
          documentCountry: canonicalCountry,
          primary: primarySide
        });
        if (
          primarySide.status !== 'EXTRACTED' ||
          !primarySide.result ||
          primarySide.result.isUnreadable
        ) {
          checks.push({
            check: 'DOCUMENT_IMAGE_PAIRING_CHECK',
            outcome: 'INCONCLUSIVE',
            severity: 'ADVISORY',
            reason:
              'Primary passport data page could not be reliably read for pairing verification. Please upload a clearer image and resubmit.'
          });
        } else if (passportNoBackCmp.reasonCode === 'OPTIONAL_BACK_NOT_PROVIDED') {
          checks.push({
            check: 'DOCUMENT_IMAGE_PAIRING_CHECK',
            outcome: 'PASS',
            severity: 'ADVISORY',
            reason:
              'Passport back image is optional and was not provided; cross-image document pairing was not required for this submission. No back-side comparison was performed. Note: OCR alone does not verify passport authenticity.'
          });
        } else {
          checks.push({
            check: 'DOCUMENT_IMAGE_PAIRING_CHECK',
            outcome: 'INCONCLUSIVE',
            severity: 'ADVISORY',
            reason: passportNoBackCmp.reason
          });
        }
      } else if (ocrResult.status === 'EXTRACTED') {
        checks.push({
          check: 'DOCUMENT_IMAGE_PAIRING_CHECK',
          outcome: 'PASS',
          severity: 'ADVISORY',
          reason:
            'Passport back image is optional and was not provided; cross-image document pairing was not required for this submission. No back-side comparison was performed. Note: OCR alone does not verify passport authenticity.'
        });
      } else {
        checks.push({
          check: 'DOCUMENT_IMAGE_PAIRING_CHECK',
          outcome: 'INCONCLUSIVE',
          severity: 'ADVISORY',
          reason:
            'Document-side pairing verification could not be completed because the passport data page could not be reliably extracted.'
        });
      }
    } else {
      checks.push({
        check: 'DOCUMENT_IMAGE_PAIRING_CHECK',
        outcome: 'FAIL',
        severity: 'BLOCKING',
        reason: 'Required back image was not provided for cross-image document pairing.'
      });
    }
  } else if (primarySide && backSide) {
    const pairingComparison = compareDocumentSides({
      documentType: params.documentType,
      documentCountry: canonicalCountry,
      primary: primarySide,
      back: backSide
    });
    if (pairingComparison.outcome === 'STRONG_MATCH') {
      checks.push({
        check: 'DOCUMENT_IMAGE_PAIRING_CHECK',
        outcome: 'PASS',
        severity: 'ADVISORY',
        reason: pairingComparison.reason
      });
    } else if (
      pairingComparison.outcome === 'MISMATCH' ||
      pairingComparison.reasonCode === 'BACK_IMAGE_MISSING'
    ) {
      checks.push({
        check: 'DOCUMENT_IMAGE_PAIRING_CHECK',
        outcome: 'FAIL',
        severity: 'BLOCKING',
        reason: pairingComparison.reason
      });
    } else {
      checks.push({
        check: 'DOCUMENT_IMAGE_PAIRING_CHECK',
        outcome: 'INCONCLUSIVE',
        severity: 'ADVISORY',
        reason: pairingComparison.reason
      });
    }
  } else if (ocrResult.status === 'UNREADABLE') {
    checks.push({
      check: 'DOCUMENT_IMAGE_PAIRING_CHECK',
      outcome: 'INCONCLUSIVE',
      severity: 'ADVISORY',
      reason:
        'Cross-image document pairing could not be completed because at least one uploaded document image was unreadable. Please upload clearer images and resubmit.'
    });
  } else if (ocrResult.status === 'UNAVAILABLE' || ocrResult.status === 'FAILED') {
    checks.push({
      check: 'DOCUMENT_IMAGE_PAIRING_CHECK',
      outcome: 'INCONCLUSIVE',
      severity: 'ADVISORY',
      reason:
        'Cross-image document pairing could not be completed because independent local OCR extraction was unavailable or failed. Please try resubmitting later.'
    });
  } else {
    checks.push({
      check: 'DOCUMENT_IMAGE_PAIRING_CHECK',
      outcome: 'INCONCLUSIVE',
      severity: 'ADVISORY',
      reason:
        'Independent primary and back OCR results were not available for cross-image document pairing. Please upload clearer images and resubmit.'
    });
  }

  // 10. Paid-provider checks (ALWAYS inactive — never make paid API calls or fake success)
  const providerMessage =
    'External verification provider is not configured. No automated face match, duplicate face, liveness, or government document authenticity check was performed.';
  checks.push(
    {
      check: 'FACE_MATCH',
      outcome: 'PROVIDER_NOT_CONFIGURED',
      severity: 'ADVISORY',
      reason: providerMessage
    },
    {
      check: 'DUPLICATE_FACE_DETECTION',
      outcome: 'PROVIDER_NOT_CONFIGURED',
      severity: 'ADVISORY',
      reason: providerMessage
    },
    {
      check: 'LIVENESS_DETECTION',
      outcome: 'PROVIDER_NOT_CONFIGURED',
      severity: 'ADVISORY',
      reason: providerMessage
    },
    {
      check: 'DOCUMENT_AUTHENTICITY',
      outcome: 'PROVIDER_NOT_CONFIGURED',
      severity: 'ADVISORY',
      reason: providerMessage
    }
  );

  const ocrDiagnostics = ocrResult.diagnostics
    ? sanitizeDocumentDiagnostics(ocrResult.diagnostics)
    : null;

  return { checks, ocrDiagnostics };
}

/**
 * Automatic Local Decision Engine (Option A):
 * - No PENDING_REVIEW outcome and no manual Admin review routing for new submissions.
 * - Any blocking FAIL, or any missing/FAIL/INCONCLUSIVE required local check:
 *   RESUBMISSION_REQUIRED (5-attempt automatic rejection cap temporarily removed).
 * - PROVIDER_NOT_CONFIGURED checks are preserved truthfully and ignored for approval gating.
 * - APPROVED only when every required local verification check confidently PASSes.
 */
export function evaluateIdentityDecision(params: {
  checks: readonly IdentityCheckResult[];
  nextResubmissionCount: number;
  maxResubmissions?: number | null;
}): {
  decision: 'APPROVED' | 'RESUBMISSION_REQUIRED' | 'REJECTED';
  reason: string;
} {
  const failureDecision: 'RESUBMISSION_REQUIRED' = 'RESUBMISSION_REQUIRED';

  const blockingFails = params.checks.filter(
    (c) => c.severity === 'BLOCKING' && c.outcome === 'FAIL'
  );
  if (blockingFails.length > 0) {
    return {
      decision: failureDecision,
      reason: blockingFails.map((c) => c.reason).join(' ')
    };
  }

  const requiredSet = new Set<string>(REQUIRED_LOCAL_IDENTITY_CHECKS);
  const paidProviderSet = new Set<string>(PAID_PROVIDER_CHECK_NAMES);
  const checkMap = new Map(params.checks.map((c) => [c.check, c]));

  const nonPassingReasons: string[] = [];
  const missingRequired: string[] = [];

  for (const checkName of REQUIRED_LOCAL_IDENTITY_CHECKS) {
    const result = checkMap.get(checkName);
    if (!result) {
      missingRequired.push(checkName);
    } else if (result.outcome !== 'PASS') {
      nonPassingReasons.push(result.reason);
    }
  }

  for (const result of params.checks) {
    if (requiredSet.has(result.check)) continue;
    if (paidProviderSet.has(result.check) && result.outcome === 'PROVIDER_NOT_CONFIGURED') {
      continue;
    }
    if (result.outcome !== 'PASS') {
      nonPassingReasons.push(result.reason);
    }
  }

  if (missingRequired.length > 0) {
    nonPassingReasons.push(
      `Required local verification checks did not complete: ${missingRequired.join(', ')}.`
    );
  }

  if (nonPassingReasons.length > 0) {
    return {
      decision: failureDecision,
      reason: nonPassingReasons.join(' ')
    };
  }

  return {
    decision: 'APPROVED',
    reason:
      'All required local identity verification checks passed. Disclosure: automated local approval does not prove government document authenticity, face matching, duplicate-face screening, or liveness because external verification providers are not configured.'
  };
}

// =============================================================================
// Identity Submission Workflow (JSON draft submit OR direct multipart submit)
// =============================================================================

export interface MultipartFileInput {
  fieldName: string;
  originalFileName: string;
  declaredMimeType: string;
  buffer: Buffer;
}

export async function submitWorkerIdentityVerification(params: {
  db: Database;
  userId: string;
  metadataInput?: IdentityMetadataInput;
  uploadedFiles?: MultipartFileInput[];
  deps?: IdentityVerificationDeps;
}): Promise<
  IdentityApiResult<{
    status: IdentityVerificationStatus;
    decisionReason: string;
    verification: IdentityVerification;
    documents: PublicIdentityDocumentSummary[];
    submissionNumber: number;
    checks: IdentityCheckResult[];
    resubmission: IdentityResubmissionInfo;
    paidProviders: PaidProviderStatuses;
  }>
> {
  const elig = checkIdentityVerificationEligibility(params.db, params.userId, params.deps);
  if (!elig.ok) {
    return { ok: false, status: elig.status, code: elig.code, error: elig.error };
  }

  const now = getNow(params.deps);
  const nowIso = now.toISOString();

  resolveLegacyPendingReviewForUser(params.db, params.userId, now);

  const existing = queryOne<IdentityVerificationDbRow>(
    params.db,
    `SELECT * FROM identity_verifications WHERE user_id = ?`,
    [params.userId]
  );

  if (existing?.status === 'APPROVED') {
    return {
      ok: false,
      status: 409,
      code: 'IDENTITY_ALREADY_APPROVED',
      error: 'Your identity verification is already approved and cannot be resubmitted.'
    };
  }
  const submitDeadlineCheck = checkOnboardingDeadlineForIdentityWrite(elig.user, now);
  if (!submitDeadlineCheck.ok) {
    return submitDeadlineCheck;
  }
  if (existing?.status === 'PENDING_REVIEW') {
    return {
      ok: false,
      status: 409,
      code: 'IDENTITY_UNDER_REVIEW',
      error: 'Your identity verification is already pending review.'
    };
  }

  const existingHistoryCount = existing
    ? Number(
        queryOne<{ c: number }>(
          params.db,
          `SELECT COUNT(*) AS c FROM identity_verification_history WHERE verification_id = ?`,
          [existing.id]
        )?.c ?? 0
      )
    : 0;

  const isResubmission = existingHistoryCount > 0;
  const currentResubCount = existing ? Number(existing.resubmission_count) : 0;

  let documentType: IdentityDocumentType;
  let legalFullName: string;
  let dateOfBirth: string;
  let documentCountry: string;
  let documentNumberHash: string;
  let compatibleHashes: string[];
  let documentNumberLast4: string;

  let hmacSecret: string;
  try {
    hmacSecret = getHmacSecret(params.deps);
  } catch {
    return {
      ok: false,
      status: 503,
      code: 'IDENTITY_HASHING_NOT_CONFIGURED',
      error: 'Identity verification service is not fully configured right now.'
    };
  }

  if (params.metadataInput) {
    const normalized = validateAndNormalizeIdentityMetadata(params.metadataInput, now);
    if (!normalized.ok) {
      return { ok: false, status: 400, code: 'INVALID_IDENTITY_INPUT', error: normalized.error };
    }

    documentType = normalized.data.documentType;
    legalFullName = normalized.data.legalFullName;
    dateOfBirth = normalized.data.dateOfBirth;
    documentCountry = normalized.data.documentCountry;
    documentNumberLast4 = normalized.data.documentNumberLast4;
    const computed = computeCompatibleDocumentHashes(
      hmacSecret,
      documentCountry,
      documentType,
      normalized.data.normalizedDocumentNumber,
      typeof params.metadataInput.documentCountry === 'string'
        ? params.metadataInput.documentCountry
        : null
    );
    documentNumberHash = computed.canonicalHash;
    compatibleHashes = computed.allHashes;
  } else if (existing) {
    documentType = existing.document_type;
    legalFullName = existing.legal_full_name;
    dateOfBirth = existing.date_of_birth;
    documentCountry =
      normalizeCountryCodeOrNull(existing.document_country) ?? existing.document_country;
    documentNumberHash = existing.document_number_hash;
    compatibleHashes = [existing.document_number_hash];
    documentNumberLast4 = existing.document_number_last4;
  } else {
    return {
      ok: false,
      status: 400,
      code: 'IDENTITY_DETAILS_REQUIRED',
      error: 'Provide your legal full name, date of birth, document country, document type, and document number.'
    };
  }

  // Duplicate CNIC detection BEFORE storing any uploaded files (canonical + legacy aliases)
  if (findDuplicateDocumentHash(params.db, params.userId, compatibleHashes)) {
    return {
      ok: false,
      status: 409,
      code: 'DUPLICATE_CNIC',
      error: DUPLICATE_CNIC_ERROR_MESSAGE
    };
  }

  // If direct multipart upload files were passed, validate them BEFORE touching storage/DB
  const inlineFiles = params.uploadedFiles ?? [];
  const reqKinds = getIdentityDocumentKindRequirement(documentType);
  const allowedKinds = new Set<IdentityDocumentKind>([...reqKinds.required, ...reqKinds.optional]);
  const validatedInlineFiles: Array<{
    kind: IdentityDocumentKind;
    mimeType: IdentityDocumentMimeType;
    buffer: Buffer;
    sha256Checksum: string;
    originalFileName: string;
  }> = [];

  if (inlineFiles.length > 0) {
    const seenKinds = new Set<IdentityDocumentKind>();
    for (const f of inlineFiles) {
      const kindStr = f.fieldName.trim().toUpperCase();
      if (!IDENTITY_ALLOWED_KINDS.includes(kindStr as IdentityDocumentKind)) {
        return {
          ok: false,
          status: 400,
          code: 'INVALID_DOCUMENT_KIND',
          error: `Unexpected document upload field: ${f.fieldName}.`
        };
      }
      const kind = kindStr as IdentityDocumentKind;
      if (!allowedKinds.has(kind)) {
        return {
          ok: false,
          status: 400,
          code: 'DOCUMENT_KIND_NOT_ALLOWED',
          error: `${kind} is not accepted for document type ${documentType}.`
        };
      }
      if (seenKinds.has(kind)) {
        return {
          ok: false,
          status: 400,
          code: 'DUPLICATE_DOCUMENT_KIND',
          error: `Duplicate ${kind} image in submission.`
        };
      }
      seenKinds.add(kind);

      try {
        const validImg = await validateIdentityImage({
          buffer: f.buffer,
          declaredMimeType: f.declaredMimeType,
          originalFileName: f.originalFileName,
          requireDeclaredMimeType: true,
          requireFileExtension: true
        });
        validatedInlineFiles.push({
          kind,
          mimeType: validImg.detectedMimeType,
          buffer: validImg.buffer,
          sha256Checksum: validImg.sha256Checksum,
          originalFileName: f.originalFileName
        });
      } catch (err) {
        if (err instanceof IdentityStorageError) {
          return {
            ok: false,
            status: err.code === 'FILE_TOO_LARGE' ? 413 : 400,
            code: err.code,
            error: err.message
          };
        }
        return {
          ok: false,
          status: 400,
          code: 'INVALID_IMAGE',
          error: 'One or more uploaded document images are invalid.'
        };
      }
    }
  }

  let storage: IdentityDocumentStorageAdapter;
  try {
    storage = getStorage(params.deps);
  } catch (err) {
    return {
      ok: false,
      status: 503,
      code: err instanceof IdentityStorageError ? err.code : 'STORAGE_NOT_CONFIGURED',
      error: 'Identity document storage is not configured right now.'
    };
  }

  // Gather existing draft documents (when submitting via JSON or mixing with inline files)
  const existingDocRows = existing
    ? queryAll<IdentityDocumentDbRow>(
        params.db,
        `SELECT * FROM identity_documents WHERE verification_id = ? AND user_id = ?`,
        [existing.id, params.userId]
      )
    : [];

  const inlineKinds = new Set(validatedInlineFiles.map((f) => f.kind));
  const combinedKinds = [
    ...validatedInlineFiles.map((f) => f.kind),
    ...existingDocRows.filter((d) => !inlineKinds.has(d.kind)).map((d) => d.kind)
  ];
  const kindSetCheck = validateDocumentKindSet(documentType, combinedKinds);
  if (!kindSetCheck.valid) {
    return {
      ok: false,
      status: 400,
      code: 'MISSING_REQUIRED_DOCUMENTS',
      error:
        kindSetCheck.missingRequired.length > 0
          ? `Missing required document images: ${kindSetCheck.missingRequired.join(', ')}.`
          : `Disallowed document images attached: ${kindSetCheck.disallowedKinds.join(', ')}.`,
      details: {
        missingRequired: kindSetCheck.missingRequired,
        disallowedKinds: kindSetCheck.disallowedKinds
      }
    };
  }

  // Decrypt any previously uploaded draft images so automated checks inspect the full set
  const docsForChecks: Array<{
    kind: IdentityDocumentKind;
    mimeType: IdentityDocumentMimeType;
    buffer: Buffer;
    sha256Checksum?: string | null;
  }> = validatedInlineFiles.map((f) => ({
    kind: f.kind,
    mimeType: f.mimeType,
    buffer: f.buffer,
    sha256Checksum: f.sha256Checksum
  }));

  for (const row of existingDocRows) {
    if (inlineKinds.has(row.kind)) continue;
    try {
      const decrypted = await storage.getDecrypted(row.storage_key);
      docsForChecks.push({
        kind: row.kind,
        mimeType: row.mime_type,
        buffer: decrypted,
        sha256Checksum: row.sha256_checksum
      });
    } catch {
      return {
        ok: false,
        status: 500,
        code: 'STORED_DOCUMENT_UNREADABLE',
        error: 'A previously uploaded document could not be read. Please re-upload it.'
      };
    }
  }

  // Run free/local automated checks & decision engine
  const nextResubmissionCount = isResubmission ? currentResubCount + 1 : 0;
  const submissionNumber = isResubmission ? nextResubmissionCount : 0;

  const { checks, ocrDiagnostics } = await runAutomatedIdentityChecksWithDiagnostics({
    db: params.db,
    userId: params.userId,
    documentType,
    legalFullName,
    dateOfBirth,
    documentCountry,
    documentNumberHash,
    documentNumberLast4,
    compatibleDocumentHashes: compatibleHashes,
    hmacSecret,
    documents: docsForChecks,
    deps: params.deps
  });

  const { decision, reason } = evaluateIdentityDecision({
    checks,
    nextResubmissionCount,
    maxResubmissions: null
  });

  // Track newly written encrypted objects so we can delete ALL of them if DB commit fails
  const newlyStoredKeys: string[] = [];
  const replacedOldKeys: string[] = [];
  const verificationId = existing?.id ?? `idver_${crypto.randomBytes(12).toString('hex')}`;

  try {
    const encryptedBatch: Array<{
      kind: IdentityDocumentKind;
      mimeType: IdentityDocumentMimeType;
      storageKey: string;
      byteSize: number;
      sha256Checksum: string;
      createdAt: string;
    }> = [];

    for (const file of validatedInlineFiles) {
      const stored = await storage.putEncrypted({
        plaintext: file.buffer,
        now
      });
      newlyStoredKeys.push(stored.storageKey);
      encryptedBatch.push({
        kind: file.kind,
        mimeType: file.mimeType,
        storageKey: stored.storageKey,
        byteSize: stored.byteSize,
        sha256Checksum: stored.sha256Checksum,
        createdAt: stored.createdAt
      });
    }

    const committed = runTransaction<{
      verification: IdentityVerificationDbRow;
      documents: IdentityDocumentDbRow[];
    }>(params.db, () => {
      // Re-check duplicate inside transaction (canonical + legacy aliases)
      if (findDuplicateDocumentHash(params.db, params.userId, compatibleHashes)) {
        const dupErr = new Error(DUPLICATE_CNIC_ERROR_MESSAGE);
        (dupErr as { code?: string }).code = 'DUPLICATE_CNIC';
        throw dupErr;
      }

      if (!existing) {
        runStmt(
          params.db,
          `INSERT INTO identity_verifications (
            id, user_id, status, document_type, legal_full_name, date_of_birth,
            document_country, document_number_hash, document_number_last4,
            resubmission_count, max_resubmissions, review_reason,
            submitted_at, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            verificationId,
            params.userId,
            decision,
            documentType,
            legalFullName,
            dateOfBirth,
            documentCountry,
            documentNumberHash,
            documentNumberLast4,
            nextResubmissionCount,
            IDENTITY_MAX_RESUBMISSIONS,
            reason,
            nowIso,
            nowIso,
            nowIso
          ]
        );
      } else {
        runStmt(
          params.db,
          `UPDATE identity_verifications
           SET status = ?,
               document_type = ?,
               legal_full_name = ?,
               date_of_birth = ?,
               document_country = ?,
               document_number_hash = ?,
               document_number_last4 = ?,
               resubmission_count = ?,
               review_reason = ?,
               submitted_at = ?,
               updated_at = ?
           WHERE id = ? AND user_id = ? AND status != 'APPROVED'`,
          [
            decision,
            documentType,
            legalFullName,
            dateOfBirth,
            documentCountry,
            documentNumberHash,
            documentNumberLast4,
            nextResubmissionCount,
            reason,
            nowIso,
            nowIso,
            verificationId,
            params.userId
          ]
        );
      }

      // Register/update duplicate-prevention HMAC registry entry (retained after deletion)
      const existingReg = queryOne<{ id: string; owner_user_id: string | null }>(
        params.db,
        `SELECT id, owner_user_id FROM identity_document_registry WHERE document_number_hash = ?`,
        [documentNumberHash]
      );
      if (!existingReg) {
        runStmt(
          params.db,
          `INSERT INTO identity_document_registry (
            id, document_number_hash, document_type, document_country,
            owner_user_id, status, first_registered_at, last_seen_at
          ) VALUES (?, ?, ?, ?, ?, 'ACTIVE', ?, ?)`,
          [
            `idreg_${crypto.randomBytes(12).toString('hex')}`,
            documentNumberHash,
            documentType,
            documentCountry,
            params.userId,
            nowIso,
            nowIso
          ]
        );
      } else if (existingReg.owner_user_id === params.userId) {
        runStmt(
          params.db,
          `UPDATE identity_document_registry
           SET document_type = ?, document_country = ?, last_seen_at = ?
           WHERE id = ?`,
          [documentType, documentCountry, nowIso, existingReg.id]
        );
      }

      // Persist newly uploaded encrypted document metadata & replace older docs of same kind
      for (const item of encryptedBatch) {
        const oldSame = queryOne<{ id: string; storage_key: string }>(
          params.db,
          `SELECT id, storage_key FROM identity_documents
           WHERE verification_id = ? AND user_id = ? AND kind = ?`,
          [verificationId, params.userId, item.kind]
        );
        if (oldSame) {
          replacedOldKeys.push(oldSame.storage_key);
          runStmt(params.db, `DELETE FROM identity_documents WHERE id = ?`, [oldSame.id]);
        }
        runStmt(
          params.db,
          `INSERT INTO identity_documents (
            id, verification_id, user_id, kind, storage_key, mime_type,
            byte_size, sha256_checksum, encrypted, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
          [
            `idoc_${crypto.randomBytes(12).toString('hex')}`,
            verificationId,
            params.userId,
            item.kind,
            item.storageKey,
            item.mimeType,
            item.byteSize,
            item.sha256Checksum,
            item.createdAt
          ]
        );
      }

      // Insert submission history row
      runStmt(
        params.db,
        `INSERT INTO identity_verification_history (
          id, verification_id, user_id, submission_number, document_type,
          document_number_last4, status, review_reason, submitted_at, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          `idhist_${crypto.randomBytes(12).toString('hex')}`,
          verificationId,
          params.userId,
          submissionNumber,
          documentType,
          documentNumberLast4,
          decision,
          reason,
          nowIso,
          nowIso
        ]
      );

      // Persist non-sensitive automated check outcomes
      for (const check of checks) {
        runStmt(
          params.db,
          `INSERT INTO identity_verification_checks (
            id, verification_id, user_id, submission_number,
            check_name, outcome, severity, reason, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            `idchk_${crypto.randomBytes(12).toString('hex')}`,
            verificationId,
            params.userId,
            submissionNumber,
            check.check,
            check.outcome,
            check.severity,
            check.reason,
            nowIso
          ]
        );
      }

      // Persist strictly sanitized, non-PII OCR diagnostics (owner-scoped)
      const sanitizedDiagJson = ocrDiagnostics
        ? serializeSanitizedOcrDiagnostics(ocrDiagnostics)
        : null;
      if (sanitizedDiagJson) {
        runStmt(
          params.db,
          `INSERT OR REPLACE INTO identity_verification_ocr_diagnostics (
            id, verification_id, user_id, submission_number, diagnostics_json, created_at
          ) VALUES (?, ?, ?, ?, ?, ?)`,
          [
            `idocr_${crypto.randomBytes(12).toString('hex')}`,
            verificationId,
            params.userId,
            submissionNumber,
            sanitizedDiagJson,
            nowIso
          ]
        );
      }

      // Keep users.identity_verification_status in sync (DB trigger protects APPROVED)
      runStmt(
        params.db,
        `UPDATE users SET identity_verification_status = ?, updated_at = ? WHERE id = ?`,
        [decision, nowIso, params.userId]
      );

      const finalVerif = queryOne<IdentityVerificationDbRow>(
        params.db,
        `SELECT * FROM identity_verifications WHERE id = ?`,
        [verificationId]
      );
      if (!finalVerif) {
        throw new Error('Failed to load committed identity verification.');
      }
      const finalDocs = queryAll<IdentityDocumentDbRow>(
        params.db,
        `SELECT * FROM identity_documents WHERE verification_id = ? AND user_id = ? ORDER BY created_at ASC`,
        [verificationId, params.userId]
      );
      return { verification: finalVerif, documents: finalDocs };
    });

    // Clean up replaced old encrypted files strictly AFTER DB commit succeeds
    for (const oldKey of replacedOldKeys) {
      try {
        await storage.deleteObject(oldKey);
      } catch {
        // Best-effort cleanup
      }
    }

    return {
      ok: true,
      status: 200,
      data: {
        status: committed.verification.status,
        decisionReason: reason,
        verification: mapVerificationPublic(committed.verification),
        documents: committed.documents.map(mapDocumentPublic),
        submissionNumber,
        checks,
        resubmission: buildResubmissionInfo(
          committed.verification.status,
          Number(committed.verification.resubmission_count)
        ),
        paidProviders: getInactivePaidProviderStatuses()
      }
    };
  } catch (err) {
    // Delete EVERY newly written encrypted file if the DB transaction failed
    for (const newKey of newlyStoredKeys) {
      try {
        await storage.deleteObject(newKey);
      } catch {
        // Preserve original error
      }
    }

    const code = (err as { code?: string })?.code;
    const msg = err instanceof Error ? err.message : '';
    if (
      code === 'DUPLICATE_CNIC' ||
      (/UNIQUE constraint/i.test(msg) && /document_number_hash/i.test(msg))
    ) {
      return {
        ok: false,
        status: 409,
        code: 'DUPLICATE_CNIC',
        error: DUPLICATE_CNIC_ERROR_MESSAGE
      };
    }

    return {
      ok: false,
      status: 500,
      code: 'IDENTITY_SUBMIT_FAILED',
      error: 'Unable to submit identity verification right now.'
    };
  }
}

// =============================================================================
// Strict Multipart Request Parser (busboy, zero disk temp files)
// =============================================================================

export interface ParsedIdentityMultipart {
  fields: Record<string, string>;
  files: MultipartFileInput[];
}

export class MultipartValidationError extends Error {
  readonly status: 400 | 413;
  readonly code: string;
  constructor(status: 400 | 413, code: string, message: string) {
    super(message);
    this.name = 'MultipartValidationError';
    this.status = status;
    this.code = code;
  }
}

export function parseIdentityMultipartRequest(
  req: Request,
  options: {
    maxFiles: number;
    maxTotalBytes: number;
    maxFileSizeBytes?: number;
    allowedFileFields?: readonly string[];
  }
): Promise<ParsedIdentityMultipart> {
  const maxFileSizeBytes = options.maxFileSizeBytes ?? IDENTITY_MAX_FILE_SIZE_BYTES;
  const contentType = String(req.headers['content-type'] || '');
  if (!/^multipart\/form-data\s*;/i.test(contentType)) {
    return Promise.reject(
      new MultipartValidationError(
        400,
        'INVALID_CONTENT_TYPE',
        'Expected multipart/form-data request.'
      )
    );
  }

  const contentLengthHeader = req.headers['content-length'];
  if (typeof contentLengthHeader === 'string') {
    const contentLength = Number(contentLengthHeader);
    if (Number.isFinite(contentLength) && contentLength > options.maxTotalBytes) {
      return Promise.reject(
        new MultipartValidationError(
          413,
          'PAYLOAD_TOO_LARGE',
          'Upload request exceeds maximum allowed total size.'
        )
      );
    }
  }

  return new Promise<ParsedIdentityMultipart>((resolve, reject) => {
    let settled = false;
    let totalBytes = 0;
    const fields: Record<string, string> = {};
    const files: MultipartFileInput[] = [];
    const seenFileFields = new Set<string>();

    const fail = (err: MultipartValidationError) => {
      if (settled) return;
      settled = true;
      try {
        req.unpipe(bb);
      } catch {
        // Ignore unpipe failure
      }
      reject(err);
    };

    let bb: Busboy.Busboy;
    try {
      bb = Busboy({
        headers: req.headers,
        limits: {
          files: options.maxFiles,
          fileSize: maxFileSizeBytes,
          fields: IDENTITY_MAX_MULTIPART_FIELDS,
          fieldSize: IDENTITY_MAX_MULTIPART_FIELD_BYTES,
          parts: options.maxFiles + IDENTITY_MAX_MULTIPART_FIELDS
        }
      });
    } catch {
      reject(
        new MultipartValidationError(400, 'INVALID_MULTIPART', 'Invalid multipart request headers.')
      );
      return;
    }

    req.on('data', (chunk: Buffer) => {
      totalBytes += chunk.length;
      if (totalBytes > options.maxTotalBytes) {
        fail(
          new MultipartValidationError(
            413,
            'PAYLOAD_TOO_LARGE',
            'Upload request exceeds maximum allowed total size.'
          )
        );
      }
    });

    bb.on('field', (fieldName, value, info) => {
      if (info.valueTruncated || info.nameTruncated) {
        fail(
          new MultipartValidationError(400, 'FIELD_TOO_LARGE', 'Form field exceeds maximum length.')
        );
        return;
      }
      if (FORBIDDEN_CLIENT_FIELDS.has(fieldName.trim().toLowerCase())) {
        fail(
          new MultipartValidationError(
            400,
            'UNEXPECTED_FIELD',
            'Client-supplied internal or storage fields are not permitted.'
          )
        );
        return;
      }
      fields[fieldName] = value;
    });

    bb.on('file', (fieldName, fileStream, info) => {
      const normalizedField = fieldName.trim();
      if (FORBIDDEN_CLIENT_FIELDS.has(normalizedField.toLowerCase())) {
        fileStream.resume();
        fail(
          new MultipartValidationError(
            400,
            'UNEXPECTED_FIELD',
            'Client-supplied internal or storage fields are not permitted.'
          )
        );
        return;
      }
      if (
        options.allowedFileFields &&
        !options.allowedFileFields.includes(normalizedField)
      ) {
        fileStream.resume();
        fail(
          new MultipartValidationError(
            400,
            'INVALID_DOCUMENT_KIND',
            `Unexpected file field: ${normalizedField}.`
          )
        );
        return;
      }
      if (seenFileFields.has(normalizedField.toUpperCase())) {
        fileStream.resume();
        fail(
          new MultipartValidationError(
            400,
            'DUPLICATE_DOCUMENT_KIND',
            `Duplicate file uploaded for ${normalizedField}.`
          )
        );
        return;
      }
      seenFileFields.add(normalizedField.toUpperCase());

      const chunks: Buffer[] = [];
      let truncated = false;

      fileStream.on('data', (data: Buffer) => {
        if (!settled) {
          chunks.push(data);
        }
      });

      fileStream.on('limit', () => {
        truncated = true;
        fileStream.resume();
        fail(
          new MultipartValidationError(
            413,
            'FILE_TOO_LARGE',
            `Each image must not exceed ${Math.round(maxFileSizeBytes / (1024 * 1024))} MB.`
          )
        );
      });

      fileStream.on('end', () => {
        if (settled || truncated) return;
        files.push({
          fieldName: normalizedField,
          originalFileName: info.filename || '',
          declaredMimeType: info.mimeType || '',
          buffer: Buffer.concat(chunks)
        });
      });
    });

    bb.on('filesLimit', () => {
      fail(
        new MultipartValidationError(
          400,
          'TOO_MANY_FILES',
          `A maximum of ${options.maxFiles} files may be uploaded per request.`
        )
      );
    });

    bb.on('fieldsLimit', () => {
      fail(
        new MultipartValidationError(400, 'TOO_MANY_FIELDS', 'Too many form fields provided.')
      );
    });

    bb.on('partsLimit', () => {
      fail(
        new MultipartValidationError(400, 'TOO_MANY_PARTS', 'Too many multipart parts provided.')
      );
    });

    bb.on('error', () => {
      fail(new MultipartValidationError(400, 'INVALID_MULTIPART', 'Malformed multipart request.'));
    });

    bb.on('finish', () => {
      if (settled) return;
      settled = true;
      resolve({ fields, files });
    });

    req.pipe(bb);
  });
}

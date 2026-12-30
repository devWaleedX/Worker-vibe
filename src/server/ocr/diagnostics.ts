import type {
  OcrConflictableFieldName,
  OcrDiagnosticFieldName,
  OcrDiagnosticRotationAngle,
  OcrDocumentDiagnostics,
  OcrFieldDiagnosticCode,
  OcrFieldDiagnosticsMap,
  OcrImageSide,
  OcrPassExecutionDiagnostic,
  OcrPassStatus,
  OcrSecondaryPassStatus,
  OcrSideDiagnostics,
  OcrSideExtractionStatus
} from './types.ts';

export const OCR_PASS_STATUSES: readonly OcrPassStatus[] = [
  'SUCCESS',
  'UNREADABLE',
  'FAILED_TIMEOUT',
  'FAILED_ERROR',
  'SKIPPED_NO_PROFILE',
  'SKIPPED_PACK_MISSING',
  'SKIPPED_LOW_BUDGET'
] as const;

export const OCR_SECONDARY_PASS_STATUSES: readonly OcrSecondaryPassStatus[] = [
  'EXECUTED_MERGED',
  'SKIPPED_LOW_BUDGET',
  'SKIPPED_NO_PROFILE',
  'SKIPPED_PACK_MISSING',
  'DISCARDED_NO_URDU_MARKERS',
  'FAILED_TIMEOUT',
  'FAILED_ERROR'
] as const;

export const OCR_FIELD_DIAGNOSTIC_CODES: readonly OcrFieldDiagnosticCode[] = [
  'FOUND',
  'MISSING',
  'LOW_CONFIDENCE',
  'PARSE_REJECTED',
  'INTRA_SIDE_CONFLICT',
  'CROSS_SCRIPT_CONFLICT',
  'UNREADABLE'
] as const;

export const OCR_DIAGNOSTIC_FIELD_NAMES: readonly OcrDiagnosticFieldName[] = [
  'legalFullName',
  'dateOfBirth',
  'issueDate',
  'documentNumber',
  'expiryDate',
  'documentCountry'
] as const;

export const OCR_CONFLICTABLE_FIELD_NAMES: readonly OcrConflictableFieldName[] = [
  'legalFullName',
  'dateOfBirth',
  'issueDate',
  'documentNumber',
  'expiryDate',
  'documentCountry'
] as const;

export const OCR_IMAGE_SIDES: readonly OcrImageSide[] = ['front', 'back', 'data_page'] as const;

export const OCR_SIDE_STATUSES: readonly OcrSideExtractionStatus[] = [
  'EXTRACTED',
  'UNREADABLE',
  'UNAVAILABLE',
  'FAILED'
] as const;

export const OCR_ALLOWED_PSM_LABELS: readonly string[] = [
  'AUTO',
  'SPARSE_TEXT',
  'SINGLE_BLOCK'
] as const;

const PASS_STATUS_SET = new Set<string>(OCR_PASS_STATUSES);
const SECONDARY_STATUS_SET = new Set<string>(OCR_SECONDARY_PASS_STATUSES);
const FIELD_CODE_SET = new Set<string>(OCR_FIELD_DIAGNOSTIC_CODES);
const CONFLICT_FIELD_SET = new Set<string>(OCR_CONFLICTABLE_FIELD_NAMES);
const SIDE_SET = new Set<string>(OCR_IMAGE_SIDES);
const SIDE_STATUS_SET = new Set<string>(OCR_SIDE_STATUSES);
const PSM_SET = new Set<string>(OCR_ALLOWED_PSM_LABELS);
const ROTATION_SET = new Set<number>([0, 90, 180, 270]);

const LANGUAGE_CODE_PATTERN = /^[a-z]{2,3}(?:\+[a-z]{2,3})*$/;
const PROFILE_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{1,63}$/;
const MAX_DURATION_MS = 300_000;

/**
 * Priority used when merging field outcome codes across passes or sides
 * (strictly non-PII diagnostic precedence; never alters verification decisions).
 */
const FIELD_OUTCOME_PRIORITY: Readonly<Record<OcrFieldDiagnosticCode, number>> = {
  MISSING: 0,
  UNREADABLE: 1,
  PARSE_REJECTED: 2,
  LOW_CONFIDENCE: 3,
  CROSS_SCRIPT_CONFLICT: 4,
  INTRA_SIDE_CONFLICT: 5,
  FOUND: 6
};

const CONFLICT_PRECEDENCE: Readonly<Record<OcrFieldDiagnosticCode, number>> = {
  MISSING: 0,
  UNREADABLE: 1,
  PARSE_REJECTED: 2,
  LOW_CONFIDENCE: 3,
  FOUND: 4,
  CROSS_SCRIPT_CONFLICT: 5,
  INTRA_SIDE_CONFLICT: 6
};

export function createEmptyFieldDiagnostics(
  defaultCode: OcrFieldDiagnosticCode = 'MISSING'
): OcrFieldDiagnosticsMap {
  return {
    legalFullName: defaultCode,
    dateOfBirth: defaultCode,
    issueDate: defaultCode,
    documentNumber: defaultCode,
    expiryDate: defaultCode,
    documentCountry: defaultCode
  };
}

export function sanitizeOcrLanguageCode(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().toLowerCase();
  if (!trimmed || trimmed.length > 24) return null;
  return LANGUAGE_CODE_PATTERN.test(trimmed) ? trimmed : null;
}

export function sanitizeOcrProfileId(value: unknown): string {
  if (typeof value !== 'string') return 'unknown';
  const trimmed = value.trim().toLowerCase();
  if (!trimmed || !PROFILE_ID_PATTERN.test(trimmed)) return 'unknown';
  return trimmed;
}

export function sanitizePsmLabel(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const upper = value.trim().toUpperCase();
  return PSM_SET.has(upper) ? upper : null;
}

export function sanitizeRotationAngle(value: unknown): OcrDiagnosticRotationAngle | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return ROTATION_SET.has(value) ? (value as OcrDiagnosticRotationAngle) : null;
}

export function sanitizeDurationMs(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  if (value < 0) return 0;
  return Math.min(MAX_DURATION_MS, Math.round(value));
}

export function sanitizeFieldDiagnosticCode(
  value: unknown,
  fallback: OcrFieldDiagnosticCode = 'MISSING'
): OcrFieldDiagnosticCode {
  if (typeof value === 'string' && FIELD_CODE_SET.has(value)) {
    return value as OcrFieldDiagnosticCode;
  }
  return fallback;
}

export function sanitizeFieldOutcomes(
  raw: unknown,
  fallback: OcrFieldDiagnosticCode = 'MISSING'
): OcrFieldDiagnosticsMap {
  const out = createEmptyFieldDiagnostics(fallback);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return out;
  }
  const obj = raw as Record<string, unknown>;
  for (const field of OCR_DIAGNOSTIC_FIELD_NAMES) {
    out[field] = sanitizeFieldDiagnosticCode(obj[field], fallback);
  }
  return out;
}

export function sanitizeConflictingFields(raw: unknown): OcrConflictableFieldName[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<OcrConflictableFieldName>();
  for (const entry of raw) {
    if (typeof entry === 'string' && CONFLICT_FIELD_SET.has(entry)) {
      seen.add(entry as OcrConflictableFieldName);
    }
  }
  return Array.from(seen);
}

export function sanitizePassStatus(value: unknown): OcrPassStatus | null {
  if (typeof value !== 'string') return null;
  return PASS_STATUS_SET.has(value) ? (value as OcrPassStatus) : null;
}

export function sanitizePassExecutionDiagnostic(
  raw: unknown
): OcrPassExecutionDiagnostic | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const language = sanitizeOcrLanguageCode(obj.language);
  if (!language) return null;
  const sanitized: OcrPassExecutionDiagnostic = {
    language,
    executed: obj.executed === true,
    durationMs: sanitizeDurationMs(obj.durationMs),
    winningPsm: sanitizePsmLabel(obj.winningPsm),
    winningRotationAngle: sanitizeRotationAngle(obj.winningRotationAngle)
  };
  const status = sanitizePassStatus(obj.status);
  if (status) {
    sanitized.status = status;
  }
  const budgetMs = sanitizeDurationMs(obj.budgetMs);
  if (budgetMs !== null) {
    sanitized.budgetMs = budgetMs;
  }
  if (typeof obj.recognizedUrduMarkers === 'boolean') {
    sanitized.recognizedUrduMarkers = obj.recognizedUrduMarkers;
  }
  return sanitized;
}

/**
 * Rebuilds a side diagnostic strictly from allowlisted primitive fields.
 * Any unexpected property (e.g. rawText, values, errors, buffers) is dropped.
 */
export function sanitizeSideDiagnostics(raw: unknown): OcrSideDiagnostics | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const side =
    typeof obj.side === 'string' && SIDE_SET.has(obj.side)
      ? (obj.side as OcrImageSide)
      : null;
  const status =
    typeof obj.status === 'string' && SIDE_STATUS_SET.has(obj.status)
      ? (obj.status as OcrSideExtractionStatus)
      : null;
  const secondaryPassStatus =
    typeof obj.secondaryPassStatus === 'string' &&
    SECONDARY_STATUS_SET.has(obj.secondaryPassStatus)
      ? (obj.secondaryPassStatus as OcrSecondaryPassStatus)
      : null;
  if (!side || !status || !secondaryPassStatus) return null;

  const primaryLanguage = sanitizeOcrLanguageCode(obj.primaryLanguage);
  const secondaryLanguage = sanitizeOcrLanguageCode(obj.secondaryLanguage);
  const primaryPass =
    sanitizePassExecutionDiagnostic(obj.primaryPass) ?? {
      language: primaryLanguage ?? 'eng',
      executed: obj.englishExecuted === true,
      durationMs: null,
      winningPsm: null,
      winningRotationAngle: null
    };
  const secondaryPass = obj.secondaryPass
    ? sanitizePassExecutionDiagnostic(obj.secondaryPass)
    : null;

  const out: OcrSideDiagnostics = {
    side,
    status,
    ocrProfileId: sanitizeOcrProfileId(obj.ocrProfileId),
    primaryLanguage,
    secondaryLanguage,
    englishExecuted: obj.englishExecuted === true,
    urduExecuted: obj.urduExecuted === true,
    secondaryPassStatus,
    primaryPass,
    secondaryPass,
    fieldOutcomes: sanitizeFieldOutcomes(
      obj.fieldOutcomes,
      status === 'UNREADABLE' ? 'UNREADABLE' : 'MISSING'
    ),
    conflictingFields: sanitizeConflictingFields(obj.conflictingFields),
    lifetimeMarkerDetected: obj.lifetimeMarkerDetected === true,
    totalDurationMs: sanitizeDurationMs(obj.totalDurationMs)
  };
  if (typeof obj.merged === 'boolean') {
    out.merged = obj.merged;
  }
  const englishDurationMs = sanitizeDurationMs(obj.englishDurationMs);
  if (englishDurationMs !== null) {
    out.englishDurationMs = englishDurationMs;
  }
  const urduDurationMs = sanitizeDurationMs(obj.urduDurationMs);
  if (urduDurationMs !== null) {
    out.urduDurationMs = urduDurationMs;
  }
  return out;
}

/**
 * Merges two per-side non-PII field outcome maps into a document-level summary.
 * Conflict outcomes take precedence over non-conflict codes except when a field
 * was reliably found without conflict on the merged document.
 */
export function mergeDocumentFieldOutcomes(
  primary: OcrFieldDiagnosticsMap | null | undefined,
  back: OcrFieldDiagnosticsMap | null | undefined,
  mode: 'side' | 'bilingual' = 'side'
): OcrFieldDiagnosticsMap {
  const result = createEmptyFieldDiagnostics('MISSING');
  const table = mode === 'bilingual' ? CONFLICT_PRECEDENCE : FIELD_OUTCOME_PRIORITY;
  for (const field of OCR_DIAGNOSTIC_FIELD_NAMES) {
    const pCode = primary ? sanitizeFieldDiagnosticCode(primary[field]) : 'MISSING';
    const bCode = back ? sanitizeFieldDiagnosticCode(back[field]) : 'MISSING';
    result[field] = table[bCode] > table[pCode] ? bCode : pCode;
  }
  return result;
}

/**
 * Rebuilds a document diagnostic strictly from allowlisted non-PII fields.
 * Guarantees no raw OCR text, PII, images, or arbitrary keys survive sanitization.
 */
export function sanitizeDocumentDiagnostics(raw: unknown): OcrDocumentDiagnostics | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const secondaryPassStatus =
    typeof obj.secondaryPassStatus === 'string' &&
    SECONDARY_STATUS_SET.has(obj.secondaryPassStatus)
      ? (obj.secondaryPassStatus as OcrSecondaryPassStatus)
      : 'SKIPPED_NO_PROFILE';

  const rawSides =
    obj.sides && typeof obj.sides === 'object' && !Array.isArray(obj.sides)
      ? (obj.sides as Record<string, unknown>)
      : {};
  const primarySide = rawSides.primary ? sanitizeSideDiagnostics(rawSides.primary) : null;
  const backSide = rawSides.back ? sanitizeSideDiagnostics(rawSides.back) : null;

  const frontStatus =
    typeof obj.frontStatus === 'string' && SIDE_STATUS_SET.has(obj.frontStatus)
      ? (obj.frontStatus as OcrSideExtractionStatus)
      : primarySide?.status ?? null;
  const backStatus =
    typeof obj.backStatus === 'string' && SIDE_STATUS_SET.has(obj.backStatus)
      ? (obj.backStatus as OcrSideExtractionStatus)
      : backSide?.status ?? null;

  const sides: OcrDocumentDiagnostics['sides'] = {};
  if (primarySide) sides.primary = primarySide;
  if (backSide) sides.back = backSide;

  const out: OcrDocumentDiagnostics = {
    schemaVersion: 1,
    ocrProfileId: sanitizeOcrProfileId(obj.ocrProfileId),
    primaryLanguage: sanitizeOcrLanguageCode(obj.primaryLanguage),
    secondaryLanguage: sanitizeOcrLanguageCode(obj.secondaryLanguage),
    englishExecuted: obj.englishExecuted === true,
    urduExecuted: obj.urduExecuted === true,
    secondaryPassStatus,
    permanentExpiryAllowed: obj.permanentExpiryAllowed === true,
    lifetimeMarkerDetected: obj.lifetimeMarkerDetected === true,
    frontStatus,
    backStatus,
    conflictingFields: sanitizeConflictingFields(obj.conflictingFields),
    fieldOutcomes: sanitizeFieldOutcomes(obj.fieldOutcomes),
    sides
  };
  if (typeof obj.merged === 'boolean') {
    out.merged = obj.merged;
  }
  const englishStatus = sanitizePassStatus(obj.englishStatus);
  if (englishStatus) {
    out.englishStatus = englishStatus;
  }
  const urduStatus = sanitizePassStatus(obj.urduStatus);
  if (urduStatus) {
    out.urduStatus = urduStatus;
  }
  const englishDurationMs = sanitizeDurationMs(obj.englishDurationMs);
  if (englishDurationMs !== null) {
    out.englishDurationMs = englishDurationMs;
  }
  const urduDurationMs = sanitizeDurationMs(obj.urduDurationMs);
  if (urduDurationMs !== null) {
    out.urduDurationMs = urduDurationMs;
  }
  const totalDurationMs = sanitizeDurationMs(obj.totalDurationMs);
  if (totalDurationMs !== null) {
    out.totalDurationMs = totalDurationMs;
  }
  return out;
}

function sumNullableDurations(
  a: number | null | undefined,
  b: number | null | undefined
): number | null {
  const hasA = typeof a === 'number' && Number.isFinite(a);
  const hasB = typeof b === 'number' && Number.isFinite(b);
  if (!hasA && !hasB) return null;
  return sanitizeDurationMs((hasA ? a! : 0) + (hasB ? b! : 0));
}

/**
 * Combines independent primary and optional back side diagnostics into a single
 * sanitized document-level diagnostic summary.
 */
export function buildDocumentDiagnostics(params: {
  ocrProfileId: string;
  primaryLanguage: string | null;
  secondaryLanguage: string | null;
  permanentExpiryAllowed: boolean;
  primarySide?: OcrSideDiagnostics | null;
  backSide?: OcrSideDiagnostics | null;
  fallbackSecondaryStatus?: OcrSecondaryPassStatus;
  fallbackFieldCode?: OcrFieldDiagnosticCode;
}): OcrDocumentDiagnostics {
  const primary = params.primarySide ? sanitizeSideDiagnostics(params.primarySide) : null;
  const back = params.backSide ? sanitizeSideDiagnostics(params.backSide) : null;
  const conflictingFields = sanitizeConflictingFields([
    ...(primary?.conflictingFields ?? []),
    ...(back?.conflictingFields ?? [])
  ]);
  const sides: OcrDocumentDiagnostics['sides'] = {};
  if (primary) sides.primary = primary;
  if (back) sides.back = back;

  const fieldOutcomes =
    primary || back
      ? mergeDocumentFieldOutcomes(primary?.fieldOutcomes, back?.fieldOutcomes, 'side')
      : createEmptyFieldDiagnostics(params.fallbackFieldCode ?? 'MISSING');

  const merged = Boolean(primary?.merged || back?.merged);
  const englishStatus = primary?.primaryPass.status ?? back?.primaryPass.status ?? null;
  const urduStatus = primary?.secondaryPass?.status ?? back?.secondaryPass?.status ?? null;
  const englishDurationMs = sumNullableDurations(
    primary?.englishDurationMs ?? primary?.primaryPass.durationMs,
    back?.englishDurationMs ?? back?.primaryPass.durationMs
  );
  const urduDurationMs = sumNullableDurations(
    primary?.urduDurationMs ?? primary?.secondaryPass?.durationMs,
    back?.urduDurationMs ?? back?.secondaryPass?.durationMs
  );
  const totalDurationMs = sumNullableDurations(primary?.totalDurationMs, back?.totalDurationMs);

  return sanitizeDocumentDiagnostics({
    schemaVersion: 1,
    ocrProfileId: params.ocrProfileId,
    primaryLanguage: params.primaryLanguage,
    secondaryLanguage: params.secondaryLanguage,
    englishExecuted: Boolean(primary?.englishExecuted || back?.englishExecuted),
    urduExecuted: Boolean(primary?.urduExecuted || back?.urduExecuted),
    merged,
    ...(englishStatus ? { englishStatus } : {}),
    ...(urduStatus ? { urduStatus } : {}),
    secondaryPassStatus:
      primary?.secondaryPassStatus ??
      back?.secondaryPassStatus ??
      params.fallbackSecondaryStatus ??
      'SKIPPED_NO_PROFILE',
    permanentExpiryAllowed: params.permanentExpiryAllowed,
    lifetimeMarkerDetected: Boolean(
      primary?.lifetimeMarkerDetected || back?.lifetimeMarkerDetected
    ),
    frontStatus: primary?.status ?? null,
    backStatus: back?.status ?? null,
    conflictingFields,
    fieldOutcomes,
    ...(englishDurationMs !== null ? { englishDurationMs } : {}),
    ...(urduDurationMs !== null ? { urduDurationMs } : {}),
    ...(totalDurationMs !== null ? { totalDurationMs } : {}),
    sides
  })!;
}

/**
 * Strictly sanitizes diagnostics before JSON serialization so unallowlisted keys
 * or sensitive values can never reach SQLite or API responses.
 */
export function serializeSanitizedOcrDiagnostics(raw: unknown): string | null {
  const sanitized = sanitizeDocumentDiagnostics(raw);
  if (!sanitized) return null;
  try {
    return JSON.stringify(sanitized);
  } catch {
    return null;
  }
}

/**
 * Safely parses stored diagnostic JSON and re-applies full allowlist sanitization.
 */
export function parseSanitizedOcrDiagnostics(rawJson: unknown): OcrDocumentDiagnostics | null {
  if (typeof rawJson !== 'string' || !rawJson.trim()) return null;
  try {
    const parsed: unknown = JSON.parse(rawJson);
    return sanitizeDocumentDiagnostics(parsed);
  } catch {
    return null;
  }
}

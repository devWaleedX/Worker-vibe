import type { IdentityDocumentType } from '../../shared/types.ts';

/**
 * Date ordering convention printed on a country/document template.
 * - DMY: Day/Month/Year (most of the world)
 * - MDY: Month/Day/Year (e.g., United States)
 * - YMD: Year/Month/Day (e.g., ISO / East Asia)
 */
export type OcrDateOrder = 'DMY' | 'MDY' | 'YMD';

/**
 * Document expiry policy for future country/document parsers.
 * - REQUIRED: valid future expiry date must be extracted for approval.
 * - OPTIONAL_WHEN_PERMANENT: allows explicitly marked permanent/non-expiring IDs
 *   only when a verified country profile defines accepted permanent markers.
 */
export type OcrExpiryPolicy = 'REQUIRED' | 'OPTIONAL_WHEN_PERMANENT';

/**
 * Machine Readable Zone standards defined by ICAO Doc 9303.
 * (Type definitions only in Phase 1; TD1/TD2 parsing arrives in Phase 2.)
 */
export type OcrMrzFormat = 'TD1' | 'TD2' | 'TD3';

/**
 * Provenance source for an extracted identity field.
 */
export type OcrFieldSource =
  | 'mrz_td1'
  | 'mrz_td2'
  | 'mrz_td3'
  | 'country_pattern'
  | 'labeled_text'
  | 'eu_numbered';

/**
 * Physical side or page of the submitted identity document.
 */
export type OcrImageSide = 'front' | 'back' | 'data_page';

/**
 * Per-field extraction metadata supporting confidence gating, MRZ priority,
 * and front/back conflict detection in future phases.
 */
export interface ExtractedFieldProvenance<T> {
  value: T;
  source: OcrFieldSource;
  confidence: number | null; // 0..1 when available
  side: OcrImageSide;
  language?: string; // Short OCR language code (e.g. 'eng', 'urd'); never raw text
  checkDigitValidated?: boolean;
}

/**
 * Universal normalized identity fields shared across all countries and parsers.
 * Raw OCR text must never be placed in this structure or exposed externally.
 */
export interface UniversalExtractedIdentityFields {
  legalFullName: string | null;
  surname?: string | null;
  givenNames?: string | null;
  dateOfBirth: string | null; // YYYY-MM-DD
  issueDate?: string | null; // YYYY-MM-DD (optional informative field when present)
  documentNumber: string | null;
  expiryDate: string | null; // YYYY-MM-DD
  documentCountry: string | null; // Canonical ISO-3166-1 alpha-2 when recognized
  nationality?: string | null; // Canonical ISO-3166-1 alpha-2 when recognized
  sex?: 'M' | 'F' | 'X' | null;
  confidence: number | null; // 0..1 overall confidence
}

/**
 * Detailed structured OCR result with optional per-field provenance and conflict flags.
 */
export interface NormalizedIdentityOcrResult {
  fields: UniversalExtractedIdentityFields;
  provenance?: Partial<{
    legalFullName: ExtractedFieldProvenance<string>;
    surname: ExtractedFieldProvenance<string>;
    givenNames: ExtractedFieldProvenance<string>;
    dateOfBirth: ExtractedFieldProvenance<string>;
    issueDate: ExtractedFieldProvenance<string>;
    documentNumber: ExtractedFieldProvenance<string>;
    expiryDate: ExtractedFieldProvenance<string>;
    documentCountry: ExtractedFieldProvenance<string>;
    nationality: ExtractedFieldProvenance<string>;
    sex: ExtractedFieldProvenance<'M' | 'F' | 'X'>;
  }>;
  conflictingFields?: Array<OcrConflictableFieldName>;
  detectedMrzFormat?: OcrMrzFormat | null;
  mrzStatus?: 'VALID' | 'INVALID' | 'NOT_FOUND';
  permanentDocument?: boolean;
  ocrProfileId?: string;
  isUnreadable: boolean;
}

export type OcrSideExtractionStatus = 'EXTRACTED' | 'UNREADABLE' | 'UNAVAILABLE' | 'FAILED';

export type OcrPassStatus =
  | 'SUCCESS'
  | 'UNREADABLE'
  | 'FAILED_TIMEOUT'
  | 'FAILED_ERROR'
  | 'SKIPPED_NO_PROFILE'
  | 'SKIPPED_PACK_MISSING'
  | 'SKIPPED_LOW_BUDGET';

export type OcrSecondaryPassStatus =
  | 'EXECUTED_MERGED'
  | 'SKIPPED_LOW_BUDGET'
  | 'SKIPPED_NO_PROFILE'
  | 'SKIPPED_PACK_MISSING'
  | 'DISCARDED_NO_URDU_MARKERS'
  | 'FAILED_TIMEOUT'
  | 'FAILED_ERROR';

export type OcrFieldDiagnosticCode =
  | 'FOUND'
  | 'MISSING'
  | 'LOW_CONFIDENCE'
  | 'PARSE_REJECTED'
  | 'INTRA_SIDE_CONFLICT'
  | 'CROSS_SCRIPT_CONFLICT'
  | 'UNREADABLE';

export type OcrDiagnosticFieldName =
  | 'legalFullName'
  | 'dateOfBirth'
  | 'issueDate'
  | 'documentNumber'
  | 'expiryDate'
  | 'documentCountry';

export type OcrConflictableFieldName =
  | 'legalFullName'
  | 'dateOfBirth'
  | 'issueDate'
  | 'documentNumber'
  | 'expiryDate'
  | 'documentCountry';

export type OcrFieldDiagnosticsMap = Record<OcrDiagnosticFieldName, OcrFieldDiagnosticCode>;

export type OcrDiagnosticRotationAngle = 0 | 90 | 180 | 270;

/**
 * Privacy-safe execution summary for a single OCR language worker pass.
 * Never contains raw OCR text, recognized words, or extracted field values.
 */
export interface OcrPassExecutionDiagnostic {
  language: string;
  executed: boolean;
  status?: OcrPassStatus;
  durationMs: number | null;
  budgetMs?: number | null;
  winningPsm: string | null;
  winningRotationAngle: OcrDiagnosticRotationAngle | null;
  recognizedUrduMarkers?: boolean;
}

/**
 * Privacy-safe diagnostic metadata for one document image side.
 * Strictly limited to status codes, language codes, profile IDs, timings, and enum outcomes.
 */
export interface OcrSideDiagnostics {
  side: OcrImageSide;
  status: OcrSideExtractionStatus;
  ocrProfileId: string;
  primaryLanguage: string | null;
  secondaryLanguage: string | null;
  englishExecuted: boolean;
  urduExecuted: boolean;
  merged?: boolean;
  secondaryPassStatus: OcrSecondaryPassStatus;
  primaryPass: OcrPassExecutionDiagnostic;
  secondaryPass: OcrPassExecutionDiagnostic | null;
  fieldOutcomes: OcrFieldDiagnosticsMap;
  conflictingFields: OcrConflictableFieldName[];
  lifetimeMarkerDetected: boolean;
  englishDurationMs?: number | null;
  urduDurationMs?: number | null;
  totalDurationMs: number | null;
}

/**
 * Privacy-safe document-level OCR diagnostic record safe for owner-scoped persistence.
 * Never stores raw OCR text, names, dates of birth, document numbers, or image data.
 */
export interface OcrDocumentDiagnostics {
  schemaVersion: 1;
  ocrProfileId: string;
  primaryLanguage: string | null;
  secondaryLanguage: string | null;
  englishExecuted: boolean;
  urduExecuted: boolean;
  merged?: boolean;
  englishStatus?: OcrPassStatus | null;
  urduStatus?: OcrPassStatus | null;
  secondaryPassStatus: OcrSecondaryPassStatus;
  permanentExpiryAllowed: boolean;
  lifetimeMarkerDetected: boolean;
  frontStatus: OcrSideExtractionStatus | null;
  backStatus: OcrSideExtractionStatus | null;
  conflictingFields: OcrConflictableFieldName[];
  fieldOutcomes: OcrFieldDiagnosticsMap;
  englishDurationMs?: number | null;
  urduDurationMs?: number | null;
  totalDurationMs?: number | null;
  sides: {
    primary?: OcrSideDiagnostics;
    back?: OcrSideDiagnostics;
  };
}

/**
 * Independent per-image OCR result retained in memory without raw OCR text.
 * Supports separate front/back/data_page inspection and provenance tracking.
 */
export interface OcrSideExtractionResult {
  side: OcrImageSide;
  status: OcrSideExtractionStatus;
  result: NormalizedIdentityOcrResult | null;
  reason?: string;
  diagnostics?: OcrSideDiagnostics;
}

/**
 * Declarative configuration for a country + document-type OCR profile.
 * Extensible for future phases without modifying core verification logic.
 */
export interface CountryDocumentProfileConfig {
  countryIso2: string; // Canonical ISO-3166-1 alpha-2
  documentType: IdentityDocumentType;
  displayName: string;
  dateOrder: OcrDateOrder;
  expiryPolicy: OcrExpiryPolicy;
  ocrLanguages: readonly string[]; // Tesseract language codes (e.g., ['eng'], ['eng', 'deu'])
  supportsMrz: readonly OcrMrzFormat[];
  documentNumberPatterns?: readonly RegExp[];
  permanentKeywords?: readonly string[];
  labels?: Partial<{
    fullName: readonly RegExp[];
    surname: readonly RegExp[];
    givenNames: readonly RegExp[];
    dateOfBirth: readonly RegExp[];
    documentNumber: readonly RegExp[];
    expiryDate: readonly RegExp[];
    country: readonly RegExp[];
  }>;
  /** True only when a dedicated parser & local assets are active. */
  parserImplemented: boolean;
}

/**
 * Input passed to a modular country/document OCR parser plugin.
 */
export interface CountryDocumentParseInput {
  documentType: IdentityDocumentType;
  documentCountry: string | null; // Canonical ISO-3166-1 alpha-2 when known
  side: OcrImageSide;
  lines: readonly string[];
  rawText: string;
  confidencePercent: number; // 0..100 Tesseract scale
  minFieldConfidence: number; // 0..1
}

/**
 * Modular parser plugin interface for future Phase 3 country/document parsers.
 */
export interface CountryDocumentParser {
  readonly id: string;
  readonly countries: readonly string[]; // ISO-2 codes or ['*'] for fallback
  readonly documentTypes: readonly IdentityDocumentType[];
  readonly profile: CountryDocumentProfileConfig;
  parse(input: CountryDocumentParseInput): NormalizedIdentityOcrResult;
}

/**
 * Backward-compatible request payload accepted by LocalOcrExtractor.extract().
 */
export interface GlobalOcrExtractRequest {
  documentType: IdentityDocumentType;
  documentCountry?: string | null; // Optional canonical ISO-3166-1 alpha-2 hint
  frontOrDataPage: Buffer;
  backImage?: Buffer;
}

/**
 * Canonical ISO-3166-1 country record.
 */
export interface IsoCountryEntry {
  readonly iso2: string;
  readonly iso3: string;
  readonly name: string;
  readonly aliases: readonly string[];
}

export type CountryResolutionResult =
  | { ok: true; country: IsoCountryEntry }
  | {
      ok: false;
      reason: 'EMPTY' | 'AMBIGUOUS' | 'UNKNOWN';
      message: string;
    };

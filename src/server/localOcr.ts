import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import sharp from 'sharp';
import { createWorker, OEM, PSM } from 'tesseract.js';
import type { IdentityDocumentType } from '../shared/types.ts';
import { IDENTITY_MAX_FILE_SIZE_BYTES, IDENTITY_MAX_IMAGE_PIXELS } from './identityStorage.ts';
import type { LocalOcrExtractedFields, LocalOcrExtractor, LocalOcrResult } from './identityVerification.ts';
import {
  findCountryInOcrText,
  normalizeCountryCodeOrNull
} from './ocr/countryRegistry.ts';
import {
  GENERIC_DOCUMENT_PROFILE_ID,
  isPermanentExpiryAllowed,
  resolveDocumentProfile
} from './ocr/documentProfiles.ts';
import {
  buildDocumentDiagnostics,
  createEmptyFieldDiagnostics,
  mergeDocumentFieldOutcomes,
  sanitizeOcrLanguageCode,
  sanitizeSideDiagnostics
} from './ocr/diagnostics.ts';
import {
  isRemoteOrUnsupportedOcrPath,
  resolveUnifiedLocalLangDir,
  resolveVerifiedLanguagePlan,
  VERIFIED_OCR_LANGUAGES,
  type LocalLanguageSourceMap
} from './ocr/languagePackManager.ts';
import { parsePassportMrz } from './ocr/mrzParser.ts';
import {
  detectDominantNameScript,
  normalizeMixedScriptNumericText,
  normalizeUnicodeComparisonText,
  normalizeUnicodeDisplayText,
  normalizeUrduForLabelMatch
} from './ocr/multilingualNormalizer.ts';
import {
  lineHasAmbiguousOrRejectedCnicToken,
  normalizePakistanCnicNumber,
  textHasUrduPakistanCnicMarkers
} from './ocr/profiles/pkNationalId.ts';
import type {
  ExtractedFieldProvenance,
  GlobalOcrExtractRequest,
  NormalizedIdentityOcrResult,
  OcrDiagnosticFieldName,
  OcrDiagnosticRotationAngle,
  OcrFieldDiagnosticCode,
  OcrFieldDiagnosticsMap,
  OcrFieldSource,
  OcrImageCandidateVariant,
  OcrImageSide,
  OcrMrzFormat,
  OcrPassExecutionDiagnostic,
  OcrPassStatus,
  OcrSecondaryPassStatus,
  OcrSideDiagnostics,
  OcrSideExtractionResult,
  RawOcrCandidateSummary,
  RawOcrLineCapture,
  RawOcrPassCapture,
  RawOcrSideCapture
} from './ocr/types.ts';

export const LOCAL_OCR_ENGINE_NAME = 'tesseract.js-local';
export const LOCAL_OCR_SUPPORTED_LANGUAGES: readonly string[] = VERIFIED_OCR_LANGUAGES;
export const LOCAL_OCR_DEFAULT_MAX_CONCURRENCY = 2;
export const LOCAL_OCR_DEFAULT_MAX_QUEUE = 8;
export const LOCAL_OCR_DEFAULT_TIMEOUT_MS = 20_000;
export const LOCAL_OCR_DEFAULT_ENGLISH_TIMEOUT_MS = 20_000;
export const LOCAL_OCR_DEFAULT_URDU_TIMEOUT_MS = 18_000;
export const LOCAL_OCR_BILINGUAL_OVERHEAD_MS = 2_000;
export const LOCAL_OCR_DEFAULT_BILINGUAL_TOTAL_TIMEOUT_MS =
  LOCAL_OCR_DEFAULT_ENGLISH_TIMEOUT_MS +
  LOCAL_OCR_DEFAULT_URDU_TIMEOUT_MS +
  LOCAL_OCR_BILINGUAL_OVERHEAD_MS; // 40,000 ms bounded ceiling per side
export const LOCAL_OCR_MAX_TOTAL_TIMEOUT_MS = 60_000;
export const LOCAL_OCR_MIN_PASS_BUDGET_MS = 1_000;
export const LOCAL_OCR_MIN_READABLE_CHARS = 4;
export const LOCAL_OCR_MIN_READABLE_CONFIDENCE = 25;
export const LOCAL_OCR_MIN_FIELD_CONFIDENCE = 0.5;
export const LOCAL_OCR_MIN_DOCUMENT_NUMBER_CONFIDENCE = 0.65;
export const LOCAL_OCR_MIN_DATE_CONFIDENCE = 0.6;
export const LOCAL_OCR_MIN_NAME_CONFIDENCE = 0.6;
export const LOCAL_OCR_MIN_COUNTRY_CONFIDENCE = 0.55;
export const LOCAL_OCR_MAX_INPUT_BYTES = IDENTITY_MAX_FILE_SIZE_BYTES;
export const LOCAL_OCR_MAX_DIMENSION = 3200;
export const LOCAL_OCR_MAX_PREPROCESSED_PIXELS = 8_000_000;
export const LOCAL_OCR_MIN_UPSCALE_LONG_EDGE = 1200;
export const LOCAL_OCR_UPSCALE_TARGET_LONG_EDGE = 1600;
export const LOCAL_OCR_LOW_RES_LONG_EDGE = 800;
export const LOCAL_OCR_LOW_RES_UPSCALE_FACTOR = 2.5;
export const LOCAL_OCR_LOW_RES_NORM_UPSCALE_FACTOR = 3;
const LOCAL_OCR_MIN_FALLBACK_BUDGET_MS = 2500;
const LOCAL_OCR_MIN_CANDIDATE_BUDGET_MS = 1200;
const LOCAL_OCR_LOW_CONTRAST_STDDEV = 48;
const LOCAL_OCR_LOW_RANGE_THRESHOLD = 180;
const LOCAL_OCR_ORIENTATION_RETRY_CONFIDENCE_CEILING = 65;
const LOCAL_OCR_HIGH_CONFIDENCE_CANDIDATE_THRESHOLD = 75;

const requireFromHere = createRequire(import.meta.url);

export interface LocalOcrAssetStatus {
  available: boolean;
  workerPath: string | null;
  coreDir: string | null;
  langPath: string | null;
  language: string;
  languages?: readonly string[];
  unified?: boolean;
  missingLanguages?: readonly string[];
  gzip: boolean;
  reason?: string;
}

export interface LocalOcrPassRunnerInput {
  imageBuffer: Buffer;
  preprocessed: PreprocessedOcrImage;
  assets: LocalOcrAssetStatus;
  documentType: IdentityDocumentType;
  side: OcrImageSide;
  documentCountry?: string | null;
  timeoutBudgetMs: number;
  lockedRotationAngle?: OcrDiagnosticRotationAngle | null;
}

export type LocalOcrPassRunner = (
  input: LocalOcrPassRunnerInput
) => Promise<
  ParsedIdentityOcrOutput & {
    recognizedUrduMarkers?: boolean;
    rawCapture?: RawOcrPassCapture;
    passDiagnostic: OcrPassExecutionDiagnostic;
  }
>;

export interface LocalOcrOptions {
  language?: string;
  langPath?: string;
  packageDirs?: Readonly<Record<string, string>>;
  allowedOverrideRoots?: readonly string[];
  unifiedCacheRoot?: string;
  allowUnverifiedPacks?: boolean;
  verifyGzipStream?: boolean;
  workerPath?: string;
  coreDir?: string;
  gzip?: boolean;
  maxConcurrency?: number;
  maxQueueSize?: number;
  jobTimeoutMs?: number;
  englishTimeoutMs?: number;
  urduTimeoutMs?: number;
  totalTimeoutMs?: number;
  minFieldConfidence?: number;
  enableAlternatePsmFallback?: boolean;
  enableOrientationFallback?: boolean;
  recognizePassRunner?: LocalOcrPassRunner;
  env?: NodeJS.ProcessEnv;
}

function isRegularNonEmptyFile(filePath: string): boolean {
  try {
    const stat = fs.statSync(filePath);
    return stat.isFile() && stat.size > 0;
  } catch {
    return false;
  }
}

function toLanguageSourceOptions(options: LocalOcrOptions): LocalLanguageSourceMap {
  return {
    langPath: options.langPath,
    packageDirs: options.packageDirs,
    allowedOverrideRoots: options.allowedOverrideRoots,
    unifiedCacheRoot: options.unifiedCacheRoot,
    allowUnverifiedPacks: options.allowUnverifiedPacks,
    verifyGzipStream: options.verifyGzipStream,
    gzip: options.gzip,
    env: options.env
  };
}

type LocalRuntimeAssetStatus =
  | { available: true; workerPath: string; coreDir: string }
  | { available: false; workerPath: string | null; coreDir: string | null; reason: string };

/**
 * Validates the local Tesseract.js worker script and WASM core directory.
 * Shared by resolveLocalOcrAssets() and extract() so runtime checks are never duplicated.
 */
function resolveLocalRuntimeAssets(options: LocalOcrOptions = {}): LocalRuntimeAssetStatus {
  let workerPath: string;
  try {
    if (options.workerPath !== undefined) {
      if (!options.workerPath.trim() || isRemoteOrUnsupportedOcrPath(options.workerPath)) {
        return {
          available: false,
          workerPath: null,
          coreDir: null,
          reason: 'OCR worker path must be a local filesystem path.'
        };
      }
      workerPath = path.resolve(options.workerPath);
    } else {
      const tessPkgPath = requireFromHere.resolve('tesseract.js/package.json');
      workerPath = path.join(path.dirname(tessPkgPath), 'src', 'worker-script', 'node', 'index.js');
    }
  } catch {
    return {
      available: false,
      workerPath: null,
      coreDir: null,
      reason: 'Local Tesseract.js worker script is not installed; automated verification could not run.'
    };
  }

  if (!isRegularNonEmptyFile(workerPath)) {
    return {
      available: false,
      workerPath: null,
      coreDir: null,
      reason: 'Local Tesseract.js worker script is missing; automated verification could not run.'
    };
  }

  let coreDir: string;
  try {
    if (options.coreDir !== undefined) {
      if (!options.coreDir.trim() || isRemoteOrUnsupportedOcrPath(options.coreDir)) {
        return {
          available: false,
          workerPath,
          coreDir: null,
          reason: 'OCR core directory must be a local filesystem path.'
        };
      }
      coreDir = path.resolve(options.coreDir);
    } else {
      const corePkgPath = requireFromHere.resolve('tesseract.js-core/package.json');
      coreDir = path.dirname(corePkgPath);
    }
  } catch {
    return {
      available: false,
      workerPath,
      coreDir: null,
      reason: 'Local Tesseract.js WASM core package is not installed; automated verification could not run.'
    };
  }

  const hasCoreWasm =
    isRegularNonEmptyFile(path.join(coreDir, 'tesseract-core-lstm.wasm')) ||
    isRegularNonEmptyFile(path.join(coreDir, 'tesseract-core-simd-lstm.wasm')) ||
    isRegularNonEmptyFile(path.join(coreDir, 'tesseract-core-relaxedsimd-lstm.wasm'));
  if (!hasCoreWasm) {
    return {
      available: false,
      workerPath,
      coreDir: null,
      reason: 'Local Tesseract.js WASM core binaries are missing; automated verification could not run.'
    };
  }

  return { available: true, workerPath, coreDir };
}

/**
 * Resolves all Tesseract.js assets strictly on the local filesystem.
 * Never falls back to CDNs, HTTP URLs, or runtime downloads.
 */
export function resolveLocalOcrAssets(options: LocalOcrOptions = {}): LocalOcrAssetStatus {
  const requestedLanguage = (options.language ?? 'eng').trim().toLowerCase();
  const gzip = options.gzip ?? true;

  const runtime = resolveLocalRuntimeAssets(options);
  if (!runtime.available) {
    return {
      available: false,
      workerPath: runtime.workerPath,
      coreDir: runtime.coreDir,
      langPath: null,
      language: requestedLanguage,
      gzip,
      reason: runtime.reason
    };
  }

  const langDirResult = resolveUnifiedLocalLangDir(
    requestedLanguage,
    toLanguageSourceOptions(options)
  );
  if (!langDirResult.ok) {
    return {
      available: false,
      workerPath: runtime.workerPath,
      coreDir: runtime.coreDir,
      langPath: null,
      language: requestedLanguage,
      missingLanguages: langDirResult.missingLanguages,
      gzip,
      reason: langDirResult.reason
    };
  }

  return {
    available: true,
    workerPath: runtime.workerPath,
    coreDir: runtime.coreDir,
    langPath: langDirResult.langPath,
    language: langDirResult.languageString,
    languages: langDirResult.languages,
    unified: langDirResult.unified,
    gzip: langDirResult.gzip
  };
}

// =============================================================================
// Country & Date Normalization Helpers
// =============================================================================

/**
 * Strict country normalization backed by the complete 249-country ISO-3166-1 registry.
 * Returns canonical ISO-3166-1 alpha-2 or null for invalid, ambiguous, or unknown values.
 */
export function normalizeCountryCodeOrName(raw: string | null | undefined): string | null {
  return normalizeCountryCodeOrNull(raw);
}

const MONTH_NAME_MAP: Readonly<Record<string, number>> = {
  JAN: 1,
  JANUARY: 1,
  FEB: 2,
  FEBRUARY: 2,
  MAR: 3,
  MARCH: 3,
  APR: 4,
  APRIL: 4,
  MAY: 5,
  JUN: 6,
  JUNE: 6,
  JUL: 7,
  JULY: 7,
  AUG: 8,
  AUGUST: 8,
  SEP: 9,
  SEPT: 9,
  SEPTEMBER: 9,
  OCT: 10,
  OCTOBER: 10,
  NOV: 11,
  NOVEMBER: 11,
  DEC: 12,
  DECEMBER: 12
};

function isValidIsoCalendarDate(year: number, month: number, day: number): boolean {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return false;
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  );
}

function formatIsoDate(year: number, month: number, day: number): string | null {
  if (!isValidIsoCalendarDate(year, month, day)) return null;
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

const DIGIT_CONFUSABLE_CHARS = 'OoQIl|SB';

function correctNumericDigitConfusables(segment: string): { value: string; correctedCount: number } {
  let correctedCount = 0;
  let out = '';
  for (const ch of segment) {
    if (ch === 'O' || ch === 'o' || ch === 'Q') {
      out += '0';
      correctedCount++;
    } else if (ch === 'I' || ch === 'l' || ch === '|') {
      out += '1';
      correctedCount++;
    } else if (ch === 'S') {
      out += '5';
      correctedCount++;
    } else if (ch === 'B') {
      out += '8';
      correctedCount++;
    } else {
      out += ch;
    }
  }
  return { value: out, correctedCount };
}

function countAsciiDigits(text: string): number {
  let count = 0;
  for (const ch of text) {
    if (ch >= '0' && ch <= '9') count++;
  }
  return count;
}

const NUMERIC_DATE_CANDIDATE_REGEX = new RegExp(
  `\\b([\\d${DIGIT_CONFUSABLE_CHARS}]{1,4})\\s*([-/.])\\s*([\\d${DIGIT_CONFUSABLE_CHARS}]{1,2})\\s*\\2\\s*([\\d${DIGIT_CONFUSABLE_CHARS}]{1,4})\\b`,
  'g'
);

function parseStrictNumericDateToken(
  rawMatch: string,
  minYear: number,
  maxYear: number
): string | null {
  const cleaned = rawMatch.replace(/\s+/g, '');
  const parts = cleaned.split(/[-/.]/);
  if (parts.length !== 3) return null;
  const joined = parts.join('');
  if (joined.length < 6 || joined.length > 8) return null;

  const digitCount = countAsciiDigits(joined);
  const { value: correctedJoined, correctedCount } = correctNumericDigitConfusables(joined);
  if (correctedCount === 0 || correctedCount > 3 || digitCount < 5) {
    return null;
  }
  if (!/^\d+$/.test(correctedJoined)) return null;

  const p1 = Number(correctNumericDigitConfusables(parts[0]).value);
  const p2 = Number(correctNumericDigitConfusables(parts[1]).value);
  const p3 = Number(correctNumericDigitConfusables(parts[2]).value);

  // YYYY-MM-DD
  if (parts[0].length === 4 && p1 >= minYear && p1 <= maxYear) {
    return formatIsoDate(p1, p2, p3);
  }
  // DD-MM-YYYY (or unambiguous MM-DD-YYYY when second > 12)
  if (parts[2].length === 4 && p3 >= minYear && p3 <= maxYear) {
    if (p1 >= 1 && p1 <= 31 && p2 >= 1 && p2 <= 12) {
      return formatIsoDate(p3, p2, p1);
    }
    if (p1 >= 1 && p1 <= 12 && p2 > 12 && p2 <= 31) {
      return formatIsoDate(p3, p1, p2);
    }
  }
  return null;
}

export function parseOcrDateToIso(
  raw: string | null | undefined,
  kind: 'dob' | 'expiry'
): string | null {
  if (typeof raw !== 'string') return null;
  const normalizedRaw = normalizeMixedScriptNumericText(raw)
    .replace(/(?<=\d)\s*[\u06D4\u066B]\s*(?=\d)/g, '.')
    .replace(/\s+/g, ' ')
    .trim();
  if (!normalizedRaw) return null;
  const text = normalizedRaw.toUpperCase();

  const minYear = kind === 'dob' ? 1900 : 1990;
  const maxYear = kind === 'dob' ? new Date().getUTCFullYear() : 2100;

  // YYYY-MM-DD / YYYY/MM/DD / YYYY.MM.DD
  let m = /\b((?:19|20)\d{2})\s*[-/.]\s*(\d{1,2})\s*[-/.]\s*(\d{1,2})\b/.exec(text);
  if (m) {
    const year = Number(m[1]);
    const month = Number(m[2]);
    const day = Number(m[3]);
    if (year >= minYear && year <= maxYear) {
      return formatIsoDate(year, month, day);
    }
  }

  // DD-MM-YYYY / DD/MM/YYYY / DD.MM.YYYY (standard on Pakistani CNIC & DL)
  m = /\b(\d{1,2})\s*[-/.]\s*(\d{1,2})\s*[-/.]\s*((?:19|20)\d{2})\b/.exec(text);
  if (m) {
    const first = Number(m[1]);
    const second = Number(m[2]);
    const year = Number(m[3]);
    if (year >= minYear && year <= maxYear) {
      if (first >= 1 && first <= 31 && second >= 1 && second <= 12) {
        return formatIsoDate(year, second, first);
      }
      // Fallback only when unambiguous MM/DD/YYYY (second > 12)
      if (first >= 1 && first <= 12 && second > 12 && second <= 31) {
        return formatIsoDate(year, first, second);
      }
    }
  }

  // DD MMM YYYY (e.g., 15 MAR 1994, 01 JAN 2032)
  m = /\b(\d{1,2})\s+([A-Z]{3,9})\.?\s+((?:19|20)\d{2})\b/.exec(text);
  if (m) {
    const day = Number(m[1]);
    const month = MONTH_NAME_MAP[m[2]];
    const year = Number(m[3]);
    if (month && year >= minYear && year <= maxYear) {
      return formatIsoDate(year, month, day);
    }
  }

  // MMM DD, YYYY (e.g., MAR 15 1994)
  m = /\b([A-Z]{3,9})\.?\s+(\d{1,2}),?\s+((?:19|20)\d{2})\b/.exec(text);
  if (m) {
    const month = MONTH_NAME_MAP[m[1]];
    const day = Number(m[2]);
    const year = Number(m[3]);
    if (month && year >= minYear && year <= maxYear) {
      return formatIsoDate(year, month, day);
    }
  }

  // Narrow OCR digit-confusable fallback strictly inside numeric-separated dates
  // (never alters alphabetic month names or unrelated text).
  const candidateRegex = new RegExp(NUMERIC_DATE_CANDIDATE_REGEX.source, 'g');
  let numMatch: RegExpExecArray | null;
  while ((numMatch = candidateRegex.exec(normalizedRaw)) !== null) {
    const parsed = parseStrictNumericDateToken(numMatch[0], minYear, maxYear);
    if (parsed) return parsed;
  }

  return null;
}

// ICAO 9303 MRZ parsing (TD1, TD2, TD3) is delegated to ./ocr/mrzParser.ts.

// =============================================================================
// Structured Field Parser for Printed English Documents
// =============================================================================

const NAME_STOP_WORDS =
  /\b(FATHER|FATHER'S|HUSBAND|MOTHER|GUARDIAN|DATE|DOB|BIRTH|EXPIR|ISSUE|GENDER|SEX|COUNTRY|NATIONALITY|NATIONAL|PAKISTAN|NADRA|STAY|IDENTITY|CARD|PASSPORT|LICEN[CS]E|REPUBLIC|ISLAMIC|GOVERNMENT|SIGNATURE|ADDRESS|HOLDER|NUMBER|MALE|FEMALE|LIFETIME|PERMANENT|VALID|DOMICILE|TEHSIL|DISTRICT|PROVINCE|PRESENT|MOHALLA|STREET|HOUSE|SECTOR|BLOCK|COLONY|TOWN|VILLAGE|ROAD|CITY|LANE|AVENUE|PHASE|SCHEME|SOCIETY|PLOT|FLAT|FLOOR|APARTMENT|WARD|BAZAAR|BAZAR|PUNJAB|SINDH|BALOCHISTAN|KHYBER|PAKHTUNKHWA|NO\b)\b/i;

const URDU_NAME_STOP_WORDS =
  /(?:والد|شوہر|والدہ|سرپرست|تاریخ|پیدائش|ولادت|اجراء|اجرا|تنسیخ|میعاد|شناختی|کارڈ|پاکستان|نادرا|حکومت|اسلامی|جمہوریہ|جنس|ملک|قومیت|دستخط|پتہ|نمبر|ضلع|تحصیل|صوبہ|گاؤں|محلہ|گلی|مکان|شہر|موجودہ|مستقل)/;

const UNICODE_LETTER_REGEX = /\p{L}/gu;
const VALID_UNICODE_NAME_REGEX = /^[\p{L}\p{M}][\p{L}\p{M}\u200C\s'’\-]*[\p{L}\p{M}]$/u;

function normalizeNameSurface(raw: string, foldDiacritics: boolean): string {
  return normalizeUnicodeComparisonText(raw, { foldDiacritics })
    .replace(/['’\-_.]/g, ' ')
    .replace(/[^\p{L}\p{M}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeIdentityNameNfc(raw: string | null | undefined): string {
  if (typeof raw !== 'string') return '';
  return normalizeNameSurface(raw, false);
}

export function foldIdentityNameForCompare(raw: string | null | undefined): string {
  if (typeof raw !== 'string') return '';
  return normalizeNameSurface(raw, true);
}

function hasSufficientUnicodeLetters(text: string): boolean {
  const letters = text.match(UNICODE_LETTER_REGEX);
  return Boolean(letters && letters.length >= 2);
}

function hasSameTokenMultiset(a: string, b: string): boolean {
  const tokensA = a.split(' ').filter(Boolean);
  const tokensB = b.split(' ').filter(Boolean);
  if (tokensA.length === 0 || tokensB.length === 0) return false;
  if (tokensA.length !== tokensB.length) return false;
  if (tokensA.length === 1) return tokensA[0] === tokensB[0];
  // Allow safe token-order variations (e.g., "Given Surname" vs "Surname Given")
  // only when the exact same set/count of tokens appears (bounded to reasonable name length).
  if (tokensA.length > 6) return false;
  const sortedA = [...tokensA].sort();
  const sortedB = [...tokensB].sort();
  return sortedA.every((tok, idx) => tok === sortedB[idx]);
}

/**
 * Unicode-aware, diacritic-aware identity name comparator.
 * - Rejects empty or punctuation-only names (never matches "" === "").
 * - Prefers exact NFC match, then safe optional-diacritic folding (preserving Indic/Thai/Hangul marks).
 * - Allows safe token-order variations only with identical token counts and contents.
 */
export function compareIdentityNames(
  submitted: string | null | undefined,
  extracted: string | null | undefined
): { matched: boolean; matchType: 'EXACT' | 'DIACRITIC_FOLDED' | 'REORDERED' | 'NONE'; reason?: 'EMPTY' | 'MISMATCH' } {
  const exactSubmitted = normalizeIdentityNameNfc(submitted);
  const exactExtracted = normalizeIdentityNameNfc(extracted);

  if (!hasSufficientUnicodeLetters(exactSubmitted) || !hasSufficientUnicodeLetters(exactExtracted)) {
    return { matched: false, matchType: 'NONE', reason: 'EMPTY' };
  }

  if (exactSubmitted === exactExtracted) {
    return { matched: true, matchType: 'EXACT' };
  }
  if (hasSameTokenMultiset(exactSubmitted, exactExtracted)) {
    return { matched: true, matchType: 'REORDERED' };
  }

  const foldedSubmitted = foldIdentityNameForCompare(submitted);
  const foldedExtracted = foldIdentityNameForCompare(extracted);
  if (!hasSufficientUnicodeLetters(foldedSubmitted) || !hasSufficientUnicodeLetters(foldedExtracted)) {
    return { matched: false, matchType: 'NONE', reason: 'EMPTY' };
  }

  if (foldedSubmitted === foldedExtracted) {
    return { matched: true, matchType: 'DIACRITIC_FOLDED' };
  }
  if (hasSameTokenMultiset(foldedSubmitted, foldedExtracted)) {
    return { matched: true, matchType: 'REORDERED' };
  }

  return { matched: false, matchType: 'NONE', reason: 'MISMATCH' };
}

export function cleanExtractedName(raw: string): string | null {
  const cleaned = normalizeUnicodeDisplayText(raw)
    // Strip common OCR edge/noise punctuation (curly quotes, em/en dashes, TM/C/R marks, bullets)
    // without removing real inner letters or hyphenated/apostrophe names.
    .replace(/[|_:;,."`~^\u201C\u201D\u201E\u201F\u2014\u2013\u2122\u00A9\u00AE\u2022\u060C\u061B\u06D4]+/g, ' ')
    .replace(/^['’\-\s]+|['’\-\s]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned.length < 2 || cleaned.length > 100) return null;
  if (!hasSufficientUnicodeLetters(cleaned)) return null;
  if (!VALID_UNICODE_NAME_REGEX.test(cleaned)) return null;
  if (NAME_STOP_WORDS.test(cleaned)) return null;
  if (URDU_NAME_STOP_WORDS.test(normalizeUrduForLabelMatch(cleaned))) return null;
  return cleaned;
}

export interface OcrWordConfidence {
  text: string;
  confidence: number | null; // Tesseract 0..100 scale, or null when missing/invalid
  lineIndex?: number;
}

export interface OcrLineConfidence {
  text: string;
  confidence: number | null; // Tesseract 0..100 scale, or null when missing/invalid
  words: OcrWordConfidence[];
}

function sanitizeConfidencePercent(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return Math.max(0, Math.min(100, value));
}

function toUnitConfidence(percent: number | null): number | null {
  if (percent === null || !Number.isFinite(percent)) return null;
  return Number((Math.max(0, Math.min(100, percent)) / 100).toFixed(3));
}

/**
 * Safely extracts line-level and word-level confidence values from Tesseract.js v7
 * structured `data.blocks` output. Never invents confidence values when missing.
 */
export function extractOcrLinesFromTesseractBlocks(blocks: unknown): OcrLineConfidence[] {
  if (!Array.isArray(blocks)) return [];
  const extracted: OcrLineConfidence[] = [];

  for (const block of blocks) {
    const paragraphs = (block as { paragraphs?: unknown })?.paragraphs;
    if (!Array.isArray(paragraphs)) continue;
    for (const paragraph of paragraphs) {
      const lines = (paragraph as { lines?: unknown })?.lines;
      if (!Array.isArray(lines)) continue;
      for (const line of lines) {
        const lineText =
          typeof (line as { text?: unknown })?.text === 'string'
            ? (line as { text: string }).text.trim()
            : '';
        if (!lineText) continue;
        const lineIndex = extracted.length;
        const lineConfidence = sanitizeConfidencePercent(
          (line as { confidence?: unknown })?.confidence
        );
        const rawWords = (line as { words?: unknown })?.words;
        const words: OcrWordConfidence[] = [];
        if (Array.isArray(rawWords)) {
          for (const w of rawWords) {
            const wordText =
              typeof (w as { text?: unknown })?.text === 'string'
                ? (w as { text: string }).text.trim()
                : '';
            if (!wordText) continue;
            words.push({
              text: wordText,
              confidence: sanitizeConfidencePercent(
                (w as { confidence?: unknown })?.confidence
              ),
              lineIndex
            });
          }
        }
        extracted.push({
          text: lineText,
          confidence: lineConfidence,
          words
        });
      }
    }
  }

  return extracted;
}

function normalizeMatchToken(text: string): string {
  return normalizeUnicodeComparisonText(text).replace(/[^\p{L}\p{N}]/gu, '');
}

function tokenizeMatchText(text: string): string[] {
  return normalizeUnicodeComparisonText(text)
    .split(/[^\p{L}\p{N}]+/gu)
    .map((t) => t.trim())
    .filter((t) => t.length > 0);
}

interface LabelValueCandidate {
  value: string;
  lineIndex: number;
  afterCharIndex: number;
}

function getCandidateValuesAfterLabel(
  lines: readonly string[],
  labelRegex: RegExp
): LabelValueCandidate[] {
  const results: LabelValueCandidate[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    const match = labelRegex.exec(line);
    if (!match) continue;
    const afterCharIndex = match.index + match[0].length;
    const inline = line.slice(afterCharIndex).replace(/^[\s:;|\-.,]+/, '').trim();
    if (inline.length >= 2) {
      results.push({ value: inline, lineIndex: i, afterCharIndex });
      continue;
    }
    if (i + 1 < lines.length) {
      const next = lines[i + 1].trim();
      if (next.length >= 2) {
        results.push({ value: next, lineIndex: i + 1, afterCharIndex: 0 });
      }
    }
  }
  return results;
}

/**
 * Resolves measured word-level or line-level confidence (0..1) for a matched raw substring.
 * - Uses the MINIMUM confidence across all matched value words so a single garbled digit or
 *   surname cannot hide behind a high average.
 * - Falls back to line-level confidence only when explicitly present on the matched source line.
 * - Returns null when neither word nor line confidence is provided (never invents confidence).
 */
function resolveConfidenceForSpan(params: {
  ocrLines: readonly OcrLineConfidence[];
  rawLineText: string;
  rawValueSpan: string;
  lineIndex?: number;
  afterCharIndex?: number;
}): number | null {
  const { ocrLines, rawLineText, rawValueSpan, lineIndex, afterCharIndex = 0 } = params;
  if (ocrLines.length === 0) return null;

  const targetLineNorm = normalizeMatchToken(rawLineText);
  // Normalize mixed-script digits strictly for matching normalized rawValueSpan
  // back to the original OCR word so real word-level confidence is preserved
  // (e.g. Urdu digits with 28% confidence do not fall back to a higher line average).
  const valueTokens = tokenizeMatchText(normalizeMixedScriptNumericText(rawValueSpan));
  const compactValue = normalizeMatchToken(normalizeMixedScriptNumericText(rawValueSpan));

  let matchedLine: OcrLineConfidence | undefined;
  if (lineIndex !== undefined && lineIndex >= 0 && lineIndex < ocrLines.length) {
    const candidate = ocrLines[lineIndex];
    if (normalizeMatchToken(candidate.text) === targetLineNorm) {
      matchedLine = candidate;
    }
  }
  if (!matchedLine && targetLineNorm.length > 0) {
    matchedLine = ocrLines.find((l) => normalizeMatchToken(l.text) === targetLineNorm);
  }
  if (!matchedLine && compactValue.length > 0) {
    matchedLine = ocrLines.find((l) =>
      normalizeMatchToken(normalizeMixedScriptNumericText(l.text)).includes(compactValue)
    );
  }
  if (!matchedLine) return null;

  if (matchedLine.words.length > 0 && valueTokens.length > 0) {
    // Skip words appearing strictly inside the label prefix when afterCharIndex > 0.
    let startWordIdx = 0;
    if (afterCharIndex > 0) {
      const labelPrefix = rawLineText.slice(0, afterCharIndex);
      const labelTokenCount = tokenizeMatchText(labelPrefix).length;
      if (labelTokenCount > 0 && labelTokenCount < matchedLine.words.length) {
        startWordIdx = labelTokenCount;
      }
    }

    const searchWords = matchedLine.words.slice(startWordIdx);
    const searchNorms = searchWords.map((w) =>
      normalizeMatchToken(normalizeMixedScriptNumericText(w.text))
    );

    const resolveFromConfidences = (confs: Array<number | null>): number | null => {
      const allFinite = confs.every(
        (c): c is number => typeof c === 'number' && Number.isFinite(c)
      );
      if (allFinite) {
        return toUnitConfidence(Math.min(...(confs as number[])));
      }
      // If any matched word is missing confidence, only fall back to explicit line confidence.
      return toUnitConfidence(matchedLine.confidence);
    };

    // 1. Exact single-word compact match first (prevents dashed tokens like
    //    "35202-1234567-1" from splitting into ["35202","1234567","1"] and
    //    accidentally pulling in an unrelated neighbor word such as "10.11.1987").
    if (compactValue.length >= 2) {
      const exactIdx = searchNorms.findIndex((wn) => wn.length > 0 && wn === compactValue);
      if (exactIdx !== -1) {
        return resolveFromConfidences([searchWords[exactIdx].confidence]);
      }

      // 2. Exact contiguous multi-word span match (handles split CNICs such as
      //    "35202" "-" "1234567" "-" "1" without matching non-contiguous digits).
      for (let start = 0; start < searchNorms.length; start++) {
        if (!searchNorms[start] || !compactValue.startsWith(searchNorms[start])) continue;
        let combined = '';
        const spanConfs: Array<number | null> = [];
        for (let end = start; end < searchNorms.length; end++) {
          const wNorm = searchNorms[end];
          if (!wNorm) continue;
          combined += wNorm;
          spanConfs.push(searchWords[end].confidence);
          if (combined === compactValue) {
            return resolveFromConfidences(spanConfs);
          }
          if (combined.length >= compactValue.length || !compactValue.startsWith(combined)) {
            break;
          }
        }
      }

      // 3. Single word strictly containing the entire compact value (e.g. "|35202-1234567-1:").
      const containingIdx = searchNorms.findIndex(
        (wn) => wn.length > compactValue.length && wn.includes(compactValue)
      );
      if (containingIdx !== -1) {
        return resolveFromConfidences([searchWords[containingIdx].confidence]);
      }
    }

    const matchedWordConfidences: Array<number | null> = [];
    const matchedWordIndices = new Set<number>();

    // 4. Token-to-word matching (e.g. multi-word names and spaced dates).
    for (const token of valueTokens) {
      let foundIdx = -1;
      for (let wi = 0; wi < searchWords.length; wi++) {
        if (matchedWordIndices.has(wi)) continue;
        const wNorm = searchNorms[wi];
        if (!wNorm) continue;
        if (wNorm === token) {
          foundIdx = wi;
          break;
        }
      }
      if (foundIdx === -1 && token.length >= 2) {
        for (let wi = 0; wi < searchWords.length; wi++) {
          if (matchedWordIndices.has(wi)) continue;
          const wNorm = searchNorms[wi];
          if (!wNorm) continue;
          if (wNorm.includes(token) || (wNorm.length >= 2 && token.includes(wNorm))) {
            foundIdx = wi;
            break;
          }
        }
      }
      if (foundIdx !== -1) {
        matchedWordIndices.add(foundIdx);
        matchedWordConfidences.push(searchWords[foundIdx].confidence);
      }
    }

    if (matchedWordConfidences.length > 0) {
      return resolveFromConfidences(matchedWordConfidences);
    }
  }

  return toUnitConfidence(matchedLine.confidence);
}

interface FieldCandidate<T> {
  value: T;
  source: OcrFieldSource;
  rawLineText: string;
  rawValueSpan: string;
  lineIndex: number;
  afterCharIndex: number;
  confidence: number | null;
}

type ConflictableIdentityField =
  | 'legalFullName'
  | 'dateOfBirth'
  | 'issueDate'
  | 'documentNumber'
  | 'expiryDate'
  | 'documentCountry';

function resolveConfidenceForCandidate(
  candidate: { rawLineText: string; rawValueSpan: string; lineIndex: number; afterCharIndex: number },
  hasWordLineData: boolean,
  ocrLines: readonly OcrLineConfidence[],
  legacyPageConfidence: number | null
): number | null {
  if (!hasWordLineData) {
    return legacyPageConfidence;
  }
  return resolveConfidenceForSpan({
    ocrLines,
    rawLineText: candidate.rawLineText,
    rawValueSpan: candidate.rawValueSpan,
    lineIndex: candidate.lineIndex,
    afterCharIndex: candidate.afterCharIndex
  });
}

function normalizeDocNumberForConflictCheck(value: string): string {
  return value.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function extractDocumentNumberCandidates(
  documentType: IdentityDocumentType,
  lines: readonly string[]
): Array<Omit<FieldCandidate<string>, 'confidence'>> {
  const candidates: Array<Omit<FieldCandidate<string>, 'confidence'>> = [];

  if (documentType === 'NATIONAL_ID') {
    const dashedNumericRegex = new RegExp(
      `\\b([\\d${DIGIT_CONFUSABLE_CHARS}]{5})\\s*-\\s*([\\d${DIGIT_CONFUSABLE_CHARS}]{7})\\s*-\\s*([\\d${DIGIT_CONFUSABLE_CHARS}])\\b`,
      'g'
    );
    const plainThirteenRegex = /\b(\d{5})(\d{7})(\d)\b/g;

    for (let i = 0; i < lines.length; i++) {
      const rawLine = lines[i];
      const normalizedLine = normalizeMixedScriptNumericText(rawLine);

      let m: RegExpExecArray | null;
      const dRegex = new RegExp(dashedNumericRegex.source, 'g');
      while ((m = dRegex.exec(normalizedLine)) !== null) {
        const rawJoined = `${m[1]}${m[2]}${m[3]}`;
        const { value: corrected, correctedCount } = correctNumericDigitConfusables(rawJoined);
        // Narrow digit correction: require at most 2 substitutions out of 13 positions.
        if (correctedCount > 2 || !/^\d{13}$/.test(corrected)) continue;
        const formatted = `${corrected.slice(0, 5)}-${corrected.slice(5, 12)}-${corrected.slice(12)}`;
        candidates.push({
          value: formatted,
          source: 'country_pattern',
          rawLineText: rawLine,
          rawValueSpan: m[0],
          lineIndex: i,
          afterCharIndex: 0
        });
      }

      const pRegex = new RegExp(plainThirteenRegex.source, 'g');
      while ((m = pRegex.exec(normalizedLine)) !== null) {
        candidates.push({
          value: `${m[1]}-${m[2]}-${m[3]}`,
          source: 'country_pattern',
          rawLineText: rawLine,
          rawValueSpan: m[0],
          lineIndex: i,
          afterCharIndex: 0
        });
      }
    }

    const labelCandidates = getCandidateValuesAfterLabel(
      lines,
      /\b(?:identity\s*(?:number|no\.?)|cnic\s*(?:number|no\.?)?|id\s*(?:number|no\.?)|document\s*(?:number|no\.?))/i
    );
    const exactDashedPattern = new RegExp(
      `^[\\d${DIGIT_CONFUSABLE_CHARS}]{5}-[\\d${DIGIT_CONFUSABLE_CHARS}]{7}-[\\d${DIGIT_CONFUSABLE_CHARS}]$`
    );
    for (const lc of labelCandidates) {
      const normVal = normalizeMixedScriptNumericText(lc.value);
      const token = /([A-Z0-9][A-Z0-9-]{4,23})/i.exec(normVal);
      if (token && /\d{4,}/.test(token[1])) {
        if (exactDashedPattern.test(token[1])) {
          const compact = token[1].replace(/-/g, '');
          const { correctedCount } = correctNumericDigitConfusables(compact);
          if (correctedCount <= 2) {
            // Already extracted (with narrow digit correction if needed) by dashedNumericRegex.
            continue;
          }
        }
        candidates.push({
          value: token[1].toUpperCase(),
          source: 'labeled_text',
          rawLineText: lines[lc.lineIndex],
          rawValueSpan: token[1],
          lineIndex: lc.lineIndex,
          afterCharIndex: lc.afterCharIndex
        });
      }
    }
    return candidates;
  }

  if (documentType === 'PASSPORT') {
    const labelCandidates = getCandidateValuesAfterLabel(
      lines,
      /\b(?:passport\s*(?:number|no\.?)|document\s*(?:number|no\.?))/i
    );
    for (const lc of labelCandidates) {
      const normVal = normalizeMixedScriptNumericText(lc.value);
      const token = /([A-Z0-9]{5,20})/i.exec(normVal);
      if (token && /\d{3,}/.test(token[1])) {
        candidates.push({
          value: token[1].toUpperCase(),
          source: 'labeled_text',
          rawLineText: lines[lc.lineIndex],
          rawValueSpan: token[1],
          lineIndex: lc.lineIndex,
          afterCharIndex: lc.afterCharIndex
        });
      }
    }
    return candidates;
  }

  // DRIVERS_LICENSE
  const labelCandidates = getCandidateValuesAfterLabel(
    lines,
    /\b(?:licen[cs]e\s*(?:number|no\.?)|dl\s*(?:number|no\.?)|driving\s*licen[cs]e\s*(?:number|no\.?)|document\s*(?:number|no\.?))/i
  );
  for (const lc of labelCandidates) {
    const normVal = normalizeMixedScriptNumericText(lc.value);
    const token = /([A-Z0-9][A-Z0-9-]{3,23})/i.exec(normVal);
    if (token && /\d{2,}/.test(token[1])) {
      candidates.push({
        value: token[1].toUpperCase(),
        source: 'labeled_text',
        rawLineText: lines[lc.lineIndex],
        rawValueSpan: token[1],
        lineIndex: lc.lineIndex,
        afterCharIndex: lc.afterCharIndex
      });
    }
  }
  return candidates;
}

function extractNameCandidates(
  documentType: IdentityDocumentType,
  lines: readonly string[]
): Array<Omit<FieldCandidate<string>, 'confidence'>> {
  const candidates: Array<Omit<FieldCandidate<string>, 'confidence'>> = [];
  // Keep original line indices so word/line confidence maps accurately!
  const safeLineEntries = lines
    .map((text, index) => ({ text, index }))
    .filter((entry) => !/\b(father|husband|mother|guardian)\b/i.test(entry.text));

  const nameLabelRegex = /\b(?:legal\s*full\s*name|full\s*name|holder\s*name|applicant\s*name|name)\b/i;
  for (let sIdx = 0; sIdx < safeLineEntries.length; sIdx++) {
    const entry = safeLineEntries[sIdx];
    const line = entry.text.trim();
    const match = nameLabelRegex.exec(line);
    if (!match) continue;
    const afterCharIndex = match.index + match[0].length;
    const inline = line.slice(afterCharIndex).replace(/^[\s:;|\-.,]+/, '').trim();
    if (inline.length >= 2) {
      const cleaned = cleanExtractedName(inline);
      if (cleaned) {
        candidates.push({
          value: cleaned,
          source: 'labeled_text',
          rawLineText: lines[entry.index],
          rawValueSpan: inline,
          lineIndex: entry.index,
          afterCharIndex
        });
        continue;
      }
    }
    if (sIdx + 1 < safeLineEntries.length && safeLineEntries[sIdx + 1].index === entry.index + 1) {
      const nextEntry = safeLineEntries[sIdx + 1];
      const cleaned = cleanExtractedName(nextEntry.text);
      if (cleaned) {
        candidates.push({
          value: cleaned,
          source: 'labeled_text',
          rawLineText: lines[nextEntry.index],
          rawValueSpan: nextEntry.text,
          lineIndex: nextEntry.index,
          afterCharIndex: 0
        });
      }
    }
  }

  if (candidates.length === 0 && documentType === 'PASSPORT') {
    const safeLines = safeLineEntries.map((e) => e.text);
    const surnameHits = getCandidateValuesAfterLabel(safeLines, /\b(?:surname|last\s*name)\b/i);
    const givenHits = getCandidateValuesAfterLabel(safeLines, /\b(?:given\s*names?|first\s*name)\b/i);
    const surnameHit = surnameHits[0];
    const givenHit = givenHits[0];
    const surnameVal = surnameHit ? cleanExtractedName(surnameHit.value) : null;
    const givenVal = givenHit ? cleanExtractedName(givenHit.value) : null;
    if (givenVal && surnameVal && givenHit && surnameHit) {
      const origGivenIdx = safeLineEntries[givenHit.lineIndex].index;
      candidates.push({
        value: `${givenVal} ${surnameVal}`,
        source: 'labeled_text',
        rawLineText: lines[origGivenIdx],
        rawValueSpan: givenHit.value,
        lineIndex: origGivenIdx,
        afterCharIndex: givenHit.afterCharIndex
      });
    } else if (surnameVal && surnameHit) {
      const origIdx = safeLineEntries[surnameHit.lineIndex].index;
      candidates.push({
        value: surnameVal,
        source: 'labeled_text',
        rawLineText: lines[origIdx],
        rawValueSpan: surnameHit.value,
        lineIndex: origIdx,
        afterCharIndex: surnameHit.afterCharIndex
      });
    } else if (givenVal && givenHit) {
      const origIdx = safeLineEntries[givenHit.lineIndex].index;
      candidates.push({
        value: givenVal,
        source: 'labeled_text',
        rawLineText: lines[origIdx],
        rawValueSpan: givenHit.value,
        lineIndex: origIdx,
        afterCharIndex: givenHit.afterCharIndex
      });
    }
  }

  return candidates;
}

function extractCountryCandidates(
  text: string,
  lines: readonly string[]
): Array<Omit<FieldCandidate<string>, 'confidence'>> {
  const candidates: Array<OcrFieldCandidate> = [];
  const labelHits = getCandidateValuesAfterLabel(
    lines,
    /\b(?:issuing\s*country|country\s*of\s*stay|country|nationality)\b/i
  );
  for (const hit of labelHits) {
    const normalized = normalizeCountryCodeOrNull(hit.value);
    if (normalized) {
      candidates.push({
        value: normalized,
        source: 'labeled_text',
        rawLineText: lines[hit.lineIndex],
        rawValueSpan: hit.value,
        lineIndex: hit.lineIndex,
        afterCharIndex: hit.afterCharIndex
      });
    }
  }
  if (candidates.length > 0) return candidates;

  // Unlabeled country pattern fallback: locate the source line containing the matched country.
  for (let i = 0; i < lines.length; i++) {
    const matched = findCountryInOcrText(lines[i]);
    if (matched) {
      candidates.push({
        value: matched,
        source: 'country_pattern',
        rawLineText: lines[i],
        rawValueSpan: lines[i],
        lineIndex: i,
        afterCharIndex: 0
      });
    }
  }
  if (candidates.length > 0) return candidates;

  const fullMatch = findCountryInOcrText(text);
  if (fullMatch) {
    return [
      {
        value: fullMatch,
        source: 'country_pattern',
        rawLineText: '',
        rawValueSpan: fullMatch,
        lineIndex: -1,
        afterCharIndex: 0
      }
    ];
  }
  return [];
}

type OcrFieldCandidate = Omit<FieldCandidate<string>, 'confidence'>;

function extractDateCandidatesByLabel(
  lines: readonly string[],
  labelRegex: RegExp,
  kind: 'dob' | 'expiry'
): OcrFieldCandidate[] {
  const candidates: OcrFieldCandidate[] = [];
  const hits = getCandidateValuesAfterLabel(lines, labelRegex);
  for (const hit of hits) {
    const parsed = parseOcrDateToIso(hit.value, kind);
    if (parsed) {
      candidates.push({
        value: parsed,
        source: 'labeled_text',
        rawLineText: lines[hit.lineIndex],
        rawValueSpan: hit.value,
        lineIndex: hit.lineIndex,
        afterCharIndex: hit.afterCharIndex
      });
    }
  }
  return candidates;
}

function selectUnambiguousCandidate(params: {
  candidates: Array<OcrFieldCandidate>;
  hasWordLineData: boolean;
  ocrLines: readonly OcrLineConfidence[];
  legacyPageConfidence: number | null;
  threshold: number;
  valuesEquivalent: (a: string, b: string) => boolean;
}):
  | { status: 'SELECTED'; value: string; source: OcrFieldSource; confidence: number | null }
  | { status: 'CONFLICT' }
  | { status: 'LOW_CONFIDENCE' }
  | { status: 'NONE' } {
  if (params.candidates.length === 0) return { status: 'NONE' };

  const scored: Array<FieldCandidate<string>> = params.candidates.map((c) => ({
    ...c,
    confidence: resolveConfidenceForCandidate(
      c,
      params.hasWordLineData,
      params.ocrLines,
      params.legacyPageConfidence
    )
  }));

  // Group equivalent candidate values. If more than one distinct value is present,
  // never silently pick the first candidate.
  const distinctGroups: Array<FieldCandidate<string>[]> = [];
  for (const cand of scored) {
    const existing = distinctGroups.find((group) =>
      params.valuesEquivalent(group[0].value, cand.value)
    );
    if (existing) {
      existing.push(cand);
    } else {
      distinctGroups.push([cand]);
    }
  }

  if (distinctGroups.length > 1) {
    return { status: 'CONFLICT' };
  }

  const matches = distinctGroups[0];
  const accepted = matches.filter((m) =>
    params.threshold <= 0
      ? true
      : m.confidence !== null && m.confidence >= params.threshold
  );
  if (accepted.length === 0) {
    return { status: 'LOW_CONFIDENCE' };
  }

  accepted.sort((a, b) => {
    const confDiff = (b.confidence ?? -1) - (a.confidence ?? -1);
    if (confDiff !== 0) return confDiff;
    if (a.source === 'country_pattern' && b.source !== 'country_pattern') return -1;
    if (b.source === 'country_pattern' && a.source !== 'country_pattern') return 1;
    return 0;
  });

  const best = accepted[0];
  return {
    status: 'SELECTED',
    value: best.value,
    source: best.source,
    confidence: best.confidence
  };
}

export interface ParsedIdentityOcrOutput {
  fields: LocalOcrExtractedFields;
  provenance: NonNullable<NormalizedIdentityOcrResult['provenance']>;
  normalizedResult: NormalizedIdentityOcrResult;
  extractedFieldCount: number;
  isUnreadable: boolean;
  detectedMrzFormat: OcrMrzFormat | null;
  mrzStatus: 'VALID' | 'INVALID' | 'NOT_FOUND';
  conflictingFields?: ConflictableIdentityField[];
  fieldOutcomes?: OcrFieldDiagnosticsMap;
  lifetimeMarkerDetected?: boolean;
}

function mrzFormatToFieldSource(format: OcrMrzFormat): Extract<OcrFieldSource, 'mrz_td1' | 'mrz_td2' | 'mrz_td3'> {
  if (format === 'TD1') return 'mrz_td1';
  if (format === 'TD2') return 'mrz_td2';
  return 'mrz_td3';
}

function makeFieldProvenance<T>(
  value: T,
  source: OcrFieldSource,
  confidence: number | null,
  side: OcrImageSide,
  checkDigitValidated?: boolean,
  language?: string | null
): ExtractedFieldProvenance<T> {
  const entry: ExtractedFieldProvenance<T> = {
    value,
    source,
    confidence,
    side
  };
  if (language) {
    entry.language = language;
  }
  if (checkDigitValidated !== undefined) {
    entry.checkDigitValidated = checkDigitValidated;
  }
  return entry;
}

/**
 * Pure non-PII helper returning booleans indicating whether a field's label/pattern
 * appeared in OCR lines with a value-like token that failed parsing.
 * Never returns or stores raw OCR text.
 */
function detectParseRejectedHints(
  lines: readonly string[]
): Record<OcrDiagnosticFieldName, boolean> {
  const hints: Record<OcrDiagnosticFieldName, boolean> = {
    legalFullName: false,
    dateOfBirth: false,
    issueDate: false,
    documentNumber: false,
    expiryDate: false,
    documentCountry: false
  };

  const hasFollowingContent = (lineIdx: number, regex: RegExp, requireDigit = false): boolean => {
    const line = lines[lineIdx];
    const match = regex.exec(line);
    if (!match) return false;
    const tail = line.slice(match.index + match[0].length).replace(/^[\s:;|.,-]+/, '').trim();
    const candidate = tail.length > 0 ? tail : lineIdx + 1 < lines.length ? lines[lineIdx + 1].trim() : '';
    if (!candidate) return false;
    return requireDigit ? /[\p{N}]/u.test(candidate) : candidate.length >= 2;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const urNorm = normalizeUrduForLabelMatch(line);

    if (
      !hints.legalFullName &&
      !/\b(?:father|husband|mother|guardian)\b/i.test(line) &&
      !/(?:والد|شوہر|والدہ|سرپرست)/.test(urNorm)
    ) {
      if (
        hasFollowingContent(
          i,
          /\b(?:legal\s*full\s*name|full\s*name|card\s*holder(?:'s|s)?\s*(?:name|narne|nane)|holder(?:'s|s)?\s*(?:name|narne|nane)|applicant(?:'s|s)?\s*(?:name|narne|nane)|name|narne|nane)\b/i
        ) ||
        /(?:مکمل\s*نام|قانونی\s*نام|[کك]ارڈ\s*ہولڈر\s*[کك]ا\s*نام|شناخت\s*[کك]نندہ\s*[کك]ا\s*نام|حامل\s*[کك]ارڈ\s*[کك]ا\s*نام|نام)\s*[:;|]|[:;|]\s*نام/.test(
          urNorm
        )
      ) {
        hints.legalFullName = true;
      }
    }

    if (!hints.dateOfBirth) {
      if (
        hasFollowingContent(
          i,
          /\b(?:[db0to]ate\s*(?:of|0f|ot)\s*(?:birth|girth)|of\s*birth|d\.?\s*o\.?\s*b\.?|birth\s*date|born)\b/i,
          true
        ) ||
        /(?:تاریخ\s*(?:پیدائش|ولادت)|(?:پیدائش|ولادت)\s*[کك][یي]\s*تاریخ)/.test(urNorm)
      ) {
        hints.dateOfBirth = true;
      }
    }

    if (!hints.issueDate) {
      if (
        hasFollowingContent(
          i,
          /\b(?:[db0to]ate\s*(?:of|0f|ot)\s*(?:issue|1ssue|lssue)|issue\s*date|issued\s*on|d\.?\s*o\.?\s*i\.?)\b/i,
          true
        ) ||
        /(?:تاریخ\s*(?:اجراء|اجرا|جاری)|(?:اجراء|اجرا)\s*[کك][یي]\s*تاریخ)/.test(urNorm)
      ) {
        hints.issueDate = true;
      }
    }

    if (!hints.expiryDate) {
      if (
        hasFollowingContent(
          i,
          /\b(?:[db0to]ate\s*(?:of|0f|ot)\s*expir(?:y|ation)|expiry\s*date|expiration\s*date|expires\s*on|valid\s*(?:until|upto|up\s*to|thru|through)|validity|exp\.?\s*date|exp\.?)\b/i
        ) ||
        /(?:تاریخ\s*(?:تنسیخ|میعاد|ختم)|(?:تنسیخ|میعاد(?:\s*ختم\s*ہونے)?)\s*[کك][یي]\s*تاریخ|میعاد(?:\s*اختتام)?|آخری\s*تاریخ)/.test(
          urNorm
        )
      ) {
        hints.expiryDate = true;
      }
    }

    if (!hints.documentNumber) {
      if (
        hasFollowingContent(
          i,
          /\b(?:(?:identity|1dentity|ldentity|mdentity|entity)\s*(?:number|no\.?|num\.?|novbe|nipher)|cnic\s*(?:number|no\.?)?|nic\s*(?:number|no\.?)|id\s*(?:number|no\.?)|document\s*(?:number|no\.?))\b/i,
          true
        ) ||
        /(?:(?:قومی\s*)?شناختی\s*(?:[کك]ارڈ\s*)?نمبر|[کك]ارڈ\s*نمبر)/.test(urNorm)
      ) {
        hints.documentNumber = true;
      } else {
        const normDigits = normalizeMixedScriptNumericText(line);
        if (
          /\b\d{4,6}\s*-\s*\d{4,9}\s*-\s*\d{1,2}\b/.test(normDigits) ||
          lineHasAmbiguousOrRejectedCnicToken(line)
        ) {
          hints.documentNumber = true;
        }
      }
    }

    if (!hints.documentCountry) {
      if (
        hasFollowingContent(
          i,
          /\b(?:(?:country|coimiry|codnry)\s*(?:of|0f|ot)\s*stay|issuing\s*country|country|nationality)\b/i
        ) ||
        /(?:ملک\s*قیام|جاری\s*[کك]نندہ\s*ملک|قومیت)/.test(urNorm)
      ) {
        hints.documentCountry = true;
      }
    }
  }

  return hints;
}

function decisionToFieldDiagnostic(
  status: 'SELECTED' | 'CONFLICT' | 'LOW_CONFIDENCE' | 'NONE',
  parseRejectedHint: boolean
): OcrFieldDiagnosticCode {
  if (status === 'SELECTED') return 'FOUND';
  if (status === 'CONFLICT') return 'INTRA_SIDE_CONFLICT';
  if (status === 'LOW_CONFIDENCE') return 'LOW_CONFIDENCE';
  return parseRejectedHint ? 'PARSE_REJECTED' : 'MISSING';
}

/**
 * Pure structured parser converting raw Tesseract output (and optional per-line /
 * per-word confidence metadata) into minimum structured identity fields with
 * per-field provenance. Never invents missing fields, confidence scores, or
 * validation results, never silently resolves conflicting candidates, and never
 * returns raw OCR text.
 */
export function parseIdentityOcrText(params: {
  documentType: IdentityDocumentType;
  documentCountry?: string | null;
  rawText: string;
  confidencePercent: number; // Tesseract 0..100 page-level scale
  minFieldConfidence?: number;
  referenceDate?: Date;
  side?: OcrImageSide;
  language?: string;
  ocrLines?: readonly OcrLineConfidence[];
}): ParsedIdentityOcrOutput {
  const side: OcrImageSide =
    params.side ?? (params.documentType === 'PASSPORT' ? 'data_page' : 'front');
  const hasExplicitMinOverride = params.minFieldConfidence !== undefined;
  const baseMinFieldConf = params.minFieldConfidence ?? LOCAL_OCR_MIN_FIELD_CONFIDENCE;
  const docNumThreshold = hasExplicitMinOverride
    ? baseMinFieldConf
    : LOCAL_OCR_MIN_DOCUMENT_NUMBER_CONFIDENCE;
  const dateThreshold = hasExplicitMinOverride
    ? baseMinFieldConf
    : LOCAL_OCR_MIN_DATE_CONFIDENCE;
  const nameThreshold = hasExplicitMinOverride
    ? baseMinFieldConf
    : LOCAL_OCR_MIN_NAME_CONFIDENCE;
  const countryThreshold = hasExplicitMinOverride
    ? baseMinFieldConf
    : LOCAL_OCR_MIN_COUNTRY_CONFIDENCE;

  const rawText = typeof params.rawText === 'string' ? params.rawText : '';
  const hasFiniteConfidence = Number.isFinite(params.confidencePercent);
  const confidencePercent = hasFiniteConfidence
    ? Math.max(0, Math.min(100, params.confidencePercent))
    : 0;
  const normalizedConfidence = Number((confidencePercent / 100).toFixed(3));
  const pageProvenanceConfidence: number | null = hasFiniteConfidence ? normalizedConfidence : null;

  const hasWordLineData = Array.isArray(params.ocrLines);
  const ocrLines: readonly OcrLineConfidence[] = hasWordLineData ? params.ocrLines! : [];

  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  const alphaNumCount = rawText.replace(/[^\p{L}\p{N}]/gu, '').length;

  const fieldLanguage = sanitizeOcrLanguageCode(params.language);

  const makeEmptyResult = (
    unreadable: boolean,
    detectedMrzFormat: OcrMrzFormat | null,
    mrzStatus: 'VALID' | 'INVALID' | 'NOT_FOUND',
    conflictingFields: ConflictableIdentityField[] = [],
    fieldOutcomes: OcrFieldDiagnosticsMap = createEmptyFieldDiagnostics(
      unreadable ? 'UNREADABLE' : 'MISSING'
    ),
    lifetimeMarkerDetected = false
  ): ParsedIdentityOcrOutput => {
    const emptyFields: LocalOcrExtractedFields = {
      legalFullName: null,
      dateOfBirth: null,
      documentNumber: null,
      expiryDate: null,
      documentCountry: null,
      confidence: normalizedConfidence,
      ...(detectedMrzFormat !== null ? { detectedMrzFormat } : {}),
      ...(params.documentType === 'PASSPORT' ? { mrzStatus } : {})
    };
    const emptyProvenance: NonNullable<NormalizedIdentityOcrResult['provenance']> = {};
    return {
      fields: emptyFields,
      provenance: emptyProvenance,
      normalizedResult: {
        fields: {
          legalFullName: null,
          dateOfBirth: null,
          documentNumber: null,
          expiryDate: null,
          documentCountry: null,
          confidence: pageProvenanceConfidence
        },
        provenance: emptyProvenance,
        ...(conflictingFields.length > 0 ? { conflictingFields } : {}),
        detectedMrzFormat: params.documentType === 'PASSPORT' ? detectedMrzFormat : undefined,
        mrzStatus: params.documentType === 'PASSPORT' ? mrzStatus : undefined,
        isUnreadable: unreadable
      },
      extractedFieldCount: 0,
      isUnreadable: unreadable,
      detectedMrzFormat,
      mrzStatus,
      fieldOutcomes,
      lifetimeMarkerDetected,
      ...(conflictingFields.length > 0 ? { conflictingFields } : {})
    };
  };

  if (alphaNumCount < LOCAL_OCR_MIN_READABLE_CHARS) {
    return makeEmptyResult(true, null, 'NOT_FOUND');
  }

  const activeProfile = resolveDocumentProfile({
    documentType: params.documentType,
    documentCountry: params.documentCountry,
    rawText
  });
  const ocrProfileId = activeProfile?.id ?? GENERIC_DOCUMENT_PROFILE_ID;
  const profileExtracted = activeProfile
    ? activeProfile.extractFields({
        rawText,
        lines,
        helpers: {
          parseDateToIso: parseOcrDateToIso,
          cleanName: cleanExtractedName
        }
      })
    : null;

  const conflictingFields: ConflictableIdentityField[] = [];
  const addConflict = (field: ConflictableIdentityField) => {
    if (!conflictingFields.includes(field)) conflictingFields.push(field);
  };

  const nameDecision = selectUnambiguousCandidate({
    candidates: profileExtracted
      ? profileExtracted.fullNames
      : extractNameCandidates(params.documentType, lines),
    hasWordLineData,
    ocrLines,
    legacyPageConfidence: pageProvenanceConfidence,
    threshold: nameThreshold,
    valuesEquivalent: (a, b) => compareIdentityNames(a, b).matched
  });
  let legalFullName: string | null =
    nameDecision.status === 'SELECTED' ? nameDecision.value : null;
  let legalFullNameSource: OcrFieldSource | null =
    nameDecision.status === 'SELECTED' ? nameDecision.source : null;
  let legalFullNameConfidence: number | null =
    nameDecision.status === 'SELECTED' ? nameDecision.confidence : null;
  if (nameDecision.status === 'CONFLICT') addConflict('legalFullName');

  const docNumDecision = selectUnambiguousCandidate({
    candidates: profileExtracted
      ? profileExtracted.documentNumbers
      : extractDocumentNumberCandidates(params.documentType, lines),
    hasWordLineData,
    ocrLines,
    legacyPageConfidence: pageProvenanceConfidence,
    threshold: docNumThreshold,
    valuesEquivalent: (a, b) =>
      normalizeDocNumberForConflictCheck(a) === normalizeDocNumberForConflictCheck(b)
  });
  let documentNumber: string | null =
    docNumDecision.status === 'SELECTED' ? docNumDecision.value : null;
  let documentNumberSource: OcrFieldSource | null =
    docNumDecision.status === 'SELECTED' ? docNumDecision.source : null;
  let documentNumberConfidence: number | null =
    docNumDecision.status === 'SELECTED' ? docNumDecision.confidence : null;
  let documentNumberCheckDigit: boolean | undefined;
  if (docNumDecision.status === 'CONFLICT') addConflict('documentNumber');

  const dobDecision = selectUnambiguousCandidate({
    candidates: profileExtracted
      ? profileExtracted.datesOfBirth
      : extractDateCandidatesByLabel(
          lines,
          /\b(?:date\s*of\s*birth|d\.?o\.?b\.?|birth\s*date|born)\b/i,
          'dob'
        ),
    hasWordLineData,
    ocrLines,
    legacyPageConfidence: pageProvenanceConfidence,
    threshold: dateThreshold,
    valuesEquivalent: (a, b) => a === b
  });
  let dateOfBirth: string | null =
    dobDecision.status === 'SELECTED' ? dobDecision.value : null;
  let dateOfBirthSource: OcrFieldSource | null =
    dobDecision.status === 'SELECTED' ? dobDecision.source : null;
  let dateOfBirthConfidence: number | null =
    dobDecision.status === 'SELECTED' ? dobDecision.confidence : null;
  let dateOfBirthCheckDigit: boolean | undefined;
  if (dobDecision.status === 'CONFLICT') addConflict('dateOfBirth');

  const issueDecision = profileExtracted
    ? selectUnambiguousCandidate({
        candidates: profileExtracted.issueDates,
        hasWordLineData,
        ocrLines,
        legacyPageConfidence: pageProvenanceConfidence,
        threshold: dateThreshold,
        valuesEquivalent: (a, b) => a === b
      })
    : { status: 'NONE' as const };
  let issueDate: string | null =
    issueDecision.status === 'SELECTED' ? issueDecision.value : null;
  let issueDateSource: OcrFieldSource | null =
    issueDecision.status === 'SELECTED' ? issueDecision.source : null;
  let issueDateConfidence: number | null =
    issueDecision.status === 'SELECTED' ? issueDecision.confidence : null;

  const expiryCandidates = profileExtracted
    ? profileExtracted.expiryDates
    : extractDateCandidatesByLabel(
        lines,
        /\b(?:date\s*of\s*expiry|expiry\s*date|expiration\s*date|expires\s*on|valid\s*(?:thru|through|until|upto|up\s*to)|exp\.?\s*date|exp\.?)\b/i,
        'expiry'
      );
  const expiryDecision = selectUnambiguousCandidate({
    candidates: expiryCandidates,
    hasWordLineData,
    ocrLines,
    legacyPageConfidence: pageProvenanceConfidence,
    threshold: dateThreshold,
    valuesEquivalent: (a, b) => a === b
  });
  let expiryDate: string | null =
    expiryDecision.status === 'SELECTED' ? expiryDecision.value : null;
  let expiryDateSource: OcrFieldSource | null =
    expiryDecision.status === 'SELECTED' ? expiryDecision.source : null;
  let expiryDateConfidence: number | null =
    expiryDecision.status === 'SELECTED' ? expiryDecision.confidence : null;
  let expiryDateCheckDigit: boolean | undefined;
  if (expiryDecision.status === 'CONFLICT') addConflict('expiryDate');

  let permanentDocument: boolean | undefined;
  const lifetimeMarkerDetected = Boolean(
    profileExtracted && profileExtracted.lifetimeMarkers.length > 0
  );
  let lifetimeDiagnosticOverride: OcrFieldDiagnosticCode | null = null;
  if (
    activeProfile &&
    activeProfile.config.expiryPolicy === 'OPTIONAL_WHEN_PERMANENT' &&
    profileExtracted &&
    profileExtracted.lifetimeMarkers.length > 0
  ) {
    if (expiryCandidates.length > 0) {
      // Explicit lifetime marker conflicts with a printed expiry date — never guess.
      expiryDate = null;
      expiryDateSource = null;
      expiryDateConfidence = null;
      permanentDocument = undefined;
      lifetimeDiagnosticOverride = 'INTRA_SIDE_CONFLICT';
      addConflict('expiryDate');
    } else {
      const lifetimeDecision = selectUnambiguousCandidate({
        candidates: profileExtracted.lifetimeMarkers,
        hasWordLineData,
        ocrLines,
        legacyPageConfidence: pageProvenanceConfidence,
        threshold: dateThreshold,
        valuesEquivalent: (a, b) => a === b
      });
      if (lifetimeDecision.status === 'SELECTED') {
        permanentDocument = true;
        lifetimeDiagnosticOverride = 'FOUND';
      } else if (lifetimeDecision.status === 'LOW_CONFIDENCE') {
        lifetimeDiagnosticOverride = 'LOW_CONFIDENCE';
      } else if (lifetimeDecision.status === 'CONFLICT') {
        lifetimeDiagnosticOverride = 'INTRA_SIDE_CONFLICT';
      }
    }
  }

  let issueDateSanityRejected = false;
  let expiryDateSanityConflict = false;
  // Cross-date sanity checks (never silently accept contradictory date orders).
  if (dateOfBirth && issueDate && issueDate < dateOfBirth) {
    issueDate = null;
    issueDateSource = null;
    issueDateConfidence = null;
    issueDateSanityRejected = true;
  }
  if (
    expiryDate &&
    ((dateOfBirth && expiryDate <= dateOfBirth) || (issueDate && expiryDate < issueDate))
  ) {
    expiryDate = null;
    expiryDateSource = null;
    expiryDateConfidence = null;
    expiryDateSanityConflict = true;
    addConflict('expiryDate');
  }

  const countryDecision = selectUnambiguousCandidate({
    candidates: profileExtracted
      ? profileExtracted.countries
      : extractCountryCandidates(rawText, lines),
    hasWordLineData,
    ocrLines,
    legacyPageConfidence: pageProvenanceConfidence,
    threshold: countryThreshold,
    valuesEquivalent: (a, b) => a === b
  });
  let documentCountry: string | null =
    countryDecision.status === 'SELECTED' ? countryDecision.value : null;
  let documentCountrySource: OcrFieldSource | null =
    countryDecision.status === 'SELECTED' ? countryDecision.source : null;
  let documentCountryConfidence: number | null =
    countryDecision.status === 'SELECTED' ? countryDecision.confidence : null;
  if (countryDecision.status === 'CONFLICT') addConflict('documentCountry');

  let surname: string | null = null;
  let givenNames: string | null = null;
  let nationality: string | null = null;
  let sex: 'M' | 'F' | 'X' | null = null;
  let mrzSource: Extract<OcrFieldSource, 'mrz_td1' | 'mrz_td2' | 'mrz_td3'> | null = null;
  let mrzConfidence: number | null = pageProvenanceConfidence;
  let detectedMrzFormat: OcrMrzFormat | null = null;
  let mrzStatus: 'VALID' | 'INVALID' | 'NOT_FOUND' = 'NOT_FOUND';

  if (params.documentType === 'PASSPORT') {
    const mrz = parsePassportMrz(lines, { referenceDate: params.referenceDate });
    mrzStatus = mrz.status;
    if (mrz.status === 'VALID') {
      detectedMrzFormat = mrz.format;
      mrzSource = mrzFormatToFieldSource(mrz.format);
      if (hasWordLineData) {
        // Compute measured MRZ confidence strictly from actual MRZ-shaped lines in ocrLines.
        const mrzDocCompact = mrz.data.documentNumber
          ? mrz.data.documentNumber.toUpperCase().replace(/[^A-Z0-9]/g, '')
          : '';
        const mrzLineConfs = lines
          .map((lineText, idx) => ({ lineText, idx }))
          .filter(({ lineText }) => {
            const compact = lineText.replace(/\s+/g, '').toUpperCase();
            if (compact.length < 30 || compact.length > 46) return false;
            if (!/^[A-Z0-9<]+$/.test(compact)) return false;
            return compact.includes('<<') || (mrzDocCompact.length >= 4 && compact.includes(mrzDocCompact));
          })
          .map(({ lineText, idx }) =>
            resolveConfidenceForSpan({
              ocrLines,
              rawLineText: lineText,
              rawValueSpan: lineText,
              lineIndex: idx
            })
          )
          .filter((c): c is number => c !== null);
        mrzConfidence = mrzLineConfs.length > 0 ? Math.min(...mrzLineConfs) : null;
      }
      // Prefer fully validated MRZ fields (all check digits + composite passed).
      // Only mark checkDigitValidated=true on fields directly covered by ICAO check digits.
      if (mrz.data.documentNumber !== null) {
        documentNumber = mrz.data.documentNumber;
        documentNumberSource = mrzSource;
        documentNumberConfidence = mrzConfidence;
        documentNumberCheckDigit = true;
      }
      if (mrz.data.dateOfBirth !== null) {
        dateOfBirth = mrz.data.dateOfBirth;
        dateOfBirthSource = mrzSource;
        dateOfBirthConfidence = mrzConfidence;
        dateOfBirthCheckDigit = true;
      }
      if (mrz.data.expiryDate !== null) {
        expiryDate = mrz.data.expiryDate;
        expiryDateSource = mrzSource;
        expiryDateConfidence = mrzConfidence;
        expiryDateCheckDigit = true;
      }
      if (mrz.data.issuingCountry !== null) {
        documentCountry = mrz.data.issuingCountry;
        documentCountrySource = mrzSource;
        documentCountryConfidence = mrzConfidence;
      }
      nationality = mrz.data.nationality;
      sex = mrz.data.sex;
      surname = mrz.data.surname;
      givenNames = mrz.data.givenNames;
      if (
        legalFullName === null &&
        !conflictingFields.includes('legalFullName') &&
        mrz.data.fullName !== null
      ) {
        legalFullName = mrz.data.fullName;
        legalFullNameSource = mrzSource;
        legalFullNameConfidence = mrzConfidence;
      }
    } else if (mrz.status === 'INVALID') {
      detectedMrzFormat = mrz.format;
      // Never trust or apply fields from an invalid/failed MRZ and never bypass confidence gate
    }
  }

  const rejectedHints = detectParseRejectedHints(lines);
  const fieldOutcomes: OcrFieldDiagnosticsMap = {
    legalFullName:
      legalFullName !== null
        ? 'FOUND'
        : decisionToFieldDiagnostic(nameDecision.status, rejectedHints.legalFullName),
    documentNumber:
      documentNumber !== null
        ? 'FOUND'
        : decisionToFieldDiagnostic(docNumDecision.status, rejectedHints.documentNumber),
    dateOfBirth:
      dateOfBirth !== null
        ? 'FOUND'
        : decisionToFieldDiagnostic(dobDecision.status, rejectedHints.dateOfBirth),
    issueDate:
      issueDate !== null
        ? 'FOUND'
        : issueDateSanityRejected
          ? 'PARSE_REJECTED'
          : decisionToFieldDiagnostic(issueDecision.status, rejectedHints.issueDate),
    expiryDate:
      expiryDate !== null || permanentDocument === true
        ? 'FOUND'
        : expiryDateSanityConflict
          ? 'INTRA_SIDE_CONFLICT'
          : lifetimeDiagnosticOverride !== null
            ? lifetimeDiagnosticOverride
            : decisionToFieldDiagnostic(expiryDecision.status, rejectedHints.expiryDate),
    documentCountry:
      documentCountry !== null
        ? 'FOUND'
        : decisionToFieldDiagnostic(countryDecision.status, rejectedHints.documentCountry)
  };

  const acceptedFieldCount =
    [
      legalFullName,
      dateOfBirth,
      documentNumber,
      expiryDate,
      documentCountry
    ].filter((v) => v !== null && v !== undefined).length +
    (permanentDocument === true ? 1 : 0);

  // If no field passed field-level confidence gating (or valid MRZ), determine honestly
  // whether the page is unreadable (<25% overall confidence and no conflicts) or simply
  // inconclusive (readable text, but insufficient/conflicting/low-confidence fields).
  if (acceptedFieldCount === 0) {
    const isUnreadable =
      conflictingFields.length === 0 &&
      confidencePercent < LOCAL_OCR_MIN_READABLE_CONFIDENCE;
    if (isUnreadable) {
      for (const field of Object.keys(fieldOutcomes) as OcrDiagnosticFieldName[]) {
        if (fieldOutcomes[field] === 'MISSING') {
          fieldOutcomes[field] = 'UNREADABLE';
        }
      }
    }
    return makeEmptyResult(
      isUnreadable,
      detectedMrzFormat,
      mrzStatus,
      conflictingFields,
      fieldOutcomes,
      lifetimeMarkerDetected
    );
  }

  const provenance: NonNullable<NormalizedIdentityOcrResult['provenance']> = {};
  if (legalFullName !== null && legalFullNameSource !== null) {
    provenance.legalFullName = makeFieldProvenance(
      legalFullName,
      legalFullNameSource,
      legalFullNameConfidence,
      side,
      undefined,
      fieldLanguage
    );
  }
  if (documentNumber !== null && documentNumberSource !== null) {
    provenance.documentNumber = makeFieldProvenance(
      documentNumber,
      documentNumberSource,
      documentNumberConfidence,
      side,
      documentNumberCheckDigit,
      fieldLanguage
    );
  }
  if (dateOfBirth !== null && dateOfBirthSource !== null) {
    provenance.dateOfBirth = makeFieldProvenance(
      dateOfBirth,
      dateOfBirthSource,
      dateOfBirthConfidence,
      side,
      dateOfBirthCheckDigit,
      fieldLanguage
    );
  }
  if (issueDate !== null && issueDateSource !== null) {
    provenance.issueDate = makeFieldProvenance(
      issueDate,
      issueDateSource,
      issueDateConfidence,
      side,
      undefined,
      fieldLanguage
    );
  }
  if (expiryDate !== null && expiryDateSource !== null) {
    provenance.expiryDate = makeFieldProvenance(
      expiryDate,
      expiryDateSource,
      expiryDateConfidence,
      side,
      expiryDateCheckDigit,
      fieldLanguage
    );
  }
  if (documentCountry !== null && documentCountrySource !== null) {
    provenance.documentCountry = makeFieldProvenance(
      documentCountry,
      documentCountrySource,
      documentCountryConfidence,
      side,
      undefined,
      fieldLanguage
    );
  }
  if (surname !== null && mrzSource !== null) {
    provenance.surname = makeFieldProvenance(
      surname,
      mrzSource,
      mrzConfidence,
      side,
      undefined,
      fieldLanguage
    );
  }
  if (givenNames !== null && mrzSource !== null) {
    provenance.givenNames = makeFieldProvenance(
      givenNames,
      mrzSource,
      mrzConfidence,
      side,
      undefined,
      fieldLanguage
    );
  }
  if (nationality !== null && mrzSource !== null) {
    provenance.nationality = makeFieldProvenance(
      nationality,
      mrzSource,
      mrzConfidence,
      side,
      undefined,
      fieldLanguage
    );
  }
  if (sex !== null && mrzSource !== null) {
    provenance.sex = makeFieldProvenance(
      sex,
      mrzSource,
      mrzConfidence,
      side,
      undefined,
      fieldLanguage
    );
  }

  const fields: LocalOcrExtractedFields = {
    legalFullName,
    dateOfBirth,
    ...(issueDate !== null ? { issueDate } : {}),
    documentNumber,
    expiryDate,
    documentCountry,
    ...(permanentDocument === true ? { permanentDocument: true } : {}),
    ocrProfileId,
    confidence: normalizedConfidence
  };

  if (params.documentType === 'PASSPORT') {
    fields.detectedMrzFormat = detectedMrzFormat;
    fields.mrzStatus = mrzStatus;
    if (surname !== null) fields.surname = surname;
    if (givenNames !== null) fields.givenNames = givenNames;
    if (nationality !== null) fields.nationality = nationality;
    if (sex !== null) fields.sex = sex;
  }

  const normalizedResult: NormalizedIdentityOcrResult = {
    fields: {
      legalFullName,
      dateOfBirth,
      ...(issueDate !== null ? { issueDate } : {}),
      documentNumber,
      expiryDate,
      documentCountry,
      confidence: pageProvenanceConfidence,
      ...(params.documentType === 'PASSPORT'
        ? {
            ...(surname !== null ? { surname } : {}),
            ...(givenNames !== null ? { givenNames } : {}),
            ...(nationality !== null ? { nationality } : {}),
            ...(sex !== null ? { sex } : {})
          }
        : {})
    },
    provenance,
    ...(conflictingFields.length > 0 ? { conflictingFields } : {}),
    ...(permanentDocument === true ? { permanentDocument: true } : {}),
    ocrProfileId,
    ...(params.documentType === 'PASSPORT'
      ? { detectedMrzFormat, mrzStatus }
      : {}),
    isUnreadable: false
  };

  return {
    fields,
    provenance,
    normalizedResult,
    extractedFieldCount: acceptedFieldCount,
    isUnreadable: false,
    detectedMrzFormat,
    mrzStatus,
    fieldOutcomes,
    lifetimeMarkerDetected,
    ...(conflictingFields.length > 0 ? { conflictingFields } : {})
  };
}

// =============================================================================
// In-Memory Image Preprocessing & Bounded Concurrency Tesseract.js Adapter
// =============================================================================

export interface OcrTargetDimensions {
  sourceWidth: number;
  sourceHeight: number;
  targetWidth: number;
  targetHeight: number;
  resized: boolean;
  exifRotated: boolean;
}

export interface PreprocessedOcrImage {
  /** Enhanced grayscale PNG (adaptive local contrast when low-contrast, mild sharpen, no hard thresholding). */
  buffer: Buffer;
  /** Clean fallback grayscale PNG (simple normalize without sharpening, CLAHE, or denoising). */
  fallbackBuffer: Buffer;
  /**
   * Original color image (exact upload bytes when already upright & within size/pixel bounds;
   * otherwise EXIF-auto-oriented and safely bounded without contrast/sharpening edits).
   */
  originalBuffer: Buffer;
  /** Plain EXIF-auto-oriented grayscale PNG with no normalization, CLAHE, blur, or sharpening. */
  grayscaleBuffer: Buffer;
  /**
   * Conservative unsharpened upscaled grayscale PNG (lanczos3 + CLAHE + normalize, no sharpen).
   * Generated only for low-resolution images (post-EXIF long edge < 800 px) within size/pixel bounds.
   */
  upscaledBuffer?: Buffer;
  /**
   * Conservative unsharpened upscaled grayscale PNG (lanczos3 + normalize only, no CLAHE or sharpen).
   * Generated only for low-resolution images (post-EXIF long edge < 800 px) within size/pixel bounds.
   */
  upscaledNormBuffer?: Buffer;
  /** Source image density (DPI) when valid (>= 70 && <= 1200); otherwise null (never invented). */
  density: number | null;
  /** Post-EXIF-rotation dimensions before resizing. */
  sourceWidth: number;
  sourceHeight: number;
  /** Final dimensions passed to Tesseract. */
  width: number;
  height: number;
  /** True when an EXIF orientation tag (> 1) was present and applied. */
  exifRotated: boolean;
  /** True when adaptive local contrast (CLAHE) was applied due to low contrast or narrow range. */
  appliedAdaptiveContrast: boolean;
  /** True when mild noise smoothing was applied prior to gentle sharpening. */
  appliedNoiseReduction: boolean;
}

/**
 * Pure helper computing post-EXIF-rotation resize dimensions while preserving
 * small-text readability and keeping WASM memory bounded.
 * - Swaps width/height for EXIF orientations 5..8 before measuring.
 * - Gently upscales small images (long edge < 1200 px) up to 2x / 1600 px max.
 * - Leaves mid-sized images untouched (no unnecessary scaling).
 * - Downscales very large images strictly to fit within 3200 px and 8 MP.
 */
export function computeOcrTargetDimensions(
  rawWidth: number,
  rawHeight: number,
  exifOrientation: number = 1
): OcrTargetDimensions {
  const swapsAxes = exifOrientation >= 5 && exifOrientation <= 8;
  const sourceWidth = swapsAxes ? rawHeight : rawWidth;
  const sourceHeight = swapsAxes ? rawWidth : rawHeight;
  const exifRotated = exifOrientation > 1;

  const longEdge = Math.max(sourceWidth, sourceHeight);
  const totalPixels = sourceWidth * sourceHeight;

  let scale = 1;
  if (longEdge < LOCAL_OCR_MIN_UPSCALE_LONG_EDGE) {
    scale = Math.min(2, LOCAL_OCR_UPSCALE_TARGET_LONG_EDGE / longEdge);
  } else if (
    longEdge > LOCAL_OCR_MAX_DIMENSION ||
    totalPixels > LOCAL_OCR_MAX_PREPROCESSED_PIXELS
  ) {
    const dimScale = LOCAL_OCR_MAX_DIMENSION / longEdge;
    const pixelScale = Math.sqrt(LOCAL_OCR_MAX_PREPROCESSED_PIXELS / totalPixels);
    scale = Math.min(dimScale, pixelScale);
  }

  if (scale === 1) {
    return {
      sourceWidth,
      sourceHeight,
      targetWidth: sourceWidth,
      targetHeight: sourceHeight,
      resized: false,
      exifRotated
    };
  }

  const targetWidth = Math.max(1, Math.round(sourceWidth * scale));
  const targetHeight = Math.max(1, Math.round(sourceHeight * scale));
  return {
    sourceWidth,
    sourceHeight,
    targetWidth,
    targetHeight,
    resized: targetWidth !== sourceWidth || targetHeight !== sourceHeight,
    exifRotated
  };
}

/**
 * In-memory global image preprocessor producing both an enhanced OCR buffer
 * and a clean normalized fallback buffer without aggressive thresholding.
 * Applies EXIF auto-rotation before dimension calculation so portrait phone
 * captures are sized accurately.
 */
export async function preprocessImageForOcrVariants(
  buffer: Buffer
): Promise<PreprocessedOcrImage> {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new Error('Empty image buffer.');
  }
  if (buffer.length > LOCAL_OCR_MAX_INPUT_BYTES) {
    throw new Error('Image exceeds maximum OCR size limit.');
  }

  const baseMeta = await sharp(buffer, {
    failOn: 'error',
    limitInputPixels: IDENTITY_MAX_IMAGE_PIXELS,
    animated: false
  }).metadata();

  const rawWidth = baseMeta.width ?? 0;
  const rawHeight = baseMeta.height ?? 0;
  if (rawWidth <= 0 || rawHeight <= 0) {
    throw new Error('Invalid image dimensions.');
  }

  const rawDensity =
    typeof baseMeta.density === 'number' &&
    Number.isFinite(baseMeta.density) &&
    baseMeta.density >= 70 &&
    baseMeta.density <= 1200
      ? Math.round(baseMeta.density)
      : null;

  const dims = computeOcrTargetDimensions(rawWidth, rawHeight, baseMeta.orientation ?? 1);

  let basePipeline = sharp(buffer, {
    failOn: 'error',
    limitInputPixels: IDENTITY_MAX_IMAGE_PIXELS,
    animated: false
  }).rotate();

  if (dims.resized) {
    basePipeline = basePipeline.resize({
      width: dims.targetWidth,
      height: dims.targetHeight,
      fit: 'inside',
      withoutEnlargement: dims.targetWidth <= dims.sourceWidth && dims.targetHeight <= dims.sourceHeight
    });
  }

  // Keep original color image untouched when upright & already within bounds; otherwise
  // apply EXIF rotation / bounded resize only (no contrast, normalization, or sharpening).
  const needsOriginalTransform =
    dims.exifRotated ||
    dims.targetWidth < dims.sourceWidth ||
    dims.targetHeight < dims.sourceHeight;
  const originalBufferPromise = needsOriginalTransform
    ? (() => {
        let origPipe = sharp(buffer, {
          failOn: 'error',
          limitInputPixels: IDENTITY_MAX_IMAGE_PIXELS,
          animated: false
        }).rotate();
        if (dims.targetWidth < dims.sourceWidth || dims.targetHeight < dims.sourceHeight) {
          origPipe = origPipe.resize({
            width: dims.targetWidth,
            height: dims.targetHeight,
            fit: 'inside',
            withoutEnlargement: true
          });
        }
        if (rawDensity !== null) {
          origPipe = origPipe.withMetadata({ density: rawDensity });
        }
        return origPipe.png().toBuffer();
      })()
    : Promise.resolve(buffer);

  // Single decode + rotate + resize + grayscale into an 8-bit raw luminance buffer.
  const baseRaw = await basePipeline.grayscale().raw().toBuffer({ resolveWithObject: true });
  const finalWidth = baseRaw.info.width;
  const finalHeight = baseRaw.info.height;
  const channels = baseRaw.info.channels;

  const fromRaw = () =>
    sharp(baseRaw.data, {
      raw: { width: finalWidth, height: finalHeight, channels }
    });

  const withOptionalDensity = (pipeline: ReturnType<typeof sharp>) =>
    rawDensity !== null ? pipeline.withMetadata({ density: rawDensity }) : pipeline;

  const stats = await fromRaw().stats();
  const lumChannel = stats.channels[0];
  const stdev = lumChannel?.stdev ?? 0;

  // Compute tail-clipped luminance range (0.2% .. 99.8%) via a single O(N) 256-bin pass.
  // Unlike global stdev (which stays low on crisp documents dominated by white background)
  // or raw min/max (which a single hot/dead pixel can stretch to 255), p99.8 - p0.2 reliably
  // separates crisp white-background text from genuinely washed-out or dimly lit captures.
  const histogram = new Uint32Array(256);
  const totalSamples = baseRaw.data.length;
  for (let i = 0; i < totalSamples; i += channels) {
    histogram[baseRaw.data[i]]++;
  }
  const pixelCount = Math.max(1, Math.ceil(totalSamples / channels));
  const lowThreshold = Math.floor(pixelCount * 0.002);
  const highThreshold = Math.floor(pixelCount * 0.998);
  let cumulative = 0;
  let pLow = 0;
  let pHigh = 255;
  let foundLow = false;
  for (let v = 0; v < 256; v++) {
    cumulative += histogram[v];
    if (!foundLow && cumulative > lowThreshold) {
      pLow = v;
      foundLow = true;
    }
    if (cumulative > highThreshold) {
      pHigh = v;
      break;
    }
  }
  const effectiveRange = pHigh - pLow;

  const appliedAdaptiveContrast =
    effectiveRange < LOCAL_OCR_LOW_RANGE_THRESHOLD ||
    (effectiveRange < 200 && stdev < LOCAL_OCR_LOW_CONTRAST_STDDEV);
  const appliedNoiseReduction = appliedAdaptiveContrast && stdev < 32;

  let enhanced = fromRaw();
  if (appliedAdaptiveContrast) {
    const tileW = Math.max(1, Math.min(64, Math.min(finalWidth, Math.round(finalWidth / 8))));
    const tileH = Math.max(1, Math.min(64, Math.min(finalHeight, Math.round(finalHeight / 8))));
    if (appliedNoiseReduction) {
      // Very light Gaussian smoothing reduces speckle on flat/dim captures without erasing thin strokes.
      enhanced = enhanced.blur(0.4);
    }
    enhanced = enhanced
      .clahe({ width: tileW, height: tileH, maxSlope: 3 })
      .normalise({ lower: 1, upper: 99 })
      .sharpen({ sigma: 0.8, m1: 0.6, m2: 1.2 });
  } else {
    enhanced = enhanced
      .normalise({ lower: 1, upper: 99 })
      .sharpen({ sigma: 0.7, m1: 0.5, m2: 1.0 });
  }

  const sourceLongEdge = Math.max(dims.sourceWidth, dims.sourceHeight);
  const sourceTotalPixels = Math.max(1, dims.sourceWidth * dims.sourceHeight);
  const shouldBuildLowResUpscaled = sourceLongEdge < LOCAL_OCR_LOW_RES_LONG_EDGE;

  const buildLowResUpscaledBuffers = async (): Promise<{
    upscaledBuffer?: Buffer;
    upscaledNormBuffer?: Buffer;
  }> => {
    if (!shouldBuildLowResUpscaled) {
      return {};
    }
    const maxScaleByEdge = LOCAL_OCR_UPSCALE_TARGET_LONG_EDGE / Math.max(1, sourceLongEdge);
    const maxScaleByPixels = Math.sqrt(LOCAL_OCR_MAX_PREPROCESSED_PIXELS / sourceTotalPixels);
    const boundedScale = (desiredFactor: number): number =>
      Math.max(1, Math.min(desiredFactor, maxScaleByEdge, maxScaleByPixels));

    const claheScale = boundedScale(LOCAL_OCR_LOW_RES_UPSCALE_FACTOR);
    const claheWidth = Math.max(1, Math.round(dims.sourceWidth * claheScale));
    const claheHeight = Math.max(1, Math.round(dims.sourceHeight * claheScale));
    const claheTileW = Math.max(1, Math.min(64, Math.min(claheWidth, Math.round(claheWidth / 8))));
    const claheTileH = Math.max(1, Math.min(64, Math.min(claheHeight, Math.round(claheHeight / 8))));

    const normScale = boundedScale(LOCAL_OCR_LOW_RES_NORM_UPSCALE_FACTOR);
    const normWidth = Math.max(1, Math.round(dims.sourceWidth * normScale));
    const normHeight = Math.max(1, Math.round(dims.sourceHeight * normScale));

    const clahePipe = sharp(buffer, {
      failOn: 'error',
      limitInputPixels: IDENTITY_MAX_IMAGE_PIXELS,
      animated: false
    })
      .rotate()
      .resize({
        width: claheWidth,
        height: claheHeight,
        kernel: sharp.kernel.lanczos3,
        fit: 'inside'
      })
      .grayscale()
      .clahe({ width: claheTileW, height: claheTileH, maxSlope: 3 })
      .normalise({ lower: 1, upper: 99 })
      .toColourspace('b-w');

    const normPipe = sharp(buffer, {
      failOn: 'error',
      limitInputPixels: IDENTITY_MAX_IMAGE_PIXELS,
      animated: false
    })
      .rotate()
      .resize({
        width: normWidth,
        height: normHeight,
        kernel: sharp.kernel.lanczos3,
        fit: 'inside'
      })
      .grayscale()
      .normalise({ lower: 1, upper: 99 })
      .toColourspace('b-w');

    const [upscaledBuffer, upscaledNormBuffer] = await Promise.all([
      withOptionalDensity(clahePipe).png().toBuffer(),
      withOptionalDensity(normPipe).png().toBuffer()
    ]);
    return { upscaledBuffer, upscaledNormBuffer };
  };

  const [
    originalBuffer,
    grayscaleBuffer,
    enhancedBuffer,
    fallbackBuffer,
    lowResBuffers
  ] = await Promise.all([
    originalBufferPromise,
    withOptionalDensity(fromRaw().toColourspace('b-w')).png().toBuffer(),
    withOptionalDensity(enhanced).png().toBuffer(),
    withOptionalDensity(fromRaw().normalise()).png().toBuffer(),
    buildLowResUpscaledBuffers()
  ]);

  return {
    buffer: enhancedBuffer,
    fallbackBuffer,
    originalBuffer,
    grayscaleBuffer,
    ...(lowResBuffers.upscaledBuffer ? { upscaledBuffer: lowResBuffers.upscaledBuffer } : {}),
    ...(lowResBuffers.upscaledNormBuffer
      ? { upscaledNormBuffer: lowResBuffers.upscaledNormBuffer }
      : {}),
    density: rawDensity,
    sourceWidth: dims.sourceWidth,
    sourceHeight: dims.sourceHeight,
    width: finalWidth,
    height: finalHeight,
    exifRotated: dims.exifRotated,
    appliedAdaptiveContrast,
    appliedNoiseReduction
  };
}

function hasAllCoreFields(fields: LocalOcrExtractedFields): boolean {
  return Boolean(
    fields.legalFullName &&
      fields.dateOfBirth &&
      fields.documentNumber
  );
}

/**
 * Computes raw-text readability metrics directly from unmodified OCR text and
 * optional line/word confidence observations without discarding low-confidence
 * tokens or inventing confidence values.
 */
function measureRawOcrTextStats(
  rawText: string,
  ocrLines: readonly OcrLineConfidence[] | undefined,
  pageConfidence: number | null
): {
  textLength: number;
  nonWhitespaceChars: number;
  alphaNumChars: number;
  lineCount: number;
  wordCount: number;
  readableWordCount: number;
  confidenceWeightedReadableChars: number;
  lowConfidenceWordRatio: number;
  noiseCharRatio: number;
} {
  const safeText = typeof rawText === 'string' ? rawText : '';
  const nonWhitespaceChars = safeText.replace(/\s+/g, '').length;
  const alphaNumChars = (safeText.match(/[\p{L}\p{N}]/gu) ?? []).length;
  const noiseCharRatio =
    nonWhitespaceChars > 0
      ? Math.max(0, Math.min(1, (nonWhitespaceChars - alphaNumChars) / nonWhitespaceChars))
      : 1;

  const lines = Array.isArray(ocrLines) ? ocrLines : [];
  let wordCount = 0;
  let readableWordCount = 0;
  let lowConfWords = 0;
  let confidenceWeightedReadableChars = 0;

  if (lines.length > 0) {
    for (const line of lines) {
      for (const word of line.words) {
        wordCount++;
        const wordAlphaNum = (word.text.match(/[\p{L}\p{N}]/gu) ?? []).length;
        const confVal =
          typeof word.confidence === 'number' && Number.isFinite(word.confidence)
            ? Math.max(0, Math.min(100, word.confidence))
            : null;
        if (wordAlphaNum > 0) {
          readableWordCount++;
          const weight = confVal !== null ? confVal / 100 : pageConfidence !== null ? pageConfidence / 100 : 0.25;
          confidenceWeightedReadableChars += wordAlphaNum * weight;
          if (confVal !== null && confVal < 60) {
            lowConfWords++;
          }
        } else {
          lowConfWords++;
        }
      }
    }
  } else {
    const tokens = safeText.split(/\s+/).filter((t) => t.length > 0);
    wordCount = tokens.length;
    const fallbackWeight = pageConfidence !== null ? pageConfidence / 100 : 0.25;
    for (const tok of tokens) {
      const tokAlphaNum = (tok.match(/[\p{L}\p{N}]/gu) ?? []).length;
      if (tokAlphaNum > 0) {
        readableWordCount++;
        confidenceWeightedReadableChars += tokAlphaNum * fallbackWeight;
      }
    }
  }

  const lineCount =
    lines.length > 0
      ? lines.length
      : safeText
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter((l) => l.length > 0).length;

  const lowConfidenceWordRatio =
    wordCount > 0 ? Math.max(0, Math.min(1, lowConfWords / wordCount)) : 1;

  return {
    textLength: safeText.length,
    nonWhitespaceChars,
    alphaNumChars,
    lineCount,
    wordCount,
    readableWordCount,
    confidenceWeightedReadableChars,
    lowConfidenceWordRatio,
    noiseCharRatio
  };
}

/**
 * Pure raw-OCR candidate scorer that compares `original`, `grayscale`, `enhanced`,
 * and `fallback` candidates equally without assuming the enhanced image is best.
 * Rewards genuine readable text yield and real engine confidence while penalizing
 * background-noise explosions (e.g. sharpened guilloche waves producing phantom lines).
 */
export function scoreRawOcrCandidate(params: {
  parsed: ParsedIdentityOcrOutput;
  rawText: string;
  confidencePercent: number | null;
  ocrLines?: readonly OcrLineConfidence[];
}): number {
  const safePageConf =
    typeof params.confidencePercent === 'number' && Number.isFinite(params.confidencePercent)
      ? Math.max(0, Math.min(100, params.confidencePercent))
      : null;

  const stats = measureRawOcrTextStats(params.rawText, params.ocrLines, safePageConf);

  let score = 0;

  // Preserve ICAO-validated MRZ priority for passports.
  if (params.parsed.mrzStatus === 'VALID') score += 1000;

  // Raw text readability & confidence yield (bounded so very noisy long text cannot
  // drown out clean, high-confidence text or stronger structured extraction).
  score += Math.min(48, stats.confidenceWeightedReadableChars * 0.4);
  score += Math.min(12, stats.readableWordCount * 0.35);

  if (safePageConf !== null) {
    score += (safePageConf / 100) * 35;
  }

  // Penalize high symbol/punctuation noise or mostly low-confidence phantom words
  // (typical when sharpening/CLAHE amplifies security background patterns).
  if (stats.nonWhitespaceChars > 0) {
    score -= stats.noiseCharRatio * 28;
    score -= stats.lowConfidenceWordRatio * 20;
  }

  // Structured extraction confirmation bonus (kept balanced so a cleaner, much higher-
  // confidence raw read still beats a severely degraded read with stray matches).
  if (!params.parsed.isUnreadable && params.parsed.extractedFieldCount > 0) score += 25;
  if (params.parsed.fields.legalFullName) score += 18;
  if (params.parsed.fields.dateOfBirth) score += 22;
  if (params.parsed.fields.documentNumber) score += 24;
  if (params.parsed.fields.issueDate) score += 8;
  if (params.parsed.fields.expiryDate || params.parsed.fields.permanentDocument === true) score += 8;
  if (params.parsed.fields.documentCountry) score += 6;
  if (params.parsed.conflictingFields && params.parsed.conflictingFields.length > 0) {
    score -= params.parsed.conflictingFields.length * 15;
  }

  return Number(score.toFixed(3));
}

/**
 * Pure helper deciding whether a newly evaluated image candidate should replace the
 * current best raw OCR candidate. Unlike field-only gating, a candidate with zero
 * structured field matches can still win if it genuinely recovered cleaner/richer raw text.
 */
export function shouldAdoptRawOcrCandidate(
  current: {
    parsed: ParsedIdentityOcrOutput;
    score: number;
    nonWhitespaceChars: number;
    rawConfidence?: number | null;
  },
  candidate: {
    parsed: ParsedIdentityOcrOutput;
    score: number;
    nonWhitespaceChars: number;
    rawConfidence?: number | null;
  }
): boolean {
  if (candidate.parsed.mrzStatus === 'VALID' && current.parsed.mrzStatus !== 'VALID') {
    return true;
  }
  if (current.parsed.mrzStatus === 'VALID' && candidate.parsed.mrzStatus !== 'VALID') {
    return false;
  }
  if (candidate.nonWhitespaceChars === 0 && current.nonWhitespaceChars > 0) {
    return false;
  }
  if (current.nonWhitespaceChars === 0 && candidate.nonWhitespaceChars > 0) {
    // Only let a non-empty candidate replace a zero-text pass if it extracted
    // structured fields or produced genuinely readable signal above noise floor.
    if (candidate.parsed.extractedFieldCount > 0) {
      return true;
    }
    if (candidate.parsed.isUnreadable) {
      return false;
    }
    const conf = candidate.rawConfidence;
    return (
      candidate.score > current.score ||
      (candidate.score > 15 && (conf === undefined || conf === null || conf >= 45))
    );
  }
  return candidate.score > current.score;
}

const SAME_LANGUAGE_FIELD_MIN_CONFIDENCE: Readonly<Record<ConflictableIdentityField, number>> = {
  legalFullName: LOCAL_OCR_MIN_NAME_CONFIDENCE,
  dateOfBirth: LOCAL_OCR_MIN_DATE_CONFIDENCE,
  issueDate: LOCAL_OCR_MIN_DATE_CONFIDENCE,
  documentNumber: LOCAL_OCR_MIN_DOCUMENT_NUMBER_CONFIDENCE,
  expiryDate: LOCAL_OCR_MIN_DATE_CONFIDENCE,
  documentCountry: LOCAL_OCR_MIN_COUNTRY_CONFIDENCE
};

/**
 * Pure reconciler preserving reliably extracted, non-conflicting fields across
 * preprocessing candidates from the SAME OCR language pass and orientation.
 *
 * Safety guarantees:
 * - Never lowers or bypasses any field confidence threshold.
 * - Never modifies the winning candidate's raw OCR text, variant, or page confidence.
 * - Never silently picks between two disagreeing high-confidence readings (clears the
 *   field and records `INTRA_SIDE_CONFLICT`).
 * - Never overwrites fields governed by a validated passport MRZ.
 */
export function reconcileSameLanguageCandidateFields(
  winner: ParsedIdentityOcrOutput,
  candidates: ReadonlyArray<{
    parsed: ParsedIdentityOcrOutput;
    rotationAngle: OcrDiagnosticRotationAngle;
    recognizedUrduMarkers?: boolean;
  }>,
  options: {
    documentType: IdentityDocumentType;
    documentCountry?: string | null;
    side: OcrImageSide;
    language: string;
    rotationAngle: OcrDiagnosticRotationAngle;
  }
): ParsedIdentityOcrOutput {
  if (winner.mrzStatus === 'VALID' || candidates.length <= 1) {
    return winner;
  }

  const winnerHasUrduMarkers = candidates.some(
    (c) => c.parsed === winner && c.recognizedUrduMarkers === true
  );
  const pool = candidates.filter((c) => {
    if (c.rotationAngle !== options.rotationAngle) return false;
    if (c.parsed.isUnreadable && c.parsed.extractedFieldCount === 0) return false;
    if (options.language === 'urd' && winnerHasUrduMarkers && c.recognizedUrduMarkers === false) {
      return false;
    }
    return true;
  });

  if (pool.length <= 1) {
    return winner;
  }

  const conflictingFields: ConflictableIdentityField[] = [...(winner.conflictingFields ?? [])];
  const addConflict = (field: ConflictableIdentityField) => {
    if (!conflictingFields.includes(field)) {
      conflictingFields.push(field);
    }
  };
  for (const cand of pool) {
    for (const f of cand.parsed.conflictingFields ?? []) {
      if (f === 'documentNumber') {
        addConflict(f);
      }
    }
  }

  const nextFields: LocalOcrExtractedFields = { ...winner.fields };
  const nextProv: NonNullable<NormalizedIdentityOcrResult['provenance']> = { ...winner.provenance };
  const nextOutcomes: OcrFieldDiagnosticsMap = winner.fieldOutcomes
    ? { ...winner.fieldOutcomes }
    : createEmptyFieldDiagnostics('MISSING');

  let changed = false;

  const isFieldQualified = (
    parsed: ParsedIdentityOcrOutput,
    field: ConflictableIdentityField
  ): boolean => {
    const val = parsed.fields[field];
    if (typeof val !== 'string' || val.trim().length === 0) return false;
    const prov = parsed.provenance[field];
    if (!prov || prov.confidence === null || !Number.isFinite(prov.confidence)) return false;
    return prov.confidence >= SAME_LANGUAGE_FIELD_MIN_CONFIDENCE[field];
  };

  const valuesAgree = (field: ConflictableIdentityField, a: string, b: string): boolean => {
    if (field === 'documentNumber') {
      return (
        normalizeDocNumberForBilingualCompare(options.documentType, options.documentCountry, a) ===
        normalizeDocNumberForBilingualCompare(options.documentType, options.documentCountry, b)
      );
    }
    if (field === 'legalFullName') {
      return compareIdentityNames(a, b).matched;
    }
    return a === b;
  };

  const fieldsToReconcile: readonly ConflictableIdentityField[] = [
    'legalFullName',
    'documentNumber',
    'dateOfBirth',
    'issueDate',
    'expiryDate',
    'documentCountry'
  ];

  for (const field of fieldsToReconcile) {
    if (conflictingFields.includes(field)) {
      if (nextFields[field] !== null && nextFields[field] !== undefined) {
        if (field === 'issueDate') {
          delete nextFields.issueDate;
        } else {
          nextFields[field] = null;
        }
        delete nextProv[field];
        changed = true;
      }
      nextOutcomes[field] = 'INTRA_SIDE_CONFLICT';
      continue;
    }

    const winnerVal = winner.fields[field];
    const hasWinnerVal = typeof winnerVal === 'string' && winnerVal.trim().length > 0;
    const qualifiedDonors = pool.filter((c) => isFieldQualified(c.parsed, field));

    if (hasWinnerVal) {
      // Guard against silently masking a genuine disagreement from another high-confidence candidate.
      const disagrees = qualifiedDonors.some(
        (c) => !valuesAgree(field, winnerVal!, c.parsed.fields[field] as string)
      );
      if (disagrees) {
        addConflict(field);
        if (field === 'issueDate') {
          delete nextFields.issueDate;
        } else {
          nextFields[field] = null;
        }
        delete nextProv[field];
        nextOutcomes[field] = 'INTRA_SIDE_CONFLICT';
        changed = true;
      }
      continue;
    }

    // Winner missed this field: preserve only if at least one qualified candidate read it
    // cleanly AND zero qualified candidates disagree on its value.
    if (qualifiedDonors.length === 0) continue;

    const firstVal = qualifiedDonors[0].parsed.fields[field] as string;
    const allAgree = qualifiedDonors.every((c) =>
      valuesAgree(field, firstVal, c.parsed.fields[field] as string)
    );
    if (!allAgree) {
      addConflict(field);
      nextOutcomes[field] = 'INTRA_SIDE_CONFLICT';
      changed = true;
      continue;
    }

    // For expiryDate, refuse to fill if winner already marked document permanent.
    if (field === 'expiryDate' && winner.fields.permanentDocument === true) {
      addConflict('expiryDate');
      delete nextFields.permanentDocument;
      nextOutcomes.expiryDate = 'INTRA_SIDE_CONFLICT';
      changed = true;
      continue;
    }

    qualifiedDonors.sort(
      (a, b) =>
        (b.parsed.provenance[field]?.confidence ?? -1) -
        (a.parsed.provenance[field]?.confidence ?? -1)
    );
    const bestDonor = qualifiedDonors[0].parsed;
    const bestVal = bestDonor.fields[field] as string;
    const bestProv = bestDonor.provenance[field];
    if (bestProv) {
      if (field === 'issueDate') {
        nextFields.issueDate = bestVal;
      } else {
        nextFields[field] = bestVal;
      }
      nextProv[field] = { ...bestProv, side: options.side };
      nextOutcomes[field] = 'FOUND';
      changed = true;
    }
  }

  // Expiry vs permanent conflict check across same-language candidates.
  const anyPermanent = pool.some((c) => c.parsed.fields.permanentDocument === true);
  if (anyPermanent && nextFields.expiryDate) {
    addConflict('expiryDate');
    nextFields.expiryDate = null;
    delete nextFields.permanentDocument;
    delete nextProv.expiryDate;
    nextOutcomes.expiryDate = 'INTRA_SIDE_CONFLICT';
    changed = true;
  }

  // Cross-date sanity check after merging missing dates.
  if (nextFields.dateOfBirth && nextFields.issueDate && nextFields.issueDate < nextFields.dateOfBirth) {
    delete nextFields.issueDate;
    delete nextProv.issueDate;
    nextOutcomes.issueDate = 'PARSE_REJECTED';
    changed = true;
  }
  if (
    nextFields.expiryDate &&
    ((nextFields.dateOfBirth && nextFields.expiryDate <= nextFields.dateOfBirth) ||
      (nextFields.issueDate && nextFields.expiryDate < nextFields.issueDate))
  ) {
    addConflict('expiryDate');
    nextFields.expiryDate = null;
    delete nextProv.expiryDate;
    nextOutcomes.expiryDate = 'INTRA_SIDE_CONFLICT';
    changed = true;
  }

  if (!changed) {
    return winner;
  }

  const acceptedFieldCount =
    [
      nextFields.legalFullName,
      nextFields.dateOfBirth,
      nextFields.documentNumber,
      nextFields.expiryDate,
      nextFields.documentCountry
    ].filter((v) => v !== null && v !== undefined).length +
    (nextFields.permanentDocument === true ? 1 : 0);

  const isUnreadable = acceptedFieldCount === 0 && conflictingFields.length === 0 && winner.isUnreadable;
  const pageConfidence = winner.normalizedResult.fields.confidence ?? null;

  const normalizedResult: NormalizedIdentityOcrResult = {
    ...winner.normalizedResult,
    fields: {
      ...winner.normalizedResult.fields,
      legalFullName: nextFields.legalFullName ?? null,
      dateOfBirth: nextFields.dateOfBirth ?? null,
      ...(nextFields.issueDate !== undefined ? { issueDate: nextFields.issueDate } : {}),
      documentNumber: nextFields.documentNumber ?? null,
      expiryDate: nextFields.expiryDate ?? null,
      documentCountry: nextFields.documentCountry ?? null,
      confidence: pageConfidence
    },
    provenance: nextProv,
    ...(conflictingFields.length > 0 ? { conflictingFields } : {}),
    ...(nextFields.permanentDocument === true ? { permanentDocument: true } : {}),
    isUnreadable
  };
  if (nextFields.issueDate === undefined) {
    delete normalizedResult.fields.issueDate;
  }
  if (conflictingFields.length === 0) {
    delete normalizedResult.conflictingFields;
  }
  if (nextFields.permanentDocument !== true) {
    delete normalizedResult.permanentDocument;
  }

  return {
    ...winner,
    fields: nextFields,
    provenance: nextProv,
    normalizedResult,
    extractedFieldCount: acceptedFieldCount,
    isUnreadable,
    fieldOutcomes: nextOutcomes,
    ...(conflictingFields.length > 0 ? { conflictingFields } : { conflictingFields: undefined })
  };
}

/**
 * Builds an unmodified in-memory RawOcrPassCapture preserving all recognized text
 * (including low-confidence words, labels, numbers, dates, English, and Urdu)
 * and actual engine confidences (or null when unavailable — never invented).
 */
export function buildRawOcrPassCapture(params: {
  side: OcrImageSide;
  language: string;
  variant: OcrImageCandidateVariant;
  psm: string;
  rotationAngle: OcrDiagnosticRotationAngle;
  rawText: string;
  confidencePercent: number | null;
  ocrLines?: readonly OcrLineConfidence[];
  durationMs: number;
  candidatesEvaluated?: RawOcrCandidateSummary[];
}): RawOcrPassCapture {
  const safeText = typeof params.rawText === 'string' ? params.rawText : '';
  const safeConf = sanitizeConfidencePercent(params.confidencePercent);
  const rawLines: RawOcrLineCapture[] = [];
  let wordCount = 0;

  if (Array.isArray(params.ocrLines) && params.ocrLines.length > 0) {
    for (const line of params.ocrLines) {
      const words = line.words.map((w: OcrWordConfidence) => ({
        text: w.text,
        confidence: sanitizeConfidencePercent(w.confidence),
        lineIndex: typeof w.lineIndex === 'number' ? w.lineIndex : rawLines.length
      }));
      wordCount += words.length;
      rawLines.push({
        text: line.text,
        confidence: sanitizeConfidencePercent(line.confidence),
        words
      });
    }
  } else {
    const splitLines = safeText
      .split(/\r?\n/)
      .filter((l) => l.trim().length > 0);
    for (let i = 0; i < splitLines.length; i++) {
      const lineText = splitLines[i];
      const tokens = lineText.trim().split(/\s+/).filter((t) => t.length > 0);
      const words = tokens.map((tok) => ({
        text: tok,
        confidence: null,
        lineIndex: i
      }));
      wordCount += words.length;
      rawLines.push({
        text: lineText,
        confidence: null,
        words
      });
    }
  }

  return {
    side: params.side,
    language: sanitizeOcrLanguageCode(params.language) ?? 'eng',
    variant: params.variant,
    psm: params.psm,
    rotationAngle: params.rotationAngle,
    rawText: safeText,
    confidence: safeConf,
    lines: rawLines,
    wordCount,
    lineCount: rawLines.length,
    durationMs: Math.max(0, Math.round(params.durationMs)),
    candidatesEvaluated: params.candidatesEvaluated ?? []
  };
}

/**
 * Attaches an in-memory-only raw OCR capture as a non-enumerable property so
 * accidental `JSON.stringify()` or console inspection cannot leak raw document text
 * into logs, diagnostics, or API responses.
 */
function attachNonEnumerableRawCapture(
  sideResult: OcrSideExtractionResult,
  rawCapture: RawOcrSideCapture
): OcrSideExtractionResult {
  Object.defineProperty(sideResult, 'rawCapture', {
    value: rawCapture,
    enumerable: false,
    writable: false,
    configurable: false
  });
  return sideResult;
}

function isSufficientOcrResult(parsed: ParsedIdentityOcrOutput, side: OcrImageSide): boolean {
  if (parsed.isUnreadable) return false;
  if (parsed.mrzStatus === 'VALID') return true;
  if (side === 'back') {
    return parsed.fields.documentNumber !== null || parsed.extractedFieldCount >= 2;
  }
  return hasAllCoreFields(parsed.fields);
}

function mergeOcrProvenance(
  primary: LocalOcrExtractedFields,
  primaryProv: NonNullable<NormalizedIdentityOcrResult['provenance']>,
  secondary: LocalOcrExtractedFields | null,
  secondaryProv: NonNullable<NormalizedIdentityOcrResult['provenance']> | null
): NonNullable<NormalizedIdentityOcrResult['provenance']> {
  const merged: NonNullable<NormalizedIdentityOcrResult['provenance']> = {};
  const assign = <K extends keyof NonNullable<NormalizedIdentityOcrResult['provenance']>>(
    key: K,
    primaryHasValue: boolean
  ) => {
    if (primaryHasValue && primaryProv[key]) {
      merged[key] = primaryProv[key];
    } else if (!primaryHasValue && secondaryProv?.[key]) {
      merged[key] = secondaryProv[key];
    }
  };
  assign('legalFullName', Boolean(primary.legalFullName));
  assign('dateOfBirth', Boolean(primary.dateOfBirth));
  assign('issueDate', Boolean(primary.issueDate));
  assign('documentNumber', Boolean(primary.documentNumber));
  assign('expiryDate', Boolean(primary.expiryDate));
  assign('documentCountry', Boolean(primary.documentCountry));
  assign('surname', Boolean(primary.surname));
  assign('givenNames', Boolean(primary.givenNames));
  assign('nationality', Boolean(primary.nationality));
  assign('sex', Boolean(primary.sex));
  return merged;
}

function mergeOcrFields(
  primary: LocalOcrExtractedFields,
  secondary: LocalOcrExtractedFields | null
): LocalOcrExtractedFields {
  if (!secondary) return primary;
  const expiryPermanentConflict =
    (Boolean(primary.expiryDate) && secondary.permanentDocument === true) ||
    (Boolean(secondary.expiryDate) && primary.permanentDocument === true);
  const mergedExpiryDate = expiryPermanentConflict
    ? null
    : primary.expiryDate ?? secondary.expiryDate ?? null;
  const mergedPermanentDocument =
    !expiryPermanentConflict &&
    !mergedExpiryDate &&
    (primary.permanentDocument === true || secondary.permanentDocument === true);
  const mergedIssueDate = primary.issueDate ?? secondary.issueDate ?? null;
  const mergedProfileId =
    primary.ocrProfileId && primary.ocrProfileId !== GENERIC_DOCUMENT_PROFILE_ID
      ? primary.ocrProfileId
      : secondary.ocrProfileId ?? primary.ocrProfileId;

  const merged: LocalOcrExtractedFields = {
    legalFullName: primary.legalFullName ?? secondary.legalFullName ?? null,
    dateOfBirth: primary.dateOfBirth ?? secondary.dateOfBirth ?? null,
    ...(mergedIssueDate !== null ? { issueDate: mergedIssueDate } : {}),
    documentNumber: primary.documentNumber ?? secondary.documentNumber ?? null,
    expiryDate: mergedExpiryDate,
    ...(mergedPermanentDocument ? { permanentDocument: true } : {}),
    ...(mergedProfileId ? { ocrProfileId: mergedProfileId } : {}),
    documentCountry: primary.documentCountry ?? secondary.documentCountry ?? null,
    confidence:
      primary.confidence !== null && primary.confidence !== undefined
        ? primary.confidence
        : secondary.confidence ?? null
  };
  if (primary.surname !== undefined || secondary.surname !== undefined) {
    merged.surname = primary.surname ?? secondary.surname ?? null;
  }
  if (primary.givenNames !== undefined || secondary.givenNames !== undefined) {
    merged.givenNames = primary.givenNames ?? secondary.givenNames ?? null;
  }
  if (primary.nationality !== undefined || secondary.nationality !== undefined) {
    merged.nationality = primary.nationality ?? secondary.nationality ?? null;
  }
  if (primary.sex !== undefined || secondary.sex !== undefined) {
    merged.sex = primary.sex ?? secondary.sex ?? null;
  }
  if (primary.detectedMrzFormat !== undefined || secondary.detectedMrzFormat !== undefined) {
    merged.detectedMrzFormat = primary.detectedMrzFormat ?? secondary.detectedMrzFormat ?? null;
  }
  if (primary.mrzStatus !== undefined || secondary.mrzStatus !== undefined) {
    merged.mrzStatus =
      primary.mrzStatus && primary.mrzStatus !== 'NOT_FOUND'
        ? primary.mrzStatus
        : secondary.mrzStatus ?? primary.mrzStatus;
  }
  return merged;
}

function normalizeDocNumberForBilingualCompare(
  documentType: IdentityDocumentType,
  documentCountry: string | null | undefined,
  value: string
): string {
  const canonicalCountry = normalizeCountryCodeOrNull(documentCountry);
  if (documentType === 'NATIONAL_ID' && canonicalCountry === 'PK') {
    const normalizedCnic = normalizePakistanCnicNumber(value);
    if (normalizedCnic) return normalizedCnic;
  }
  return normalizeMixedScriptNumericText(value).toUpperCase().replace(/[^A-Z0-9]/g, '');
}

/**
 * Pure reconciler combining independent primary (e.g. English) and secondary (e.g. Urdu)
 * OCR parses of the SAME document image side.
 *
 * Security & conflict guarantees:
 * - Never invents confidence scores or missing values.
 * - Preserves field-level provenance from the winning reading.
 * - Any conflict between English and Urdu readings on documentNumber, dateOfBirth,
 *   expiryDate (including expiry vs lifetime), documentCountry, or same-script legalFullName
 *   clears the field and records it in `conflictingFields` so it never silently passes.
 * - Different-script holder names (e.g. English + Urdu on a bilingual Smart CNIC) keep the
 *   primary Latin name without inventing a transliteration match or false conflict.
 */
export function mergeBilingualSideResults(
  primary: ParsedIdentityOcrOutput,
  secondary: ParsedIdentityOcrOutput,
  options: {
    documentType: IdentityDocumentType;
    documentCountry?: string | null;
    side?: OcrImageSide;
    /** When explicitly false and secondary page confidence is weak (< 0.55), a readable
     *  primary pass will not be overridden or falsely conflicted by secondary OCR noise. */
    secondaryHasExpectedMarkers?: boolean;
  }
): ParsedIdentityOcrOutput {
  const buildUnreadablePreservedResult = (
    winner: ParsedIdentityOcrOutput,
    other: ParsedIdentityOcrOutput
  ): ParsedIdentityOcrOutput => {
    const mergedOutcomes = mergeDocumentFieldOutcomes(
      primary.fieldOutcomes,
      secondary.fieldOutcomes,
      'bilingual'
    );
    const resolved: Record<OcrDiagnosticFieldName, boolean> = {
      legalFullName: Boolean(winner.fields.legalFullName),
      dateOfBirth: Boolean(winner.fields.dateOfBirth),
      issueDate: Boolean(winner.fields.issueDate),
      documentNumber: Boolean(winner.fields.documentNumber),
      expiryDate: Boolean(winner.fields.expiryDate) || winner.fields.permanentDocument === true,
      documentCountry: Boolean(winner.fields.documentCountry)
    };
    for (const field of Object.keys(mergedOutcomes) as OcrDiagnosticFieldName[]) {
      if (resolved[field]) {
        mergedOutcomes[field] = 'FOUND';
      }
    }
    return {
      ...winner,
      fieldOutcomes: mergedOutcomes,
      lifetimeMarkerDetected: Boolean(
        winner.lifetimeMarkerDetected || other.lifetimeMarkerDetected
      )
    };
  };

  if (
    primary.isUnreadable &&
    !primary.conflictingFields?.length &&
    !secondary.isUnreadable &&
    secondary.extractedFieldCount > 0
  ) {
    return buildUnreadablePreservedResult(secondary, primary);
  }
  if (
    secondary.isUnreadable &&
    secondary.extractedFieldCount === 0 &&
    !secondary.conflictingFields?.length
  ) {
    return buildUnreadablePreservedResult(primary, secondary);
  }

  // Prevent weak, marker-less secondary (e.g. Urdu) OCR noise from creating false
  // CROSS_SCRIPT_CONFLICT outcomes, injecting noisy fields, or polluting primary
  // fieldOutcomes when the primary (English) pass already extracted readable fields.
  const secondaryPageConf =
    secondary.normalizedResult.fields.confidence ?? secondary.fields.confidence ?? null;
  const isWeakMarkerlessSecondary =
    options.secondaryHasExpectedMarkers === false &&
    !primary.isUnreadable &&
    primary.extractedFieldCount > 0 &&
    (secondaryPageConf === null ||
      secondaryPageConf < LOCAL_OCR_MIN_DOCUMENT_NUMBER_CONFIDENCE);
  if (isWeakMarkerlessSecondary) {
    return primary;
  }

  const side: OcrImageSide =
    options.side ??
    primary.provenance.documentNumber?.side ??
    primary.provenance.legalFullName?.side ??
    primary.provenance.dateOfBirth?.side ??
    primary.provenance.issueDate?.side ??
    primary.provenance.expiryDate?.side ??
    primary.provenance.documentCountry?.side ??
    secondary.provenance.documentNumber?.side ??
    secondary.provenance.legalFullName?.side ??
    secondary.provenance.dateOfBirth?.side ??
    secondary.provenance.issueDate?.side ??
    secondary.provenance.expiryDate?.side ??
    secondary.provenance.documentCountry?.side ??
    (options.documentType === 'PASSPORT' ? 'data_page' : 'front');

  const conflictingFields: ConflictableIdentityField[] = [];
  const intraSideConflicts = new Set<ConflictableIdentityField>();
  const addConflict = (field: ConflictableIdentityField) => {
    if (!conflictingFields.includes(field)) conflictingFields.push(field);
  };
  for (const f of primary.conflictingFields ?? []) {
    intraSideConflicts.add(f);
    addConflict(f);
  }
  for (const f of secondary.conflictingFields ?? []) {
    intraSideConflicts.add(f);
    addConflict(f);
  }

  const pickHigherConf = <T>(
    pVal: T,
    pProv: ExtractedFieldProvenance<T> | undefined,
    sVal: T,
    sProv: ExtractedFieldProvenance<T> | undefined
  ): { value: T; prov: ExtractedFieldProvenance<T> | undefined } => {
    const pConf = pProv?.confidence ?? -1;
    const sConf = sProv?.confidence ?? -1;
    if (sConf > pConf) {
      return { value: sVal, prov: sProv };
    }
    return { value: pVal, prov: pProv };
  };

  const reconcileField = <K extends ConflictableIdentityField>(
    field: K,
    pVal: string | null | undefined,
    pProv: ExtractedFieldProvenance<string> | undefined,
    sVal: string | null | undefined,
    sProv: ExtractedFieldProvenance<string> | undefined,
    areEqual: (a: string, b: string) => boolean
  ): { value: string | null; prov: ExtractedFieldProvenance<string> | undefined } => {
    if (conflictingFields.includes(field)) {
      return { value: null, prov: undefined };
    }
    const hasP = typeof pVal === 'string' && pVal.trim().length > 0;
    const hasS = typeof sVal === 'string' && sVal.trim().length > 0;
    if (!hasP && !hasS) return { value: null, prov: undefined };
    if (hasP && !hasS) return { value: pVal!, prov: pProv };
    if (!hasP && hasS) return { value: sVal!, prov: sProv };
    if (areEqual(pVal!, sVal!)) {
      return pickHigherConf(pVal!, pProv, sVal!, sProv);
    }
    addConflict(field);
    return { value: null, prov: undefined };
  };

  // Document number: exact normalized agreement required across scripts.
  const docNum = reconcileField(
    'documentNumber',
    primary.fields.documentNumber,
    primary.provenance.documentNumber,
    secondary.fields.documentNumber,
    secondary.provenance.documentNumber,
    (a, b) =>
      normalizeDocNumberForBilingualCompare(options.documentType, options.documentCountry, a) ===
      normalizeDocNumberForBilingualCompare(options.documentType, options.documentCountry, b)
  );

  // Date of birth & issuing country
  const dob = reconcileField(
    'dateOfBirth',
    primary.fields.dateOfBirth,
    primary.provenance.dateOfBirth,
    secondary.fields.dateOfBirth,
    secondary.provenance.dateOfBirth,
    (a, b) => a === b
  );
  const country = reconcileField(
    'documentCountry',
    primary.fields.documentCountry,
    primary.provenance.documentCountry,
    secondary.fields.documentCountry,
    secondary.provenance.documentCountry,
    (a, b) => a === b
  );

  // Issue date: retain strongest matching value; mark conflict INCONCLUSIVE when languages disagree.
  const issue = reconcileField(
    'issueDate',
    primary.fields.issueDate,
    primary.provenance.issueDate,
    secondary.fields.issueDate,
    secondary.provenance.issueDate,
    (a, b) => a === b
  );
  let issueDate: string | null = issue.value;
  let issueDateProv: ExtractedFieldProvenance<string> | undefined = issue.prov;

  // Expiry date + lifetime/permanent conflict check
  const pPerm = primary.fields.permanentDocument === true;
  const sPerm = secondary.fields.permanentDocument === true;
  const expiryPermanentConflict =
    (Boolean(primary.fields.expiryDate) && sPerm) ||
    (Boolean(secondary.fields.expiryDate) && pPerm);

  let expiryDate: string | null = null;
  let expiryDateProv: ExtractedFieldProvenance<string> | undefined;
  let permanentDocument: boolean | undefined;

  if (expiryPermanentConflict || conflictingFields.includes('expiryDate')) {
    addConflict('expiryDate');
  } else {
    const exp = reconcileField(
      'expiryDate',
      primary.fields.expiryDate,
      primary.provenance.expiryDate,
      secondary.fields.expiryDate,
      secondary.provenance.expiryDate,
      (a, b) => a === b
    );
    expiryDate = exp.value;
    expiryDateProv = exp.prov;
    if (!expiryDate && (pPerm || sPerm)) {
      permanentDocument = true;
    }
  }

  // Holder name: conflict if same script disagrees; keep primary Latin on bilingual cards.
  let legalFullName: string | null = null;
  let legalFullNameProv: ExtractedFieldProvenance<string> | undefined;
  if (!conflictingFields.includes('legalFullName')) {
    const pName = primary.fields.legalFullName;
    const sName = secondary.fields.legalFullName;
    if (pName && !sName) {
      legalFullName = pName;
      legalFullNameProv = primary.provenance.legalFullName;
    } else if (!pName && sName) {
      legalFullName = sName;
      legalFullNameProv = secondary.provenance.legalFullName;
    } else if (pName && sName) {
      if (compareIdentityNames(pName, sName).matched) {
        const picked = pickHigherConf(
          pName,
          primary.provenance.legalFullName,
          sName,
          secondary.provenance.legalFullName
        );
        legalFullName = picked.value;
        legalFullNameProv = picked.prov;
      } else {
        const pScript = detectDominantNameScript(pName);
        const sScript = detectDominantNameScript(sName);
        if (pScript === sScript || pScript === 'MIXED' || sScript === 'MIXED') {
          addConflict('legalFullName');
        } else if (pScript === 'LATIN') {
          // Bilingual card (e.g. English + Urdu): keep primary Latin name without guessing transliteration.
          legalFullName = pName;
          legalFullNameProv = primary.provenance.legalFullName;
        } else {
          legalFullName = sName;
          legalFullNameProv = secondary.provenance.legalFullName;
        }
      }
    }
  }

  // Cross-date sanity check after merging across scripts.
  if (dob.value && issueDate && issueDate < dob.value) {
    issueDate = null;
    issueDateProv = undefined;
  }
  if (expiryDate && ((dob.value && expiryDate <= dob.value) || (issueDate && expiryDate < issueDate))) {
    expiryDate = null;
    expiryDateProv = undefined;
    addConflict('expiryDate');
  }

  const provenance: NonNullable<NormalizedIdentityOcrResult['provenance']> = {};
  if (legalFullName && legalFullNameProv) provenance.legalFullName = { ...legalFullNameProv, side };
  if (docNum.value && docNum.prov) provenance.documentNumber = { ...docNum.prov, side };
  if (dob.value && dob.prov) provenance.dateOfBirth = { ...dob.prov, side };
  if (issueDate && issueDateProv) provenance.issueDate = { ...issueDateProv, side };
  if (expiryDate && expiryDateProv) provenance.expiryDate = { ...expiryDateProv, side };
  if (country.value && country.prov) provenance.documentCountry = { ...country.prov, side };

  const ocrProfileId =
    primary.fields.ocrProfileId && primary.fields.ocrProfileId !== GENERIC_DOCUMENT_PROFILE_ID
      ? primary.fields.ocrProfileId
      : secondary.fields.ocrProfileId ?? primary.fields.ocrProfileId;

  const pageConfidence =
    primary.normalizedResult.fields.confidence !== null
      ? primary.normalizedResult.fields.confidence
      : secondary.normalizedResult.fields.confidence;
  const legacyConfidence = primary.fields.confidence ?? secondary.fields.confidence ?? null;

  const acceptedFieldCount =
    [legalFullName, dob.value, docNum.value, expiryDate, country.value].filter(
      (v) => v !== null && v !== undefined
    ).length + (permanentDocument === true ? 1 : 0);

  const isUnreadable =
    acceptedFieldCount === 0 &&
    conflictingFields.length === 0 &&
    primary.isUnreadable &&
    secondary.isUnreadable;

  const fields: LocalOcrExtractedFields = {
    legalFullName,
    dateOfBirth: dob.value,
    ...(issueDate !== null ? { issueDate } : {}),
    documentNumber: docNum.value,
    expiryDate,
    ...(permanentDocument === true ? { permanentDocument: true } : {}),
    ...(ocrProfileId ? { ocrProfileId } : {}),
    documentCountry: country.value,
    confidence: legacyConfidence
  };

  const normalizedResult: NormalizedIdentityOcrResult = {
    fields: {
      legalFullName,
      dateOfBirth: dob.value,
      ...(issueDate !== null ? { issueDate } : {}),
      documentNumber: docNum.value,
      expiryDate,
      documentCountry: country.value,
      confidence: pageConfidence
    },
    provenance,
    ...(conflictingFields.length > 0 ? { conflictingFields } : {}),
    ...(permanentDocument === true ? { permanentDocument: true } : {}),
    ...(ocrProfileId ? { ocrProfileId } : {}),
    isUnreadable
  };

  const mergedOutcomes = mergeDocumentFieldOutcomes(
    primary.fieldOutcomes,
    secondary.fieldOutcomes,
    'bilingual'
  );
  const resolvedValues: Record<OcrDiagnosticFieldName, boolean> = {
    legalFullName: Boolean(legalFullName),
    dateOfBirth: Boolean(dob.value),
    issueDate: Boolean(issueDate),
    documentNumber: Boolean(docNum.value),
    expiryDate: Boolean(expiryDate) || permanentDocument === true,
    documentCountry: Boolean(country.value)
  };
  for (const field of Object.keys(mergedOutcomes) as OcrDiagnosticFieldName[]) {
    if (resolvedValues[field]) {
      mergedOutcomes[field] = 'FOUND';
    } else if (conflictingFields.includes(field)) {
      mergedOutcomes[field] = intraSideConflicts.has(field)
        ? 'INTRA_SIDE_CONFLICT'
        : 'CROSS_SCRIPT_CONFLICT';
    }
  }
  const lifetimeMarkerDetected = Boolean(
    primary.lifetimeMarkerDetected || secondary.lifetimeMarkerDetected
  );

  return {
    fields,
    provenance,
    normalizedResult,
    extractedFieldCount: acceptedFieldCount,
    isUnreadable,
    detectedMrzFormat: primary.detectedMrzFormat,
    mrzStatus: primary.mrzStatus,
    fieldOutcomes: mergedOutcomes,
    lifetimeMarkerDetected,
    ...(conflictingFields.length > 0 ? { conflictingFields } : {})
  };
}

class BoundedSemaphore {
  private active = 0;
  private readonly queue: Array<() => void> = [];

  constructor(
    private readonly maxConcurrency: number,
    private readonly maxQueueSize: number
  ) {}

  async run<T>(task: () => Promise<T>): Promise<T> {
    if (this.active >= this.maxConcurrency) {
      if (this.queue.length >= this.maxQueueSize) {
        throw new Error('OCR_QUEUE_FULL');
      }
      await new Promise<void>((resolve) => {
        this.queue.push(resolve);
      });
    }
    this.active += 1;
    try {
      return await task();
    } finally {
      this.active -= 1;
      const next = this.queue.shift();
      if (next) next();
    }
  }
}

export interface LocalTesseractOcrStats {
  activeJobs: number;
  engine: string;
  supportedLanguages: readonly string[];
}

export function createLocalTesseractOcrExtractor(
  options: LocalOcrOptions = {}
): LocalOcrExtractor {
  const maxConcurrency = Math.max(
    1,
    Math.min(4, Math.floor(options.maxConcurrency ?? LOCAL_OCR_DEFAULT_MAX_CONCURRENCY))
  );
  const maxQueueSize = Math.max(
    0,
    Math.min(32, Math.floor(options.maxQueueSize ?? LOCAL_OCR_DEFAULT_MAX_QUEUE))
  );
  const jobTimeoutMs = Math.max(
    LOCAL_OCR_MIN_PASS_BUDGET_MS,
    Math.min(
      LOCAL_OCR_MAX_TOTAL_TIMEOUT_MS,
      Math.floor(options.jobTimeoutMs ?? LOCAL_OCR_DEFAULT_TIMEOUT_MS)
    )
  );
  const englishBudgetMs = Math.max(
    LOCAL_OCR_MIN_PASS_BUDGET_MS,
    Math.min(
      LOCAL_OCR_MAX_TOTAL_TIMEOUT_MS,
      Math.floor(options.englishTimeoutMs ?? jobTimeoutMs)
    )
  );
  const urduBudgetMs = Math.max(
    0,
    Math.min(
      LOCAL_OCR_MAX_TOTAL_TIMEOUT_MS,
      Math.floor(
        options.urduTimeoutMs ??
          Math.min(LOCAL_OCR_DEFAULT_URDU_TIMEOUT_MS, jobTimeoutMs)
      )
    )
  );
  const defaultBilingualTotalBudgetMs = Math.min(
    LOCAL_OCR_MAX_TOTAL_TIMEOUT_MS,
    englishBudgetMs + Math.max(0, urduBudgetMs) + LOCAL_OCR_BILINGUAL_OVERHEAD_MS
  );
  const bilingualTotalBudgetMs = Math.max(
    LOCAL_OCR_MIN_PASS_BUDGET_MS,
    Math.min(
      LOCAL_OCR_MAX_TOTAL_TIMEOUT_MS,
      Math.floor(options.totalTimeoutMs ?? defaultBilingualTotalBudgetMs)
    )
  );
  const minFieldConfidence = options.minFieldConfidence ?? LOCAL_OCR_MIN_FIELD_CONFIDENCE;
  const semaphore = new BoundedSemaphore(maxConcurrency, maxQueueSize);

  const enableAlternatePsmFallback = options.enableAlternatePsmFallback ?? true;
  const enableOrientationFallback = options.enableOrientationFallback ?? true;

  const runSingleSideRecognition: LocalOcrPassRunner = async ({
    preprocessed,
    assets,
    documentType,
    side,
    documentCountry,
    timeoutBudgetMs,
    lockedRotationAngle
  }) => {
    const passStartedAt = Date.now();
    const passLanguage = sanitizeOcrLanguageCode(assets.language) ?? 'eng';
    const effectiveTimeoutMs = Math.max(
      LOCAL_OCR_MIN_PASS_BUDGET_MS,
      Math.min(LOCAL_OCR_MAX_TOTAL_TIMEOUT_MS, Math.floor(timeoutBudgetMs))
    );
    const deadlineMs = Date.now() + effectiveTimeoutMs;
    let cancelled = false;
    let worker: Awaited<ReturnType<typeof createWorker>> | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const terminateWorker = async () => {
      if (!worker) return;
      const ref = worker;
      worker = null;
      try {
        await ref.terminate();
      } catch {
        // Best-effort worker cleanup; never log document content
      }
    };

    try {
      const workPromise = (async () => {
        // Critical Tesseract.js v7 safeguards:
        // 1. Always pass string language specs (never `{ code, data }` objects, which trigger an
        //    upstream v7 bug in worker-script/index.js:238).
        // 2. Always pass an explicit, absolute local `langPath` so jsDelivr CDN fallback can never run.
        if (
          typeof assets.language !== 'string' ||
          !assets.language.trim() ||
          typeof assets.langPath !== 'string' ||
          !path.isAbsolute(assets.langPath) ||
          isRemoteOrUnsupportedOcrPath(assets.langPath) ||
          !assets.workerPath ||
          !path.isAbsolute(assets.workerPath) ||
          isRemoteOrUnsupportedOcrPath(assets.workerPath)
        ) {
          throw new Error('OCR_INVALID_LOCAL_ASSETS');
        }

        worker = await createWorker(assets.language, OEM.LSTM_ONLY, {
          workerPath: assets.workerPath,
          langPath: assets.langPath,
          gzip: assets.gzip,
          cacheMethod: 'none',
          workerBlobURL: false,
          logger: () => {},
          errorHandler: () => {}
        });

        const psmToLabel = (psm: PSM): string => {
          if (psm === PSM.SPARSE_TEXT) return 'SPARSE_TEXT';
          if (psm === PSM.SINGLE_BLOCK) return 'SINGLE_BLOCK';
          return 'AUTO';
        };

        const recognizeOnce = async (
          img: Buffer,
          variant: OcrImageCandidateVariant,
          psm: PSM,
          rotationAngle: OcrDiagnosticRotationAngle
        ): Promise<{
          variant: OcrImageCandidateVariant;
          rawText: string;
          rawConfidence: number | null;
          confidence: number;
          ocrLines: OcrLineConfidence[] | undefined;
          parsed: ParsedIdentityOcrOutput;
          score: number;
          nonWhitespaceChars: number;
          lineCount: number;
          wordCount: number;
          readableWordCount: number;
          durationMs: number;
          recognizedUrduMarkers: boolean;
          psmLabel: string;
          rotationAngle: OcrDiagnosticRotationAngle;
        }> => {
          if (cancelled || !worker) {
            throw new Error('OCR_TIMEOUT');
          }
          const attemptStart = Date.now();
          await worker.setParameters({
            tessedit_pageseg_mode: psm,
            preserve_interword_spaces: '1'
          });
          if (cancelled || !worker) {
            throw new Error('OCR_TIMEOUT');
          }
          const result = await worker.recognize(img, {}, { text: true, blocks: true });
          const attemptDurationMs = Math.max(0, Math.round(Date.now() - attemptStart));
          const text = typeof result?.data?.text === 'string' ? result.data.text : '';
          const rawConfidence = sanitizeConfidencePercent(result?.data?.confidence);
          const confidence = rawConfidence ?? 0;
          const ocrLines = Array.isArray(result?.data?.blocks)
            ? extractOcrLinesFromTesseractBlocks(result.data.blocks)
            : undefined;
          const parsed = parseIdentityOcrText({
            documentType,
            documentCountry,
            rawText: text,
            confidencePercent: confidence,
            minFieldConfidence,
            side,
            language: passLanguage,
            ocrLines
          });
          const rawStats = measureRawOcrTextStats(text, ocrLines, rawConfidence);
          const score = scoreRawOcrCandidate({
            parsed,
            rawText: text,
            confidencePercent: rawConfidence,
            ocrLines
          });
          return {
            variant,
            rawText: text,
            rawConfidence,
            confidence,
            ocrLines,
            parsed,
            score,
            nonWhitespaceChars: rawStats.nonWhitespaceChars,
            lineCount: rawStats.lineCount,
            wordCount: rawStats.wordCount,
            readableWordCount: rawStats.readableWordCount,
            durationMs: attemptDurationMs,
            recognizedUrduMarkers: textHasUrduPakistanCnicMarkers(text),
            psmLabel: psmToLabel(psm),
            rotationAngle
          };
        };

        type CandidateAttempt = Awaited<ReturnType<typeof recognizeOnce>>;
        const attempts: CandidateAttempt[] = [];
        const recordAttempt = (attempt: CandidateAttempt) => {
          attempts.push(attempt);
          return attempt;
        };

        const finalizeBest = (candidate: CandidateAttempt) => {
          const totalDurationMs = Math.max(0, Math.round(Date.now() - passStartedAt));
          const reconciledParsed = reconcileSameLanguageCandidateFields(
            candidate.parsed,
            attempts,
            {
              documentType,
              documentCountry,
              side,
              language: passLanguage,
              rotationAngle: candidate.rotationAngle
            }
          );
          const candidatesEvaluated: RawOcrCandidateSummary[] = attempts.map((a) => ({
            variant: a.variant,
            psm: a.psmLabel,
            rotationAngle: a.rotationAngle,
            language: passLanguage,
            confidence: a.rawConfidence,
            textLength: a.rawText.length,
            nonWhitespaceChars: a.nonWhitespaceChars,
            lineCount: a.lineCount,
            wordCount: a.wordCount,
            readableWordCount: a.readableWordCount,
            durationMs: a.durationMs,
            score: a.score,
            selected: a === candidate
          }));
          const rawCapture = buildRawOcrPassCapture({
            side,
            language: passLanguage,
            variant: candidate.variant,
            psm: candidate.psmLabel,
            rotationAngle: candidate.rotationAngle,
            rawText: candidate.rawText,
            confidencePercent: candidate.rawConfidence,
            ocrLines: candidate.ocrLines,
            durationMs: totalDurationMs,
            candidatesEvaluated
          });
          return {
            ...reconciledParsed,
            recognizedUrduMarkers: candidate.recognizedUrduMarkers,
            rawCapture,
            passDiagnostic: {
              language: passLanguage,
              executed: true,
              status: reconciledParsed.isUnreadable ? 'UNREADABLE' : 'SUCCESS',
              durationMs: totalDurationMs,
              budgetMs: effectiveTimeoutMs,
              winningPsm: candidate.psmLabel,
              winningRotationAngle: candidate.rotationAngle,
              recognizedUrduMarkers: candidate.recognizedUrduMarkers
            } satisfies OcrPassExecutionDiagnostic
          };
        };

        const hasLockedOrientation =
          lockedRotationAngle === 0 ||
          lockedRotationAngle === 90 ||
          lockedRotationAngle === 180 ||
          lockedRotationAngle === 270;
        const baseAngle: OcrDiagnosticRotationAngle = hasLockedOrientation
          ? lockedRotationAngle
          : 0;

        const rotateIfNeeded = async (buf: Buffer): Promise<Buffer> =>
          baseAngle === 0 ? buf : sharp(buf).rotate(baseAngle).png().toBuffer();

        const [
          baseOriginalBuffer,
          baseGrayscaleBuffer,
          baseEnhancedBuffer,
          baseFallbackBuffer,
          baseUpscaledBuffer,
          baseUpscaledNormBuffer
        ] = await Promise.all([
          rotateIfNeeded(preprocessed.originalBuffer),
          rotateIfNeeded(preprocessed.grayscaleBuffer),
          rotateIfNeeded(preprocessed.buffer),
          rotateIfNeeded(preprocessed.fallbackBuffer),
          preprocessed.upscaledBuffer ? rotateIfNeeded(preprocessed.upscaledBuffer) : Promise.resolve(undefined),
          preprocessed.upscaledNormBuffer
            ? rotateIfNeeded(preprocessed.upscaledNormBuffer)
            : Promise.resolve(undefined)
        ]);

        const baseBufferByVariant: Partial<Record<OcrImageCandidateVariant, Buffer>> = {
          original: baseOriginalBuffer,
          grayscale: baseGrayscaleBuffer,
          enhanced: baseEnhancedBuffer,
          fallback: baseFallbackBuffer,
          ...(baseUpscaledBuffer ? { upscaled: baseUpscaledBuffer } : {}),
          ...(baseUpscaledNormBuffer ? { upscaled_norm: baseUpscaledNormBuffer } : {})
        };

        // Pass 0: Evaluate original image first without modifying contrast or sharpening.
        let best = recordAttempt(
          await recognizeOnce(baseOriginalBuffer, 'original', PSM.AUTO, baseAngle)
        );

        // Pass 1: Evaluate plain grayscale image (no normalization, CLAHE, or sharpening).
        if (!cancelled && deadlineMs - Date.now() >= LOCAL_OCR_MIN_CANDIDATE_BUDGET_MS) {
          const grayTry = recordAttempt(
            await recognizeOnce(baseGrayscaleBuffer, 'grayscale', PSM.AUTO, baseAngle)
          );
          if (shouldAdoptRawOcrCandidate(best, grayTry)) best = grayTry;
        }

        // Pass 2: Evaluate enhanced image (adaptive contrast/normalize/gentle sharpen).
        // Never assumed best — scored identically against original & grayscale.
        if (!cancelled && deadlineMs - Date.now() >= LOCAL_OCR_MIN_CANDIDATE_BUDGET_MS) {
          const enhancedTry = recordAttempt(
            await recognizeOnce(baseEnhancedBuffer, 'enhanced', PSM.AUTO, baseAngle)
          );
          if (shouldAdoptRawOcrCandidate(best, enhancedTry)) best = enhancedTry;
        }

        // Pass 2b/2c: Conservative unsharpened upscaled candidates ONLY for low-resolution
        // inputs (longEdge < 800 px), skipped completely for high-resolution images.
        if (
          baseUpscaledBuffer &&
          !cancelled &&
          deadlineMs - Date.now() >= LOCAL_OCR_MIN_CANDIDATE_BUDGET_MS
        ) {
          const upscaledTry = recordAttempt(
            await recognizeOnce(baseUpscaledBuffer, 'upscaled', PSM.AUTO, baseAngle)
          );
          if (shouldAdoptRawOcrCandidate(best, upscaledTry)) best = upscaledTry;
        }
        if (
          baseUpscaledNormBuffer &&
          !cancelled &&
          deadlineMs - Date.now() >= LOCAL_OCR_MIN_CANDIDATE_BUDGET_MS
        ) {
          const upscaledNormTry = recordAttempt(
            await recognizeOnce(baseUpscaledNormBuffer, 'upscaled_norm', PSM.AUTO, baseAngle)
          );
          if (shouldAdoptRawOcrCandidate(best, upscaledNormTry)) best = upscaledNormTry;
        }

        // Pass 3: Bounded fallback image & alternate PSM when text is incomplete or low confidence.
        const needsAdditionalPass =
          !isSufficientOcrResult(best.parsed, side) ||
          best.rawConfidence === null ||
          best.rawConfidence < LOCAL_OCR_HIGH_CONFIDENCE_CANDIDATE_THRESHOLD;

        if (enableAlternatePsmFallback && needsAdditionalPass) {
          const sparseTargetBuffer = baseBufferByVariant[best.variant];
          if (
            sparseTargetBuffer &&
            !cancelled &&
            deadlineMs - Date.now() >= LOCAL_OCR_MIN_FALLBACK_BUDGET_MS
          ) {
            const sparseTargetVariant = best.variant;
            const sparseTry = recordAttempt(
              await recognizeOnce(
                sparseTargetBuffer,
                sparseTargetVariant,
                PSM.SPARSE_TEXT,
                baseAngle
              )
            );
            if (shouldAdoptRawOcrCandidate(best, sparseTry)) best = sparseTry;
          }
          const stillNeedsFallback =
            !isSufficientOcrResult(best.parsed, side) ||
            best.rawConfidence === null ||
            best.rawConfidence < LOCAL_OCR_HIGH_CONFIDENCE_CANDIDATE_THRESHOLD;
          if (
            stillNeedsFallback &&
            !cancelled &&
            deadlineMs - Date.now() >= LOCAL_OCR_MIN_FALLBACK_BUDGET_MS
          ) {
            const fallbackTry = recordAttempt(
              await recognizeOnce(baseFallbackBuffer, 'fallback', PSM.SINGLE_BLOCK, baseAngle)
            );
            if (shouldAdoptRawOcrCandidate(best, fallbackTry)) best = fallbackTry;
          }
        }

        // Bounded orientation fallback ONLY when orientation is not already locked by the
        // primary pass on the same card image, no structured fields were extracted, and confidence is low.
        if (
          !hasLockedOrientation &&
          enableOrientationFallback &&
          best.parsed.extractedFieldCount === 0 &&
          best.confidence < LOCAL_OCR_ORIENTATION_RETRY_CONFIDENCE_CEILING
        ) {
          const rotationSourceVariant: OcrImageCandidateVariant =
            preprocessed.appliedAdaptiveContrast ? 'enhanced' : 'grayscale';
          const rotationSourceBuffer =
            rotationSourceVariant === 'enhanced'
              ? preprocessed.buffer
              : preprocessed.grayscaleBuffer;
          const angles: readonly (180 | 90 | 270)[] = [180, 90, 270];
          for (const angle of angles) {
            if (cancelled || deadlineMs - Date.now() < LOCAL_OCR_MIN_FALLBACK_BUDGET_MS) {
              break;
            }
            const rotatedBuf = await sharp(rotationSourceBuffer).rotate(angle).png().toBuffer();
            const rotTry = recordAttempt(
              await recognizeOnce(rotatedBuf, rotationSourceVariant, PSM.AUTO, angle)
            );
            if (shouldAdoptRawOcrCandidate(best, rotTry)) best = rotTry;
            if (isSufficientOcrResult(best.parsed, side)) {
              return finalizeBest(best);
            }
          }
        }

        return finalizeBest(best);
      })();

      const timeoutPromise = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          cancelled = true;
          void terminateWorker();
          reject(new Error('OCR_TIMEOUT'));
        }, effectiveTimeoutMs);
      });

      return await Promise.race([workPromise, timeoutPromise]);
    } finally {
      cancelled = true;
      if (timer) clearTimeout(timer);
      await terminateWorker();
    }
  };

  return {
    engineName: LOCAL_OCR_ENGINE_NAME,
    async extract(params: GlobalOcrExtractRequest): Promise<LocalOcrResult> {
      const runtime = resolveLocalRuntimeAssets(options);
      if (!runtime.available) {
        return {
          status: 'UNAVAILABLE',
          reason:
            runtime.reason ??
            'Local OCR engine or language data is unavailable; automated verification could not run.'
        };
      }

      const sourceOptions = toLanguageSourceOptions(options);
      // Resolve the local language directory once per extraction:
      // - Respect an explicit caller language override for non-passport documents.
      // - Otherwise plan from canonical ISO-2 country + document type intersected with verified
      //   local packs (for PASSPORT documents, primaryLanguages is always English-only).
      const useExplicitLanguage =
        options.language !== undefined && params.documentType !== 'PASSPORT';
      const languagePlan = useExplicitLanguage
        ? null
        : resolveVerifiedLanguagePlan({
            documentType: params.documentType,
            documentCountry: params.documentCountry,
            options: sourceOptions
          });
      const langDirResult = useExplicitLanguage
        ? resolveUnifiedLocalLangDir(
            options.language!.trim().toLowerCase(),
            sourceOptions
          )
        : languagePlan!.primaryLangDir;

      if (!langDirResult.ok) {
        return {
          status: 'UNAVAILABLE',
          reason:
            langDirResult.reason ??
            'Local OCR engine or language data is unavailable; automated verification could not run.'
        };
      }

      const assets: LocalOcrAssetStatus = {
        available: true,
        workerPath: runtime.workerPath,
        coreDir: runtime.coreDir,
        langPath: langDirResult.langPath,
        language: langDirResult.languageString,
        languages: langDirResult.languages,
        unified: langDirResult.unified,
        gzip: langDirResult.gzip
      };

      // Enable an independent secondary language pass (e.g. Urdu for PK + NATIONAL_ID)
      // ONLY when the country/document profile explicitly lists that language AND its
      // local language pack passed integrity verification.
      const activeProfile = resolveDocumentProfile({
        documentType: params.documentType,
        documentCountry: params.documentCountry
      });
      const expectedProfileId = activeProfile?.id ?? GENERIC_DOCUMENT_PROFILE_ID;
      const permanentExpiryAllowed = isPermanentExpiryAllowed(
        params.documentType,
        params.documentCountry
      );
      const secondaryLangDir =
        !useExplicitLanguage &&
        params.documentType !== 'PASSPORT' &&
        languagePlan?.secondaryLangDir?.ok &&
        activeProfile &&
        languagePlan.secondaryLangDir.languages.every((code) =>
          activeProfile.config.ocrLanguages.includes(code)
        )
          ? languagePlan.secondaryLangDir
          : null;
      const secondaryAssets: LocalOcrAssetStatus | null = secondaryLangDir
        ? {
            available: true,
            workerPath: runtime.workerPath,
            coreDir: runtime.coreDir,
            langPath: secondaryLangDir.langPath,
            language: secondaryLangDir.languageString,
            languages: secondaryLangDir.languages,
            unified: secondaryLangDir.unified,
            gzip: secondaryLangDir.gzip
          }
        : null;
      const primaryLangCode = sanitizeOcrLanguageCode(assets.language);
      const secondaryLangCode = secondaryAssets
        ? sanitizeOcrLanguageCode(secondaryAssets.language)
        : null;
      const primaryHasEng = assets.languages?.includes('eng') ?? assets.language.includes('eng');
      const primaryHasUrd = assets.languages?.includes('urd') ?? assets.language.includes('urd');
      const secondaryIsUrd = secondaryAssets
        ? (secondaryAssets.languages?.includes('urd') ?? secondaryAssets.language.includes('urd'))
        : false;

      const passRunner: LocalOcrPassRunner = options.recognizePassRunner ?? runSingleSideRecognition;
      const profileRequestsUrdu = Boolean(
        !useExplicitLanguage &&
          params.documentType !== 'PASSPORT' &&
          activeProfile?.config.ocrLanguages.includes('urd')
      );
      const urduPackMissing = Boolean(
        profileRequestsUrdu &&
          !secondaryAssets &&
          (languagePlan?.missingSecondaryLanguages.includes('urd') || !languagePlan?.secondaryLangDir)
      );
      const missingSecondaryStatus: OcrSecondaryPassStatus = urduPackMissing
        ? 'SKIPPED_PACK_MISSING'
        : 'SKIPPED_NO_PROFILE';

      const buildFallbackSideDiag = (
        side: OcrImageSide,
        status: 'FAILED' | 'UNREADABLE',
        primaryPassStatus: OcrPassStatus = status === 'FAILED' ? 'FAILED_ERROR' : 'UNREADABLE'
      ): OcrSideDiagnostics =>
        sanitizeSideDiagnostics({
          side,
          status,
          ocrProfileId: expectedProfileId,
          primaryLanguage: primaryLangCode,
          secondaryLanguage: secondaryLangCode,
          englishExecuted: false,
          urduExecuted: false,
          merged: false,
          secondaryPassStatus: secondaryAssets ? 'FAILED_ERROR' : missingSecondaryStatus,
          primaryPass: {
            language: primaryLangCode ?? 'eng',
            executed: false,
            status: primaryPassStatus,
            durationMs: null,
            budgetMs: englishBudgetMs,
            winningPsm: null,
            winningRotationAngle: null
          },
          secondaryPass: secondaryAssets
            ? {
                language: secondaryLangCode ?? 'urd',
                executed: false,
                status: 'FAILED_ERROR',
                durationMs: null,
                budgetMs: urduBudgetMs,
                winningPsm: null,
                winningRotationAngle: null
              }
            : null,
          fieldOutcomes: createEmptyFieldDiagnostics(
            status === 'UNREADABLE' ? 'UNREADABLE' : 'MISSING'
          ),
          conflictingFields: [],
          lifetimeMarkerDetected: false,
          totalDurationMs: null
        })!;

      /**
       * Guaranteed Sequential Bilingual OCR (Phase 7G):
       * 1. Preprocess the image once (throws on corrupt/undecodable bytes).
       * 2. Execute primary language (English) with its own independent `englishBudgetMs`.
       * 3. For profiles requesting Urdu (PK + NATIONAL_ID only) with a verified local Urdu pack:
       *    ALWAYS execute Urdu afterward with its own independent `urduBudgetMs` (capped only
       *    by the bounded `bilingualTotalBudgetMs` ceiling) — even if English extracted all fields
       *    or timed out.
       * 4. Safely merge both results field by field, preserving provenance and flagging conflicts.
       */
      const runSideWithOptionalSecondary = async (
        imgBuffer: Buffer,
        side: OcrImageSide
      ): Promise<
        | {
            ok: true;
            parsed: ParsedIdentityOcrOutput;
            diagnostics: OcrSideDiagnostics;
            rawCapture: RawOcrSideCapture | null;
          }
        | {
            ok: false;
            code: 'OCR_TIMEOUT' | 'OCR_ERROR';
            diagnostics: OcrSideDiagnostics;
            rawCapture: RawOcrSideCapture | null;
          }
      > => {
        const preprocessed = await preprocessImageForOcrVariants(imgBuffer);
        const sideStartedAt = Date.now();

        let primaryParsed: ParsedIdentityOcrOutput | null = null;
        let primaryRawCapture: RawOcrPassCapture | null = null;
        let primaryPassDiag: OcrPassExecutionDiagnostic;
        let primaryError: 'NONE' | 'TIMEOUT' | 'ERROR' = 'NONE';
        const primaryStartedAt = Date.now();
        try {
          const primaryOutcome = await passRunner({
            imageBuffer: imgBuffer,
            preprocessed,
            assets,
            documentType: params.documentType,
            side,
            documentCountry: params.documentCountry,
            timeoutBudgetMs: englishBudgetMs
          });
          primaryParsed = primaryOutcome;
          primaryRawCapture = primaryOutcome.rawCapture ?? null;
          primaryPassDiag = {
            ...primaryOutcome.passDiagnostic,
            executed: true,
            status:
              primaryOutcome.passDiagnostic.status ??
              (primaryOutcome.isUnreadable ? 'UNREADABLE' : 'SUCCESS'),
            durationMs:
              primaryOutcome.passDiagnostic.durationMs ??
              Math.max(0, Math.round(Date.now() - primaryStartedAt)),
            budgetMs: primaryOutcome.passDiagnostic.budgetMs ?? englishBudgetMs
          };
        } catch (err) {
          const isTimeout = err instanceof Error && err.message === 'OCR_TIMEOUT';
          primaryError = isTimeout ? 'TIMEOUT' : 'ERROR';
          primaryPassDiag = {
            language: primaryLangCode ?? 'eng',
            executed: true,
            status: isTimeout ? 'FAILED_TIMEOUT' : 'FAILED_ERROR',
            durationMs: Math.max(0, Math.round(Date.now() - primaryStartedAt)),
            budgetMs: englishBudgetMs,
            winningPsm: null,
            winningRotationAngle: null
          };
        }

        const makeDiag = (
          finalParsed: ParsedIdentityOcrOutput | null,
          secondaryPassStatus: OcrSecondaryPassStatus,
          urduExecuted: boolean,
          merged: boolean,
          secondaryPass: OcrPassExecutionDiagnostic | null,
          sideStatusOverride?: 'FAILED' | 'UNREADABLE'
        ): OcrSideDiagnostics =>
          sanitizeSideDiagnostics({
            side,
            status:
              sideStatusOverride ??
              (finalParsed === null
                ? 'FAILED'
                : finalParsed.isUnreadable
                  ? 'UNREADABLE'
                  : 'EXTRACTED'),
            ocrProfileId: finalParsed?.fields.ocrProfileId ?? expectedProfileId,
            primaryLanguage: primaryLangCode,
            secondaryLanguage: secondaryLangCode ?? (urduPackMissing ? 'urd' : null),
            englishExecuted: primaryHasEng && primaryPassDiag.executed,
            urduExecuted,
            merged,
            secondaryPassStatus,
            primaryPass: primaryPassDiag,
            secondaryPass,
            fieldOutcomes:
              finalParsed?.fieldOutcomes ??
              createEmptyFieldDiagnostics(sideStatusOverride === 'UNREADABLE' ? 'UNREADABLE' : 'MISSING'),
            conflictingFields: finalParsed?.conflictingFields ?? [],
            lifetimeMarkerDetected: Boolean(finalParsed?.lifetimeMarkerDetected),
            englishDurationMs: primaryPassDiag.durationMs,
            urduDurationMs: secondaryPass?.durationMs ?? null,
            totalDurationMs: Math.max(0, Math.round(Date.now() - sideStartedAt))
          })!;

        const buildRawSideCapture = (
          secondaryRaw: RawOcrPassCapture | null
        ): RawOcrSideCapture | null =>
          primaryRawCapture || secondaryRaw
            ? { side, primary: primaryRawCapture, secondary: secondaryRaw }
            : null;

        // No secondary pack available (either non-PK profile OR missing/invalid Urdu pack).
        if (!secondaryAssets) {
          const skippedPass: OcrPassExecutionDiagnostic | null = urduPackMissing
            ? {
                language: 'urd',
                executed: false,
                status: 'SKIPPED_PACK_MISSING',
                durationMs: null,
                budgetMs: urduBudgetMs,
                winningPsm: null,
                winningRotationAngle: null
              }
            : null;
          if (!primaryParsed) {
            return {
              ok: false,
              code: primaryError === 'TIMEOUT' ? 'OCR_TIMEOUT' : 'OCR_ERROR',
              diagnostics: makeDiag(null, missingSecondaryStatus, primaryHasUrd, false, skippedPass, 'FAILED'),
              rawCapture: buildRawSideCapture(null)
            };
          }
          return {
            ok: true,
            parsed: primaryParsed,
            diagnostics: makeDiag(primaryParsed, missingSecondaryStatus, primaryHasUrd, false, skippedPass),
            rawCapture: buildRawSideCapture(null)
          };
        }

        // Independent Urdu budget capped only by the bounded per-side ceiling so English
        // can never silently consume Urdu's budget under normal operating limits.
        const remainingTotalMs = bilingualTotalBudgetMs - (Date.now() - sideStartedAt);
        const effectiveUrduBudgetMs = Math.min(urduBudgetMs, remainingTotalMs);
        if (effectiveUrduBudgetMs < LOCAL_OCR_MIN_PASS_BUDGET_MS) {
          const lowBudgetPass: OcrPassExecutionDiagnostic = {
            language: secondaryLangCode ?? 'urd',
            executed: false,
            status: 'SKIPPED_LOW_BUDGET',
            durationMs: null,
            budgetMs: Math.max(0, Math.round(effectiveUrduBudgetMs)),
            winningPsm: null,
            winningRotationAngle: null
          };
          if (!primaryParsed) {
            return {
              ok: false,
              code: primaryError === 'TIMEOUT' ? 'OCR_TIMEOUT' : 'OCR_ERROR',
              diagnostics: makeDiag(null, 'SKIPPED_LOW_BUDGET', primaryHasUrd, false, lowBudgetPass, 'FAILED'),
              rawCapture: buildRawSideCapture(null)
            };
          }
          return {
            ok: true,
            parsed: primaryParsed,
            diagnostics: makeDiag(primaryParsed, 'SKIPPED_LOW_BUDGET', primaryHasUrd, false, lowBudgetPass),
            rawCapture: buildRawSideCapture(null)
          };
        }

        const lockedRotationAngle: OcrDiagnosticRotationAngle | null =
          primaryParsed &&
          !primaryParsed.isUnreadable &&
          primaryParsed.extractedFieldCount > 0 &&
          primaryPassDiag.winningRotationAngle !== null
            ? primaryPassDiag.winningRotationAngle
            : null;
        const secondaryStartedAt = Date.now();
        try {
          const secondaryParsed = await passRunner({
            imageBuffer: imgBuffer,
            preprocessed,
            assets: secondaryAssets,
            documentType: params.documentType,
            side,
            documentCountry: params.documentCountry,
            timeoutBudgetMs: effectiveUrduBudgetMs,
            lockedRotationAngle
          });
          const secondaryRawCapture = secondaryParsed.rawCapture ?? null;
          const secondaryPassDiag: OcrPassExecutionDiagnostic = {
            ...secondaryParsed.passDiagnostic,
            executed: true,
            status:
              secondaryParsed.passDiagnostic.status ??
              (secondaryParsed.isUnreadable ? 'UNREADABLE' : 'SUCCESS'),
            durationMs:
              secondaryParsed.passDiagnostic.durationMs ??
              Math.max(0, Math.round(Date.now() - secondaryStartedAt)),
            budgetMs: secondaryParsed.passDiagnostic.budgetMs ?? Math.floor(effectiveUrduBudgetMs)
          };

          if (primaryParsed) {
            const mergedParsed = mergeBilingualSideResults(primaryParsed, secondaryParsed, {
              documentType: params.documentType,
              documentCountry: params.documentCountry,
              side,
              secondaryHasExpectedMarkers: Boolean(secondaryParsed.recognizedUrduMarkers)
            });
            return {
              ok: true,
              parsed: mergedParsed,
              diagnostics: makeDiag(
                mergedParsed,
                'EXECUTED_MERGED',
                primaryHasUrd || secondaryIsUrd,
                true,
                secondaryPassDiag
              ),
              rawCapture: buildRawSideCapture(secondaryRawCapture)
            };
          }

          // English timed out or errored, but Urdu succeeded within its own budget:
          // preserve Urdu's valid fields and provenance honestly without inventing English fields.
          return {
            ok: true,
            parsed: secondaryParsed,
            diagnostics: makeDiag(
              secondaryParsed,
              'EXECUTED_MERGED',
              primaryHasUrd || secondaryIsUrd,
              false,
              secondaryPassDiag
            ),
            rawCapture: buildRawSideCapture(secondaryRawCapture)
          };
        } catch (err) {
          const isTimeout = err instanceof Error && err.message === 'OCR_TIMEOUT';
          const secStatus: OcrSecondaryPassStatus = isTimeout ? 'FAILED_TIMEOUT' : 'FAILED_ERROR';
          const secPassDiag: OcrPassExecutionDiagnostic = {
            language: secondaryLangCode ?? 'urd',
            executed: true,
            status: isTimeout ? 'FAILED_TIMEOUT' : 'FAILED_ERROR',
            durationMs: Math.max(0, Math.round(Date.now() - secondaryStartedAt)),
            budgetMs: Math.floor(effectiveUrduBudgetMs),
            winningPsm: null,
            winningRotationAngle: null
          };

          if (primaryParsed) {
            // Valid English results are preserved when Urdu times out or errors.
            return {
              ok: true,
              parsed: primaryParsed,
              diagnostics: makeDiag(
                primaryParsed,
                secStatus,
                primaryHasUrd || secondaryIsUrd,
                false,
                secPassDiag
              ),
              rawCapture: buildRawSideCapture(null)
            };
          }

          return {
            ok: false,
            code: isTimeout || primaryError === 'TIMEOUT' ? 'OCR_TIMEOUT' : 'OCR_ERROR',
            diagnostics: makeDiag(
              null,
              secStatus,
              primaryHasUrd || secondaryIsUrd,
              false,
              secPassDiag,
              'FAILED'
            ),
            rawCapture: buildRawSideCapture(null)
          };
        }
      };

      if (
        !Buffer.isBuffer(params.frontOrDataPage) ||
        params.frontOrDataPage.length === 0 ||
        params.frontOrDataPage.length > LOCAL_OCR_MAX_INPUT_BYTES
      ) {
        return {
          status: 'UNREADABLE',
          reason:
            'The uploaded document image is invalid or exceeds the 5 MB limit. Please upload a valid, clear image.',
          diagnostics: buildDocumentDiagnostics({
            ocrProfileId: expectedProfileId,
            primaryLanguage: primaryLangCode,
            secondaryLanguage: secondaryLangCode,
            permanentExpiryAllowed,
            fallbackSecondaryStatus: secondaryAssets ? 'FAILED_ERROR' : missingSecondaryStatus,
            fallbackFieldCode: 'UNREADABLE'
          })
        };
      }

      const primarySide: OcrImageSide =
        params.documentType === 'PASSPORT' ? 'data_page' : 'front';
      const hasBackImage = params.backImage !== undefined;
      const isBackRequired = params.documentType !== 'PASSPORT';

      try {
        return await semaphore.run(async () => {
          let primarySideResult: OcrSideExtractionResult;
          let frontParsed: ParsedIdentityOcrOutput | null = null;
          try {
            const frontOutcome = await runSideWithOptionalSecondary(
              params.frontOrDataPage,
              primarySide
            );
            if (!frontOutcome.ok) {
              primarySideResult = {
                side: primarySide,
                status: 'FAILED',
                result: null,
                reason:
                  frontOutcome.code === 'OCR_TIMEOUT'
                    ? 'Local OCR timed out while processing the document. Please try resubmitting clearer images.'
                    : 'Local OCR processing failed. Please try resubmitting clearer document images.',
                diagnostics: frontOutcome.diagnostics
              };
            } else {
              frontParsed = frontOutcome.parsed;
              primarySideResult = frontParsed.isUnreadable
                ? {
                    side: primarySide,
                    status: 'UNREADABLE',
                    result: frontParsed.normalizedResult,
                    reason:
                      'The uploaded document image appears unreadable or blurry. Please upload a clearer, well-lit image showing all printed text.',
                    diagnostics: frontOutcome.diagnostics
                  }
                : {
                    side: primarySide,
                    status: 'EXTRACTED',
                    result: frontParsed.normalizedResult,
                    diagnostics: frontOutcome.diagnostics
                  };
            }
            if (frontOutcome.rawCapture) {
              attachNonEnumerableRawCapture(primarySideResult, frontOutcome.rawCapture);
            }
          } catch (err) {
            const code = err instanceof Error ? err.message : '';
            primarySideResult =
              code === 'OCR_TIMEOUT'
                ? {
                    side: primarySide,
                    status: 'FAILED',
                    result: null,
                    reason:
                      'Local OCR timed out while processing the document. Please try resubmitting clearer images.',
                    diagnostics: buildFallbackSideDiag(primarySide, 'FAILED', 'FAILED_TIMEOUT')
                  }
                : {
                    side: primarySide,
                    status: 'UNREADABLE',
                    result: null,
                    reason:
                      'The uploaded document image could not be decoded for OCR. Please upload a clearer JPEG, PNG, or WebP image.',
                    diagnostics: buildFallbackSideDiag(primarySide, 'UNREADABLE', 'UNREADABLE')
                  };
          }

          // Always scan a supplied back image independently — even when the primary image
          // already contains all core fields — so each field retains true source provenance
          // and Phase 6C can perform cross-image comparison on complete per-side results.
          let backSideResult: OcrSideExtractionResult | undefined;
          let backParsed: ParsedIdentityOcrOutput | null = null;

          if (hasBackImage) {
            if (
              !Buffer.isBuffer(params.backImage) ||
              params.backImage.length === 0 ||
              params.backImage.length > LOCAL_OCR_MAX_INPUT_BYTES
            ) {
              backSideResult = {
                side: 'back',
                status: 'UNREADABLE',
                result: null,
                reason:
                  'The uploaded back document image is invalid or exceeds the 5 MB limit. Please upload a valid, clear image.',
                diagnostics: buildFallbackSideDiag('back', 'UNREADABLE', 'UNREADABLE')
              };
            } else {
              try {
                const backOutcome = await runSideWithOptionalSecondary(
                  params.backImage,
                  'back'
                );
                if (!backOutcome.ok) {
                  backSideResult = {
                    side: 'back',
                    status: 'FAILED',
                    result: null,
                    reason:
                      backOutcome.code === 'OCR_TIMEOUT'
                        ? 'Local OCR timed out while processing the back document image. Please try resubmitting clearer images.'
                        : 'Local OCR processing failed while processing the back document image. Please try resubmitting clearer images.',
                    diagnostics: backOutcome.diagnostics
                  };
                } else {
                  backParsed = backOutcome.parsed;
                  backSideResult = backParsed.isUnreadable
                    ? {
                        side: 'back',
                        status: 'UNREADABLE',
                        result: backParsed.normalizedResult,
                        reason:
                          'The uploaded back document image appears unreadable or blurry. Please upload a clearer, well-lit image showing all printed text.',
                        diagnostics: backOutcome.diagnostics
                      }
                    : {
                        side: 'back',
                        status: 'EXTRACTED',
                        result: backParsed.normalizedResult,
                        diagnostics: backOutcome.diagnostics
                      };
                }
                if (backOutcome.rawCapture) {
                  attachNonEnumerableRawCapture(backSideResult, backOutcome.rawCapture);
                }
              } catch (err) {
                const code = err instanceof Error ? err.message : '';
                backSideResult =
                  code === 'OCR_TIMEOUT'
                    ? {
                        side: 'back',
                        status: 'FAILED',
                        result: null,
                        reason:
                          'Local OCR timed out while processing the back document image. Please try resubmitting clearer images.',
                        diagnostics: buildFallbackSideDiag('back', 'FAILED', 'FAILED_TIMEOUT')
                      }
                    : {
                        side: 'back',
                        status: 'UNREADABLE',
                        result: null,
                        reason:
                          'The uploaded back document image could not be decoded for OCR. Please upload a clearer JPEG, PNG, or WebP image.',
                        diagnostics: buildFallbackSideDiag('back', 'UNREADABLE', 'UNREADABLE')
                      };
              }
            }
          }

          const sides = backSideResult
            ? { primary: primarySideResult, back: backSideResult }
            : { primary: primarySideResult };

          const documentDiagnostics = buildDocumentDiagnostics({
            ocrProfileId:
              primarySideResult.diagnostics?.ocrProfileId ?? expectedProfileId,
            primaryLanguage: primaryLangCode,
            secondaryLanguage: secondaryLangCode,
            permanentExpiryAllowed,
            primarySide: primarySideResult.diagnostics,
            backSide: backSideResult?.diagnostics
          });

          const toNonExtractedResult = (
            sideResult: OcrSideExtractionResult,
            fallbackReason: string
          ): LocalOcrResult => {
            const reason = sideResult.reason ?? fallbackReason;
            if (sideResult.status === 'FAILED') {
              return { status: 'FAILED', reason, sides, diagnostics: documentDiagnostics };
            }
            if (sideResult.status === 'UNAVAILABLE') {
              return { status: 'UNAVAILABLE', reason, sides, diagnostics: documentDiagnostics };
            }
            return { status: 'UNREADABLE', reason, sides, diagnostics: documentDiagnostics };
          };

          // Never mask an unreadable or failed primary front/data page.
          if (primarySideResult.status !== 'EXTRACTED' || !frontParsed) {
            return toNonExtractedResult(
              primarySideResult,
              'The uploaded document image appears unreadable or blurry. Please upload a clearer, well-lit image showing all printed text.'
            );
          }

          // For required back images (NATIONAL_ID, DRIVERS_LICENSE), never silently ignore
          // a failed, unreadable, timed-out, or unavailable back scan.
          if (isBackRequired && backSideResult && backSideResult.status !== 'EXTRACTED') {
            return toNonExtractedResult(
              backSideResult,
              'The uploaded back document image could not be reliably read. Please upload a clearer image showing all printed text.'
            );
          }

          const usableBack =
            backSideResult?.status === 'EXTRACTED' && backParsed ? backParsed : null;
          const mergedFields = mergeOcrFields(
            frontParsed.fields,
            usableBack ? usableBack.fields : null
          );
          const mergedProvenance = mergeOcrProvenance(
            frontParsed.fields,
            frontParsed.provenance,
            usableBack ? usableBack.fields : null,
            usableBack ? usableBack.provenance : null
          );

          return {
            status: 'EXTRACTED',
            engine: LOCAL_OCR_ENGINE_NAME,
            fields: mergedFields,
            provenance: mergedProvenance,
            sides,
            diagnostics: documentDiagnostics
          };
        });
      } catch (err) {
        const fallbackDiagnostics = buildDocumentDiagnostics({
          ocrProfileId: expectedProfileId,
          primaryLanguage: primaryLangCode,
          secondaryLanguage: secondaryLangCode,
          permanentExpiryAllowed,
          fallbackSecondaryStatus: secondaryAssets ? 'FAILED_ERROR' : missingSecondaryStatus,
          fallbackFieldCode: 'MISSING'
        });
        if (err instanceof Error && err.message === 'OCR_QUEUE_FULL') {
          return {
            status: 'UNAVAILABLE',
            reason:
              'Local OCR service is temporarily busy. Please try resubmitting in a few moments.',
            diagnostics: fallbackDiagnostics
          };
        }
        return {
          status: 'FAILED',
          reason:
            'Local OCR processing failed. Please try resubmitting clearer document images.',
          diagnostics: fallbackDiagnostics
        };
      }
    }
  };
}

let defaultOcrExtractor: LocalOcrExtractor | null = null;

export function getDefaultLocalOcrExtractor(): LocalOcrExtractor {
  if (!defaultOcrExtractor) {
    defaultOcrExtractor = createLocalTesseractOcrExtractor();
  }
  return defaultOcrExtractor;
}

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
  isRemoteOrUnsupportedOcrPath,
  resolveUnifiedLocalLangDir,
  resolveVerifiedLanguagePlan,
  VERIFIED_OCR_LANGUAGES,
  type LocalLanguageSourceMap
} from './ocr/languagePackManager.ts';
import { parsePassportMrz } from './ocr/mrzParser.ts';
import {
  normalizeMixedScriptNumericText,
  normalizeUnicodeComparisonText,
  normalizeUnicodeDisplayText
} from './ocr/multilingualNormalizer.ts';
import type {
  ExtractedFieldProvenance,
  GlobalOcrExtractRequest,
  NormalizedIdentityOcrResult,
  OcrFieldSource,
  OcrImageSide,
  OcrMrzFormat,
  OcrSideExtractionResult
} from './ocr/types.ts';

export const LOCAL_OCR_ENGINE_NAME = 'tesseract.js-local';
export const LOCAL_OCR_SUPPORTED_LANGUAGES: readonly string[] = VERIFIED_OCR_LANGUAGES;
export const LOCAL_OCR_DEFAULT_MAX_CONCURRENCY = 2;
export const LOCAL_OCR_DEFAULT_MAX_QUEUE = 8;
export const LOCAL_OCR_DEFAULT_TIMEOUT_MS = 20_000;
export const LOCAL_OCR_MIN_READABLE_CHARS = 4;
export const LOCAL_OCR_MIN_READABLE_CONFIDENCE = 25;
export const LOCAL_OCR_MIN_FIELD_CONFIDENCE = 0.5;
export const LOCAL_OCR_MAX_INPUT_BYTES = IDENTITY_MAX_FILE_SIZE_BYTES;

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
  minFieldConfidence?: number;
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

export function parseOcrDateToIso(
  raw: string | null | undefined,
  kind: 'dob' | 'expiry'
): string | null {
  if (typeof raw !== 'string') return null;
  const text = normalizeMixedScriptNumericText(raw).toUpperCase().replace(/\s+/g, ' ').trim();
  if (!text) return null;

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

  return null;
}

// ICAO 9303 MRZ parsing (TD1, TD2, TD3) is delegated to ./ocr/mrzParser.ts.

// =============================================================================
// Structured Field Parser for Printed English Documents
// =============================================================================

const NAME_STOP_WORDS =
  /\b(FATHER|FATHER'S|HUSBAND|MOTHER|DATE|DOB|BIRTH|EXPIR|ISSUE|GENDER|SEX|COUNTRY|NATIONALITY|IDENTITY|CARD|PASSPORT|LICEN[CS]E|REPUBLIC|ISLAMIC|GOVERNMENT|SIGNATURE|ADDRESS|HOLDER|NUMBER|NO\b)\b/i;

const UNICODE_LETTER_REGEX = /\p{L}/gu;
const VALID_UNICODE_NAME_REGEX = /^[\p{L}\p{M}][\p{L}\p{M}\s'’\-]*[\p{L}\p{M}]$/u;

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
    .replace(/[|_:;,."`~^]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned.length < 2 || cleaned.length > 100) return null;
  if (!hasSufficientUnicodeLetters(cleaned)) return null;
  if (!VALID_UNICODE_NAME_REGEX.test(cleaned)) return null;
  if (NAME_STOP_WORDS.test(cleaned)) return null;
  return cleaned;
}

function getInlineValueAfterLabel(lines: readonly string[], labelRegex: RegExp): string | null {
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    const match = labelRegex.exec(line);
    if (!match) continue;
    const inline = line.slice(match.index + match[0].length).replace(/^[\s:;|\-.,]+/, '').trim();
    if (inline.length >= 2) {
      return inline;
    }
    if (i + 1 < lines.length) {
      const next = lines[i + 1].trim();
      if (next.length >= 2) {
        return next;
      }
    }
  }
  return null;
}

function extractDocumentNumberWithSource(
  documentType: IdentityDocumentType,
  text: string,
  lines: readonly string[]
): { value: string; source: Extract<OcrFieldSource, 'country_pattern' | 'labeled_text'> } | null {
  const normalizedText = normalizeMixedScriptNumericText(text);
  const normalizedLines = lines.map((line) => normalizeMixedScriptNumericText(line));

  if (documentType === 'NATIONAL_ID') {
    // Pakistani CNIC pattern: XXXXX-XXXXXXX-X
    const cnicMatch = /\b(\d{5})\s*-\s*(\d{7})\s*-\s*(\d)\b|\b(\d{5})(\d{7})(\d)\b/.exec(
      normalizedText
    );
    if (cnicMatch) {
      const p1 = cnicMatch[1] ?? cnicMatch[4];
      const p2 = cnicMatch[2] ?? cnicMatch[5];
      const p3 = cnicMatch[3] ?? cnicMatch[6];
      return { value: `${p1}-${p2}-${p3}`, source: 'country_pattern' };
    }
    const labeled = getInlineValueAfterLabel(
      normalizedLines,
      /\b(?:identity\s*(?:number|no\.?)|cnic\s*(?:number|no\.?)?|id\s*(?:number|no\.?)|document\s*(?:number|no\.?))/i
    );
    if (labeled) {
      const token = /([A-Z0-9][A-Z0-9-]{4,23})/i.exec(labeled);
      if (token && /\d{4,}/.test(token[1])) {
        return { value: token[1].toUpperCase(), source: 'labeled_text' };
      }
    }
    return null;
  }

  if (documentType === 'PASSPORT') {
    const labeled = getInlineValueAfterLabel(
      normalizedLines,
      /\b(?:passport\s*(?:number|no\.?)|document\s*(?:number|no\.?))/i
    );
    if (labeled) {
      const token = /([A-Z0-9]{5,20})/i.exec(labeled);
      if (token && /\d{3,}/.test(token[1])) {
        return { value: token[1].toUpperCase(), source: 'labeled_text' };
      }
    }
    return null;
  }

  // DRIVERS_LICENSE
  const labeled = getInlineValueAfterLabel(
    normalizedLines,
    /\b(?:licen[cs]e\s*(?:number|no\.?)|dl\s*(?:number|no\.?)|driving\s*licen[cs]e\s*(?:number|no\.?)|document\s*(?:number|no\.?))/i
  );
  if (labeled) {
    const token = /([A-Z0-9][A-Z0-9-]{3,23})/i.exec(labeled);
    if (token && /\d{2,}/.test(token[1])) {
      return { value: token[1].toUpperCase(), source: 'labeled_text' };
    }
  }
  return null;
}

function extractName(
  documentType: IdentityDocumentType,
  lines: readonly string[]
): string | null {
  // Filter out father/husband/mother lines before matching generic "Name"
  const safeLines = lines.filter(
    (line) => !/\b(father|husband|mother|guardian)\b/i.test(line)
  );

  // Explicit full/legal/holder name first
  const explicitVal = getInlineValueAfterLabel(
    safeLines,
    /\b(?:legal\s*full\s*name|full\s*name|holder\s*name|applicant\s*name|name)\b/i
  );
  if (explicitVal) {
    const cleaned = cleanExtractedName(explicitVal);
    if (cleaned) return cleaned;
  }

  if (documentType === 'PASSPORT') {
    const surnameRaw = getInlineValueAfterLabel(safeLines, /\b(?:surname|last\s*name)\b/i);
    const givenRaw = getInlineValueAfterLabel(safeLines, /\b(?:given\s*names?|first\s*name)\b/i);
    const surname = surnameRaw ? cleanExtractedName(surnameRaw) : null;
    const given = givenRaw ? cleanExtractedName(givenRaw) : null;
    if (given && surname) return `${given} ${surname}`;
    if (surname) return surname;
    if (given) return given;
  }

  return null;
}

function extractCountryWithSource(
  text: string,
  lines: readonly string[]
): { value: string; source: Extract<OcrFieldSource, 'country_pattern' | 'labeled_text'> } | null {
  const labeled = getInlineValueAfterLabel(
    lines,
    /\b(?:issuing\s*country|country\s*of\s*stay|country|nationality)\b/i
  );
  if (labeled) {
    const normalized = normalizeCountryCodeOrNull(labeled);
    if (normalized) return { value: normalized, source: 'labeled_text' };
  }

  const matched = findCountryInOcrText(text);
  return matched ? { value: matched, source: 'country_pattern' } : null;
}

function extractDateByLabel(
  lines: readonly string[],
  labelRegex: RegExp,
  kind: 'dob' | 'expiry'
): string | null {
  const val = getInlineValueAfterLabel(lines, labelRegex);
  if (val) {
    const parsed = parseOcrDateToIso(val, kind);
    if (parsed) return parsed;
  }
  return null;
}

export interface ParsedIdentityOcrOutput {
  fields: LocalOcrExtractedFields;
  provenance: NonNullable<NormalizedIdentityOcrResult['provenance']>;
  normalizedResult: NormalizedIdentityOcrResult;
  extractedFieldCount: number;
  isUnreadable: boolean;
  detectedMrzFormat: OcrMrzFormat | null;
  mrzStatus: 'VALID' | 'INVALID' | 'NOT_FOUND';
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
  checkDigitValidated?: boolean
): ExtractedFieldProvenance<T> {
  const entry: ExtractedFieldProvenance<T> = {
    value,
    source,
    confidence,
    side
  };
  if (checkDigitValidated !== undefined) {
    entry.checkDigitValidated = checkDigitValidated;
  }
  return entry;
}

/**
 * Pure structured parser converting raw Tesseract output into minimum
 * structured identity fields with per-field provenance. Never invents
 * missing fields, confidence scores, or validation results, and never
 * returns raw OCR text.
 */
export function parseIdentityOcrText(params: {
  documentType: IdentityDocumentType;
  rawText: string;
  confidencePercent: number; // Tesseract 0..100 scale
  minFieldConfidence?: number;
  referenceDate?: Date;
  side?: OcrImageSide;
}): ParsedIdentityOcrOutput {
  const side: OcrImageSide =
    params.side ?? (params.documentType === 'PASSPORT' ? 'data_page' : 'front');
  const minFieldConf = params.minFieldConfidence ?? LOCAL_OCR_MIN_FIELD_CONFIDENCE;
  const rawText = typeof params.rawText === 'string' ? params.rawText : '';
  const hasFiniteConfidence = Number.isFinite(params.confidencePercent);
  const confidencePercent = hasFiniteConfidence
    ? Math.max(0, Math.min(100, params.confidencePercent))
    : 0;
  const normalizedConfidence = Number((confidencePercent / 100).toFixed(3));
  const provenanceConfidence: number | null = hasFiniteConfidence ? normalizedConfidence : null;

  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  const alphaNumCount = rawText.replace(/[^\p{L}\p{N}]/gu, '').length;

  const makeEmptyResult = (
    unreadable: boolean,
    detectedMrzFormat: OcrMrzFormat | null,
    mrzStatus: 'VALID' | 'INVALID' | 'NOT_FOUND'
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
          confidence: provenanceConfidence
        },
        provenance: emptyProvenance,
        detectedMrzFormat: params.documentType === 'PASSPORT' ? detectedMrzFormat : undefined,
        mrzStatus: params.documentType === 'PASSPORT' ? mrzStatus : undefined,
        isUnreadable: unreadable
      },
      extractedFieldCount: 0,
      isUnreadable: unreadable,
      detectedMrzFormat,
      mrzStatus
    };
  };

  if (alphaNumCount < LOCAL_OCR_MIN_READABLE_CHARS) {
    return makeEmptyResult(true, null, 'NOT_FOUND');
  }

  let legalFullName = extractName(params.documentType, lines);
  let legalFullNameSource: OcrFieldSource | null = legalFullName ? 'labeled_text' : null;
  let surname: string | null = null;
  let givenNames: string | null = null;
  const docNumExtracted = extractDocumentNumberWithSource(params.documentType, rawText, lines);
  let documentNumber = docNumExtracted?.value ?? null;
  let documentNumberSource: OcrFieldSource | null = docNumExtracted?.source ?? null;
  let documentNumberCheckDigit: boolean | undefined;
  let dateOfBirth = extractDateByLabel(
    lines,
    /\b(?:date\s*of\s*birth|d\.?o\.?b\.?|birth\s*date|born)\b/i,
    'dob'
  );
  let dateOfBirthSource: OcrFieldSource | null = dateOfBirth ? 'labeled_text' : null;
  let dateOfBirthCheckDigit: boolean | undefined;
  let expiryDate = extractDateByLabel(
    lines,
    /\b(?:date\s*of\s*expiry|expiry\s*date|expiration\s*date|expires\s*on|valid\s*(?:thru|through|until|upto|up\s*to)|exp\.?\s*date|exp\.?)\b/i,
    'expiry'
  );
  let expiryDateSource: OcrFieldSource | null = expiryDate ? 'labeled_text' : null;
  let expiryDateCheckDigit: boolean | undefined;
  const countryExtracted = extractCountryWithSource(rawText, lines);
  let documentCountry = countryExtracted?.value ?? null;
  let documentCountrySource: OcrFieldSource | null = countryExtracted?.source ?? null;
  let nationality: string | null = null;
  let sex: 'M' | 'F' | 'X' | null = null;
  let mrzSource: Extract<OcrFieldSource, 'mrz_td1' | 'mrz_td2' | 'mrz_td3'> | null = null;
  let detectedMrzFormat: OcrMrzFormat | null = null;
  let mrzStatus: 'VALID' | 'INVALID' | 'NOT_FOUND' = 'NOT_FOUND';

  if (params.documentType === 'PASSPORT') {
    const mrz = parsePassportMrz(lines, { referenceDate: params.referenceDate });
    mrzStatus = mrz.status;
    if (mrz.status === 'VALID') {
      detectedMrzFormat = mrz.format;
      mrzSource = mrzFormatToFieldSource(mrz.format);
      // Prefer fully validated MRZ fields (all check digits + composite passed).
      // Only mark checkDigitValidated=true on fields directly covered by ICAO check digits.
      if (mrz.data.documentNumber !== null) {
        documentNumber = mrz.data.documentNumber;
        documentNumberSource = mrzSource;
        documentNumberCheckDigit = true;
      }
      if (mrz.data.dateOfBirth !== null) {
        dateOfBirth = mrz.data.dateOfBirth;
        dateOfBirthSource = mrzSource;
        dateOfBirthCheckDigit = true;
      }
      if (mrz.data.expiryDate !== null) {
        expiryDate = mrz.data.expiryDate;
        expiryDateSource = mrzSource;
        expiryDateCheckDigit = true;
      }
      if (mrz.data.issuingCountry !== null) {
        documentCountry = mrz.data.issuingCountry;
        documentCountrySource = mrzSource;
      }
      nationality = mrz.data.nationality;
      sex = mrz.data.sex;
      surname = mrz.data.surname;
      givenNames = mrz.data.givenNames;
      if (legalFullName === null && mrz.data.fullName !== null) {
        legalFullName = mrz.data.fullName;
        legalFullNameSource = mrzSource;
      }
    } else if (mrz.status === 'INVALID') {
      detectedMrzFormat = mrz.format;
      // Never trust or apply fields from an invalid/failed MRZ and never bypass confidence gate
    }
  }

  const rawFieldCount = [
    legalFullName,
    dateOfBirth,
    documentNumber,
    expiryDate,
    documentCountry
  ].filter((v) => v !== null && v !== undefined).length;

  // If confidence is critically low and no structured fields survived validation,
  // classify the document honestly as unreadable so Worker can re-upload a clearer image.
  if (rawFieldCount === 0 && confidencePercent < LOCAL_OCR_MIN_READABLE_CONFIDENCE) {
    return makeEmptyResult(true, detectedMrzFormat, mrzStatus);
  }

  // Only a fully validated MRZ (all check digits + composite passed) may bypass the
  // page-level Tesseract confidence threshold. Invalid MRZ never bypasses gating.
  const confidenceAccepted =
    normalizedConfidence >= minFieldConf || mrzStatus === 'VALID';

  if (!confidenceAccepted) {
    return makeEmptyResult(
      confidencePercent < LOCAL_OCR_MIN_READABLE_CONFIDENCE,
      detectedMrzFormat,
      mrzStatus
    );
  }

  const provenance: NonNullable<NormalizedIdentityOcrResult['provenance']> = {};
  if (legalFullName !== null && legalFullNameSource !== null) {
    provenance.legalFullName = makeFieldProvenance(
      legalFullName,
      legalFullNameSource,
      provenanceConfidence,
      side
    );
  }
  if (documentNumber !== null && documentNumberSource !== null) {
    provenance.documentNumber = makeFieldProvenance(
      documentNumber,
      documentNumberSource,
      provenanceConfidence,
      side,
      documentNumberCheckDigit
    );
  }
  if (dateOfBirth !== null && dateOfBirthSource !== null) {
    provenance.dateOfBirth = makeFieldProvenance(
      dateOfBirth,
      dateOfBirthSource,
      provenanceConfidence,
      side,
      dateOfBirthCheckDigit
    );
  }
  if (expiryDate !== null && expiryDateSource !== null) {
    provenance.expiryDate = makeFieldProvenance(
      expiryDate,
      expiryDateSource,
      provenanceConfidence,
      side,
      expiryDateCheckDigit
    );
  }
  if (documentCountry !== null && documentCountrySource !== null) {
    provenance.documentCountry = makeFieldProvenance(
      documentCountry,
      documentCountrySource,
      provenanceConfidence,
      side
    );
  }
  if (surname !== null && mrzSource !== null) {
    provenance.surname = makeFieldProvenance(surname, mrzSource, provenanceConfidence, side);
  }
  if (givenNames !== null && mrzSource !== null) {
    provenance.givenNames = makeFieldProvenance(givenNames, mrzSource, provenanceConfidence, side);
  }
  if (nationality !== null && mrzSource !== null) {
    provenance.nationality = makeFieldProvenance(nationality, mrzSource, provenanceConfidence, side);
  }
  if (sex !== null && mrzSource !== null) {
    provenance.sex = makeFieldProvenance(sex, mrzSource, provenanceConfidence, side);
  }

  const fields: LocalOcrExtractedFields = {
    legalFullName,
    dateOfBirth,
    documentNumber,
    expiryDate,
    documentCountry,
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
      documentNumber,
      expiryDate,
      documentCountry,
      confidence: provenanceConfidence,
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
    ...(params.documentType === 'PASSPORT'
      ? { detectedMrzFormat, mrzStatus }
      : {}),
    isUnreadable: false
  };

  return {
    fields,
    provenance,
    normalizedResult,
    extractedFieldCount: rawFieldCount,
    isUnreadable: false,
    detectedMrzFormat,
    mrzStatus
  };
}

// =============================================================================
// In-Memory Image Preprocessing & Bounded Concurrency Tesseract.js Adapter
// =============================================================================

async function preprocessImageForOcr(buffer: Buffer): Promise<Buffer> {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new Error('Empty image buffer.');
  }
  if (buffer.length > LOCAL_OCR_MAX_INPUT_BYTES) {
    throw new Error('Image exceeds maximum OCR size limit.');
  }

  const pipeline = sharp(buffer, {
    failOn: 'error',
    limitInputPixels: IDENTITY_MAX_IMAGE_PIXELS,
    animated: false
  }).rotate();

  const meta = await pipeline.metadata();
  const width = meta.width ?? 0;
  const height = meta.height ?? 0;
  if (width <= 0 || height <= 0) {
    throw new Error('Invalid image dimensions.');
  }

  let work = sharp(buffer, {
    failOn: 'error',
    limitInputPixels: IDENTITY_MAX_IMAGE_PIXELS,
    animated: false
  }).rotate();

  // Gently resize tiny or very large images strictly in memory for consistent OCR quality.
  if (width < 1000) {
    const targetWidth = Math.min(1600, Math.round(width * 2));
    work = work.resize({ width: targetWidth, withoutEnlargement: false });
  } else if (width > 2000) {
    work = work.resize({ width: 2000, withoutEnlargement: true });
  }

  return work.grayscale().normalise().sharpen().png().toBuffer();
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
  const merged: LocalOcrExtractedFields = {
    legalFullName: primary.legalFullName ?? secondary.legalFullName ?? null,
    dateOfBirth: primary.dateOfBirth ?? secondary.dateOfBirth ?? null,
    documentNumber: primary.documentNumber ?? secondary.documentNumber ?? null,
    expiryDate: primary.expiryDate ?? secondary.expiryDate ?? null,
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
    1000,
    Math.min(60_000, Math.floor(options.jobTimeoutMs ?? LOCAL_OCR_DEFAULT_TIMEOUT_MS))
  );
  const minFieldConfidence = options.minFieldConfidence ?? LOCAL_OCR_MIN_FIELD_CONFIDENCE;
  const semaphore = new BoundedSemaphore(maxConcurrency, maxQueueSize);

  const runSingleRecognition = async (
    imageBuffer: Buffer,
    assets: LocalOcrAssetStatus
  ): Promise<{ text: string; confidence: number }> => {
    const preprocessed = await preprocessImageForOcr(imageBuffer);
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

        await worker.setParameters({
          tessedit_pageseg_mode: PSM.AUTO,
          preserve_interword_spaces: '1'
        });

        const result = await worker.recognize(preprocessed);
        return {
          text: typeof result?.data?.text === 'string' ? result.data.text : '',
          confidence:
            typeof result?.data?.confidence === 'number' ? result.data.confidence : 0
        };
      })();

      const timeoutPromise = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          void terminateWorker();
          reject(new Error('OCR_TIMEOUT'));
        }, jobTimeoutMs);
      });

      return await Promise.race([workPromise, timeoutPromise]);
    } finally {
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
      const langDirResult = useExplicitLanguage
        ? resolveUnifiedLocalLangDir(
            options.language!.trim().toLowerCase(),
            sourceOptions
          )
        : resolveVerifiedLanguagePlan({
            documentType: params.documentType,
            documentCountry: params.documentCountry,
            options: sourceOptions
          }).primaryLangDir;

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

      if (
        !Buffer.isBuffer(params.frontOrDataPage) ||
        params.frontOrDataPage.length === 0 ||
        params.frontOrDataPage.length > LOCAL_OCR_MAX_INPUT_BYTES
      ) {
        return {
          status: 'UNREADABLE',
          reason:
            'The uploaded document image is invalid or exceeds the 5 MB limit. Please upload a valid, clear image.'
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
            const frontRec = await runSingleRecognition(params.frontOrDataPage, assets);
            frontParsed = parseIdentityOcrText({
              documentType: params.documentType,
              rawText: frontRec.text,
              confidencePercent: frontRec.confidence,
              minFieldConfidence,
              side: primarySide
            });
            primarySideResult = frontParsed.isUnreadable
              ? {
                  side: primarySide,
                  status: 'UNREADABLE',
                  result: frontParsed.normalizedResult,
                  reason:
                    'The uploaded document image appears unreadable or blurry. Please upload a clearer, well-lit image showing all printed text.'
                }
              : {
                  side: primarySide,
                  status: 'EXTRACTED',
                  result: frontParsed.normalizedResult
                };
          } catch (err) {
            const code = err instanceof Error ? err.message : '';
            primarySideResult =
              code === 'OCR_TIMEOUT'
                ? {
                    side: primarySide,
                    status: 'FAILED',
                    result: null,
                    reason:
                      'Local OCR timed out while processing the document. Please try resubmitting clearer images.'
                  }
                : {
                    side: primarySide,
                    status: 'UNREADABLE',
                    result: null,
                    reason:
                      'The uploaded document image could not be decoded for OCR. Please upload a clearer JPEG, PNG, or WebP image.'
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
                  'The uploaded back document image is invalid or exceeds the 5 MB limit. Please upload a valid, clear image.'
              };
            } else {
              try {
                const backRec = await runSingleRecognition(params.backImage, assets);
                backParsed = parseIdentityOcrText({
                  documentType: params.documentType,
                  rawText: backRec.text,
                  confidencePercent: backRec.confidence,
                  minFieldConfidence,
                  side: 'back'
                });
                backSideResult = backParsed.isUnreadable
                  ? {
                      side: 'back',
                      status: 'UNREADABLE',
                      result: backParsed.normalizedResult,
                      reason:
                        'The uploaded back document image appears unreadable or blurry. Please upload a clearer, well-lit image showing all printed text.'
                    }
                  : {
                      side: 'back',
                      status: 'EXTRACTED',
                      result: backParsed.normalizedResult
                    };
              } catch (err) {
                const code = err instanceof Error ? err.message : '';
                backSideResult =
                  code === 'OCR_TIMEOUT'
                    ? {
                        side: 'back',
                        status: 'FAILED',
                        result: null,
                        reason:
                          'Local OCR timed out while processing the back document image. Please try resubmitting clearer images.'
                      }
                    : {
                        side: 'back',
                        status: 'UNREADABLE',
                        result: null,
                        reason:
                          'The uploaded back document image could not be decoded for OCR. Please upload a clearer JPEG, PNG, or WebP image.'
                      };
              }
            }
          }

          const sides = backSideResult
            ? { primary: primarySideResult, back: backSideResult }
            : { primary: primarySideResult };

          const toNonExtractedResult = (
            sideResult: OcrSideExtractionResult,
            fallbackReason: string
          ): LocalOcrResult => {
            const reason = sideResult.reason ?? fallbackReason;
            if (sideResult.status === 'FAILED') {
              return { status: 'FAILED', reason, sides };
            }
            if (sideResult.status === 'UNAVAILABLE') {
              return { status: 'UNAVAILABLE', reason, sides };
            }
            return { status: 'UNREADABLE', reason, sides };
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
            sides
          };
        });
      } catch (err) {
        if (err instanceof Error && err.message === 'OCR_QUEUE_FULL') {
          return {
            status: 'UNAVAILABLE',
            reason:
              'Local OCR service is temporarily busy. Please try resubmitting in a few moments.'
          };
        }
        return {
          status: 'FAILED',
          reason:
            'Local OCR processing failed. Please try resubmitting clearer document images.'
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

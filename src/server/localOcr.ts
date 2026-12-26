import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import sharp from 'sharp';
import { createWorker, OEM, PSM } from 'tesseract.js';
import type { IdentityDocumentType } from '../shared/types.ts';
import { IDENTITY_MAX_FILE_SIZE_BYTES, IDENTITY_MAX_IMAGE_PIXELS } from './identityStorage.ts';
import type { LocalOcrExtractedFields, LocalOcrExtractor, LocalOcrResult } from './identityVerification.ts';

export const LOCAL_OCR_ENGINE_NAME = 'tesseract.js-local';
export const LOCAL_OCR_SUPPORTED_LANGUAGES = ['eng'] as const;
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
  gzip: boolean;
  reason?: string;
}

export interface LocalOcrOptions {
  language?: string;
  langPath?: string;
  workerPath?: string;
  coreDir?: string;
  gzip?: boolean;
  maxConcurrency?: number;
  maxQueueSize?: number;
  jobTimeoutMs?: number;
  minFieldConfidence?: number;
  env?: NodeJS.ProcessEnv;
}

function isRemoteOrUnsupportedScheme(rawPath: string): boolean {
  const trimmed = rawPath.trim().toLowerCase();
  return (
    trimmed.startsWith('http://') ||
    trimmed.startsWith('https://') ||
    trimmed.startsWith('ftp://') ||
    trimmed.startsWith('data:') ||
    trimmed.startsWith('blob:') ||
    trimmed.startsWith('file://') ||
    trimmed.startsWith('//')
  );
}

function isRegularNonEmptyFile(filePath: string): boolean {
  try {
    const stat = fs.statSync(filePath);
    return stat.isFile() && stat.size > 0;
  } catch {
    return false;
  }
}

/**
 * Resolves all Tesseract.js assets strictly on the local filesystem.
 * Never falls back to CDNs, HTTP URLs, or runtime downloads.
 */
export function resolveLocalOcrAssets(options: LocalOcrOptions = {}): LocalOcrAssetStatus {
  const env = options.env ?? process.env;
  const language = (options.language ?? 'eng').trim().toLowerCase();
  const gzip = options.gzip ?? true;

  if (!/^[a-z]{3}(?:_[a-z]+)?$/.test(language)) {
    return {
      available: false,
      workerPath: null,
      coreDir: null,
      langPath: null,
      language,
      gzip,
      reason: 'Invalid OCR language code configured; automated verification could not run.'
    };
  }

  let workerPath: string;
  try {
    if (options.workerPath !== undefined) {
      if (!options.workerPath.trim() || isRemoteOrUnsupportedScheme(options.workerPath)) {
        return {
          available: false,
          workerPath: null,
          coreDir: null,
          langPath: null,
          language,
          gzip,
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
      langPath: null,
      language,
      gzip,
      reason: 'Local Tesseract.js worker script is not installed; automated verification could not run.'
    };
  }

  if (!isRegularNonEmptyFile(workerPath)) {
    return {
      available: false,
      workerPath: null,
      coreDir: null,
      langPath: null,
      language,
      gzip,
      reason: 'Local Tesseract.js worker script is missing; automated verification could not run.'
    };
  }

  let coreDir: string;
  try {
    if (options.coreDir !== undefined) {
      if (!options.coreDir.trim() || isRemoteOrUnsupportedScheme(options.coreDir)) {
        return {
          available: false,
          workerPath,
          coreDir: null,
          langPath: null,
          language,
          gzip,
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
      langPath: null,
      language,
      gzip,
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
      langPath: null,
      language,
      gzip,
      reason: 'Local Tesseract.js WASM core binaries are missing; automated verification could not run.'
    };
  }

  let langPath: string;
  const rawLangPathOverride = options.langPath ?? env.IDENTITY_OCR_LANG_PATH;
  if (rawLangPathOverride !== undefined && rawLangPathOverride.trim() !== '') {
    if (isRemoteOrUnsupportedScheme(rawLangPathOverride)) {
      return {
        available: false,
        workerPath,
        coreDir,
        langPath: null,
        language,
        gzip,
        reason: 'Remote OCR language URLs are forbidden; local language data is required.'
      };
    }
    langPath = path.resolve(rawLangPathOverride.trim());
  } else if (language === 'eng') {
    try {
      const engPkgPath = requireFromHere.resolve('@tesseract.js-data/eng/package.json');
      langPath = path.join(path.dirname(engPkgPath), '4.0.0_best_int');
    } catch {
      return {
        available: false,
        workerPath,
        coreDir,
        langPath: null,
        language,
        gzip,
        reason: 'Local English OCR language data is not installed; automated verification could not run.'
      };
    }
  } else {
    return {
      available: false,
      workerPath,
      coreDir,
      langPath: null,
      language,
      gzip,
      reason: `Local OCR language data for "${language}" is not configured; automated verification could not run.`
    };
  }

  const trainedDataFile = path.join(langPath, `${language}.traineddata${gzip ? '.gz' : ''}`);
  if (!isRegularNonEmptyFile(trainedDataFile)) {
    return {
      available: false,
      workerPath,
      coreDir,
      langPath,
      language,
      gzip,
      reason: `Local OCR language file for "${language}" is missing; automated verification could not run.`
    };
  }

  return {
    available: true,
    workerPath,
    coreDir,
    langPath,
    language,
    gzip
  };
}

// =============================================================================
// Country & Date Normalization Helpers
// =============================================================================

const COUNTRY_NAME_TO_ISO2: Readonly<Record<string, string>> = {
  PK: 'PK',
  PAK: 'PK',
  PAKISTAN: 'PK',
  'ISLAMIC REPUBLIC OF PAKISTAN': 'PK',
  US: 'US',
  USA: 'US',
  'UNITED STATES': 'US',
  'UNITED STATES OF AMERICA': 'US',
  GB: 'GB',
  GBR: 'GB',
  UK: 'GB',
  'UNITED KINGDOM': 'GB',
  'GREAT BRITAIN': 'GB',
  IN: 'IN',
  IND: 'IN',
  INDIA: 'IN',
  'REPUBLIC OF INDIA': 'IN',
  CA: 'CA',
  CAN: 'CA',
  CANADA: 'CA',
  AU: 'AU',
  AUS: 'AU',
  AUSTRALIA: 'AU',
  AE: 'AE',
  ARE: 'AE',
  UAE: 'AE',
  'UNITED ARAB EMIRATES': 'AE',
  SA: 'SA',
  SAU: 'SA',
  'SAUDI ARABIA': 'SA',
  'KINGDOM OF SAUDI ARABIA': 'SA',
  DE: 'DE',
  DEU: 'DE',
  GERMANY: 'DE',
  FR: 'FR',
  FRA: 'FR',
  FRANCE: 'FR',
  BD: 'BD',
  BGD: 'BD',
  BANGLADESH: 'BD',
  TR: 'TR',
  TUR: 'TR',
  TURKEY: 'TR',
  TURKIYE: 'TR',
  MY: 'MY',
  MYS: 'MY',
  MALAYSIA: 'MY',
  PH: 'PH',
  PHL: 'PH',
  PHILIPPINES: 'PH',
  ID: 'ID',
  IDN: 'ID',
  INDONESIA: 'ID',
  EG: 'EG',
  EGY: 'EG',
  EGYPT: 'EG',
  NG: 'NG',
  NGA: 'NG',
  NIGERIA: 'NG'
};

export function normalizeCountryCodeOrName(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw
    .toUpperCase()
    .replace(/[^A-Z\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return null;
  if (COUNTRY_NAME_TO_ISO2[cleaned]) {
    return COUNTRY_NAME_TO_ISO2[cleaned];
  }
  for (const [label, iso] of Object.entries(COUNTRY_NAME_TO_ISO2)) {
    if (label.length >= 4 && cleaned.includes(label)) {
      return iso;
    }
  }
  return cleaned.length >= 2 && cleaned.length <= 40 ? cleaned : null;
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
  const text = raw.toUpperCase().replace(/\s+/g, ' ').trim();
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

// =============================================================================
// ICAO 9303 TD3 Passport MRZ Parser (Check-digit validated)
// =============================================================================

const MRZ_WEIGHTS = [7, 3, 1] as const;

function mrzCharValue(ch: string): number {
  if (ch >= '0' && ch <= '9') return ch.charCodeAt(0) - 48;
  if (ch >= 'A' && ch <= 'Z') return ch.charCodeAt(0) - 55;
  return 0;
}

function computeMrzCheckDigit(field: string): number {
  let sum = 0;
  for (let i = 0; i < field.length; i++) {
    sum += mrzCharValue(field[i]) * MRZ_WEIGHTS[i % 3];
  }
  return sum % 10;
}

function verifyMrzCheckDigit(field: string, checkChar: string): boolean {
  if (!/^[0-9]$/.test(checkChar)) return false;
  return computeMrzCheckDigit(field) === Number(checkChar);
}

function parseMrzDate(yyMmDd: string, kind: 'dob' | 'expiry'): string | null {
  if (!/^\d{6}$/.test(yyMmDd)) return null;
  const yy = Number(yyMmDd.slice(0, 2));
  const mm = Number(yyMmDd.slice(2, 4));
  const dd = Number(yyMmDd.slice(4, 6));
  const currentYy = new Date().getUTCFullYear() % 100;
  const year =
    kind === 'dob'
      ? yy > currentYy
        ? 1900 + yy
        : 2000 + yy
      : yy >= 70
        ? 1900 + yy
        : 2000 + yy;
  return formatIsoDate(year, mm, dd);
}

interface MrzParsedFields {
  legalFullName: string | null;
  documentNumber: string | null;
  dateOfBirth: string | null;
  expiryDate: string | null;
  documentCountry: string | null;
}

function parseTd3Mrz(lines: readonly string[]): MrzParsedFields | null {
  const candidates = lines
    .map((line) => line.toUpperCase().replace(/\s+/g, '').replace(/[^A-Z0-9<]/g, ''))
    .filter((line) => line.length >= 40 && line.length <= 46);

  for (let i = 0; i < candidates.length - 1; i++) {
    const l1 = candidates[i];
    const l2 = candidates[i + 1];
    if (!l1.startsWith('P<') && !l1.startsWith('P')) continue;
    if (l1.length < 44 || l2.length < 44) continue;

    const line1 = l1.slice(0, 44);
    const line2 = l2.slice(0, 44);

    const countryRaw = line1.slice(2, 5).replace(/</g, '');
    const namesBlock = line1.slice(5);
    const [surnameRaw, givenRaw = ''] = namesBlock.split('<<');
    const surname = (surnameRaw ?? '').replace(/<+/g, ' ').trim();
    const givenNames = givenRaw.replace(/<+/g, ' ').trim();
    const combinedName = [givenNames, surname].filter(Boolean).join(' ').trim();

    const docNumField = line2.slice(0, 9);
    const docNumCheck = line2[9];
    const dobField = line2.slice(13, 19);
    const dobCheck = line2[19];
    const expField = line2.slice(21, 27);
    const expCheck = line2[27];

    const docNumValid = verifyMrzCheckDigit(docNumField, docNumCheck);
    const dobValid = verifyMrzCheckDigit(dobField, dobCheck);
    const expValid = verifyMrzCheckDigit(expField, expCheck);

    if (!docNumValid && !dobValid && !expValid) continue;

    return {
      legalFullName: combinedName.length >= 2 ? combinedName : null,
      documentNumber: docNumValid ? docNumField.replace(/</g, '') || null : null,
      dateOfBirth: dobValid ? parseMrzDate(dobField, 'dob') : null,
      expiryDate: expValid ? parseMrzDate(expField, 'expiry') : null,
      documentCountry: normalizeCountryCodeOrName(countryRaw)
    };
  }

  return null;
}

// =============================================================================
// Structured Field Parser for Printed English Documents
// =============================================================================

const NAME_STOP_WORDS =
  /\b(FATHER|FATHER'S|HUSBAND|MOTHER|DATE|DOB|BIRTH|EXPIR|ISSUE|GENDER|SEX|COUNTRY|NATIONALITY|IDENTITY|CARD|PASSPORT|LICEN[CS]E|REPUBLIC|ISLAMIC|GOVERNMENT|SIGNATURE|ADDRESS|HOLDER|NUMBER|NO\b)\b/i;

function cleanExtractedName(raw: string): string | null {
  const cleaned = raw
    .replace(/[|_:;,."'`~^]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned.length < 2 || cleaned.length > 100) return null;
  if (!/^[A-Za-z][A-Za-z\s'-]*[A-Za-z]$/.test(cleaned)) return null;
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

function extractDocumentNumber(
  documentType: IdentityDocumentType,
  text: string,
  lines: readonly string[]
): string | null {
  if (documentType === 'NATIONAL_ID') {
    // Pakistani CNIC pattern: XXXXX-XXXXXXX-X
    const cnicMatch = /\b(\d{5})\s*[-\u2013\u2014]?\s*(\d{7})\s*[-\u2013\u2014]?\s*(\d)\b/.exec(
      text
    );
    if (cnicMatch) {
      return `${cnicMatch[1]}-${cnicMatch[2]}-${cnicMatch[3]}`;
    }
    const labeled = getInlineValueAfterLabel(
      lines,
      /\b(?:identity\s*(?:number|no\.?)|cnic\s*(?:number|no\.?)?|id\s*(?:number|no\.?)|document\s*(?:number|no\.?))/i
    );
    if (labeled) {
      const token = /([A-Z0-9][A-Z0-9-]{4,23})/i.exec(labeled);
      if (token && /\d{4,}/.test(token[1])) {
        return token[1].toUpperCase();
      }
    }
    return null;
  }

  if (documentType === 'PASSPORT') {
    const labeled = getInlineValueAfterLabel(
      lines,
      /\b(?:passport\s*(?:number|no\.?)|document\s*(?:number|no\.?))/i
    );
    if (labeled) {
      const token = /([A-Z0-9]{5,20})/i.exec(labeled);
      if (token && /\d{3,}/.test(token[1])) {
        return token[1].toUpperCase();
      }
    }
    return null;
  }

  // DRIVERS_LICENSE
  const labeled = getInlineValueAfterLabel(
    lines,
    /\b(?:licen[cs]e\s*(?:number|no\.?)|dl\s*(?:number|no\.?)|driving\s*licen[cs]e\s*(?:number|no\.?)|document\s*(?:number|no\.?))/i
  );
  if (labeled) {
    const token = /([A-Z0-9][A-Z0-9-]{3,23})/i.exec(labeled);
    if (token && /\d{2,}/.test(token[1])) {
      return token[1].toUpperCase();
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

function extractCountry(text: string, lines: readonly string[]): string | null {
  const labeled = getInlineValueAfterLabel(
    lines,
    /\b(?:issuing\s*country|country\s*of\s*stay|country|nationality)\b/i
  );
  if (labeled) {
    const normalized = normalizeCountryCodeOrName(labeled);
    if (normalized) return normalized;
  }

  const upper = text.toUpperCase();
  for (const [label, iso] of Object.entries(COUNTRY_NAME_TO_ISO2)) {
    if (label.length >= 6 && upper.includes(label)) {
      return iso;
    }
  }
  return null;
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
  extractedFieldCount: number;
  isUnreadable: boolean;
}

/**
 * Pure structured parser converting raw Tesseract output into minimum
 * structured identity fields. Never invents missing fields and never returns
 * raw OCR text.
 */
export function parseIdentityOcrText(params: {
  documentType: IdentityDocumentType;
  rawText: string;
  confidencePercent: number; // Tesseract 0..100 scale
  minFieldConfidence?: number;
}): ParsedIdentityOcrOutput {
  const minFieldConf = params.minFieldConfidence ?? LOCAL_OCR_MIN_FIELD_CONFIDENCE;
  const rawText = typeof params.rawText === 'string' ? params.rawText : '';
  const confidencePercent = Number.isFinite(params.confidencePercent)
    ? Math.max(0, Math.min(100, params.confidencePercent))
    : 0;
  const normalizedConfidence = Number((confidencePercent / 100).toFixed(3));

  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  const alphaNumCount = rawText.replace(/[^A-Za-z0-9]/g, '').length;

  if (alphaNumCount < LOCAL_OCR_MIN_READABLE_CHARS) {
    return {
      fields: {
        legalFullName: null,
        dateOfBirth: null,
        documentNumber: null,
        expiryDate: null,
        documentCountry: null,
        confidence: normalizedConfidence
      },
      extractedFieldCount: 0,
      isUnreadable: true
    };
  }

  let legalFullName = extractName(params.documentType, lines);
  let documentNumber = extractDocumentNumber(params.documentType, rawText, lines);
  let dateOfBirth = extractDateByLabel(
    lines,
    /\b(?:date\s*of\s*birth|d\.?o\.?b\.?|birth\s*date|born)\b/i,
    'dob'
  );
  let expiryDate = extractDateByLabel(
    lines,
    /\b(?:date\s*of\s*expiry|expiry\s*date|expiration\s*date|expires\s*on|valid\s*(?:thru|through|until|upto|up\s*to)|exp\.?\s*date|exp\.?)\b/i,
    'expiry'
  );
  let documentCountry = extractCountry(rawText, lines);

  if (params.documentType === 'PASSPORT') {
    const mrz = parseTd3Mrz(lines);
    if (mrz) {
      // Prefer check-digit validated MRZ fields when present
      documentNumber = mrz.documentNumber ?? documentNumber;
      dateOfBirth = mrz.dateOfBirth ?? dateOfBirth;
      expiryDate = mrz.expiryDate ?? expiryDate;
      documentCountry = mrz.documentCountry ?? documentCountry;
      legalFullName = legalFullName ?? mrz.legalFullName;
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
    return {
      fields: {
        legalFullName: null,
        dateOfBirth: null,
        documentNumber: null,
        expiryDate: null,
        documentCountry: null,
        confidence: normalizedConfidence
      },
      extractedFieldCount: 0,
      isUnreadable: true
    };
  }

  // If overall page confidence is below field threshold, do not treat uncertain
  // printed guesses as verified structured fields.
  const confidenceAccepted =
    normalizedConfidence >= minFieldConf ||
    (params.documentType === 'PASSPORT' && parseTd3Mrz(lines) !== null);

  if (!confidenceAccepted) {
    return {
      fields: {
        legalFullName: null,
        dateOfBirth: null,
        documentNumber: null,
        expiryDate: null,
        documentCountry: null,
        confidence: normalizedConfidence
      },
      extractedFieldCount: 0,
      isUnreadable: confidencePercent < LOCAL_OCR_MIN_READABLE_CONFIDENCE
    };
  }

  return {
    fields: {
      legalFullName,
      dateOfBirth,
      documentNumber,
      expiryDate,
      documentCountry,
      confidence: normalizedConfidence
    },
    extractedFieldCount: rawFieldCount,
    isUnreadable: false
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

function mergeOcrFields(
  primary: LocalOcrExtractedFields,
  secondary: LocalOcrExtractedFields | null
): LocalOcrExtractedFields {
  if (!secondary) return primary;
  return {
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
        worker = await createWorker(assets.language, OEM.LSTM_ONLY, {
          workerPath: assets.workerPath!,
          langPath: assets.langPath!,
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
    async extract(params: {
      documentType: IdentityDocumentType;
      frontOrDataPage: Buffer;
      backImage?: Buffer;
    }): Promise<LocalOcrResult> {
      const assets = resolveLocalOcrAssets(options);
      if (!assets.available) {
        return {
          status: 'UNAVAILABLE',
          reason:
            assets.reason ??
            'Local OCR engine or language data is unavailable; automated verification could not run.'
        };
      }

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

      try {
        return await semaphore.run(async () => {
          let frontRec: { text: string; confidence: number };
          try {
            frontRec = await runSingleRecognition(params.frontOrDataPage, assets);
          } catch (err) {
            const code = err instanceof Error ? err.message : '';
            if (code === 'OCR_TIMEOUT') {
              return {
                status: 'FAILED',
                reason:
                  'Local OCR timed out while processing the document. Please try resubmitting clearer images.'
              };
            }
            return {
              status: 'UNREADABLE',
              reason:
                'The uploaded document image could not be decoded for OCR. Please upload a clearer JPEG, PNG, or WebP image.'
            };
          }

          const frontParsed = parseIdentityOcrText({
            documentType: params.documentType,
            rawText: frontRec.text,
            confidencePercent: frontRec.confidence,
            minFieldConfidence
          });

          let mergedFields = frontParsed.fields;
          let isUnreadable = frontParsed.isUnreadable;

          // If primary page was readable but missed useful fields (e.g. expiry date
          // printed on the reverse side of a CNIC/Driver's License), run local OCR on it too.
          // Never let a readable back image mask an unreadable primary front/data page.
          const needsBackScan =
            !isUnreadable &&
            Boolean(params.backImage) &&
            Buffer.isBuffer(params.backImage) &&
            params.backImage.length > 0 &&
            params.backImage.length <= LOCAL_OCR_MAX_INPUT_BYTES &&
            (!mergedFields.expiryDate ||
              !mergedFields.documentNumber ||
              !mergedFields.legalFullName ||
              !mergedFields.dateOfBirth ||
              !mergedFields.documentCountry);

          if (needsBackScan && params.backImage) {
            try {
              const backRec = await runSingleRecognition(params.backImage, assets);
              const backParsed = parseIdentityOcrText({
                documentType: params.documentType,
                rawText: backRec.text,
                confidencePercent: backRec.confidence,
                minFieldConfidence
              });
              if (!backParsed.isUnreadable) {
                mergedFields = mergeOcrFields(mergedFields, backParsed.fields);
              }
            } catch {
              // Ignore back-image OCR error; preserve primary page result
            }
          }

          if (isUnreadable) {
            return {
              status: 'UNREADABLE',
              reason:
                'The uploaded document image appears unreadable or blurry. Please upload a clearer, well-lit image showing all printed text.'
            };
          }

          return {
            status: 'EXTRACTED',
            engine: LOCAL_OCR_ENGINE_NAME,
            fields: mergedFields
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

import { normalizeCountryCodeOrNull } from './countryRegistry.ts';
import type { OcrMrzFormat } from './types.ts';

/**
 * ICAO Doc 9303 Machine Readable Zone (MRZ) parser for TD1, TD2, and TD3.
 * Country-independent, strictly local, and check-digit validated.
 *
 * Security & privacy invariants:
 * - Never returns or logs raw MRZ lines or raw OCR text.
 * - Never silently mutates alphanumeric document numbers, names, or country codes.
 * - Keeps calendar date parsing separate from expiry policy evaluation.
 * - MRZ validation alone never proves government authenticity, ownership, face match, or liveness.
 */

export const MRZ_WEIGHTS = [7, 3, 1] as const;

export const MRZ_FORMAT_SPECS: Readonly<
  Record<OcrMrzFormat, { readonly lines: number; readonly length: number }>
> = {
  TD1: { lines: 3, length: 30 },
  TD2: { lines: 2, length: 36 },
  TD3: { lines: 2, length: 44 }
};

export const MRZ_ALLOWED_CHARS_REGEX = /^[A-Z0-9<]+$/;
const MRZ_NAME_CHARS_REGEX = /^[A-Z<]+$/;
const MRZ_COUNTRY_CHARS_REGEX = /^[A-Z<]{3}$/;
const MRZ_SEX_CHARS = new Set(['M', 'F', 'X', '<']);

/**
 * Explicit ICAO Doc 9303 Part 3 country codes that are shorter than 3 characters
 * and do not match ISO-3166-1 alpha-3 directly.
 */
export const ICAO_SPECIAL_COUNTRY_CODES: Readonly<Record<string, string>> = {
  D: 'DE' // Germany uses "D<<" in ICAO MRZ
};

/**
 * Cautious OCR substitution map applied ONLY to strictly numeric-only positions
 * (DOB digits, expiry digits, and numeric check digits) — NEVER to document numbers,
 * names, or country codes — and accepted ONLY when the composite check digit also passes.
 */
const NUMERIC_SLOT_OCR_SUBSTITUTIONS: Readonly<Record<string, string>> = {
  O: '0',
  Q: '0',
  D: '0',
  I: '1',
  L: '1',
  Z: '2',
  S: '5',
  G: '6',
  B: '8'
};

export type MrzSex = 'M' | 'F' | 'X' | null;

export type MrzParseStatus = 'VALID' | 'INVALID' | 'NOT_FOUND';

export type MrzFailureCode =
  | 'INVALID_LINE_LENGTH'
  | 'INVALID_CHARACTERS'
  | 'INVALID_DOCUMENT_CODE'
  | 'INVALID_NAME'
  | 'INVALID_SEX'
  | 'INVALID_COUNTRY_CODE'
  | 'INVALID_DATE'
  | 'AMBIGUOUS_DATE'
  | 'CHECK_DIGIT_FAILED';

export interface MrzCheckDigitResults {
  documentNumber: boolean;
  dateOfBirth: boolean;
  expiryDate: boolean;
  optionalData: boolean | null; // null when format has no dedicated optional data check digit (TD1, TD2)
  composite: boolean;
}

export interface MrzDateParseResult {
  ok: boolean;
  isoDate: string | null;
  reason?: 'INVALID_FORMAT' | 'INVALID_CALENDAR_DATE' | 'AMBIGUOUS_CENTURY';
  policy?: 'DOB_PAST_100Y_WINDOW' | 'EXPIRY_SYMMETRIC_WINDOW';
}

export interface MrzParsedData {
  format: OcrMrzFormat;
  documentCode: string;
  surname: string | null;
  givenNames: string | null;
  fullName: string | null;
  documentNumber: string | null;
  issuingCountry: string | null; // Canonical ISO-3166-1 alpha-2 when recognized
  nationality: string | null; // Canonical ISO-3166-1 alpha-2 when recognized
  dateOfBirth: string | null; // YYYY-MM-DD
  sex: MrzSex;
  expiryDate: string | null; // YYYY-MM-DD
  checkDigits: MrzCheckDigitResults;
  allCheckDigitsValid: boolean;
  ocrSubstitutionsApplied: boolean;
  ocrSubstitutionCount: number;
}

export type MrzParseResult =
  | { status: 'VALID'; format: OcrMrzFormat; data: MrzParsedData }
  | {
      status: 'INVALID';
      format: OcrMrzFormat;
      errors: readonly MrzFailureCode[];
      checkDigits?: MrzCheckDigitResults;
    }
  | { status: 'NOT_FOUND' };

export interface MrzParseOptions {
  /** Reference date used for deterministic YYMMDD century resolution (defaults to current UTC date). */
  referenceDate?: Date;
}

/**
 * Deterministic century-resolution policy boundary for expiry dates.
 * Years farther than ±45 years from referenceDate are treated as ambiguous
 * (e.g., in 2026, accepts 1982..2070; rejects wrap-around YY values 71..81)
 * instead of silently guessing the wrong century.
 */
const EXPIRY_UNAMBIGUOUS_HALF_WINDOW_YEARS = 45;

export function mrzCharValue(ch: string): number {
  if (ch >= '0' && ch <= '9') return ch.charCodeAt(0) - 48;
  if (ch >= 'A' && ch <= 'Z') return ch.charCodeAt(0) - 55;
  if (ch === '<') return 0;
  return -1;
}

export function computeMrzCheckDigit(field: string): number {
  let sum = 0;
  for (let i = 0; i < field.length; i++) {
    const val = mrzCharValue(field[i]);
    if (val < 0) {
      throw new Error('INVALID_MRZ_CHARACTER');
    }
    sum += val * MRZ_WEIGHTS[i % 3];
  }
  return sum % 10;
}

export function verifyMrzCheckDigit(field: string, checkChar: string): boolean {
  if (!/^[0-9]$/.test(checkChar)) return false;
  if (!MRZ_ALLOWED_CHARS_REGEX.test(field)) return false;
  return computeMrzCheckDigit(field) === Number(checkChar);
}

/**
 * Resolves a 3-character ICAO MRZ country/nationality code to canonical ISO-3166-1 alpha-2.
 */
export function normalizeMrzCountryCode(raw3: string): string | null {
  if (!MRZ_COUNTRY_CHARS_REGEX.test(raw3)) return null;
  const cleaned = raw3.replace(/</g, '');
  if (!cleaned) return null;
  if (cleaned in ICAO_SPECIAL_COUNTRY_CODES) {
    return ICAO_SPECIAL_COUNTRY_CODES[cleaned];
  }
  return normalizeCountryCodeOrNull(cleaned);
}

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return false;
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  );
}

function formatIso(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/**
 * Parses an ICAO MRZ YYMMDD date safely without mixing expiry policy into parsing.
 *
 * Documented deterministic century-resolution policy:
 * - `dob`: resolves within the 100-year window ending at `referenceDate`
 *   (cannot resolve to a future date; if `yy === refYy` and MM-DD is after today, uses 1900 + yy).
 * - `expiry`: resolves to the century nearest `referenceDate` (sliding ±50-year window).
 *   Rejects dates in the ambiguous wrap-around edge (|year - refYear| >= 45) rather than guessing.
 * - Rejects `000000`, non-digit input, invalid months, and impossible calendar days (e.g., Feb 30, non-leap Feb 29).
 */
export function parseMrzDate(
  yyMmDd: string,
  kind: 'dob' | 'expiry',
  referenceDate: Date = new Date()
): MrzDateParseResult {
  if (typeof yyMmDd !== 'string' || !/^\d{6}$/.test(yyMmDd) || yyMmDd === '000000') {
    return { ok: false, isoDate: null, reason: 'INVALID_FORMAT' };
  }

  const yy = Number(yyMmDd.slice(0, 2));
  const mm = Number(yyMmDd.slice(2, 4));
  const dd = Number(yyMmDd.slice(4, 6));
  if (mm < 1 || mm > 12 || dd < 1 || dd > 31) {
    return { ok: false, isoDate: null, reason: 'INVALID_CALENDAR_DATE' };
  }

  const refYear = referenceDate.getUTCFullYear();
  const refMonth = referenceDate.getUTCMonth() + 1;
  const refDay = referenceDate.getUTCDate();
  const refCenturyBase = Math.floor(refYear / 100) * 100;
  const refYy = refYear % 100;

  if (kind === 'dob') {
    let year = yy > refYy ? refCenturyBase - 100 + yy : refCenturyBase + yy;
    if (
      year === refYear &&
      (mm > refMonth || (mm === refMonth && dd > refDay))
    ) {
      year -= 100;
    }
    if (!isValidCalendarDate(year, mm, dd)) {
      return { ok: false, isoDate: null, reason: 'INVALID_CALENDAR_DATE' };
    }
    return {
      ok: true,
      isoDate: formatIso(year, mm, dd),
      policy: 'DOB_PAST_100Y_WINDOW'
    };
  }

  // Expiry: choose the century candidate closest to refYear
  const candidates = [refCenturyBase - 100 + yy, refCenturyBase + yy, refCenturyBase + 100 + yy];
  candidates.sort((a, b) => Math.abs(a - refYear) - Math.abs(b - refYear));
  const chosenYear = candidates[0];

  if (Math.abs(chosenYear - refYear) >= EXPIRY_UNAMBIGUOUS_HALF_WINDOW_YEARS) {
    return {
      ok: false,
      isoDate: null,
      reason: 'AMBIGUOUS_CENTURY',
      policy: 'EXPIRY_SYMMETRIC_WINDOW'
    };
  }
  if (!isValidCalendarDate(chosenYear, mm, dd)) {
    return { ok: false, isoDate: null, reason: 'INVALID_CALENDAR_DATE' };
  }
  return {
    ok: true,
    isoDate: formatIso(chosenYear, mm, dd),
    policy: 'EXPIRY_SYMMETRIC_WINDOW'
  };
}

export function parseMrzNameField(rawName: string): {
  surname: string | null;
  givenNames: string | null;
  fullName: string | null;
  valid: boolean;
} {
  if (!MRZ_NAME_CHARS_REGEX.test(rawName)) {
    return { surname: null, givenNames: null, fullName: null, valid: false };
  }
  const trimmed = rawName.replace(/<+$/g, '');
  if (!trimmed) {
    return { surname: null, givenNames: null, fullName: null, valid: false };
  }

  const sepIdx = trimmed.indexOf('<<');
  const surnameRaw = sepIdx >= 0 ? trimmed.slice(0, sepIdx) : trimmed;
  const givenRaw = sepIdx >= 0 ? trimmed.slice(sepIdx + 2) : '';

  const surname = surnameRaw.replace(/<+/g, ' ').replace(/\s+/g, ' ').trim() || null;
  const givenNames = givenRaw.replace(/<+/g, ' ').replace(/\s+/g, ' ').trim() || null;
  const fullName = [givenNames, surname].filter(Boolean).join(' ').trim() || null;

  if (!fullName || fullName.replace(/[^A-Z]/g, '').length < 2) {
    return { surname, givenNames, fullName: null, valid: false };
  }
  return { surname, givenNames, fullName, valid: true };
}

function normalizeCandidateLine(raw: string): string {
  return raw.toUpperCase().replace(/\s+/g, '');
}

function looksLikeMrzBlock(lines: readonly string[], format: OcrMrzFormat): boolean {
  const l1 = lines[0];
  const hasFillerRun = lines.some((l) => l.includes('<<'));
  const startsWithMrzDocCode = /^[A-Z][A-Z0-9<]/.test(l1);
  if (format === 'TD3') {
    return l1.startsWith('P') && (hasFillerRun || /^[A-Z]{3}/.test(l1.slice(2, 5)));
  }
  return startsWithMrzDocCode && hasFillerRun;
}

function mapNumericOcrField(field: string): { value: string; count: number; ok: boolean } {
  let out = '';
  let count = 0;
  for (const ch of field) {
    if (ch >= '0' && ch <= '9') {
      out += ch;
      continue;
    }
    const mapped = NUMERIC_SLOT_OCR_SUBSTITUTIONS[ch];
    if (!mapped) {
      return { value: field, count: 0, ok: false };
    }
    out += mapped;
    count += 1;
  }
  return { value: out, count, ok: true };
}

function mapSexChar(ch: string): { value: MrzSex; valid: boolean } {
  if (!MRZ_SEX_CHARS.has(ch)) return { value: null, valid: false };
  if (ch === '<') return { value: null, valid: true };
  return { value: ch as 'M' | 'F' | 'X', valid: true };
}

function parseOptionalCheckDigit(optionalData: string, checkChar: string): boolean {
  if (/^<+$/.test(optionalData) && (checkChar === '<' || checkChar === '0')) {
    return true;
  }
  return verifyMrzCheckDigit(optionalData, checkChar);
}

interface RawParsedBlock {
  format: OcrMrzFormat;
  documentCode: string;
  issuingCountryRaw: string;
  nationalityRaw: string;
  nameRaw: string;
  docNumberRaw: string;
  docNumberValue: string;
  docNumberCheck: string;
  dobRaw: string;
  dobCheck: string;
  sexRaw: string;
  expiryRaw: string;
  expiryCheck: string;
  optionalDataForCheck: string | null;
  optionalDataCheck: string | null;
  compositeData: string;
  compositeCheck: string;
  extendedDocNumberInvalid?: boolean;
}

function extractTd1Block(line1: string, line2: string, line3: string): RawParsedBlock {
  let docNumberValue = line1.slice(5, 14).replace(/<+$/g, '');
  let docNumberRaw = line1.slice(5, 14);
  let docNumberCheck = line1[14];
  let extendedDocNumberInvalid = false;

  // ICAO Doc 9303 Part 5 extended document number (> 9 chars): position 14 is '<'
  if (line1[14] === '<') {
    const ext = line1.slice(15, 30);
    const firstFiller = ext.indexOf('<');
    const extSegment = firstFiller >= 0 ? ext.slice(0, firstFiller) : ext;
    if (extSegment.length >= 2) {
      const extData = extSegment.slice(0, -1);
      const extCheck = extSegment[extSegment.length - 1];
      docNumberRaw = `${line1.slice(5, 14)}${extData}`;
      docNumberValue = docNumberRaw.replace(/</g, '');
      docNumberCheck = extCheck;
    } else if (extSegment.length === 1) {
      extendedDocNumberInvalid = true;
    }
  }

  return {
    format: 'TD1',
    documentCode: line1.slice(0, 2),
    issuingCountryRaw: line1.slice(2, 5),
    nationalityRaw: line2.slice(15, 18),
    nameRaw: line3,
    docNumberRaw,
    docNumberValue,
    docNumberCheck,
    dobRaw: line2.slice(0, 6),
    dobCheck: line2[6],
    sexRaw: line2[7],
    expiryRaw: line2.slice(8, 14),
    expiryCheck: line2[14],
    optionalDataForCheck: null,
    optionalDataCheck: null,
    compositeData: line1.slice(5, 30) + line2.slice(0, 7) + line2.slice(8, 15) + line2.slice(18, 29),
    compositeCheck: line2[29],
    extendedDocNumberInvalid
  };
}

function extractTd2Block(line1: string, line2: string): RawParsedBlock {
  return {
    format: 'TD2',
    documentCode: line1.slice(0, 2),
    issuingCountryRaw: line1.slice(2, 5),
    nationalityRaw: line2.slice(10, 13),
    nameRaw: line1.slice(5, 36),
    docNumberRaw: line2.slice(0, 9),
    docNumberValue: line2.slice(0, 9).replace(/<+$/g, ''),
    docNumberCheck: line2[9],
    dobRaw: line2.slice(13, 19),
    dobCheck: line2[19],
    sexRaw: line2[20],
    expiryRaw: line2.slice(21, 27),
    expiryCheck: line2[27],
    optionalDataForCheck: null,
    optionalDataCheck: null,
    compositeData: line2.slice(0, 10) + line2.slice(13, 20) + line2.slice(21, 35),
    compositeCheck: line2[35]
  };
}

function extractTd3Block(line1: string, line2: string): RawParsedBlock {
  return {
    format: 'TD3',
    documentCode: line1.slice(0, 2),
    issuingCountryRaw: line1.slice(2, 5),
    nationalityRaw: line2.slice(10, 13),
    nameRaw: line1.slice(5, 44),
    docNumberRaw: line2.slice(0, 9),
    docNumberValue: line2.slice(0, 9).replace(/<+$/g, ''),
    docNumberCheck: line2[9],
    dobRaw: line2.slice(13, 19),
    dobCheck: line2[19],
    sexRaw: line2[20],
    expiryRaw: line2.slice(21, 27),
    expiryCheck: line2[27],
    optionalDataForCheck: line2.slice(28, 42),
    optionalDataCheck: line2[42],
    compositeData: line2.slice(0, 10) + line2.slice(13, 20) + line2.slice(21, 43),
    compositeCheck: line2[43]
  };
}

function evaluateMrzBlock(
  lines: readonly string[],
  format: OcrMrzFormat,
  referenceDate: Date,
  allowNumericOcrSubstitution: boolean
): { result: MrzParseResult; substitutionCount: number } {
  const spec = MRZ_FORMAT_SPECS[format];
  if (lines.length !== spec.lines || lines.some((l) => l.length !== spec.length)) {
    return {
      result: { status: 'INVALID', format, errors: ['INVALID_LINE_LENGTH'] },
      substitutionCount: 0
    };
  }

  if (lines.some((l) => !MRZ_ALLOWED_CHARS_REGEX.test(l))) {
    return {
      result: { status: 'INVALID', format, errors: ['INVALID_CHARACTERS'] },
      substitutionCount: 0
    };
  }

  let workingLines = [...lines];
  let substitutionCount = 0;

  // Cautious substitution: apply ONLY to strictly numeric-only positions,
  // and ONLY accept the result if ALL applicable check digits (including composite) pass.
  if (allowNumericOcrSubstitution) {
    if (format === 'TD1') {
      const l1 = workingLines[0].split('');
      const l2 = workingLines[1].split('');
      const applySlot = (arr: string[], start: number, end: number): boolean => {
        const mapped = mapNumericOcrField(arr.slice(start, end).join(''));
        if (!mapped.ok) return false;
        for (let i = 0; i < mapped.value.length; i++) arr[start + i] = mapped.value[i];
        substitutionCount += mapped.count;
        return true;
      };
      // Only map fixed numeric check digit at l1[14] when not an extended doc number marker '<'
      const docCheckOk = l1[14] === '<' ? true : applySlot(l1, 14, 15);
      const dobOk = applySlot(l2, 0, 7);
      const expOk = applySlot(l2, 8, 15);
      const compOk = applySlot(l2, 29, 30);
      if (!docCheckOk || !dobOk || !expOk || !compOk || substitutionCount === 0) {
        return {
          result: { status: 'INVALID', format, errors: ['CHECK_DIGIT_FAILED'] },
          substitutionCount: 0
        };
      }
      workingLines = [l1.join(''), l2.join(''), workingLines[2]];
    } else if (format === 'TD2') {
      const l2 = workingLines[1].split('');
      const applySlot = (arr: string[], start: number, end: number): boolean => {
        const mapped = mapNumericOcrField(arr.slice(start, end).join(''));
        if (!mapped.ok) return false;
        for (let i = 0; i < mapped.value.length; i++) arr[start + i] = mapped.value[i];
        substitutionCount += mapped.count;
        return true;
      };
      const ok =
        applySlot(l2, 9, 10) &&
        applySlot(l2, 13, 20) &&
        applySlot(l2, 21, 28) &&
        applySlot(l2, 35, 36);
      if (!ok || substitutionCount === 0) {
        return {
          result: { status: 'INVALID', format, errors: ['CHECK_DIGIT_FAILED'] },
          substitutionCount: 0
        };
      }
      workingLines = [workingLines[0], l2.join('')];
    } else {
      // TD3
      const l2 = workingLines[1].split('');
      const applySlot = (arr: string[], start: number, end: number): boolean => {
        const mapped = mapNumericOcrField(arr.slice(start, end).join(''));
        if (!mapped.ok) return false;
        for (let i = 0; i < mapped.value.length; i++) arr[start + i] = mapped.value[i];
        substitutionCount += mapped.count;
        return true;
      };
      const optCheckOk = l2[42] === '<' && /^<+$/.test(l2.slice(28, 42).join(''))
        ? true
        : applySlot(l2, 42, 43);
      const ok =
        applySlot(l2, 9, 10) &&
        applySlot(l2, 13, 20) &&
        applySlot(l2, 21, 28) &&
        optCheckOk &&
        applySlot(l2, 43, 44);
      if (!ok || substitutionCount === 0) {
        return {
          result: { status: 'INVALID', format, errors: ['CHECK_DIGIT_FAILED'] },
          substitutionCount: 0
        };
      }
      workingLines = [workingLines[0], l2.join('')];
    }
  }

  const block =
    format === 'TD1'
      ? extractTd1Block(workingLines[0], workingLines[1], workingLines[2])
      : format === 'TD2'
        ? extractTd2Block(workingLines[0], workingLines[1])
        : extractTd3Block(workingLines[0], workingLines[1]);

  const errors: MrzFailureCode[] = [];

  // Document code validation
  const validDocCode =
    format === 'TD3'
      ? /^P[A-Z<]$/.test(block.documentCode)
      : /^[A-Z][A-Z0-9<]$/.test(block.documentCode);
  if (!validDocCode) {
    errors.push('INVALID_DOCUMENT_CODE');
  }

  // Country & nationality structure validation (must be valid 3-char ICAO alpha/< field)
  const issuingCountryValidChars = MRZ_COUNTRY_CHARS_REGEX.test(block.issuingCountryRaw);
  const nationalityValidChars = MRZ_COUNTRY_CHARS_REGEX.test(block.nationalityRaw);
  const issuingCountry = issuingCountryValidChars
    ? normalizeMrzCountryCode(block.issuingCountryRaw)
    : null;
  const nationality = nationalityValidChars
    ? normalizeMrzCountryCode(block.nationalityRaw)
    : null;
  if (!issuingCountryValidChars || !nationalityValidChars) {
    errors.push('INVALID_COUNTRY_CODE');
  }

  // Name validation
  const parsedName = parseMrzNameField(block.nameRaw);
  if (!parsedName.valid) {
    errors.push('INVALID_NAME');
  }

  // Sex marker validation
  const sexParsed = mapSexChar(block.sexRaw);
  if (!sexParsed.valid) {
    errors.push('INVALID_SEX');
  }

  // Check digit validation
  const docNumCheckValid =
    !block.extendedDocNumberInvalid &&
    block.docNumberValue.length > 0 &&
    verifyMrzCheckDigit(block.docNumberRaw, block.docNumberCheck);
  const dobCheckValid = verifyMrzCheckDigit(block.dobRaw, block.dobCheck);
  const expCheckValid = verifyMrzCheckDigit(block.expiryRaw, block.expiryCheck);
  const optionalCheckValid =
    block.optionalDataForCheck !== null && block.optionalDataCheck !== null
      ? parseOptionalCheckDigit(block.optionalDataForCheck, block.optionalDataCheck)
      : null;
  const compositeCheckValid = verifyMrzCheckDigit(block.compositeData, block.compositeCheck);

  const checkDigits: MrzCheckDigitResults = {
    documentNumber: docNumCheckValid,
    dateOfBirth: dobCheckValid,
    expiryDate: expCheckValid,
    optionalData: optionalCheckValid,
    composite: compositeCheckValid
  };

  const allCheckDigitsValid =
    docNumCheckValid &&
    dobCheckValid &&
    expCheckValid &&
    (optionalCheckValid === null || optionalCheckValid) &&
    compositeCheckValid;

  if (!allCheckDigitsValid) {
    errors.push('CHECK_DIGIT_FAILED');
  }

  // Date parsing (separate from expiry policy check)
  const dobParsed = parseMrzDate(block.dobRaw, 'dob', referenceDate);
  const expParsed = parseMrzDate(block.expiryRaw, 'expiry', referenceDate);
  if (!dobParsed.ok) {
    errors.push(dobParsed.reason === 'AMBIGUOUS_CENTURY' ? 'AMBIGUOUS_DATE' : 'INVALID_DATE');
  }
  if (!expParsed.ok) {
    errors.push(expParsed.reason === 'AMBIGUOUS_CENTURY' ? 'AMBIGUOUS_DATE' : 'INVALID_DATE');
  }

  if (errors.length > 0) {
    return {
      result: {
        status: 'INVALID',
        format,
        errors: Array.from(new Set(errors)),
        checkDigits
      },
      substitutionCount
    };
  }

  return {
    result: {
      status: 'VALID',
      format,
      data: {
        format,
        documentCode: block.documentCode,
        surname: parsedName.surname,
        givenNames: parsedName.givenNames,
        fullName: parsedName.fullName,
        documentNumber: block.docNumberValue || null,
        issuingCountry,
        nationality,
        dateOfBirth: dobParsed.isoDate,
        sex: sexParsed.value,
        expiryDate: expParsed.isoDate,
        checkDigits,
        allCheckDigitsValid: true,
        ocrSubstitutionsApplied: substitutionCount > 0,
        ocrSubstitutionCount: substitutionCount
      }
    },
    substitutionCount
  };
}

interface MrzBlockCandidate {
  format: OcrMrzFormat;
  lines: string[];
}

function collectCandidateBlocks(rawLines: readonly string[]): MrzBlockCandidate[] {
  const normalized = rawLines.map(normalizeCandidateLine).filter((l) => l.length > 0);
  const candidates: MrzBlockCandidate[] = [];

  for (let i = 0; i < normalized.length; i++) {
    const l = normalized[i];
    if (l.length === 44 && i + 1 < normalized.length && normalized[i + 1].length === 44) {
      candidates.push({ format: 'TD3', lines: [l, normalized[i + 1]] });
    } else if (l.length === 36 && i + 1 < normalized.length && normalized[i + 1].length === 36) {
      candidates.push({ format: 'TD2', lines: [l, normalized[i + 1]] });
    } else if (
      l.length === 30 &&
      i + 2 < normalized.length &&
      normalized[i + 1].length === 30 &&
      normalized[i + 2].length === 30
    ) {
      candidates.push({ format: 'TD1', lines: [l, normalized[i + 1], normalized[i + 2]] });
    }
  }

  return candidates;
}

/**
 * Detects an ICAO 9303 MRZ format (TD1, TD2, or TD3) from OCR text lines
 * ONLY when a structurally valid MRZ block passes validation and check digits.
 */
export function detectMrzFormat(
  rawLines: readonly string[],
  options: MrzParseOptions = {}
): OcrMrzFormat | null {
  const parsed = parsePassportMrz(rawLines, options);
  return parsed.status === 'VALID' ? parsed.format : null;
}

/**
 * Parses and strictly validates an ICAO 9303 Passport MRZ block (TD1, TD2, or TD3).
 *
 * Processing order:
 * 1. Find exact-length adjacent candidate blocks (2×44 TD3, 2×36 TD2, 3×30 TD1).
 * 2. Attempt strict unmodified parsing first.
 * 3. Only if strict parsing fails solely on check-digit/numeric-slot errors, try
 *    cautious numeric-only OCR substitutions (never modifying document numbers,
 *    names, or country codes) and accept ONLY if composite + all check digits pass.
 * 4. If an MRZ-like block exists with invalid lengths/characters/check digits/dates,
 *    return status 'INVALID' rather than silently accepting or discarding it.
 */
export function parsePassportMrz(
  rawLines: readonly string[],
  options: MrzParseOptions = {}
): MrzParseResult {
  const referenceDate = options.referenceDate ?? new Date();
  const candidates = collectCandidateBlocks(rawLines);
  let firstInvalid: Extract<MrzParseResult, { status: 'INVALID' }> | null = null;

  for (const candidate of candidates) {
    // Skip ordinary non-MRZ text blocks that coincidentally share line lengths
    if (!looksLikeMrzBlock(candidate.lines, candidate.format)) {
      continue;
    }

    const strictAttempt = evaluateMrzBlock(candidate.lines, candidate.format, referenceDate, false);
    if (strictAttempt.result.status === 'VALID') {
      return strictAttempt.result;
    }
    if (strictAttempt.result.status !== 'INVALID') {
      continue;
    }

    // Attempt cautious numeric-only substitution ONLY when characters & structure were clean
    const strictInvalid = strictAttempt.result;
    const eligibleForSubstitution =
      !strictInvalid.errors.includes('INVALID_LINE_LENGTH') &&
      !strictInvalid.errors.includes('INVALID_CHARACTERS') &&
      !strictInvalid.errors.includes('INVALID_DOCUMENT_CODE') &&
      !strictInvalid.errors.includes('INVALID_COUNTRY_CODE') &&
      !strictInvalid.errors.includes('INVALID_NAME') &&
      !strictInvalid.errors.includes('INVALID_SEX');

    if (eligibleForSubstitution) {
      const recoveryAttempt = evaluateMrzBlock(
        candidate.lines,
        candidate.format,
        referenceDate,
        true
      );
      if (recoveryAttempt.result.status === 'VALID') {
        return recoveryAttempt.result;
      }
    }

    if (!firstInvalid) {
      firstInvalid = strictInvalid;
    }
  }

  if (firstInvalid) {
    return firstInvalid;
  }

  // Detect near-miss MRZ line lengths (e.g., 43/45, 35/37, 29/31) that clearly look like MRZ
  const normalized = rawLines.map(normalizeCandidateLine).filter((l) => l.length > 0);
  for (let i = 0; i < normalized.length; i++) {
    const l = normalized[i];
    const next1 = i + 1 < normalized.length ? normalized[i + 1] : null;
    const next2 = i + 2 < normalized.length ? normalized[i + 2] : null;

    if (
      l.startsWith('P') &&
      l.includes('<<') &&
      l.length >= 38 &&
      l.length <= 48 &&
      (l.length !== 44 || (next1 !== null && next1.length >= 38 && next1.length <= 48 && next1.length !== 44))
    ) {
      return { status: 'INVALID', format: 'TD3', errors: ['INVALID_LINE_LENGTH'] };
    }
    if (
      /^[A-Z][A-Z0-9<]/.test(l) &&
      l.includes('<<') &&
      l.length >= 33 &&
      l.length <= 39 &&
      next1 !== null &&
      next1.length >= 33 &&
      next1.length <= 39 &&
      (l.length !== 36 || next1.length !== 36)
    ) {
      return { status: 'INVALID', format: 'TD2', errors: ['INVALID_LINE_LENGTH'] };
    }
    if (
      /^[A-Z][A-Z0-9<]/.test(l) &&
      next1 !== null &&
      next2 !== null &&
      (l.includes('<<') || next2.includes('<<')) &&
      l.length >= 26 &&
      l.length <= 33 &&
      next1.length >= 26 &&
      next1.length <= 33 &&
      next2.length >= 26 &&
      next2.length <= 33 &&
      (l.length !== 30 || next1.length !== 30 || next2.length !== 30)
    ) {
      return { status: 'INVALID', format: 'TD1', errors: ['INVALID_LINE_LENGTH'] };
    }
  }

  return { status: 'NOT_FOUND' };
}

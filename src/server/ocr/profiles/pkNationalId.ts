import { normalizeCountryCodeOrNull } from '../countryRegistry.ts';
import {
  normalizeMixedScriptNumericText,
  normalizeUrduForLabelMatch,
  stripUrduLabelBoundaryPunctuation
} from '../multilingualNormalizer.ts';
import type { CountryDocumentProfileConfig, OcrFieldSource } from '../types.ts';

/**
 * Shared candidate structure produced by modular country/document profiles.
 * Retains raw line/span metadata so Phase 7B word-level confidence scoring and
 * multi-candidate conflict detection work identically across all profiles.
 */
export interface ProfileFieldCandidate {
  value: string;
  source: OcrFieldSource;
  rawLineText: string;
  rawValueSpan: string;
  lineIndex: number;
  afterCharIndex: number;
}

export interface ProfileFieldExtractionHelpers {
  parseDateToIso(raw: string | null | undefined, kind: 'dob' | 'expiry'): string | null;
  cleanName(raw: string): string | null;
}

export interface ProfileFieldExtractionInput {
  rawText: string;
  lines: readonly string[];
  helpers: ProfileFieldExtractionHelpers;
}

export interface ProfileFieldExtractionOutput {
  documentNumbers: ProfileFieldCandidate[];
  fullNames: ProfileFieldCandidate[];
  datesOfBirth: ProfileFieldCandidate[];
  issueDates: ProfileFieldCandidate[];
  expiryDates: ProfileFieldCandidate[];
  countries: ProfileFieldCandidate[];
  /** Explicit lifetime/permanent validity marker candidates (validated for confidence & conflicts by caller). */
  lifetimeMarkers: ProfileFieldCandidate[];
}

export const PK_NATIONAL_ID_PROFILE_ID = 'pk-national-id-cnic';

export const PK_NATIONAL_ID_PROFILE_CONFIG: CountryDocumentProfileConfig = {
  countryIso2: 'PK',
  documentType: 'NATIONAL_ID',
  displayName: 'Pakistan National ID / CNIC',
  dateOrder: 'DMY',
  expiryPolicy: 'OPTIONAL_WHEN_PERMANENT',
  ocrLanguages: ['eng', 'urd'],
  supportsMrz: [],
  documentNumberPatterns: [
    /\b\d{5}\s*-\s*\d{7}\s*-\s*\d\b/,
    /\b\d{13}\b/
  ],
  permanentKeywords: [
    'LIFETIME',
    'LIFETIME VALIDITY',
    'VALID FOR LIFETIME',
    'NO EXPIRY',
    'تاحیات',
    'تا حیات',
    'لائف ٹائم'
  ],
  labels: {
    fullName: [
      /\b(?:legal\s*full\s*name|full\s*name|card\s*holder(?:'s|s)?\s*(?:name|narne|nane)|holder(?:'s|s)?\s*(?:name|narne|nane)|applicant(?:'s|s)?\s*(?:name|narne|nane)|name|narne|nane)\b/i,
      /(?<=^|[\s:;|\-.,\u060C\u061B\u06D4\u061F“”"()[\]])(?:مکمل\s*نام|قانونی\s*نام|[کك]ارڈ\s*ہولڈر\s*[کك]ا\s*نام|شناخت\s*[کك]نندہ\s*[کك]ا\s*نام|حامل\s*[کك]ارڈ\s*[کك]ا\s*نام|نام)(?=$|[\s:;|\-.,\u060C\u061B\u06D4\u061F“”"()[\]])/
    ],
    dateOfBirth: [
      /\b(?:[db0to]ate\s*(?:of|0f|ot)\s*(?:birth|girth)|of\s*birth|d\.?\s*o\.?\s*b\.?|birth\s*date|born)\b/i,
      /(?<=^|[\s:;|\-.,\u060C\u061B\u06D4\u061F“”"()[\]])(?:تاریخ\s*(?:پیدائش|ولادت)|(?:پیدائش|ولادت)\s*[کك][یي]\s*تاریخ)(?=$|[\s:;|\-.,\u060C\u061B\u06D4\u061F“”"()[\]])/
    ],
    documentNumber: [
      /\b(?:(?:identity|1dentity|ldentity|mdentity|entity)\s*(?:number|no\.?|num\.?|novbe|nipher)|cnic\s*(?:number|no\.?)?|nic\s*(?:number|no\.?)|id\s*(?:number|no\.?)|document\s*(?:number|no\.?))\b/i,
      /(?<=^|[\s:;|\-.,\u060C\u061B\u06D4\u061F“”"()[\]])(?:(?:قومی\s*)?شناختی\s*(?:[کك]ارڈ\s*)?نمبر|[کك]ارڈ\s*نمبر)(?=$|[\s:;|\-.,\u060C\u061B\u06D4\u061F“”"()[\]])/
    ],
    expiryDate: [
      /\b(?:[db0to]ate\s*(?:of|0f|ot)\s*expir(?:y|ation)|expiry\s*date|expiration\s*date|valid\s*(?:until|upto|up\s*to|thru|through)|validity|exp\.?\s*date|exp\.?)\b/i,
      /(?<=^|[\s:;|\-.,\u060C\u061B\u06D4\u061F“”"()[\]])(?:تاریخ\s*(?:تنسیخ|میعاد|ختم)|(?:تنسیخ|میعاد(?:\s*ختم\s*ہونے)?)\s*[کك][یي]\s*تاریخ|میعاد(?:\s*اختتام)?|آخری\s*تاریخ)(?=$|[\s:;|\-.,\u060C\u061B\u06D4\u061F“”"()[\]])/
    ],
    country: [
      /\b(?:(?:country|coimiry|codnry)\s*(?:of|0f|ot)\s*stay|issuing\s*country|country|nationality)\b/i,
      /(?<=^|[\s:;|\-.,\u060C\u061B\u06D4\u061F“”"()[\]])(?:ملک\s*(?:قیام)?|جاری\s*[کك]نندہ\s*ملک|قومیت)(?=$|[\s:;|\-.,\u060C\u061B\u06D4\u061F“”"()[\]])/
    ]
  },
  parserImplemented: true
};

const CNIC_DIGIT_CONFUSABLES = 'OoQIl|SB';

function correctCnicDigitConfusables(segment: string): { value: string; correctedCount: number } {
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

type PkFieldSlot =
  | 'name'
  | 'fatherName'
  | 'gender'
  | 'country'
  | 'documentNumber'
  | 'dob'
  | 'issueDate'
  | 'expiryDate';

interface LabelMatch {
  slot: PkFieldSlot;
  start: number;
  end: number;
  text: string;
}

const U_PRE = '(?<=^|[\\s:;|\\-.,\\u060C\\u061B\\u06D4\\u061F\\u201C\\u201D"()\\[\\]])';
const U_POST = '(?=$|[\\s:;|\\-.,\\u060C\\u061B\\u06D4\\u061F\\u201C\\u201D"()\\[\\]])';

const PK_LABEL_PATTERNS: ReadonlyArray<{ slot: PkFieldSlot; regex: RegExp }> = [
  // Relative/guardian name labels MUST precede plain name labels so they never leak into holder name.
  { slot: 'fatherName', regex: /\b(?:father(?:'s|s)?\s*(?:name|narne|nane)|husband(?:'s|s)?\s*(?:name|narne|nane)|mother(?:'s|s)?\s*(?:name|narne|nane)|guardian(?:'s|s)?\s*(?:name|narne|nane))\b/gi },
  { slot: 'fatherName', regex: new RegExp(`${U_PRE}(?:(?:والد|شوہر|والدہ|سرپرست)\\s*(?:[کك]ا|[کك][یي])?\\s*نام|نام\\s*(?:والد|شوہر|والدہ|سرپرست))${U_POST}`, 'g') },
  { slot: 'documentNumber', regex: /\b(?:(?:identity|1dentity|ldentity|mdentity|entity)\s*(?:number|no\.?|num\.?|novbe|nipher)|cnic\s*(?:number|no\.?)?|nic\s*(?:number|no\.?)|id\s*(?:number|no\.?)|document\s*(?:number|no\.?))\b/gi },
  { slot: 'documentNumber', regex: new RegExp(`${U_PRE}(?:(?:قومی\\s*)?شناختی\\s*(?:[کك]ارڈ\\s*)?نمبر|[کك]ارڈ\\s*نمبر)${U_POST}`, 'g') },
  { slot: 'dob', regex: /\b(?:[db0to]ate\s*(?:of|0f|ot)\s*(?:birth|girth)|of\s*birth|d\.?\s*o\.?\s*b\.?|birth\s*date|born)\b/gi },
  { slot: 'dob', regex: new RegExp(`${U_PRE}(?:تاریخ\\s*(?:پیدائش|ولادت)|(?:پیدائش|ولادت)\\s*[کك][یي]\\s*تاریخ)${U_POST}`, 'g') },
  { slot: 'issueDate', regex: /\b(?:[db0to]ate\s*(?:of|0f|ot)\s*(?:issue|1ssue|lssue)|issue\s*date|issued\s*on|d\.?\s*o\.?\s*i\.?)\b/gi },
  { slot: 'issueDate', regex: new RegExp(`${U_PRE}(?:تاریخ\\s*(?:اجراء|اجرا|جاری)|(?:اجراء|اجرا)\\s*[کك][یي]\\s*تاریخ)${U_POST}`, 'g') },
  { slot: 'expiryDate', regex: /\b(?:[db0to]ate\s*(?:of|0f|ot)\s*expir(?:y|ation)|expiry\s*date|expiration\s*date|valid\s*(?:until|upto|up\s*to|thru|through)|validity|exp\.?\s*date|exp\.?)\b/gi },
  { slot: 'expiryDate', regex: new RegExp(`${U_PRE}(?:تاریخ\\s*(?:تنسیخ|میعاد|ختم)|(?:تنسیخ|میعاد(?:\\s*ختم\\s*ہونے)?)\\s*[کك][یي]\\s*تاریخ|میعاد(?:\\s*اختتام)?|آخری\\s*تاریخ)${U_POST}`, 'g') },
  { slot: 'country', regex: /\b(?:(?:country|coimiry|codnry)\s*(?:of|0f|ot)\s*stay|issuing\s*country|country|nationality)\b/gi },
  { slot: 'country', regex: new RegExp(`${U_PRE}(?:ملک\\s*قیام|جاری\\s*[کك]نندہ\\s*ملک|ملک|قومیت)${U_POST}`, 'g') },
  { slot: 'gender', regex: /\b(?:gender|sex)\b/gi },
  { slot: 'gender', regex: new RegExp(`${U_PRE}جنس${U_POST}`, 'g') },
  { slot: 'name', regex: /\b(?:legal\s*full\s*name|full\s*name|card\s*holder(?:'s|s)?\s*(?:name|narne|nane)|holder(?:'s|s)?\s*(?:name|narne|nane)|applicant(?:'s|s)?\s*(?:name|narne|nane)|name|narne|nane)\b/gi },
  { slot: 'name', regex: new RegExp(`${U_PRE}(?:مکمل\\s*نام|قانونی\\s*نام|[کك]ارڈ\\s*ہولڈر\\s*[کك]ا\\s*نام|شناخت\\s*[کك]نندہ\\s*[کك]ا\\s*نام|حامل\\s*[کك]ارڈ\\s*[کك]ا\\s*نام|نام)${U_POST}`, 'g') }
];

const BIDI_OR_NOISE_MARK_REGEX = /[\u200E\u200F\u202A-\u202E\u2066-\u2069\uFEFF\u0640\u0610-\u061A\u064B-\u0652\u0656-\u065F\u0670\u06D6-\u06ED]/;
const UNICODE_SPACE_CHAR_REGEX = /[\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000]/;
const UNICODE_DASH_CHAR_REGEX = /[\u2010-\u2015\u2212\uFE58\uFE63\uFF0D]/;

/**
 * Produces a label-matching view of a line that strips invisible bidi control wrappers,
 * optional Arabic/Urdu harakat (such as izafat kasra in "تاریخِ پیدائش"), and tatweel,
 * and folds unambiguous Arabic/Urdu codepoint equivalents (أ/إ/ٱ->ا, ك->ک, ي/ى->ی) while
 * maintaining exact UTF-16 start/end index maps back into the original unmodified line.
 * Preserves ZWNJ (U+200C), Maddah (U+0653), Hamza (U+0654/U+0655), and logical RTL order.
 */
function buildMappedLabelMatchView(line: string): {
  text: string;
  origStart: number[];
  origEnd: number[];
} {
  let text = '';
  const origStart: number[] = [];
  const origEnd: number[] = [];

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (BIDI_OR_NOISE_MARK_REGEX.test(ch)) {
      continue;
    }
    let mapped = ch;
    if (ch === '\u0623' || ch === '\u0625' || ch === '\u0671') {
      mapped = '\u0627';
    } else if (ch === '\u0643') {
      mapped = '\u06A9';
    } else if (ch === '\u064A' || ch === '\u0649') {
      mapped = '\u06CC';
    } else if (UNICODE_SPACE_CHAR_REGEX.test(ch)) {
      mapped = ' ';
    } else if (UNICODE_DASH_CHAR_REGEX.test(ch)) {
      mapped = '-';
    }
    text += mapped;
    origStart.push(i);
    origEnd.push(i + 1);
  }

  return { text, origStart, origEnd };
}

function findOrderedLabelMatches(line: string): LabelMatch[] {
  const view = buildMappedLabelMatchView(line);
  if (!view.text) return [];
  const matches: LabelMatch[] = [];
  for (const { slot, regex } of PK_LABEL_PATTERNS) {
    const r = new RegExp(regex.source, regex.flags);
    let m: RegExpExecArray | null;
    while ((m = r.exec(view.text)) !== null) {
      if (m[0].length === 0) continue;
      const start = view.origStart[m.index];
      const end = view.origEnd[m.index + m[0].length - 1];
      const overlaps = matches.some((existing) => start < existing.end && end > existing.start);
      if (!overlaps) {
        matches.push({ slot, start, end, text: line.slice(start, end) });
      }
    }
  }
  matches.sort((a, b) => a.start - b.start);
  return matches;
}

function cleanLabelValueSlice(raw: string): string {
  return stripUrduLabelBoundaryPunctuation(raw);
}

function isStrictLifetimeMarker(raw: string): boolean {
  const cleanedEn = raw
    .toUpperCase()
    .replace(/[^A-Z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (
    cleanedEn &&
    /^(?:LIFETIME|LIFE\s*TIME|LIFETIME\s+VALIDITY|LIFE\s*TIME\s+VALIDITY|VALID\s+(?:FOR\s+)?LIFETIME|VALID\s+(?:FOR\s+)?LIFE\s*TIME|NO\s+EXPIRY|NO\s+EXPIRATION)$/.test(
      cleanedEn
    )
  ) {
    return true;
  }
  const cleanedUr = normalizeUrduForLabelMatch(raw)
    .replace(/[:;|\-.,\u060C\u061B\u06D4]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleanedUr) return false;
  return /^(?:تاحیات|تا حیات|تاحیات میعاد|تا حیات میعاد|تاحیات کارآمد|لائف ٹائم|بغیر میعاد)$/.test(
    cleanedUr
  );
}

function extractInlineLifetimePhrase(line: string): string | null {
  const m = /\b(?:lifetime\s+validity|life\s*time\s+validity|valid\s+(?:for\s+)?(?:lifetime|life\s*time))\b/i.exec(
    line
  );
  if (m) return m[0];
  const urNorm = normalizeUrduForLabelMatch(line);
  const urMatch = new RegExp(
    `${U_PRE}(?:تاحیات\\s+میعاد|تا\\s+حیات\\s+میعاد|تاحیات\\s+کارآمد|لائف\\s+ٹائم)${U_POST}`
  ).exec(urNorm);
  return urMatch ? urMatch[0] : null;
}

/**
 * Narrowly scoped Pakistani CNIC normalizer for exact 13-digit CNIC values.
 * Accepts dashed (`XXXXX-XXXXXXX-X`) or compact (`XXXXXXXXXXXXX`) formats and
 * applies at most 2 digit-confusable substitutions (`O/o/Q -> 0`, `I/l/| -> 1`,
 * `S -> 5`, `B -> 8`). Returns canonical `XXXXX-XXXXXXX-X` or null for invalid,
 * non-13-digit, alphanumeric, or overly noisy strings.
 */
export function normalizePakistanCnicNumber(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const normalized = normalizeMixedScriptNumericText(raw).trim();
  if (!normalized) return null;

  const dashedMatch = new RegExp(
    `^([\\d${CNIC_DIGIT_CONFUSABLES}]{5})\\s*-\\s*([\\d${CNIC_DIGIT_CONFUSABLES}]{7})\\s*-\\s*([\\d${CNIC_DIGIT_CONFUSABLES}])$`
  ).exec(normalized);
  if (dashedMatch) {
    const joined = `${dashedMatch[1]}${dashedMatch[2]}${dashedMatch[3]}`;
    const { value: corrected, correctedCount } = correctCnicDigitConfusables(joined);
    if (correctedCount <= 2 && /^\d{13}$/.test(corrected)) {
      return `${corrected.slice(0, 5)}-${corrected.slice(5, 12)}-${corrected.slice(12)}`;
    }
    return null;
  }

  const compactMatch = /^(\d{5})(\d{7})(\d)$/.exec(normalized);
  if (compactMatch) {
    return `${compactMatch[1]}-${compactMatch[2]}-${compactMatch[3]}`;
  }

  return null;
}

export interface PakistanCnicTokenInspection {
  rawToken: string;
  normalized: string | null;
  status: 'VALID' | 'AMBIGUOUS_SYMBOL' | 'INVALID';
  reason: 'OK' | 'TOO_MANY_CONFUSABLES' | 'AMBIGUOUS_OCR_SYMBOL' | 'INVALID_LENGTH_OR_FORMAT';
}

const AMBIGUOUS_CNIC_SYMBOL_REGEX = /[%§?*~#@$!&]/;

/**
 * Classifies a CNIC-shaped OCR token without ever guessing ambiguous symbols or
 * inventing missing digits. Preserves the original token for diagnostics/internal use.
 *
 * - Accepts exact 13-digit values or at most 2 narrow 1-to-1 confusables (O/o/Q->0,
 *   I/l/|->1, S->5, B->8).
 * - Rejects ambiguous symbols like '%' (e.g. "38403-93463%-1" or "38403-93463%6-1")
 *   because Pakistani CNICs have no checksum and '%' has no deterministic digit mapping.
 */
export function inspectPakistanCnicToken(raw: string | null | undefined): PakistanCnicTokenInspection {
  const rawToken = typeof raw === 'string' ? raw.trim() : '';
  if (!rawToken) {
    return {
      rawToken,
      normalized: null,
      status: 'INVALID',
      reason: 'INVALID_LENGTH_OR_FORMAT'
    };
  }
  const normalized = normalizePakistanCnicNumber(rawToken);
  if (normalized) {
    return { rawToken, normalized, status: 'VALID', reason: 'OK' };
  }
  const mixedNorm = normalizeMixedScriptNumericText(rawToken).trim();
  if (
    /^\s*[\dA-Za-z|%§?*~#@$!&]{4,7}\s*-\s*[\dA-Za-z|%§?*~#@$!&]{5,9}\s*-\s*[\dA-Za-z|%§?*~#@$!&]{1,2}\s*$/.test(
      mixedNorm
    ) &&
    AMBIGUOUS_CNIC_SYMBOL_REGEX.test(mixedNorm)
  ) {
    return {
      rawToken,
      normalized: null,
      status: 'AMBIGUOUS_SYMBOL',
      reason: 'AMBIGUOUS_OCR_SYMBOL'
    };
  }
  const dashedAny = new RegExp(
    `^([\\d${CNIC_DIGIT_CONFUSABLES}]{5})\\s*-\\s*([\\d${CNIC_DIGIT_CONFUSABLES}]{7})\\s*-\\s*([\\d${CNIC_DIGIT_CONFUSABLES}])$`
  ).exec(mixedNorm);
  if (dashedAny) {
    return {
      rawToken,
      normalized: null,
      status: 'INVALID',
      reason: 'TOO_MANY_CONFUSABLES'
    };
  }
  return {
    rawToken,
    normalized: null,
    status: 'INVALID',
    reason: 'INVALID_LENGTH_OR_FORMAT'
  };
}

const CANDIDATE_AMBIGUOUS_CNIC_TOKEN_REGEX =
  /(?<![A-Za-z0-9])[\dA-Za-z|%§?*~#@$!&]{4,7}\s*-\s*[\dA-Za-z|%§?*~#@$!&]{5,9}\s*-\s*[\dA-Za-z|%§?*~#@$!&]{1,2}(?![A-Za-z0-9])/g;

/**
 * Returns true when an OCR line contains a CNIC-shaped dashed token that failed strict
 * 13-digit extraction (e.g. "38403-93463%-1" or "38403-93463%6-1") so callers can
 * record PARSE_REJECTED diagnostics without guessing ambiguous symbols or missing digits.
 */
export function lineHasAmbiguousOrRejectedCnicToken(line: string | null | undefined): boolean {
  if (typeof line !== 'string' || !line) return false;
  const mixedNorm = normalizeMixedScriptNumericText(line);
  const re = new RegExp(CANDIDATE_AMBIGUOUS_CNIC_TOKEN_REGEX.source, 'g');
  let m: RegExpExecArray | null;
  while ((m = re.exec(mixedNorm)) !== null) {
    const inspected = inspectPakistanCnicToken(m[0]);
    if (inspected.status === 'AMBIGUOUS_SYMBOL') return true;
    if (/\d{4,}/.test(m[0]) && inspected.status === 'INVALID') {
      return true;
    }
  }
  return false;
}

function extractNormalizedCnicFromText(text: string): Array<{ formatted: string; rawSpan: string }> {
  const normalized = normalizeMixedScriptNumericText(text);
  const found: Array<{ formatted: string; rawSpan: string }> = [];

  const dashedRegex = new RegExp(
    `\\b([\\d${CNIC_DIGIT_CONFUSABLES}]{5})\\s*-\\s*([\\d${CNIC_DIGIT_CONFUSABLES}]{7})\\s*-\\s*([\\d${CNIC_DIGIT_CONFUSABLES}])\\b`,
    'g'
  );
  let m: RegExpExecArray | null;
  while ((m = dashedRegex.exec(normalized)) !== null) {
    const formatted = normalizePakistanCnicNumber(m[0]);
    if (formatted) {
      found.push({ formatted, rawSpan: m[0] });
    }
  }

  const plainRegex = /\b(\d{5})(\d{7})(\d)\b/g;
  while ((m = plainRegex.exec(normalized)) !== null) {
    found.push({
      formatted: `${m[1]}-${m[2]}-${m[3]}`,
      rawSpan: m[0]
    });
  }

  return found;
}

/**
 * Extracts column-delimited value tokens when OCR places two or more values side by side
 * on the same row (e.g. "14.08.1991   14.08.2021   Lifetime").
 */
function splitColumnValues(line: string): string[] {
  const byWideGap = line
    .split(/\t+|\s{2,}|\s*\|\s*/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  if (byWideGap.length >= 2) {
    return byWideGap;
  }
  return [];
}

/**
 * Extracts compact date / CNIC / lifetime tokens sequentially when OCR collapses
 * multi-column spacing down to single spaces (e.g. "14.08.1991 14.08.2021 Lifetime").
 */
function tokenizeStructuredRowValues(line: string): string[] {
  const normalized = normalizeMixedScriptNumericText(line);
  const pattern = new RegExp(
    [
      `[\\d${CNIC_DIGIT_CONFUSABLES}]{5}\\s*-\\s*[\\d${CNIC_DIGIT_CONFUSABLES}]{7}\\s*-\\s*[\\d${CNIC_DIGIT_CONFUSABLES}]`,
      `\\d{13}`,
      `(?:19|20)\\d{2}\\s*[-/.]\\s*\\d{1,2}\\s*[-/.]\\s*\\d{1,2}`,
      `[\\d${CNIC_DIGIT_CONFUSABLES}]{1,2}\\s*[-/.]\\s*[\\d${CNIC_DIGIT_CONFUSABLES}]{1,2}\\s*[-/.]\\s*[\\d${CNIC_DIGIT_CONFUSABLES}]{4}`,
      `\\d{1,2}\\s+(?:JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|SEPT|OCT|NOV|DEC)[A-Z]*\\.?\\s+(?:19|20)\\d{2}`,
      `(?:LIFETIME|LIFE\\s*TIME)(?:\\s+VALIDITY)?`,
      `NO\\s+EXPIRY`,
      `تا\\s*حیات(?:\\s+میعاد)?`,
      `لائف\\s+ٹائم`,
      `بغیر\\s+میعاد`
    ].join('|'),
    'gi'
  );
  const tokens: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = pattern.exec(normalized)) !== null) {
    tokens.push(m[0].trim());
  }
  return tokens;
}

function isPakistanCountryMarker(line: string): boolean {
  if (
    /\b(?:islamic\s+republic\s+of\s+pakistan|pakistan|nadra|national\s+database\s+and\s+registration\s+authority)\b/i.test(
      line
    )
  ) {
    return true;
  }
  const urNorm = normalizeUrduForLabelMatch(line);
  return /(?:اسلامی\s+جمہوریہ\s+پاکستان|پاکستان|نادرا|قومی\s+شناختی\s+کارڈ)/.test(urNorm);
}

/**
 * Detects whether raw OCR text strongly indicates a Pakistani National ID / CNIC
 * when no explicit country hint was supplied.
 */
export function textIndicatesPakistanNationalId(rawText: string): boolean {
  if (!rawText) return false;
  return isPakistanCountryMarker(rawText);
}

/**
 * Returns true ONLY when OCR text contains at least one recognized Urdu Pakistani CNIC
 * label, country marker, or explicit lifetime marker. Prevents Urdu Tesseract hallucinations
 * on pure English images from corrupting high-confidence English extractions.
 */
export function textHasUrduPakistanCnicMarkers(rawText: string): boolean {
  if (!rawText) return false;
  const urNorm = normalizeUrduForLabelMatch(rawText);
  if (/(?:اسلامی\s+جمہوریہ\s+پاکستان|پاکستان|نادرا|قومی\s+شناختی\s+کارڈ)/.test(urNorm)) {
    return true;
  }
  if (
    new RegExp(
      `${U_PRE}(?:(?:قومی\\s*)?شناختی\\s*(?:[کك]ارڈ\\s*)?نمبر|[کك]ارڈ\\s*نمبر|تاریخ\\s*(?:پیدائش|ولادت|اجراء|اجرا|جاری|تنسیخ|میعاد|ختم)|(?:پیدائش|ولادت|اجراء|اجرا|تنسیخ|میعاد(?:\\s*ختم\\s*ہونے)?)\\s*[کك][یي]\\s*تاریخ|آخری\\s*تاریخ|(?:والد|شوہر|والدہ|سرپرست)\\s*(?:[کك]ا|[کك][یي])?\\s*نام|نام\\s*(?:والد|شوہر|والدہ|سرپرست)|مکمل\\s*نام|قانونی\\s*نام|[کك]ارڈ\\s*ہولڈر\\s*[کك]ا\\s*نام|شناخت\\s*[کك]نندہ\\s*[کك]ا\\s*نام|حامل\\s*[کك]ارڈ\\s*[کك]ا\\s*نام|ملک\\s*قیام|جاری\\s*[کك]نندہ\\s*ملک|قومیت|تاحیات(?:\\s*(?:میعاد|[کك]ارآمد))?|تا\\s*حیات(?:\\s*میعاد)?|لائف\\s*ٹائم|بغیر\\s*میعاد)${U_POST}`
    ).test(urNorm)
  ) {
    return true;
  }
  return false;
}

/**
 * Dedicated Pakistan (PK) National ID / CNIC English-label extractor.
 * - Handles inline, multi-line, multi-label single-row, and column-based layouts.
 * - Scans every label occurrence (never stops at the first line).
 * - Applies narrow CNIC-only digit-confusable correction (max 2 substitutions / 13 digits).
 * - Detects explicit lifetime markers only inside expiry/validity context or explicit phrases.
 * - Never invents missing values, country codes, or confidence scores.
 */
export function extractPakistanNationalIdFields(
  input: ProfileFieldExtractionInput
): ProfileFieldExtractionOutput {
  const { lines, helpers } = input;
  const output: ProfileFieldExtractionOutput = {
    documentNumbers: [],
    fullNames: [],
    datesOfBirth: [],
    issueDates: [],
    expiryDates: [],
    countries: [],
    lifetimeMarkers: []
  };

  // Track line indices consumed by a multi-column header/value pair to avoid double-misreading
  // a value row as the next line of an unrelated label.
  const exactCnicPattern = new RegExp(
    `^[\\d${CNIC_DIGIT_CONFUSABLES}]{5}-[\\d${CNIC_DIGIT_CONFUSABLES}]{7}-[\\d${CNIC_DIGIT_CONFUSABLES}]$`
  );

  // 1. Scan every line for CNIC numeric patterns (both dashed and 13-digit compact).
  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    const matches = extractNormalizedCnicFromText(rawLine);
    for (const hit of matches) {
      output.documentNumbers.push({
        value: hit.formatted,
        source: 'country_pattern',
        rawLineText: rawLine,
        rawValueSpan: hit.rawSpan,
        lineIndex: i,
        afterCharIndex: 0
      });
    }
  }

  // Helper to apply a single value slice to the right output bucket for a label slot.
  const pushSlotValue = (
    slot: PkFieldSlot,
    valueText: string,
    lineIndex: number,
    afterCharIndex: number
  ): boolean => {
    const rawLineText = lines[lineIndex];
    const cleaned = cleanLabelValueSlice(valueText);
    if (!cleaned || cleaned.length < 2) return false;

    if (slot === 'documentNumber') {
      const cnicHits = extractNormalizedCnicFromText(cleaned);
      if (cnicHits.length > 0) {
        // Already scanned line-wide by step 1 when on the same line, so only push if no identical
        // candidate exists for this lineIndex + formatted value.
        for (const hit of cnicHits) {
          const alreadyAdded = output.documentNumbers.some(
            (existing) =>
              existing.lineIndex === lineIndex && existing.value === hit.formatted
          );
          if (!alreadyAdded) {
            output.documentNumbers.push({
              value: hit.formatted,
              source: 'country_pattern',
              rawLineText,
              rawValueSpan: hit.rawSpan,
              lineIndex,
              afterCharIndex
            });
          }
        }
        return true;
      }
      const norm = normalizeMixedScriptNumericText(cleaned);
      const exactToken = /([\dOQoIl|SB]{5}\s*-\s*[\dOQoIl|SB]{7}\s*-\s*[\dOQoIl|SB]|\d{13})/i.exec(norm);
      if (exactToken) {
        const formatted = normalizePakistanCnicNumber(exactToken[1]);
        if (formatted) {
          const alreadyAdded = output.documentNumbers.some(
            (existing) =>
              existing.lineIndex === lineIndex && existing.value === formatted
          );
          if (!alreadyAdded) {
            output.documentNumbers.push({
              value: formatted,
              source: 'country_pattern',
              rawLineText,
              rawValueSpan: exactToken[1],
              lineIndex,
              afterCharIndex
            });
          }
          return true;
        }
      }
      return false;
    }

    if (slot === 'name') {
      // Never accept a father/husband/mother/guardian line leaked into a name value.
      if (/\b(?:father|husband|mother|guardian)\b/i.test(cleaned)) return false;
      if (/(?:والد|شوہر|والدہ|سرپرست)/.test(normalizeUrduForLabelMatch(cleaned))) return false;
      const name = helpers.cleanName(cleaned);
      if (name) {
        output.fullNames.push({
          value: name,
          source: 'labeled_text',
          rawLineText,
          rawValueSpan: cleaned,
          lineIndex,
          afterCharIndex
        });
        return true;
      }
      // If OCR placed a secondary-script token or symbol column after a wide gap/pipe
      // on the same line (e.g. "Name: Ali Raza | ..."), evaluate the first clean segment.
      const colParts = splitColumnValues(cleaned);
      if (colParts.length >= 2) {
        const firstPart = cleanLabelValueSlice(colParts[0]);
        if (
          firstPart &&
          !/\b(?:father|husband|mother|guardian)\b/i.test(firstPart) &&
          !/(?:والد|شوہر|والدہ|سرپرست)/.test(normalizeUrduForLabelMatch(firstPart))
        ) {
          const firstName = helpers.cleanName(firstPart);
          if (firstName) {
            output.fullNames.push({
              value: firstName,
              source: 'labeled_text',
              rawLineText,
              rawValueSpan: firstPart,
              lineIndex,
              afterCharIndex
            });
            return true;
          }
        }
      }
      return false;
    }

    if (slot === 'dob') {
      const iso = helpers.parseDateToIso(cleaned, 'dob');
      if (iso) {
        output.datesOfBirth.push({
          value: iso,
          source: 'labeled_text',
          rawLineText,
          rawValueSpan: cleaned,
          lineIndex,
          afterCharIndex
        });
        return true;
      }
      return false;
    }

    if (slot === 'issueDate') {
      const iso = helpers.parseDateToIso(cleaned, 'expiry');
      if (iso) {
        output.issueDates.push({
          value: iso,
          source: 'labeled_text',
          rawLineText,
          rawValueSpan: cleaned,
          lineIndex,
          afterCharIndex
        });
        return true;
      }
      return false;
    }

    if (slot === 'expiryDate') {
      // Check explicit lifetime marker first (must be unambiguous keyword directly in expiry slot).
      if (isStrictLifetimeMarker(cleaned)) {
        output.lifetimeMarkers.push({
          value: 'LIFETIME',
          source: 'country_pattern',
          rawLineText,
          rawValueSpan: cleaned,
          lineIndex,
          afterCharIndex
        });
        return true;
      }
      const iso = helpers.parseDateToIso(cleaned, 'expiry');
      if (iso) {
        output.expiryDates.push({
          value: iso,
          source: 'labeled_text',
          rawLineText,
          rawValueSpan: cleaned,
          lineIndex,
          afterCharIndex
        });
        return true;
      }
      return false;
    }

    if (slot === 'country') {
      const iso2 = isPakistanCountryMarker(cleaned)
        ? 'PK'
        : normalizeCountryCodeOrNull(cleaned);
      if (iso2) {
        output.countries.push({
          value: iso2,
          source: 'labeled_text',
          rawLineText,
          rawValueSpan: cleaned,
          lineIndex,
          afterCharIndex
        });
        return true;
      }
      return false;
    }

    return false;
  };

  // Track consumed value lines and relative/guardian label lines so an above-label
  // lookup for holder name can never steal a father/husband/mother/guardian name.
  const consumedValueLines = new Set<number>();
  const fatherNameLabelLines = new Set<number>();
  const unresolvedIssueDateLabelLines = new Set<number>();

  // 2. Scan every line for labels (inline, multi-label row, multi-line, and column-based).
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const labelMatches = findOrderedLabelMatches(line);
    if (labelMatches.length === 0) {
      // Also recognize standalone explicit lifetime validity phrases (never bare "Life").
      const phrase = extractInlineLifetimePhrase(line);
      if (phrase) {
        output.lifetimeMarkers.push({
          value: 'LIFETIME',
          source: 'country_pattern',
          rawLineText: line,
          rawValueSpan: phrase,
          lineIndex: i,
          afterCharIndex: 0
        });
      }
      continue;
    }

    for (const lm of labelMatches) {
      if (lm.slot === 'fatherName') {
        fatherNameLabelLines.add(i);
      }
    }

    // Track which labels had inline values directly following them on this line.
    const labelsWithoutInline: LabelMatch[] = [];
    for (let li = 0; li < labelMatches.length; li++) {
      const current = labelMatches[li];
      const nextLabel = li + 1 < labelMatches.length ? labelMatches[li + 1] : null;
      const sliceEnd = nextLabel ? nextLabel.start : line.length;
      const rawSlice = cleanLabelValueSlice(line.slice(current.end, sliceEnd));
      if (rawSlice.length >= 2) {
        const consumed = pushSlotValue(current.slot, rawSlice, i, current.end);
        if (!consumed) {
          labelsWithoutInline.push(current);
        }
      } else if (
        li === 0 &&
        /[\u0600-\u06FF]/.test(current.text) &&
        current.slot !== 'fatherName' &&
        current.slot !== 'gender'
      ) {
        // Support RTL Urdu OCR line order where the value precedes the label
        // (e.g. "سلمان خان :نام", "۱۰.۱۱.۱۹۸۷ :تاریخ پیدائش", "۳۸۴۰۳-۹۳۴۶۳۹۶-۱ :شناختی کارڈ نمبر")
        // without ever reversing RTL character order.
        const beforeSlice = cleanLabelValueSlice(line.slice(0, current.start));
        const consumedRtl =
          beforeSlice.length >= 2 && pushSlotValue(current.slot, beforeSlice, i, 0);
        if (!consumedRtl) {
          labelsWithoutInline.push(current);
        }
      } else {
        labelsWithoutInline.push(current);
      }
    }

    // Track stacked single-label date header blocks (e.g. SPARSE_TEXT emitting
    // "Date of Issue", optional short non-date noise line, "Date of Expiry",
    // optional 1-char noise "o", "12.06.2013", "12.06.2020").
    // Requires explicit distinct date labels AND exact value count AND chronological sanity;
    // never assigns bare dates based only on order.
    if (
      labelsWithoutInline.length === 1 &&
      (labelsWithoutInline[0].slot === 'dob' ||
        labelsWithoutInline[0].slot === 'issueDate' ||
        labelsWithoutInline[0].slot === 'expiryDate')
    ) {
      const isTinyNoiseLine = (text: string): boolean => {
        const trimmed = text.trim();
        return trimmed.length > 0 && trimmed.length <= 2 && !/\d/.test(trimmed);
      };
      const isHeaderGapNoiseLine = (text: string): boolean => {
        const trimmed = text.trim();
        if (!trimmed || trimmed.length > 20 || /\d/.test(trimmed)) return false;
        if (findOrderedLabelMatches(trimmed).length > 0) return false;
        if (helpers.parseDateToIso(trimmed, 'dob') || helpers.parseDateToIso(trimmed, 'expiry')) {
          return false;
        }
        return true;
      };
      const stackedSlots: PkFieldSlot[] = [labelsWithoutInline[0].slot];
      let cursor = i + 1;
      let skippedHeaderNoise = false;
      while (cursor < lines.length && stackedSlots.length < 3) {
        const nextLabels = findOrderedLabelMatches(lines[cursor]);
        if (nextLabels.length === 0) {
          // Tolerate at most one short non-date, non-label OCR noise line between
          // two distinct stacked date labels (e.g. "Date of issue" / "ots castioe Bh" / "Date of Expiry").
          if (
            !skippedHeaderNoise &&
            cursor + 1 < lines.length &&
            isHeaderGapNoiseLine(lines[cursor])
          ) {
            const afterNoiseLabels = findOrderedLabelMatches(lines[cursor + 1]);
            if (afterNoiseLabels.length === 1) {
              const afterSlot = afterNoiseLabels[0].slot;
              const afterInline = cleanLabelValueSlice(
                lines[cursor + 1].slice(afterNoiseLabels[0].end)
              );
              if (
                (afterSlot === 'dob' ||
                  afterSlot === 'issueDate' ||
                  afterSlot === 'expiryDate') &&
                !stackedSlots.includes(afterSlot) &&
                afterInline.length < 2
              ) {
                skippedHeaderNoise = true;
                cursor++;
                continue;
              }
            }
          }
          break;
        }
        if (nextLabels.length !== 1) break;
        const nextSlot = nextLabels[0].slot;
        if (
          nextSlot !== 'dob' &&
          nextSlot !== 'issueDate' &&
          nextSlot !== 'expiryDate'
        ) {
          break;
        }
        if (stackedSlots.includes(nextSlot)) break;
        const nextInline = cleanLabelValueSlice(lines[cursor].slice(nextLabels[0].end));
        if (nextInline.length >= 2) break;
        stackedSlots.push(nextSlot);
        cursor++;
      }

      if (stackedSlots.length >= 2) {
        let valStart = cursor;
        if (valStart < lines.length && isTinyNoiseLine(lines[valStart])) {
          valStart++;
        }
        if (valStart + stackedSlots.length <= lines.length) {
          const parsedBlock: Array<{
            slot: PkFieldSlot;
            raw: string;
            lineIndex: number;
            iso: string | null;
            isLifetime: boolean;
          }> = [];
          let allValid = true;
          for (let bi = 0; bi < stackedSlots.length; bi++) {
            const slot = stackedSlots[bi];
            const vIdx = valStart + bi;
            const rawVal = cleanLabelValueSlice(lines[vIdx]);
            if (findOrderedLabelMatches(lines[vIdx]).length > 0) {
              allValid = false;
              break;
            }
            if (slot === 'expiryDate' && isStrictLifetimeMarker(rawVal)) {
              parsedBlock.push({ slot, raw: rawVal, lineIndex: vIdx, iso: null, isLifetime: true });
              continue;
            }
            const iso = helpers.parseDateToIso(rawVal, slot === 'dob' ? 'dob' : 'expiry');
            if (!iso) {
              allValid = false;
              break;
            }
            parsedBlock.push({ slot, raw: rawVal, lineIndex: vIdx, iso, isLifetime: false });
          }
          if (allValid) {
            const dobIso = parsedBlock.find((p) => p.slot === 'dob')?.iso ?? null;
            const issueIso = parsedBlock.find((p) => p.slot === 'issueDate')?.iso ?? null;
            const expIso = parsedBlock.find((p) => p.slot === 'expiryDate')?.iso ?? null;
            const orderOk =
              (!dobIso || !issueIso || dobIso < issueIso) &&
              (!dobIso || !expIso || dobIso < expIso) &&
              (!issueIso || !expIso || issueIso <= expIso);
            if (orderOk) {
              for (const item of parsedBlock) {
                pushSlotValue(item.slot, item.raw, item.lineIndex, 0);
                consumedValueLines.add(item.lineIndex);
              }
            }
            // Consume the stacked header + value lines even when chronological sanity fails
            // so the single-label fallback cannot assign one value to the wrong header.
            i = valStart + stackedSlots.length - 1;
            continue;
          }
        }
      }
    }

    // Single label without inline value: inspect the immediately following non-label line.
    if (labelsWithoutInline.length === 1 && i + 1 < lines.length) {
      const targetSlot = labelsWithoutInline[0].slot;
      if (targetSlot === 'issueDate') {
        unresolvedIssueDateLabelLines.add(i);
      }
      const nextLine = lines[i + 1];
      const nextLabels = findOrderedLabelMatches(nextLine);
      let resolvedValue = false;
      // Guard: never let an expiryDate label steal the first of two consecutive dates
      // immediately after an unresolved issueDate label.
      const hasNearbyUnresolvedIssue =
        targetSlot === 'expiryDate' &&
        (unresolvedIssueDateLabelLines.has(i - 1) || unresolvedIssueDateLabelLines.has(i - 2));
      const lookDateStart =
        nextLine.trim().length <= 2 && !/\d/.test(nextLine) ? i + 2 : i + 1;
      const twoConsecutiveDatesFollow =
        hasNearbyUnresolvedIssue &&
        lookDateStart + 1 < lines.length &&
        (() => {
          const d1 = helpers.parseDateToIso(cleanLabelValueSlice(lines[lookDateStart]), 'expiry');
          const d2 = helpers.parseDateToIso(cleanLabelValueSlice(lines[lookDateStart + 1]), 'expiry');
          return Boolean(d1 && d2 && d1 < d2);
        })();
      if (nextLabels.length === 0 && !twoConsecutiveDatesFollow) {
        const applied = pushSlotValue(targetSlot, nextLine, i + 1, 0);
        if (applied) {
          consumedValueLines.add(i + 1);
          if (targetSlot === 'issueDate') unresolvedIssueDateLabelLines.delete(i);
          resolvedValue = true;
        }
        // If a single-char OCR noise line separates an explicit label from its value,
        // inspect one line further only for non-ambiguous fields.
        if (
          !applied &&
          nextLine.trim().length <= 2 &&
          !/\d/.test(nextLine) &&
          i + 2 < lines.length &&
          findOrderedLabelMatches(lines[i + 2]).length === 0
        ) {
          const secondApplied = pushSlotValue(targetSlot, lines[i + 2], i + 2, 0);
          if (secondApplied) {
            consumedValueLines.add(i + 2);
            if (targetSlot === 'issueDate') unresolvedIssueDateLabelLines.delete(i);
            continue;
          }
        }
        // For an explicit DOB label only (e.g. SPARSE_TEXT interleaving a CNIC line and
        // short OCR noise between "Date of Birth" and "10.11.1987"), look up to 3 lines
        // ahead while stopping immediately at any other label or non-DOB date keyword.
        if (!applied && targetSlot === 'dob') {
          const isAlreadyUsedDate = (iso: string): boolean =>
            output.issueDates.some((d) => d.value === iso) ||
            output.expiryDates.some((d) => d.value === iso);
          const isSafeSkippedInterleavedLine = (text: string): boolean => {
            const trimmed = text.trim();
            if (!trimmed) return true;
            if (findOrderedLabelMatches(trimmed).length > 0) return false;
            if (/\b(?:issue|issued|expir|valid|lifetime|birth|born)\b/i.test(trimmed)) return false;
            // Never skip over a valid date — only skip non-date noise or CNIC-shaped lines.
            if (helpers.parseDateToIso(trimmed, 'dob')) return false;
            if (helpers.parseDateToIso(trimmed, 'expiry')) return false;
            return true;
          };
          for (let look = 2; look <= 3 && i + look < lines.length; look++) {
            const prevLine = lines[i + look - 1];
            if (!isSafeSkippedInterleavedLine(prevLine)) break;
            const candidateLine = lines[i + look];
            if (findOrderedLabelMatches(candidateLine).length > 0) break;
            const cleanedCand = cleanLabelValueSlice(candidateLine);
            const dobIso = helpers.parseDateToIso(cleanedCand, 'dob');
            if (!dobIso) continue;
            if (isAlreadyUsedDate(dobIso)) break;
            const chronOk =
              output.issueDates.every((d) => dobIso < d.value) &&
              output.expiryDates.every((d) => dobIso < d.value);
            if (chronOk) {
              pushSlotValue('dob', candidateLine, i + look, 0);
              consumedValueLines.add(i + look);
            }
            break;
          }
        }
      }
      // If an explicit standalone holder-name label had no inline or below value,
      // check the immediately preceding line ONLY when it is unconsumed, label-free,
      // and not preceded by a relative/guardian label line.
      if (
        !resolvedValue &&
        targetSlot === 'name' &&
        i - 1 >= 0 &&
        !consumedValueLines.has(i - 1) &&
        !fatherNameLabelLines.has(i - 2) &&
        findOrderedLabelMatches(lines[i - 1]).length === 0
      ) {
        if (pushSlotValue('name', lines[i - 1], i - 1, 0)) {
          consumedValueLines.add(i - 1);
        }
      }
      continue;
    }

    // Handle a standalone holder-name label on the final line of OCR text.
    if (
      labelsWithoutInline.length === 1 &&
      labelsWithoutInline[0].slot === 'name' &&
      i + 1 >= lines.length &&
      i - 1 >= 0 &&
      !consumedValueLines.has(i - 1) &&
      !fatherNameLabelLines.has(i - 2) &&
      findOrderedLabelMatches(lines[i - 1]).length === 0
    ) {
      if (pushSlotValue('name', lines[i - 1], i - 1, 0)) {
        consumedValueLines.add(i - 1);
      }
      continue;
    }

    // Multi-column header row (e.g. "Date of Birth   Date of Issue   Date of Expiry"
    // followed by "14.08.1991   14.08.2021   Lifetime", or "Name   Father Name").
    if (labelsWithoutInline.length >= 2 && i + 1 < lines.length) {
      let valIdx = i + 1;
      if (
        lines[valIdx].trim().length <= 2 &&
        !/\d/.test(lines[valIdx]) &&
        valIdx + 1 < lines.length
      ) {
        valIdx++;
      }
      const nextLine = lines[valIdx];
      if (findOrderedLabelMatches(nextLine).length > 0) continue;

      const allStructuredSlots = labelsWithoutInline.every((l) =>
        l.slot === 'dob' ||
        l.slot === 'issueDate' ||
        l.slot === 'expiryDate' ||
        l.slot === 'documentNumber'
      );

      let cols = splitColumnValues(nextLine);
      if (cols.length !== labelsWithoutInline.length && allStructuredSlots) {
        cols = tokenizeStructuredRowValues(nextLine);
      }

      // Only map columns when counts match strictly — never guess or shift mismatched columns.
      if (cols.length === labelsWithoutInline.length) {
        for (let ci = 0; ci < labelsWithoutInline.length; ci++) {
          pushSlotValue(labelsWithoutInline[ci].slot, cols[ci], valIdx, 0);
        }
      }
    }
  }

  // 3. Country pattern fallback strictly from explicit Pakistan markers when unlabeled.
  if (output.countries.length === 0) {
    for (let i = 0; i < lines.length; i++) {
      if (isPakistanCountryMarker(lines[i])) {
        output.countries.push({
          value: 'PK',
          source: 'country_pattern',
          rawLineText: lines[i],
          rawValueSpan: lines[i],
          lineIndex: i,
          afterCharIndex: 0
        });
      }
    }
  }

  return output;
}

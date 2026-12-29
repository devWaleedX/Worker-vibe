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
      /\b(?:legal\s*full\s*name|full\s*name|holder\s*name|applicant\s*name|name)\b/i,
      /(?<=^|[\s:;|\-.,\u060C\u061B\u06D4()[\]])نام(?=$|[\s:;|\-.,\u060C\u061B\u06D4()[\]])/
    ],
    dateOfBirth: [
      /\b(?:date\s*of\s*birth|d\.?\s*o\.?\s*b\.?|birth\s*date|born)\b/i,
      /(?<=^|[\s:;|\-.,\u060C\u061B\u06D4()[\]])تاریخ\s*(?:پیدائش|ولادت)(?=$|[\s:;|\-.,\u060C\u061B\u06D4()[\]])/
    ],
    documentNumber: [
      /\b(?:identity\s*(?:number|no\.?)|cnic\s*(?:number|no\.?)?|nic\s*(?:number|no\.?)|id\s*(?:number|no\.?)|document\s*(?:number|no\.?))\b/i,
      /(?<=^|[\s:;|\-.,\u060C\u061B\u06D4()[\]])(?:قومی\s*)?شناختی\s*(?:[کك]ارڈ\s*)?نمبر(?=$|[\s:;|\-.,\u060C\u061B\u06D4()[\]])/
    ],
    expiryDate: [
      /\b(?:date\s*of\s*expiry|expiry\s*date|expiration\s*date|valid\s*(?:until|upto|up\s*to|thru|through)|validity|exp\.?\s*date|exp\.?)\b/i,
      /(?<=^|[\s:;|\-.,\u060C\u061B\u06D4()[\]])(?:تاریخ\s*(?:تنسیخ|میعاد|ختم)|میعاد(?:\s*اختتام)?|آخری\s*تاریخ)(?=$|[\s:;|\-.,\u060C\u061B\u06D4()[\]])/
    ],
    country: [
      /\b(?:country\s*of\s*stay|issuing\s*country|country|nationality)\b/i,
      /(?<=^|[\s:;|\-.,\u060C\u061B\u06D4()[\]])(?:ملک\s*(?:قیام)?|جاری\s*[کك]نندہ\s*ملک|قومیت)(?=$|[\s:;|\-.,\u060C\u061B\u06D4()[\]])/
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

const U_PRE = '(?<=^|[\\s:;|\\-.,\\u060C\\u061B\\u06D4()\\[\\]])';
const U_POST = '(?=$|[\\s:;|\\-.,\\u060C\\u061B\\u06D4()\\[\\]])';

const PK_LABEL_PATTERNS: ReadonlyArray<{ slot: PkFieldSlot; regex: RegExp }> = [
  // Relative/guardian name labels MUST precede plain name labels so they never leak into holder name.
  { slot: 'fatherName', regex: /\b(?:father(?:'s|s)?\s*name|husband(?:'s|s)?\s*name|mother(?:'s|s)?\s*name|guardian(?:'s|s)?\s*name)\b/gi },
  { slot: 'fatherName', regex: new RegExp(`${U_PRE}(?:والد|شوہر|والدہ|سرپرست)\\s*(?:[کك]ا|[کك][یي])?\\s*نام${U_POST}`, 'g') },
  { slot: 'documentNumber', regex: /\b(?:identity\s*(?:number|no\.?)|cnic\s*(?:number|no\.?)?|nic\s*(?:number|no\.?)|id\s*(?:number|no\.?)|document\s*(?:number|no\.?))\b/gi },
  { slot: 'documentNumber', regex: new RegExp(`${U_PRE}(?:(?:قومی\\s*)?شناختی\\s*(?:[کك]ارڈ\\s*)?نمبر|[کك]ارڈ\\s*نمبر)${U_POST}`, 'g') },
  { slot: 'dob', regex: /\b(?:date\s*of\s*birth|d\.?\s*o\.?\s*b\.?|birth\s*date|born)\b/gi },
  { slot: 'dob', regex: new RegExp(`${U_PRE}تاریخ\\s*(?:پیدائش|ولادت)${U_POST}`, 'g') },
  { slot: 'issueDate', regex: /\b(?:date\s*of\s*issue|issue\s*date|issued\s*on|d\.?\s*o\.?\s*i\.?)\b/gi },
  { slot: 'issueDate', regex: new RegExp(`${U_PRE}تاریخ\\s*(?:اجراء|اجرا)${U_POST}`, 'g') },
  { slot: 'expiryDate', regex: /\b(?:date\s*of\s*expiry|expiry\s*date|expiration\s*date|valid\s*(?:until|upto|up\s*to|thru|through)|validity|exp\.?\s*date|exp\.?)\b/gi },
  { slot: 'expiryDate', regex: new RegExp(`${U_PRE}(?:تاریخ\\s*(?:تنسیخ|میعاد|ختم)|میعاد(?:\\s*اختتام)?|آخری\\s*تاریخ)${U_POST}`, 'g') },
  { slot: 'country', regex: /\b(?:country\s*of\s*stay|issuing\s*country|country|nationality)\b/gi },
  { slot: 'country', regex: new RegExp(`${U_PRE}(?:ملک\\s*قیام|جاری\\s*[کك]نندہ\\s*ملک|ملک|قومیت)${U_POST}`, 'g') },
  { slot: 'gender', regex: /\b(?:gender|sex)\b/gi },
  { slot: 'gender', regex: new RegExp(`${U_PRE}جنس${U_POST}`, 'g') },
  { slot: 'name', regex: /\b(?:legal\s*full\s*name|full\s*name|holder\s*name|applicant\s*name|name)\b/gi },
  { slot: 'name', regex: new RegExp(`${U_PRE}(?:مکمل\\s*نام|قانونی\\s*نام|نام)${U_POST}`, 'g') }
];

function findOrderedLabelMatches(line: string): LabelMatch[] {
  const matches: LabelMatch[] = [];
  for (const { slot, regex } of PK_LABEL_PATTERNS) {
    const r = new RegExp(regex.source, regex.flags);
    let m: RegExpExecArray | null;
    while ((m = r.exec(line)) !== null) {
      const start = m.index;
      const end = m.index + m[0].length;
      const overlaps = matches.some((existing) => start < existing.end && end > existing.start);
      if (!overlaps) {
        matches.push({ slot, start, end, text: m[0] });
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
      `${U_PRE}(?:شناختی\\s*(?:[کك]ارڈ\\s*)?نمبر|تاریخ\\s*(?:پیدائش|ولادت|اجراء|اجرا|تنسیخ|میعاد|ختم)|والد\\s*(?:[کك]ا)?\\s*نام|شوہر\\s*(?:[کك]ا)?\\s*نام|ملک\\s*قیام|تاحیات|تا\\s*حیات|لائف\\s*ٹائم)${U_POST}`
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
      } else {
        labelsWithoutInline.push(current);
      }
    }

    // Single label without inline value: inspect the immediately following non-label line.
    if (labelsWithoutInline.length === 1 && i + 1 < lines.length) {
      const nextLine = lines[i + 1];
      const nextLabels = findOrderedLabelMatches(nextLine);
      if (nextLabels.length === 0) {
        pushSlotValue(labelsWithoutInline[0].slot, nextLine, i + 1, 0);
      }
      continue;
    }

    // Multi-column header row (e.g. "Date of Birth   Date of Issue   Date of Expiry"
    // followed by "14.08.1991   14.08.2021   Lifetime", or "Name   Father Name").
    if (labelsWithoutInline.length >= 2 && i + 1 < lines.length) {
      const nextLine = lines[i + 1];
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
          pushSlotValue(labelsWithoutInline[ci].slot, cols[ci], i + 1, 0);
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

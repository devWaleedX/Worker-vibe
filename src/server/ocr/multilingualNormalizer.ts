/**
 * Global multilingual text & digit normalization utilities for WorkerVibes OCR.
 *
 * Design principles:
 * - Strictly local, pure, zero-dependency, and country-independent.
 * - Keeps display/storage normalization strictly separate from comparison normalization.
 * - Never blindly reverses RTL text.
 * - Preserves meaningful script characters, diacritics, and Indic/Thai/Hangul vowel marks.
 * - Normalization alone NEVER proves document authenticity, readability, or OCR support.
 */

export interface UnicodeDigitSystem {
  readonly id: string;
  readonly label: string;
  /** Unicode code point for digit 0; code points zero..zero+9 must map sequentially to 0..9. */
  readonly zeroCodePoint: number;
}

/**
 * Built-in Unicode decimal digit systems supported in Phase 3B.
 * Additional sequential decimal systems (e.g., Bengali 0x09E6, Gujarati 0x0AE6,
 * Thai 0x0E50, Fullwidth 0xFF10) can be added here or passed via `extraSystems`.
 */
export const UNICODE_DIGIT_SYSTEMS: readonly UnicodeDigitSystem[] = [
  { id: 'arabic_indic', label: 'Arabic-Indic (٠-٩)', zeroCodePoint: 0x0660 },
  { id: 'extended_arabic_indic', label: 'Extended Arabic-Indic / Persian / Urdu (۰-۹)', zeroCodePoint: 0x06f0 },
  { id: 'devanagari', label: 'Devanagari (०-९)', zeroCodePoint: 0x0966 }
] as const;

export interface DigitNormalizationOptions {
  /** Additional sequential Unicode decimal digit systems to convert alongside the built-in set. */
  extraSystems?: readonly UnicodeDigitSystem[];
}

// Optional combining diacritics / vowel marks safe to fold during comparison ONLY:
// - U+0300..U+036F: Latin/Greek/Cyrillic combining diacritical marks
// - U+0610..U+061A, U+064B..U+0652, U+0656..U+065F, U+0670, U+06D6..U+06ED: Arabic/Urdu optional harakat/tashkeel
// Explicitly preserves U+0653 (Maddah Above, keeping آ distinct from ا) and U+0654/U+0655 (Hamza Above/Below).
// Indic, Thai, and Hangul vowel/tone marks (\p{M}) are intentionally preserved so distinct words never collide.
export const OPTIONAL_COMBINING_MARKS_REGEX =
  /[\u0300-\u036f\u0610-\u061A\u064B-\u0652\u0656-\u065F\u0670\u06D6-\u06ED]/g;

// Invisible bidi embedding/override/isolate marks & BOM stripped during comparison or whitespace cleanup.
// ZWNJ (U+200C) is intentionally NOT in this regex because it is semantically meaningful in Urdu/Persian.
const BIDI_CONTROL_NOISE_REGEX = /[\u200E\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g;

// Typographic & non-breaking spaces normalized to ASCII space
const UNICODE_SPACE_REGEX = /[\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000]+/g;

// Unicode dash/minus variants safe to normalize to ASCII hyphen for dates & document numbers
const UNICODE_DASH_REGEX = /[\u2010-\u2015\u2212\uFE58\uFE63\uFF0D]/g;

// Arabic/Urdu tatweel / kashida elongation mark (removed only during comparison, kept in display)
const ARABIC_TATWEEL_REGEX = /\u0640/g;

// RTL script detection (Hebrew, Arabic, Syriac, Arabic Supplement/Extended/Presentation Forms)
const RTL_SCRIPT_REGEX =
  /[\u0590-\u05FF\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;

function isValidDigitSystem(system: UnicodeDigitSystem): boolean {
  return (
    Boolean(system) &&
    Number.isInteger(system.zeroCodePoint) &&
    system.zeroCodePoint >= 0 &&
    system.zeroCodePoint + 9 <= 0x10ffff
  );
}

/**
 * Converts recognized Unicode decimal digits (Arabic-Indic, Extended Arabic-Indic /
 * Persian / Urdu, Devanagari, plus any optional `extraSystems`) to ASCII digits 0-9.
 * Leaves all letters, diacritics, punctuation, and character ordering untouched.
 */
export function normalizeUnicodeDigits(
  raw: string | null | undefined,
  options: DigitNormalizationOptions = {}
): string {
  if (typeof raw !== 'string' || raw.length === 0) return '';

  const systems =
    options.extraSystems && options.extraSystems.length > 0
      ? [...UNICODE_DIGIT_SYSTEMS, ...options.extraSystems.filter(isValidDigitSystem)]
      : UNICODE_DIGIT_SYSTEMS;

  let result = '';
  for (const ch of raw) {
    const cp = ch.codePointAt(0);
    if (cp === undefined) continue;

    let mappedDigit: string | null = null;
    for (const sys of systems) {
      if (cp >= sys.zeroCodePoint && cp <= sys.zeroCodePoint + 9) {
        mappedDigit = String(cp - sys.zeroCodePoint);
        break;
      }
    }
    result += mappedDigit ?? ch;
  }

  return result;
}

/**
 * Detects which non-ASCII Unicode digit systems appear in a string.
 * Safe for diagnostics without exposing raw text.
 */
export function detectUnicodeDigitSystems(
  raw: string | null | undefined,
  options: DigitNormalizationOptions = {}
): string[] {
  if (typeof raw !== 'string' || raw.length === 0) return [];

  const systems =
    options.extraSystems && options.extraSystems.length > 0
      ? [...UNICODE_DIGIT_SYSTEMS, ...options.extraSystems.filter(isValidDigitSystem)]
      : UNICODE_DIGIT_SYSTEMS;

  const found = new Set<string>();
  for (const ch of raw) {
    const cp = ch.codePointAt(0);
    if (cp === undefined) continue;
    for (const sys of systems) {
      if (cp >= sys.zeroCodePoint && cp <= sys.zeroCodePoint + 9) {
        found.add(sys.id);
        break;
      }
    }
  }
  return [...found];
}

/**
 * Strips invisible bidirectional control wrappers and BOM while keeping ZWNJ (U+200C)
 * and logical character order strictly intact. Never reverses RTL strings.
 */
export function stripBidiControls(raw: string | null | undefined): string {
  if (typeof raw !== 'string' || raw.length === 0) return '';
  return raw.replace(BIDI_CONTROL_NOISE_REGEX, '');
}

/**
 * Returns true if the text contains characters from an RTL writing system.
 */
export function hasRtlCharacters(raw: string | null | undefined): boolean {
  if (typeof raw !== 'string' || raw.length === 0) return false;
  return RTL_SCRIPT_REGEX.test(raw);
}

/**
 * Display/storage-safe Unicode normalization.
 * - Normalizes canonically to NFC.
 * - Normalizes Unicode spacing and collapses repeated spaces.
 * - Strips invisible bidi wrapper noise without reversing RTL text.
 * - Preserves original spelling, diacritics, harakat, tatweel, ZWNJ, and digits.
 */
export function normalizeUnicodeDisplayText(raw: string | null | undefined): string {
  if (typeof raw !== 'string' || raw.length === 0) return '';
  return stripBidiControls(raw)
    .normalize('NFC')
    .replace(UNICODE_SPACE_REGEX, ' ')
    .replace(/[ \t]+/g, ' ')
    .trim();
}

/**
 * Safe Arabic & Urdu display/OCR whitespace cleanup.
 * Preserves logical RTL order, embedded ASCII/LTR digits, ZWNJ (U+200C),
 * harakat/tashkeel, tatweel, and all Urdu-specific letters.
 * Never reverses RTL strings.
 */
export function normalizeArabicUrduDisplay(raw: string | null | undefined): string {
  return normalizeUnicodeDisplayText(raw);
}

/**
 * Safe Arabic & Urdu normalization strictly for **comparison** (never storage/display).
 * - NFC/NFD consistent normalization
 * - Strips optional harakat/tashkeel & tatweel (kashida)
 * - Strips invisible bidi control wrappers while preserving ZWNJ (U+200C)
 * - Folds only unambiguous OCR/keyboard codepoint equivalents:
 *   - أ (U+0623), إ (U+0625), ٱ (U+0671) -> ا (U+0627) [preserves آ (U+0622)!]
 *   - ك (U+0643) -> ک (U+06A9)
 *   - ي (U+064A), ى (U+0649) -> ی (U+06CC) [preserves Urdu ے (U+06D2)!]
 * - Preserves distinct Urdu/Arabic letters: ٹ ڈ ڑ ں ے ہ ھ پ چ ژ گ آ ة
 * - Never reverses RTL strings.
 */
export function normalizeArabicUrduForCompare(raw: string | null | undefined): string {
  if (typeof raw !== 'string' || raw.length === 0) return '';
  return stripBidiControls(raw)
    .normalize('NFD')
    .replace(OPTIONAL_COMBINING_MARKS_REGEX, '')
    .replace(ARABIC_TATWEEL_REGEX, '')
    .normalize('NFC')
    .replace(/[\u0623\u0625\u0671]/g, '\u0627')
    .replace(/\u0643/g, '\u06A9')
    .replace(/[\u064A\u0649]/g, '\u06CC')
    .replace(UNICODE_SPACE_REGEX, ' ')
    .replace(/[ \t]+/g, ' ')
    .trim();
}

const URDU_PUNCTUATION_BOUNDARY_REGEX = /^[\s:;|\-.,\u060C\u061B\u06D4\u066B\u066C]+|[\s|\u060C\u061B\u06D4]+$/g;
const LATIN_LETTER_GLOBAL_REGEX = /[A-Za-z]/g;
const ARABIC_URDU_LETTER_GLOBAL_REGEX = /[\u0620-\u064A\u066E-\u06D3\u06D5\u06EE-\u06EF\u06FA-\u06FF\u0750-\u077F\u08A0-\u08FF]/g;

/**
 * Strips leading/trailing Urdu and ASCII label punctuation (e.g. `،`, `؛`, `۔`, `:`, `|`)
 * while preserving all internal Urdu characters, diacritics, ZWNJ (U+200C), and logical order.
 */
export function stripUrduLabelBoundaryPunctuation(raw: string | null | undefined): string {
  if (typeof raw !== 'string' || raw.length === 0) return '';
  return normalizeArabicUrduDisplay(raw).replace(URDU_PUNCTUATION_BOUNDARY_REGEX, '').trim();
}

/**
 * Comparison-only Urdu normalization for label matching and CNIC text scanning.
 * Preserves meaningful Urdu distinctions (آ, ے, ٹ, ڈ, ڑ, ں, ہ, ھ, پ, چ, ژ, گ) and ZWNJ.
 */
export function normalizeUrduForLabelMatch(raw: string | null | undefined): string {
  if (typeof raw !== 'string' || raw.length === 0) return '';
  return normalizeArabicUrduForCompare(normalizeUnicodeDigits(raw))
    .replace(UNICODE_DASH_REGEX, '-');
}

/**
 * Classifies whether a string is predominantly Latin, Arabic/Urdu, mixed, or other script.
 * Used for safe bilingual name reconciliation without guessing transliterations.
 */
export function detectDominantNameScript(
  raw: string | null | undefined
): 'LATIN' | 'ARABIC_URDU' | 'MIXED' | 'OTHER' {
  if (typeof raw !== 'string' || raw.length === 0) return 'OTHER';
  const latinCount = raw.match(LATIN_LETTER_GLOBAL_REGEX)?.length ?? 0;
  const arabicCount = raw.match(ARABIC_URDU_LETTER_GLOBAL_REGEX)?.length ?? 0;
  if (latinCount > 0 && arabicCount > 0) return 'MIXED';
  if (arabicCount > 0) return 'ARABIC_URDU';
  if (latinCount > 0) return 'LATIN';
  return 'OTHER';
}

/**
 * Normalizes RTL/mixed-script OCR lines containing embedded numeric values
 * (e.g., ID numbers or dates) by cleaning bidi wrappers/whitespace and
 * converting non-ASCII digits to ASCII while keeping logical order intact.
 */
export function normalizeMixedScriptNumericText(
  raw: string | null | undefined,
  options: DigitNormalizationOptions = {}
): string {
  if (typeof raw !== 'string' || raw.length === 0) return '';
  return normalizeUnicodeDigits(normalizeUnicodeDisplayText(raw), options)
    .replace(UNICODE_DASH_REGEX, '-');
}

/**
 * Comparison-only Unicode text normalizer kept strictly separate from display/storage.
 * Handles NFC/NFD equivalence, optional Latin/Greek/Cyrillic accents, Arabic/Urdu
 * harakat & safe codepoint equivalence, and preserves Indic/Thai/Hangul vowel marks.
 */
export function normalizeUnicodeComparisonText(
  raw: string | null | undefined,
  options: { foldDiacritics?: boolean; normalizeDigits?: boolean } = {}
): string {
  if (typeof raw !== 'string' || raw.length === 0) return '';
  const foldDiacritics = options.foldDiacritics ?? true;
  const shouldNormalizeDigits = options.normalizeDigits ?? false;

  const input = shouldNormalizeDigits ? normalizeUnicodeDigits(raw) : raw;
  const normalized = foldDiacritics
    ? normalizeArabicUrduForCompare(input)
    : normalizeUnicodeDisplayText(input);

  return normalized.toLocaleLowerCase();
}

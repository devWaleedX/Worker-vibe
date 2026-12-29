import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import type { IdentityDocumentType } from '../../shared/types.ts';
import { normalizeCountryCodeOrNull } from './countryRegistry.ts';

/**
 * Secure, strictly local-only OCR language pack registry & unified directory resolver.
 *
 * Security & Tesseract.js v7 safeguards:
 * - Zero remote URLs, CDNs, or runtime network downloads.
 * - Always resolves to an explicit, absolute, validated local `langPath` directory so
 *   tesseract.js v7 can NEVER trigger its silent jsDelivr CDN fallback.
 * - Never uses the broken `{ code, data }` object API in tesseract.js v7.0.0
 *   (worker-script/index.js:238 joins `l.data` instead of `l.code`).
 * - Resolves multi-package/multi-directory traineddata sets into a single private
 *   unified local directory (mode 0700) using verified regular-file copies.
 * - Validates file paths, symlinks (`lstatSync` + `realpathSync` containment),
 *   size bounds, and binary magic headers before allowing Tesseract to load a file.
 * - Never claims support for languages that are not installed AND explicitly verified.
 */

const requireFromHere = createRequire(import.meta.url);

export const OCR_LANGUAGE_CODE_REGEX = /^[a-z]{3}(?:_[a-z]{3,4})?$/;
export const MAX_LANGUAGES_PER_PASS = 2;
export const HARD_MAX_LANGUAGES_PER_PASS = 3;
export const MAX_TRAINEDDATA_FILE_BYTES = 128 * 1024 * 1024; // 128 MB safety ceiling
export const MIN_TRAINEDDATA_GZIP_BYTES = 20;
export const MIN_TRAINEDDATA_RAW_BYTES = 16;

export type OcrScriptFamily =
  | 'LATIN'
  | 'ARABIC'
  | 'DEVANAGARI'
  | 'BENGALI'
  | 'CYRILLIC'
  | 'CJK'
  | 'THAI'
  | 'GREEK'
  | 'HEBREW'
  | 'GEORGIAN'
  | 'ETHIOPIC'
  | 'SINHALA'
  | 'TAMIL';

export interface OcrLanguagePackDefinition {
  readonly code: string;
  readonly displayName: string;
  readonly script: OcrScriptFamily;
  readonly direction: 'ltr' | 'rtl';
  readonly npmPackage: string;
  /**
   * True ONLY when the language pack is installed locally AND has passed
   * real end-to-end OCR verification tests. In Phase 3A only `eng` is verified.
   */
  readonly verifiedAndEnabled: boolean;
  /**
   * Optional SHA-256 hex digest pinned for the bundled npm package's traineddata file.
   * Verified when loading from the default installed `@tesseract.js-data/*` package.
   */
  readonly expectedSha256?: string;
}

/**
 * Declarative local OCR language pack catalog.
 * Only `eng` and `urd` are installed, integrity-verified, and enabled locally.
 * Additional entries exist solely for candidate planning and remain disabled until installed & tested.
 */
export const OCR_LANGUAGE_PACK_REGISTRY: Readonly<Record<string, OcrLanguagePackDefinition>> = {
  eng: { code: 'eng', displayName: 'English', script: 'LATIN', direction: 'ltr', npmPackage: '@tesseract.js-data/eng', verifiedAndEnabled: true },
  urd: {
    code: 'urd',
    displayName: 'Urdu',
    script: 'ARABIC',
    direction: 'rtl',
    npmPackage: '@tesseract.js-data/urd',
    verifiedAndEnabled: true,
    expectedSha256: '9e1860440339543c935fca7cee2ce5ac742b1d1249c4ba5982385ce19d23096f'
  },
  ara: { code: 'ara', displayName: 'Arabic', script: 'ARABIC', direction: 'rtl', npmPackage: '@tesseract.js-data/ara', verifiedAndEnabled: false },
  fas: { code: 'fas', displayName: 'Persian', script: 'ARABIC', direction: 'rtl', npmPackage: '@tesseract.js-data/fas', verifiedAndEnabled: false },
  pus: { code: 'pus', displayName: 'Pashto', script: 'ARABIC', direction: 'rtl', npmPackage: '@tesseract.js-data/pus', verifiedAndEnabled: false },
  hin: { code: 'hin', displayName: 'Hindi', script: 'DEVANAGARI', direction: 'ltr', npmPackage: '@tesseract.js-data/hin', verifiedAndEnabled: false },
  nep: { code: 'nep', displayName: 'Nepali', script: 'DEVANAGARI', direction: 'ltr', npmPackage: '@tesseract.js-data/nep', verifiedAndEnabled: false },
  ben: { code: 'ben', displayName: 'Bengali', script: 'BENGALI', direction: 'ltr', npmPackage: '@tesseract.js-data/ben', verifiedAndEnabled: false },
  sin: { code: 'sin', displayName: 'Sinhala', script: 'SINHALA', direction: 'ltr', npmPackage: '@tesseract.js-data/sin', verifiedAndEnabled: false },
  tam: { code: 'tam', displayName: 'Tamil', script: 'TAMIL', direction: 'ltr', npmPackage: '@tesseract.js-data/tam', verifiedAndEnabled: false },
  rus: { code: 'rus', displayName: 'Russian', script: 'CYRILLIC', direction: 'ltr', npmPackage: '@tesseract.js-data/rus', verifiedAndEnabled: false },
  ukr: { code: 'ukr', displayName: 'Ukrainian', script: 'CYRILLIC', direction: 'ltr', npmPackage: '@tesseract.js-data/ukr', verifiedAndEnabled: false },
  bul: { code: 'bul', displayName: 'Bulgarian', script: 'CYRILLIC', direction: 'ltr', npmPackage: '@tesseract.js-data/bul', verifiedAndEnabled: false },
  srp: { code: 'srp', displayName: 'Serbian (Cyrillic)', script: 'CYRILLIC', direction: 'ltr', npmPackage: '@tesseract.js-data/srp', verifiedAndEnabled: false },
  srp_latn: { code: 'srp_latn', displayName: 'Serbian (Latin)', script: 'LATIN', direction: 'ltr', npmPackage: '@tesseract.js-data/srp_latn', verifiedAndEnabled: false },
  mkd: { code: 'mkd', displayName: 'Macedonian', script: 'CYRILLIC', direction: 'ltr', npmPackage: '@tesseract.js-data/mkd', verifiedAndEnabled: false },
  kaz: { code: 'kaz', displayName: 'Kazakh', script: 'CYRILLIC', direction: 'ltr', npmPackage: '@tesseract.js-data/kaz', verifiedAndEnabled: false },
  kir: { code: 'kir', displayName: 'Kyrgyz', script: 'CYRILLIC', direction: 'ltr', npmPackage: '@tesseract.js-data/kir', verifiedAndEnabled: false },
  uzb: { code: 'uzb', displayName: 'Uzbek', script: 'LATIN', direction: 'ltr', npmPackage: '@tesseract.js-data/uzb', verifiedAndEnabled: false },
  uzb_cyrl: { code: 'uzb_cyrl', displayName: 'Uzbek (Cyrillic)', script: 'CYRILLIC', direction: 'ltr', npmPackage: '@tesseract.js-data/uzb_cyrl', verifiedAndEnabled: false },
  chi_sim: { code: 'chi_sim', displayName: 'Chinese (Simplified)', script: 'CJK', direction: 'ltr', npmPackage: '@tesseract.js-data/chi_sim', verifiedAndEnabled: false },
  chi_tra: { code: 'chi_tra', displayName: 'Chinese (Traditional)', script: 'CJK', direction: 'ltr', npmPackage: '@tesseract.js-data/chi_tra', verifiedAndEnabled: false },
  jpn: { code: 'jpn', displayName: 'Japanese', script: 'CJK', direction: 'ltr', npmPackage: '@tesseract.js-data/jpn', verifiedAndEnabled: false },
  kor: { code: 'kor', displayName: 'Korean', script: 'CJK', direction: 'ltr', npmPackage: '@tesseract.js-data/kor', verifiedAndEnabled: false },
  tha: { code: 'tha', displayName: 'Thai', script: 'THAI', direction: 'ltr', npmPackage: '@tesseract.js-data/tha', verifiedAndEnabled: false },
  vie: { code: 'vie', displayName: 'Vietnamese', script: 'LATIN', direction: 'ltr', npmPackage: '@tesseract.js-data/vie', verifiedAndEnabled: false },
  ell: { code: 'ell', displayName: 'Greek', script: 'GREEK', direction: 'ltr', npmPackage: '@tesseract.js-data/ell', verifiedAndEnabled: false },
  heb: { code: 'heb', displayName: 'Hebrew', script: 'HEBREW', direction: 'rtl', npmPackage: '@tesseract.js-data/heb', verifiedAndEnabled: false },
  kat: { code: 'kat', displayName: 'Georgian', script: 'GEORGIAN', direction: 'ltr', npmPackage: '@tesseract.js-data/kat', verifiedAndEnabled: false },
  amh: { code: 'amh', displayName: 'Amharic', script: 'ETHIOPIC', direction: 'ltr', npmPackage: '@tesseract.js-data/amh', verifiedAndEnabled: false },
  deu: { code: 'deu', displayName: 'German', script: 'LATIN', direction: 'ltr', npmPackage: '@tesseract.js-data/deu', verifiedAndEnabled: false },
  fra: { code: 'fra', displayName: 'French', script: 'LATIN', direction: 'ltr', npmPackage: '@tesseract.js-data/fra', verifiedAndEnabled: false },
  spa: { code: 'spa', displayName: 'Spanish', script: 'LATIN', direction: 'ltr', npmPackage: '@tesseract.js-data/spa', verifiedAndEnabled: false },
  por: { code: 'por', displayName: 'Portuguese', script: 'LATIN', direction: 'ltr', npmPackage: '@tesseract.js-data/por', verifiedAndEnabled: false },
  ita: { code: 'ita', displayName: 'Italian', script: 'LATIN', direction: 'ltr', npmPackage: '@tesseract.js-data/ita', verifiedAndEnabled: false },
  nld: { code: 'nld', displayName: 'Dutch', script: 'LATIN', direction: 'ltr', npmPackage: '@tesseract.js-data/nld', verifiedAndEnabled: false },
  pol: { code: 'pol', displayName: 'Polish', script: 'LATIN', direction: 'ltr', npmPackage: '@tesseract.js-data/pol', verifiedAndEnabled: false },
  tur: { code: 'tur', displayName: 'Turkish', script: 'LATIN', direction: 'ltr', npmPackage: '@tesseract.js-data/tur', verifiedAndEnabled: false },
  ron: { code: 'ron', displayName: 'Romanian', script: 'LATIN', direction: 'ltr', npmPackage: '@tesseract.js-data/ron', verifiedAndEnabled: false },
  ind: { code: 'ind', displayName: 'Indonesian', script: 'LATIN', direction: 'ltr', npmPackage: '@tesseract.js-data/ind', verifiedAndEnabled: false },
  msa: { code: 'msa', displayName: 'Malay', script: 'LATIN', direction: 'ltr', npmPackage: '@tesseract.js-data/msa', verifiedAndEnabled: false },
  tgl: { code: 'tgl', displayName: 'Tagalog', script: 'LATIN', direction: 'ltr', npmPackage: '@tesseract.js-data/tgl', verifiedAndEnabled: false }
};

export const VERIFIED_OCR_LANGUAGES: readonly string[] = Object.values(OCR_LANGUAGE_PACK_REGISTRY)
  .filter((p) => p.verifiedAndEnabled)
  .map((p) => p.code);

/**
 * Canonical ISO-3166-1 alpha-2 country -> ordered secondary OCR language candidates.
 * Used strictly for planning & intersecting with locally installed/verified packs.
 */
export const COUNTRY_SECONDARY_OCR_LANGUAGES: Readonly<Record<string, readonly string[]>> = {
  PK: ['urd'],
  SA: ['ara'],
  AE: ['ara'],
  EG: ['ara'],
  JO: ['ara'],
  KW: ['ara'],
  QA: ['ara'],
  BH: ['ara'],
  OM: ['ara'],
  IQ: ['ara'],
  LB: ['ara'],
  SY: ['ara'],
  YE: ['ara'],
  PS: ['ara'],
  LY: ['ara'],
  TN: ['ara'],
  DZ: ['ara'],
  MA: ['ara'],
  SD: ['ara'],
  MR: ['ara'],
  IR: ['fas'],
  AF: ['fas', 'pus'],
  IN: ['hin'],
  BD: ['ben'],
  LK: ['sin', 'tam'],
  NP: ['nep'],
  RU: ['rus'],
  BY: ['rus'],
  UA: ['ukr'],
  BG: ['bul'],
  RS: ['srp', 'srp_latn'],
  MK: ['mkd'],
  KZ: ['kaz', 'rus'],
  KG: ['kir', 'rus'],
  UZ: ['uzb', 'uzb_cyrl'],
  CN: ['chi_sim'],
  TW: ['chi_tra'],
  HK: ['chi_tra'],
  MO: ['chi_tra'],
  JP: ['jpn'],
  KR: ['kor'],
  TH: ['tha'],
  VN: ['vie'],
  GR: ['ell'],
  CY: ['ell'],
  IL: ['heb'],
  GE: ['kat'],
  ET: ['amh'],
  DE: ['deu'],
  AT: ['deu'],
  CH: ['deu', 'fra', 'ita'],
  LI: ['deu'],
  FR: ['fra'],
  BE: ['fra', 'nld'],
  MC: ['fra'],
  LU: ['fra', 'deu'],
  ES: ['spa'],
  MX: ['spa'],
  AR: ['spa'],
  CO: ['spa'],
  CL: ['spa'],
  PE: ['spa'],
  EC: ['spa'],
  VE: ['spa'],
  UY: ['spa'],
  PY: ['spa'],
  BO: ['spa'],
  GT: ['spa'],
  CR: ['spa'],
  PA: ['spa'],
  DO: ['spa'],
  HN: ['spa'],
  SV: ['spa'],
  NI: ['spa'],
  CU: ['spa'],
  PT: ['por'],
  BR: ['por'],
  AO: ['por'],
  MZ: ['por'],
  IT: ['ita'],
  SM: ['ita'],
  VA: ['ita'],
  NL: ['nld'],
  PL: ['pol'],
  TR: ['tur'],
  RO: ['ron'],
  MD: ['ron'],
  ID: ['ind'],
  MY: ['msa'],
  PH: ['tgl']
};

export interface LanguageCandidateSelection {
  documentType: IdentityDocumentType;
  canonicalCountry: string | null;
  primaryLanguages: readonly string[];
  secondaryLanguages: readonly string[];
  requestedCandidates: readonly string[];
  passportMrzEnglishOnly: boolean;
}

/**
 * Resolves ordered OCR language candidates from canonical ISO-2 country + document type.
 *
 * Passport rule:
 * - Primary pass is ALWAYS English-only (`['eng']`) so ICAO TD1/TD2/TD3 MRZ parsing
 *   cannot be corrupted by non-Latin script models.
 */
export function resolveLanguageCandidates(params: {
  documentType: IdentityDocumentType;
  documentCountry?: string | null;
}): LanguageCandidateSelection {
  const canonicalCountry = normalizeCountryCodeOrNull(params.documentCountry);
  const countrySecondary = canonicalCountry
    ? (COUNTRY_SECONDARY_OCR_LANGUAGES[canonicalCountry] ?? [])
    : [];

  const dedupedSecondary: string[] = [];
  for (const code of countrySecondary) {
    if (
      code !== 'eng' &&
      OCR_LANGUAGE_CODE_REGEX.test(code) &&
      code in OCR_LANGUAGE_PACK_REGISTRY &&
      !dedupedSecondary.includes(code)
    ) {
      dedupedSecondary.push(code);
    }
  }

  return {
    documentType: params.documentType,
    canonicalCountry,
    primaryLanguages: ['eng'],
    secondaryLanguages: dedupedSecondary,
    requestedCandidates: ['eng', ...dedupedSecondary],
    passportMrzEnglishOnly: params.documentType === 'PASSPORT'
  };
}

export function isRemoteOrUnsupportedOcrPath(rawPath: string): boolean {
  const trimmed = rawPath.trim().toLowerCase();
  if (!trimmed) return true;
  if (rawPath.includes('\0') || /[\r\n]/.test(rawPath)) return true;
  return (
    trimmed.startsWith('http://') ||
    trimmed.startsWith('https://') ||
    trimmed.startsWith('ftp://') ||
    trimmed.startsWith('sftp://') ||
    trimmed.startsWith('ws://') ||
    trimmed.startsWith('wss://') ||
    trimmed.startsWith('data:') ||
    trimmed.startsWith('blob:') ||
    trimmed.startsWith('file://') ||
    trimmed.startsWith('//') ||
    /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)
  );
}

function isPathInsideRoot(candidateRealPath: string, rootRealPath: string): boolean {
  const rel = path.relative(rootRealPath, candidateRealPath);
  if (rel === '') return true;
  return !rel.startsWith('..') && !path.isAbsolute(rel);
}

function isWebPublicDir(resolvedDir: string, cwd: string = process.cwd()): boolean {
  const publicDir = path.resolve(cwd, 'public');
  const distDir = path.resolve(cwd, 'dist');
  return isPathInsideRoot(resolvedDir, publicDir) || isPathInsideRoot(resolvedDir, distDir);
}

export function parseLanguageSpec(
  rawSpec: string | readonly string[] | undefined,
  maxLanguages: number = MAX_LANGUAGES_PER_PASS
): { ok: true; languages: string[] } | { ok: false; reason: string } {
  const cap = Math.max(1, Math.min(HARD_MAX_LANGUAGES_PER_PASS, Math.floor(maxLanguages)));
  const rawList =
    rawSpec === undefined
      ? ['eng']
      : typeof rawSpec === 'string'
        ? rawSpec.split('+')
        : [...rawSpec];

  if (rawList.length === 0) {
    return { ok: false, reason: 'At least one valid OCR language code is required.' };
  }

  const languages: string[] = [];
  for (const item of rawList) {
    if (typeof item !== 'string') {
      return { ok: false, reason: 'OCR language codes must be plain strings.' };
    }
    const code = item.trim().toLowerCase();
    if (!OCR_LANGUAGE_CODE_REGEX.test(code)) {
      return { ok: false, reason: 'Invalid OCR language code configured; automated verification could not run.' };
    }
    if (!languages.includes(code)) {
      languages.push(code);
    }
  }

  if (languages.length > cap) {
    return {
      ok: false,
      reason: `Too many OCR languages requested for a single pass (maximum ${cap}).`
    };
  }

  return { ok: true, languages };
}

export interface TrainedDataValidationResult {
  ok: boolean;
  realPath?: string;
  sizeBytes?: number;
  mtimeMs?: number;
  reason?: string;
}

/**
 * Validates that a traineddata file:
 * - resides inside `allowedRootRealPath` (even if symlinked)
 * - is a regular non-empty file within safe byte limits
 * - has valid binary magic header (gzip DEFLATE `1f 8b 08` or Tesseract traineddata header)
 */
export function validateTrainedDataFile(params: {
  filePath: string;
  allowedRootRealPath: string;
  gzip: boolean;
  verifyGzipStream?: boolean;
  expectedSha256?: string;
}): TrainedDataValidationResult {
  const { filePath, allowedRootRealPath, gzip, verifyGzipStream = false, expectedSha256 } = params;

  if (isRemoteOrUnsupportedOcrPath(filePath)) {
    return { ok: false, reason: 'Remote or invalid OCR language file path rejected.' };
  }

  let lstat: fs.Stats;
  try {
    lstat = fs.lstatSync(filePath);
  } catch {
    return { ok: false, reason: 'Local OCR language file is missing.' };
  }

  let realFilePath: string;
  let stat: fs.Stats;
  try {
    realFilePath = fs.realpathSync(filePath);
    if (!isPathInsideRoot(realFilePath, allowedRootRealPath)) {
      return {
        ok: false,
        reason: 'OCR language file resolves outside the allowed local directory.'
      };
    }
    stat = fs.statSync(realFilePath);
  } catch {
    return { ok: false, reason: 'OCR language file symlink target could not be verified.' };
  }

  if (!stat.isFile() || lstat.isDirectory() || lstat.isFIFO() || lstat.isSocket()) {
    return { ok: false, reason: 'OCR language file must be a regular local file.' };
  }

  const minBytes = gzip ? MIN_TRAINEDDATA_GZIP_BYTES : MIN_TRAINEDDATA_RAW_BYTES;
  if (stat.size < minBytes || stat.size > MAX_TRAINEDDATA_FILE_BYTES) {
    return { ok: false, reason: 'OCR language file size is outside valid local bounds.' };
  }

  let fd: number | null = null;
  try {
    fd = fs.openSync(realFilePath, 'r');
    const head = Buffer.alloc(16);
    const bytesRead = fs.readSync(fd, head, 0, 16, 0);
    if (bytesRead < 4) {
      return { ok: false, reason: 'OCR language file header is truncated.' };
    }

    if (gzip) {
      if (head[0] !== 0x1f || head[1] !== 0x8b || head[2] !== 0x08) {
        return { ok: false, reason: 'OCR language file failed gzip header verification.' };
      }
      if (expectedSha256 || verifyGzipStream) {
        const compressed = fs.readFileSync(realFilePath);
        if (expectedSha256) {
          const actualSha256 = crypto.createHash('sha256').update(compressed).digest('hex');
          if (actualSha256 !== expectedSha256.toLowerCase()) {
            return { ok: false, reason: 'OCR language file failed integrity checksum verification.' };
          }
        }
        if (verifyGzipStream) {
          const raw = zlib.gunzipSync(compressed, { maxOutputLength: MAX_TRAINEDDATA_FILE_BYTES });
          if (raw.length < MIN_TRAINEDDATA_RAW_BYTES) {
            return { ok: false, reason: 'Decompressed OCR language file is unexpectedly small.' };
          }
          const entryCount = raw.readUInt32LE(0);
          if (entryCount < 1 || entryCount > 64) {
            return { ok: false, reason: 'Decompressed OCR language file has an invalid header.' };
          }
        }
      }
    } else {
      // Reject gzipped, HTML, XML, JSON, or HTTP error payloads disguised as .traineddata
      if (head[0] === 0x1f && head[1] === 0x8b) {
        return { ok: false, reason: 'OCR language file is gzipped when uncompressed data was expected.' };
      }
      const asciiPrefix = head.subarray(0, Math.min(bytesRead, 8)).toString('ascii').toLowerCase();
      if (
        asciiPrefix.startsWith('<!') ||
        asciiPrefix.startsWith('<html') ||
        asciiPrefix.startsWith('<?xml') ||
        asciiPrefix.startsWith('{') ||
        asciiPrefix.startsWith('http')
      ) {
        return { ok: false, reason: 'OCR language file contains unexpected text instead of binary model data.' };
      }
      const entryCount = head.readUInt32LE(0);
      if (entryCount < 1 || entryCount > 64) {
        return { ok: false, reason: 'OCR language file failed binary header verification.' };
      }
    }
  } catch {
    return { ok: false, reason: 'OCR language file contents could not be verified.' };
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // Ignore close error
      }
    }
  }

  return {
    ok: true,
    realPath: realFilePath,
    sizeBytes: stat.size,
    mtimeMs: Math.floor(stat.mtimeMs)
  };
}

export interface LocalLanguageSourceMap {
  /** Optional explicit per-language local source directories (e.g., for multi-package layouts/tests). */
  readonly packageDirs?: Readonly<Record<string, string>>;
  /** Optional override directory (analogous to IDENTITY_OCR_LANG_PATH). */
  readonly langPath?: string;
  /** Optional allowlist of root directories that an override langPath must reside within. */
  readonly allowedOverrideRoots?: readonly string[];
  /** Private directory root for unified multi-language sets (must be outside public/dist). */
  readonly unifiedCacheRoot?: string;
  /** Allow unverified language codes explicitly when testing multi-pack resolution. */
  readonly allowUnverifiedPacks?: boolean;
  /** Enforce strict gzip integrity decompression when creating a unified directory. */
  readonly verifyGzipStream?: boolean;
  /** Maximum number of languages combined in a single Tesseract pass. */
  readonly maxLanguagesPerPass?: number;
  readonly gzip?: boolean;
  readonly env?: NodeJS.ProcessEnv;
  readonly cwd?: string;
}

export interface VerifiedLocalLanguageFile {
  code: string;
  realPath: string;
  sourceDir: string;
  sizeBytes: number;
  mtimeMs: number;
}

export type UnifiedLangDirResult =
  | {
      ok: true;
      langPath: string;
      languages: string[];
      languageString: string;
      gzip: boolean;
      unified: boolean;
      files: VerifiedLocalLanguageFile[];
    }
  | {
      ok: false;
      missingLanguages: string[];
      reason: string;
    };

function validateLocalDirectoryPath(
  rawDir: string,
  opts: { allowedRoots?: readonly string[]; cwd?: string; label: string }
): { ok: true; realDir: string } | { ok: false; reason: string } {
  if (typeof rawDir !== 'string' || !rawDir.trim()) {
    return { ok: false, reason: `${opts.label} must be a non-empty local directory path.` };
  }
  if (isRemoteOrUnsupportedOcrPath(rawDir)) {
    return { ok: false, reason: `Remote ${opts.label} URLs are forbidden; local language data is required.` };
  }

  const resolved = path.resolve(rawDir.trim());
  if (isWebPublicDir(resolved, opts.cwd)) {
    return { ok: false, reason: `${opts.label} must not point inside a web-served public or dist directory.` };
  }

  let lstat: fs.Stats;
  let realDir: string;
  try {
    lstat = fs.lstatSync(resolved);
    realDir = fs.realpathSync(resolved);
  } catch {
    return { ok: false, reason: `${opts.label} does not exist or cannot be accessed locally.` };
  }

  if (isWebPublicDir(realDir, opts.cwd)) {
    return { ok: false, reason: `${opts.label} must not resolve inside a web-served public or dist directory.` };
  }

  // Reject dangling or non-directory paths
  let stat: fs.Stats;
  try {
    stat = fs.statSync(realDir);
  } catch {
    return { ok: false, reason: `${opts.label} target is unavailable.` };
  }
  if (!stat.isDirectory() || lstat.isFile()) {
    return { ok: false, reason: `${opts.label} must be a local directory.` };
  }

  if (opts.allowedRoots && opts.allowedRoots.length > 0) {
    const allowed = opts.allowedRoots.some((root) => {
      if (isRemoteOrUnsupportedOcrPath(root)) return false;
      try {
        const realRoot = fs.realpathSync(path.resolve(root));
        return isPathInsideRoot(realDir, realRoot);
      } catch {
        return false;
      }
    });
    if (!allowed) {
      return {
        ok: false,
        reason: `${opts.label} is outside the permitted local OCR language root directories.`
      };
    }
  }

  return { ok: true, realDir };
}

function locateSingleLanguagePack(
  code: string,
  gzip: boolean,
  options: LocalLanguageSourceMap
): { ok: true; file: VerifiedLocalLanguageFile } | { ok: false; reason: string } {
  const env = options.env ?? process.env;
  const cwd = options.cwd ?? process.cwd();
  const def = OCR_LANGUAGE_PACK_REGISTRY[code];
  const allowUnverified = options.allowUnverifiedPacks === true;

  if (!allowUnverified && (!def || !def.verifiedAndEnabled)) {
    return {
      ok: false,
      reason: `Local OCR language pack "${code}" is not enabled or verified for production use.`
    };
  }

  const rawOverride = options.langPath ?? env.IDENTITY_OCR_LANG_PATH;
  const hasOverride = rawOverride !== undefined && rawOverride.trim() !== '';

  // 1. Explicit directory override (never silently falls back to npm packages or CDN)
  if (hasOverride) {
    const dirCheck = validateLocalDirectoryPath(rawOverride!, {
      allowedRoots: options.allowedOverrideRoots,
      cwd,
      label: 'OCR language directory'
    });
    if (!dirCheck.ok) {
      return { ok: false, reason: dirCheck.reason };
    }
    const candidateFile = path.join(dirCheck.realDir, `${code}.traineddata${gzip ? '.gz' : ''}`);
    const fileCheck = validateTrainedDataFile({
      filePath: candidateFile,
      allowedRootRealPath: dirCheck.realDir,
      gzip,
      verifyGzipStream: options.verifyGzipStream
    });
    if (!fileCheck.ok || !fileCheck.realPath) {
      return {
        ok: false,
        reason: fileCheck.reason ?? `Local OCR language file for "${code}" is missing.`
      };
    }
    return {
      ok: true,
      file: {
        code,
        realPath: fileCheck.realPath,
        sourceDir: dirCheck.realDir,
        sizeBytes: fileCheck.sizeBytes ?? 0,
        mtimeMs: fileCheck.mtimeMs ?? 0
      }
    };
  }

  // 2. Explicit per-language package directory map (useful for multi-package layouts & isolated tests)
  if (options.packageDirs && Object.prototype.hasOwnProperty.call(options.packageDirs, code)) {
    const pkgDirRaw = options.packageDirs[code];
    const dirCheck = validateLocalDirectoryPath(pkgDirRaw, {
      allowedRoots: options.allowedOverrideRoots,
      cwd,
      label: `OCR package directory for "${code}"`
    });
    if (!dirCheck.ok) {
      return { ok: false, reason: dirCheck.reason };
    }
    const candidateFile = path.join(dirCheck.realDir, `${code}.traineddata${gzip ? '.gz' : ''}`);
    const fileCheck = validateTrainedDataFile({
      filePath: candidateFile,
      allowedRootRealPath: dirCheck.realDir,
      gzip,
      verifyGzipStream: options.verifyGzipStream
    });
    if (!fileCheck.ok || !fileCheck.realPath) {
      return {
        ok: false,
        reason: fileCheck.reason ?? `Local OCR language file for "${code}" is missing.`
      };
    }
    return {
      ok: true,
      file: {
        code,
        realPath: fileCheck.realPath,
        sourceDir: dirCheck.realDir,
        sizeBytes: fileCheck.sizeBytes ?? 0,
        mtimeMs: fileCheck.mtimeMs ?? 0
      }
    };
  }

  // 3. Installed local @tesseract.js-data/<lang> npm package (strictly local, zero CDN)
  const pkgName = def?.npmPackage ?? `@tesseract.js-data/${code}`;
  try {
    const pkgJsonPath = requireFromHere.resolve(`${pkgName}/package.json`);
    const pkgRoot = fs.realpathSync(path.dirname(pkgJsonPath));
    const dataDir = path.join(pkgRoot, '4.0.0_best_int');
    const dirCheck = validateLocalDirectoryPath(dataDir, {
      allowedRoots: [pkgRoot],
      cwd,
      label: `Installed OCR package directory for "${code}"`
    });
    if (!dirCheck.ok) {
      return { ok: false, reason: dirCheck.reason };
    }
    const candidateFile = path.join(dirCheck.realDir, `${code}.traineddata${gzip ? '.gz' : ''}`);
    const fileCheck = validateTrainedDataFile({
      filePath: candidateFile,
      allowedRootRealPath: pkgRoot,
      gzip,
      verifyGzipStream: options.verifyGzipStream ?? Boolean(def?.expectedSha256),
      expectedSha256: gzip ? def?.expectedSha256 : undefined
    });
    if (!fileCheck.ok || !fileCheck.realPath) {
      return {
        ok: false,
        reason: fileCheck.reason ?? `Local OCR language file for "${code}" is missing.`
      };
    }
    return {
      ok: true,
      file: {
        code,
        realPath: fileCheck.realPath,
        sourceDir: dirCheck.realDir,
        sizeBytes: fileCheck.sizeBytes ?? 0,
        mtimeMs: fileCheck.mtimeMs ?? 0
      }
    };
  } catch {
    return {
      ok: false,
      reason: `Local OCR language pack "${code}" is not installed; automated verification could not run.`
    };
  }
}

function materializeUnifiedDirectory(
  files: readonly VerifiedLocalLanguageFile[],
  gzip: boolean,
  options: LocalLanguageSourceMap
): { ok: true; langPath: string } | { ok: false; reason: string } {
  const cwd = options.cwd ?? process.cwd();
  const baseRootRaw =
    options.unifiedCacheRoot && options.unifiedCacheRoot.trim() !== ''
      ? options.unifiedCacheRoot.trim()
      : path.join(os.tmpdir(), 'workervibes-ocr-langs');

  if (isRemoteOrUnsupportedOcrPath(baseRootRaw)) {
    return { ok: false, reason: 'Unified OCR language cache directory must be a local path.' };
  }

  const baseRoot = path.resolve(baseRootRaw);
  if (isWebPublicDir(baseRoot, cwd)) {
    return {
      ok: false,
      reason: 'Unified OCR language cache directory must not reside inside public or dist.'
    };
  }

  try {
    if (fs.existsSync(baseRoot)) {
      const rootLstat = fs.lstatSync(baseRoot);
      if (rootLstat.isSymbolicLink() || !rootLstat.isDirectory()) {
        return {
          ok: false,
          reason: 'Unified OCR language cache root must be a real non-symlink directory.'
        };
      }
    } else {
      fs.mkdirSync(baseRoot, { recursive: true, mode: 0o700 });
    }
  } catch {
    return { ok: false, reason: 'Failed to prepare local unified OCR language directory.' };
  }

  const fingerprintInput = files
    .map((f) => `${f.code}:${f.realPath}:${f.sizeBytes}:${f.mtimeMs}`)
    .sort()
    .join('|') + `|gz=${gzip ? '1' : '0'}`;
  const dirKey = crypto.createHash('sha256').update(fingerprintInput).digest('hex').slice(0, 24);
  const unifiedDir = path.join(baseRoot, dirKey);

  try {
    if (fs.existsSync(unifiedDir)) {
      const stat = fs.lstatSync(unifiedDir);
      if (stat.isSymbolicLink() || !stat.isDirectory()) {
        return { ok: false, reason: 'Unified OCR language directory is invalid.' };
      }
    } else {
      fs.mkdirSync(unifiedDir, { recursive: false, mode: 0o700 });
    }

    const unifiedReal = fs.realpathSync(unifiedDir);
    for (const file of files) {
      const destName = `${file.code}.traineddata${gzip ? '.gz' : ''}`;
      const destPath = path.join(unifiedReal, destName);
      if (fs.existsSync(destPath)) {
        const existingCheck = validateTrainedDataFile({
          filePath: destPath,
          allowedRootRealPath: unifiedReal,
          gzip
        });
        if (existingCheck.ok && existingCheck.sizeBytes === file.sizeBytes) {
          continue;
        }
        fs.unlinkSync(destPath);
      }

      const content = fs.readFileSync(file.realPath);
      const tmpPath = path.join(unifiedReal, `.${destName}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`);
      fs.writeFileSync(tmpPath, content, { mode: 0o600 });
      fs.renameSync(tmpPath, destPath);
    }

    return { ok: true, langPath: unifiedReal };
  } catch {
    return { ok: false, reason: 'Failed to assemble verified local unified OCR language directory.' };
  }
}

/**
 * Resolves one or more requested Tesseract language packs into a single, verified,
 * strictly local `langPath` directory suitable for `createWorker(langs, oem, { langPath })`.
 *
 * Guarantees:
 * - Never returns a remote URL, empty path, or missing language pack.
 * - Never falls back to CDN or another directory when an override fails validation.
 * - Multi-directory sets are assembled into a private regular-file unified directory.
 */
export function resolveUnifiedLocalLangDir(
  rawLanguageSpec: string | readonly string[] | undefined,
  options: LocalLanguageSourceMap = {}
): UnifiedLangDirResult {
  const gzip = options.gzip ?? true;
  const parsed = parseLanguageSpec(
    rawLanguageSpec,
    options.maxLanguagesPerPass ?? MAX_LANGUAGES_PER_PASS
  );
  if (!parsed.ok) {
    return {
      ok: false,
      missingLanguages: [],
      reason: parsed.reason
    };
  }

  const verifiedFiles: VerifiedLocalLanguageFile[] = [];
  const missingLanguages: string[] = [];
  let firstErrorReason: string | null = null;

  for (const code of parsed.languages) {
    const located = locateSingleLanguagePack(code, gzip, options);
    if (!located.ok) {
      missingLanguages.push(code);
      if (!firstErrorReason) firstErrorReason = located.reason;
      continue;
    }
    verifiedFiles.push(located.file);
  }

  if (missingLanguages.length > 0 || verifiedFiles.length !== parsed.languages.length) {
    return {
      ok: false,
      missingLanguages,
      reason:
        firstErrorReason ??
        'Requested local OCR language pack(s) are not installed or could not be verified.'
    };
  }

  const uniqueDirs = new Set(verifiedFiles.map((f) => f.sourceDir));
  if (uniqueDirs.size === 1) {
    const singleDir = verifiedFiles[0].sourceDir;
    return {
      ok: true,
      langPath: singleDir,
      languages: parsed.languages,
      languageString: parsed.languages.join('+'),
      gzip,
      unified: false,
      files: verifiedFiles
    };
  }

  const unified = materializeUnifiedDirectory(verifiedFiles, gzip, options);
  if (!unified.ok) {
    return {
      ok: false,
      missingLanguages: [],
      reason: unified.reason
    };
  }

  return {
    ok: true,
    langPath: unified.langPath,
    languages: parsed.languages,
    languageString: parsed.languages.join('+'),
    gzip,
    unified: true,
    files: verifiedFiles
  };
}

export interface DocumentLanguagePlan {
  selection: LanguageCandidateSelection;
  primaryLanguages: string[];
  secondaryLanguages: string[];
  missingSecondaryLanguages: string[];
  primaryLangDir: UnifiedLangDirResult;
  secondaryLangDir: UnifiedLangDirResult | null;
}

/**
 * Intersects requested country/document language candidates against verified,
 * locally installed packs without ever attempting to load missing packs.
 *
 * For PASSPORT documents, `primaryLanguages` is strictly `['eng']` so MRZ parsing
 * is never exposed to non-Latin script packs.
 */
export function resolveVerifiedLanguagePlan(params: {
  documentType: IdentityDocumentType;
  documentCountry?: string | null;
  options?: LocalLanguageSourceMap;
}): DocumentLanguagePlan {
  const options = params.options ?? {};
  const selection = resolveLanguageCandidates({
    documentType: params.documentType,
    documentCountry: params.documentCountry
  });

  const primaryLangDir = resolveUnifiedLocalLangDir(selection.primaryLanguages, options);

  // Intersect secondary candidates with locally verified packs only
  const verifiedSecondary: string[] = [];
  const missingSecondary: string[] = [];
  const gzip = options.gzip ?? true;

  for (const code of selection.secondaryLanguages) {
    const check = locateSingleLanguagePack(code, gzip, options);
    if (check.ok) {
      verifiedSecondary.push(code);
    } else {
      missingSecondary.push(code);
    }
  }

  let secondaryLangDir: UnifiedLangDirResult | null = null;
  if (verifiedSecondary.length > 0) {
    const limitedSecondary = verifiedSecondary.slice(0, 1); // Max 1 secondary script pack per pass
    const resolved = resolveUnifiedLocalLangDir(limitedSecondary, options);
    secondaryLangDir = resolved.ok ? resolved : null;
  }

  return {
    selection,
    primaryLanguages: primaryLangDir.ok ? primaryLangDir.languages : [],
    secondaryLanguages: secondaryLangDir?.ok ? secondaryLangDir.languages : [],
    missingSecondaryLanguages: missingSecondary,
    primaryLangDir,
    secondaryLangDir
  };
}

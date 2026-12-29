import type { IdentityDocumentType } from '../../shared/types.ts';
import { compareIdentityNames, parseOcrDateToIso } from '../localOcr.ts';
import { normalizeCountryCodeOrNull } from './countryRegistry.ts';
import { normalizeMixedScriptNumericText } from './multilingualNormalizer.ts';
import {
  normalizePakistanCnicNumber,
  PK_NATIONAL_ID_PROFILE_ID
} from './profiles/pkNationalId.ts';
import type {
  ExtractedFieldProvenance,
  OcrImageSide,
  OcrMrzFormat,
  OcrSideExtractionResult
} from './types.ts';

/**
 * Comparable identity field categories shared across front/data_page and back images.
 * `documentCountry` (issuing country) and `nationality` are kept strictly distinct.
 */
export type DocumentSideComparableField =
  | 'documentNumber'
  | 'legalFullName'
  | 'dateOfBirth'
  | 'expiryDate'
  | 'documentCountry'
  | 'nationality'
  | 'sex';

export type DocumentSidePairingOutcome = 'STRONG_MATCH' | 'MISMATCH' | 'INCONCLUSIVE';

export type FieldComparisonStatus =
  | 'MATCH'
  | 'MISMATCH'
  | 'MISSING_PRIMARY'
  | 'MISSING_BACK'
  | 'MISSING_BOTH'
  | 'UNRELIABLE';

export type FieldEvidenceStrength = 'STRONG' | 'CORROBORATING' | 'WEAK' | 'NONE';

export type DocumentSideComparisonReasonCode =
  | 'STRONG_SHARED_IDENTIFIER_MATCH'
  | 'CONFLICTING_SHARED_FIELDS'
  | 'DOCUMENT_TYPE_CONFLICT'
  | 'OPTIONAL_BACK_NOT_PROVIDED'
  | 'BACK_IMAGE_MISSING'
  | 'PRIMARY_SIDE_UNREADABLE'
  | 'BACK_SIDE_UNREADABLE'
  | 'WEAK_EVIDENCE_ONLY'
  | 'NO_SHARED_IDENTIFIER';

/**
 * Privacy-safe per-field comparison summary.
 * Contains ONLY field categories, sides, evidence strength, and outcome codes —
 * never raw OCR text, plaintext document numbers, or extracted field values.
 */
export interface DocumentSideFieldComparison {
  field: DocumentSideComparableField;
  status: FieldComparisonStatus;
  strength: FieldEvidenceStrength;
  sidesCompared: readonly OcrImageSide[];
  matchDetail?: 'EXACT' | 'DIACRITIC_FOLDED' | 'REORDERED' | 'NORMALIZED';
  mrzCheckDigitValidated?: {
    primary: boolean;
    back: boolean;
  };
}

/**
 * Declarative pairing policy enabling country/document-specific rules
 * without modifying core comparator logic.
 */
export interface DocumentSidePairingPolicy {
  readonly id: string;
  /** Canonical ISO-3166-1 alpha-2 country codes, or ['*'] for generic fallback. */
  readonly countries: readonly string[];
  readonly documentTypes: readonly IdentityDocumentType[];
  /** Fields capable of establishing STRONG_MATCH when reliably extracted and equal on both sides. */
  readonly strongIdentifiers: readonly DocumentSideComparableField[];
  /** Whether the document type requires a back image. */
  readonly backRequired: boolean;
  /**
   * Reserved for future verified country profiles. Disabled by default so missing
   * strong identifiers always resolve safely to INCONCLUSIVE.
   */
  readonly allowsWeakPairing: boolean;
}

export interface DocumentSideComparisonRequest {
  documentType: IdentityDocumentType;
  documentCountry?: string | null;
  primary: OcrSideExtractionResult;
  back?: OcrSideExtractionResult;
  minFieldConfidence?: number;
  customPolicies?: readonly DocumentSidePairingPolicy[];
}

export interface DocumentSideComparisonResult {
  outcome: DocumentSidePairingOutcome;
  reasonCode: DocumentSideComparisonReasonCode;
  /** Safe, non-sensitive summary suitable for internal audit records. */
  reason: string;
  policyId: string;
  documentType: IdentityDocumentType;
  canonicalCountry: string | null;
  comparisonPerformed: boolean;
  sidesEvaluated: readonly OcrImageSide[];
  fieldComparisons: DocumentSideFieldComparison[];
  matchedStrongFields: DocumentSideComparableField[];
  matchedCorroboratingFields: DocumentSideComparableField[];
  matchedWeakFields: DocumentSideComparableField[];
  conflictingFields: DocumentSideComparableField[];
  unreliableFields: DocumentSideComparableField[];
  documentTypeConflict: boolean;
  invalidMrzDetected: boolean;
  notes: string[];
}

const DEFAULT_MIN_FIELD_CONFIDENCE = 0.5;
const MRZ_CHECK_DIGIT_COVERED_FIELDS = new Set<DocumentSideComparableField>([
  'documentNumber',
  'dateOfBirth',
  'expiryDate'
]);

export const PK_NATIONAL_ID_PAIRING_POLICY_ID = PK_NATIONAL_ID_PROFILE_ID;

const DEFAULT_PAIRING_POLICIES: readonly DocumentSidePairingPolicy[] = [
  {
    id: PK_NATIONAL_ID_PAIRING_POLICY_ID,
    countries: ['PK'],
    documentTypes: ['NATIONAL_ID'],
    strongIdentifiers: ['documentNumber'],
    backRequired: true,
    allowsWeakPairing: false
  },
  {
    id: 'default-national-id',
    countries: ['*'],
    documentTypes: ['NATIONAL_ID'],
    strongIdentifiers: ['documentNumber'],
    backRequired: true,
    allowsWeakPairing: false
  },
  {
    id: 'default-drivers-license',
    countries: ['*'],
    documentTypes: ['DRIVERS_LICENSE'],
    strongIdentifiers: ['documentNumber'],
    backRequired: true,
    allowsWeakPairing: false
  },
  {
    id: 'default-passport',
    countries: ['*'],
    documentTypes: ['PASSPORT'],
    strongIdentifiers: ['documentNumber'],
    backRequired: false,
    allowsWeakPairing: false
  }
];

/**
 * Resolves the most specific comparison policy for the canonical country and document type.
 * Country-specific custom policies take precedence over wildcard ['*'] fallbacks.
 */
export function resolveDocumentSidePairingPolicy(params: {
  documentType: IdentityDocumentType;
  documentCountry?: string | null;
  customPolicies?: readonly DocumentSidePairingPolicy[];
}): DocumentSidePairingPolicy {
  const canonicalCountry = normalizeCountryCodeOrNull(params.documentCountry);
  const allPolicies = [...(params.customPolicies ?? []), ...DEFAULT_PAIRING_POLICIES];

  if (canonicalCountry) {
    const exactMatch = allPolicies.find(
      (p) =>
        p.documentTypes.includes(params.documentType) &&
        p.countries.some((c) => c.trim().toUpperCase() === canonicalCountry)
    );
    if (exactMatch) return exactMatch;
  }

  const wildcardMatch = allPolicies.find(
    (p) =>
      p.documentTypes.includes(params.documentType) &&
      p.countries.includes('*')
  );
  if (wildcardMatch) return wildcardMatch;

  return {
    id: 'fallback-strict',
    countries: ['*'],
    documentTypes: [params.documentType],
    strongIdentifiers: ['documentNumber'],
    backRequired: params.documentType !== 'PASSPORT',
    allowsWeakPairing: false
  };
}

function isMrzSource(source: string | undefined): boolean {
  return source === 'mrz_td1' || source === 'mrz_td2' || source === 'mrz_td3';
}

function normalizeDocNumberForSideCompare(
  documentType: IdentityDocumentType,
  raw: string
): string | null {
  const normalized = normalizeMixedScriptNumericText(raw);
  const cleaned = normalized.replace(/[\s\-_.\/]+/g, '').toUpperCase();
  if (!/^[A-Z0-9]+$/.test(cleaned)) return null;
  const minLen = documentType === 'DRIVERS_LICENSE' ? 4 : 5;
  const maxLen = documentType === 'PASSPORT' ? 20 : 24;
  if (cleaned.length < minLen || cleaned.length > maxLen) return null;
  return cleaned;
}

function normalizeSexMarker(raw: string): 'M' | 'F' | 'X' | null {
  const cleaned = raw.trim().toUpperCase();
  if (cleaned === 'M' || cleaned === 'F' || cleaned === 'X') return cleaned;
  return null;
}

interface ReliableSideField {
  present: boolean;
  reliable: boolean;
  value: string | null;
  checkDigitValidated: boolean;
}

function getReliableSideField(
  sideResult: OcrSideExtractionResult,
  field: DocumentSideComparableField,
  minFieldConfidence: number
): ReliableSideField {
  if (
    sideResult.status !== 'EXTRACTED' ||
    !sideResult.result ||
    sideResult.result.isUnreadable
  ) {
    return { present: false, reliable: false, value: null, checkDigitValidated: false };
  }

  const fields = sideResult.result.fields;
  const sideConflicts = sideResult.result.conflictingFields;
  if (
    Array.isArray(sideConflicts) &&
    (sideConflicts as readonly string[]).includes(field)
  ) {
    // Ambiguous/conflicting OCR candidates on this side must never be treated as reliable.
    return { present: true, reliable: false, value: null, checkDigitValidated: false };
  }

  const rawVal = fields[field];
  if (typeof rawVal !== 'string' || rawVal.trim().length === 0) {
    return { present: false, reliable: false, value: null, checkDigitValidated: false };
  }

  const prov: ExtractedFieldProvenance<string> | undefined =
    sideResult.result.provenance?.[field] as ExtractedFieldProvenance<string> | undefined;
  const mrzStatus = sideResult.result.mrzStatus;
  const fromMrz = isMrzSource(prov?.source);

  // Never trust any MRZ-derived field when the side's MRZ check-digit validation failed.
  if (fromMrz && mrzStatus === 'INVALID') {
    return { present: true, reliable: false, value: null, checkDigitValidated: false };
  }
  if (prov?.checkDigitValidated === false) {
    return { present: true, reliable: false, value: null, checkDigitValidated: false };
  }

  const checkDigitValidated =
    fromMrz &&
    mrzStatus === 'VALID' &&
    prov?.checkDigitValidated === true &&
    MRZ_CHECK_DIGIT_COVERED_FIELDS.has(field);

  const effectiveConfidence =
    prov?.confidence !== undefined ? prov.confidence : fields.confidence ?? null;

  // Only fully check-digit-validated MRZ fields may bypass the page-level confidence floor.
  const meetsConfidence =
    checkDigitValidated ||
    (effectiveConfidence !== null &&
      Number.isFinite(effectiveConfidence) &&
      effectiveConfidence >= minFieldConfidence);

  if (!meetsConfidence) {
    return { present: true, reliable: false, value: null, checkDigitValidated: false };
  }

  return {
    present: true,
    reliable: true,
    value: rawVal,
    checkDigitValidated
  };
}

function getFieldStrength(
  field: DocumentSideComparableField,
  policy: DocumentSidePairingPolicy
): FieldEvidenceStrength {
  if (policy.strongIdentifiers.includes(field)) return 'STRONG';
  if (field === 'legalFullName') return 'WEAK';
  return 'CORROBORATING';
}

function detectDocumentTypeConflict(
  documentType: IdentityDocumentType,
  primary: OcrSideExtractionResult,
  back: OcrSideExtractionResult
): boolean {
  const pFormat: OcrMrzFormat | null | undefined =
    primary.result?.mrzStatus === 'VALID' ? primary.result.detectedMrzFormat : null;
  const bFormat: OcrMrzFormat | null | undefined =
    back.result?.mrzStatus === 'VALID' ? back.result.detectedMrzFormat : null;

  if (pFormat && bFormat && pFormat !== bFormat) {
    return true;
  }
  if (documentType === 'PASSPORT' && bFormat === 'TD1') {
    return true;
  }
  if ((documentType === 'NATIONAL_ID' || documentType === 'DRIVERS_LICENSE') && bFormat === 'TD3') {
    return true;
  }
  return false;
}

const COMPARABLE_FIELDS: readonly DocumentSideComparableField[] = [
  'documentNumber',
  'legalFullName',
  'dateOfBirth',
  'expiryDate',
  'documentCountry',
  'nationality',
  'sex'
];

function formatFieldCategoryLabel(field: DocumentSideComparableField): string {
  switch (field) {
    case 'documentNumber':
      return 'document number';
    case 'legalFullName':
      return 'legal full name';
    case 'dateOfBirth':
      return 'date of birth';
    case 'expiryDate':
      return 'expiry date';
    case 'documentCountry':
      return 'issuing country';
    case 'nationality':
      return 'nationality';
    case 'sex':
      return 'sex marker';
  }
}

/**
 * Pure, independently testable cross-image comparator evaluating whether separate
 * primary (front/data_page) and back OCR side results support the same physical
 * identity document.
 *
 * Security & privacy guarantees:
 * - Operates strictly in memory on independent per-side results (never merged output).
 * - Never returns raw OCR text, plaintext document numbers, or extracted field values.
 * - Never treats matching names alone as proof of pairing.
 * - Never compares issuing country (`documentCountry`) against `nationality`.
 * - Never claims barcode verification, visual image similarity, or physical authenticity.
 */
export function compareDocumentSides(
  params: DocumentSideComparisonRequest
): DocumentSideComparisonResult {
  const minFieldConfidence =
    params.minFieldConfidence ?? DEFAULT_MIN_FIELD_CONFIDENCE;
  const canonicalCountry = normalizeCountryCodeOrNull(params.documentCountry);
  const policy = resolveDocumentSidePairingPolicy({
    documentType: params.documentType,
    documentCountry: canonicalCountry,
    customPolicies: params.customPolicies
  });
  const notes: string[] = [];
  const sidesEvaluated: OcrImageSide[] = params.back
    ? [params.primary.side, params.back.side]
    : [params.primary.side];

  const invalidMrzDetected =
    params.primary.result?.mrzStatus === 'INVALID' ||
    params.back?.result?.mrzStatus === 'INVALID';
  if (invalidMrzDetected) {
    notes.push('Invalid MRZ detected on at least one image side; MRZ fields from that side were excluded from strong evidence.');
  }

  const makeEarlyResult = (
    outcome: DocumentSidePairingOutcome,
    reasonCode: DocumentSideComparisonReasonCode,
    reason: string
  ): DocumentSideComparisonResult => ({
    outcome,
    reasonCode,
    reason,
    policyId: policy.id,
    documentType: params.documentType,
    canonicalCountry,
    comparisonPerformed: false,
    sidesEvaluated,
    fieldComparisons: [],
    matchedStrongFields: [],
    matchedCorroboratingFields: [],
    matchedWeakFields: [],
    conflictingFields: [],
    unreliableFields: [],
    documentTypeConflict: false,
    invalidMrzDetected,
    notes
  });

  if (!params.back) {
    if (!policy.backRequired) {
      return makeEarlyResult(
        'INCONCLUSIVE',
        'OPTIONAL_BACK_NOT_PROVIDED',
        'No optional back image was provided for comparison.'
      );
    }
    return makeEarlyResult(
      'INCONCLUSIVE',
      'BACK_IMAGE_MISSING',
      'Required back image was not provided for cross-image comparison.'
    );
  }

  if (
    params.primary.status !== 'EXTRACTED' ||
    !params.primary.result ||
    params.primary.result.isUnreadable
  ) {
    return makeEarlyResult(
      'INCONCLUSIVE',
      'PRIMARY_SIDE_UNREADABLE',
      `Primary image side (${params.primary.status}) could not be reliably read for cross-image comparison.`
    );
  }

  if (
    params.back.status !== 'EXTRACTED' ||
    !params.back.result ||
    params.back.result.isUnreadable
  ) {
    return makeEarlyResult(
      'INCONCLUSIVE',
      'BACK_SIDE_UNREADABLE',
      `Back image side (${params.back.status}) could not be reliably read for cross-image comparison.`
    );
  }

  const documentTypeConflict = detectDocumentTypeConflict(
    params.documentType,
    params.primary,
    params.back
  );

  const fieldComparisons: DocumentSideFieldComparison[] = [];
  const matchedStrongFields: DocumentSideComparableField[] = [];
  const matchedCorroboratingFields: DocumentSideComparableField[] = [];
  const matchedWeakFields: DocumentSideComparableField[] = [];
  const conflictingFields: DocumentSideComparableField[] = [];
  const unreliableFields: DocumentSideComparableField[] = [];

  for (const field of COMPARABLE_FIELDS) {
    const strength = getFieldStrength(field, policy);
    const pField = getReliableSideField(params.primary, field, minFieldConfidence);
    const bField = getReliableSideField(params.back, field, minFieldConfidence);

    if (!pField.present && !bField.present) {
      fieldComparisons.push({
        field,
        status: 'MISSING_BOTH',
        strength: 'NONE',
        sidesCompared: []
      });
      continue;
    }
    if (!pField.present) {
      fieldComparisons.push({
        field,
        status: 'MISSING_PRIMARY',
        strength: 'NONE',
        sidesCompared: [params.back.side]
      });
      continue;
    }
    if (!bField.present) {
      fieldComparisons.push({
        field,
        status: 'MISSING_BACK',
        strength: 'NONE',
        sidesCompared: [params.primary.side]
      });
      continue;
    }
    if (!pField.reliable || !bField.reliable || pField.value === null || bField.value === null) {
      unreliableFields.push(field);
      fieldComparisons.push({
        field,
        status: 'UNRELIABLE',
        strength: 'NONE',
        sidesCompared: [params.primary.side, params.back.side]
      });
      continue;
    }

    const mrzMeta =
      pField.checkDigitValidated || bField.checkDigitValidated
        ? { primary: pField.checkDigitValidated, back: bField.checkDigitValidated }
        : undefined;

    let comparisonOutcome: 'MATCH' | 'MISMATCH' | 'UNRELIABLE' = 'UNRELIABLE';
    let matchDetail: DocumentSideFieldComparison['matchDetail'];

    if (field === 'documentNumber') {
      const isPkCnicPolicy = policy.id === PK_NATIONAL_ID_PAIRING_POLICY_ID;
      const pNum = isPkCnicPolicy
        ? normalizePakistanCnicNumber(pField.value)
        : normalizeDocNumberForSideCompare(params.documentType, pField.value);
      const bNum = isPkCnicPolicy
        ? normalizePakistanCnicNumber(bField.value)
        : normalizeDocNumberForSideCompare(params.documentType, bField.value);
      if (!pNum || !bNum) {
        comparisonOutcome = 'UNRELIABLE';
      } else if (pNum === bNum) {
        comparisonOutcome = 'MATCH';
        matchDetail = pField.value === bField.value ? 'EXACT' : 'NORMALIZED';
      } else {
        comparisonOutcome = 'MISMATCH';
      }
    } else if (field === 'legalFullName') {
      const nameCmp = compareIdentityNames(pField.value, bField.value);
      if (nameCmp.matched) {
        comparisonOutcome = 'MATCH';
        if (nameCmp.matchType !== 'NONE') matchDetail = nameCmp.matchType;
      } else if (nameCmp.reason === 'EMPTY') {
        comparisonOutcome = 'UNRELIABLE';
      } else {
        comparisonOutcome = 'MISMATCH';
      }
    } else if (field === 'dateOfBirth' || field === 'expiryDate') {
      const kind = field === 'dateOfBirth' ? 'dob' : 'expiry';
      const pDate = parseOcrDateToIso(pField.value, kind);
      const bDate = parseOcrDateToIso(bField.value, kind);
      if (!pDate || !bDate) {
        comparisonOutcome = 'UNRELIABLE';
      } else if (pDate === bDate) {
        comparisonOutcome = 'MATCH';
        matchDetail = pField.value === bField.value ? 'EXACT' : 'NORMALIZED';
      } else {
        comparisonOutcome = 'MISMATCH';
      }
    } else if (field === 'documentCountry' || field === 'nationality') {
      const pCountry = normalizeCountryCodeOrNull(pField.value);
      const bCountry = normalizeCountryCodeOrNull(bField.value);
      if (!pCountry || !bCountry) {
        comparisonOutcome = 'UNRELIABLE';
      } else if (pCountry === bCountry) {
        comparisonOutcome = 'MATCH';
        matchDetail = pField.value === bField.value ? 'EXACT' : 'NORMALIZED';
      } else {
        comparisonOutcome = 'MISMATCH';
      }
    } else if (field === 'sex') {
      const pSex = normalizeSexMarker(pField.value);
      const bSex = normalizeSexMarker(bField.value);
      if (!pSex || !bSex) {
        comparisonOutcome = 'UNRELIABLE';
      } else if (pSex === bSex) {
        comparisonOutcome = 'MATCH';
        matchDetail = 'EXACT';
      } else {
        comparisonOutcome = 'MISMATCH';
      }
    }

    if (comparisonOutcome === 'UNRELIABLE') {
      unreliableFields.push(field);
      fieldComparisons.push({
        field,
        status: 'UNRELIABLE',
        strength: 'NONE',
        sidesCompared: [params.primary.side, params.back.side],
        ...(mrzMeta ? { mrzCheckDigitValidated: mrzMeta } : {})
      });
    } else if (comparisonOutcome === 'MISMATCH') {
      conflictingFields.push(field);
      fieldComparisons.push({
        field,
        status: 'MISMATCH',
        strength,
        sidesCompared: [params.primary.side, params.back.side],
        ...(mrzMeta ? { mrzCheckDigitValidated: mrzMeta } : {})
      });
    } else {
      if (strength === 'STRONG') matchedStrongFields.push(field);
      else if (strength === 'CORROBORATING') matchedCorroboratingFields.push(field);
      else matchedWeakFields.push(field);

      fieldComparisons.push({
        field,
        status: 'MATCH',
        strength,
        sidesCompared: [params.primary.side, params.back.side],
        ...(matchDetail ? { matchDetail } : {}),
        ...(mrzMeta ? { mrzCheckDigitValidated: mrzMeta } : {})
      });
    }
  }

  const baseResult: Omit<DocumentSideComparisonResult, 'outcome' | 'reasonCode' | 'reason'> = {
    policyId: policy.id,
    documentType: params.documentType,
    canonicalCountry,
    comparisonPerformed: true,
    sidesEvaluated,
    fieldComparisons,
    matchedStrongFields,
    matchedCorroboratingFields,
    matchedWeakFields,
    conflictingFields,
    unreliableFields,
    documentTypeConflict,
    invalidMrzDetected,
    notes
  };

  if (documentTypeConflict) {
    return {
      ...baseResult,
      outcome: 'MISMATCH',
      reasonCode: 'DOCUMENT_TYPE_CONFLICT',
      reason:
        'Uploaded front/data page and back images appear to come from incompatible document types.'
    };
  }

  if (conflictingFields.length > 0) {
    const labels = conflictingFields.map(formatFieldCategoryLabel);
    return {
      ...baseResult,
      outcome: 'MISMATCH',
      reasonCode: 'CONFLICTING_SHARED_FIELDS',
      reason: `Uploaded document sides contain conflicting ${labels.join(', ')}.`
    };
  }

  if (matchedStrongFields.length > 0) {
    const labels = matchedStrongFields.map(formatFieldCategoryLabel);
    return {
      ...baseResult,
      outcome: 'STRONG_MATCH',
      reasonCode: 'STRONG_SHARED_IDENTIFIER_MATCH',
      reason: `Matching reliable ${labels.join(', ')} found on both uploaded document sides with no conflicting shared fields. Note: OCR comparison alone does not verify physical card authenticity, barcodes, or visual appearance.`
    };
  }

  if (matchedCorroboratingFields.length > 0 || matchedWeakFields.length > 0) {
    notes.push(
      'Corroborating or weak fields (including matching names alone) are insufficient to prove that both images belong to the same physical document.'
    );
    return {
      ...baseResult,
      outcome: 'INCONCLUSIVE',
      reasonCode: 'WEAK_EVIDENCE_ONLY',
      reason:
        'No reliable shared document identifier was found on both uploaded sides. Matching names or secondary fields alone do not establish document pairing.'
    };
  }

  return {
    ...baseResult,
    outcome: 'INCONCLUSIVE',
    reasonCode: 'NO_SHARED_IDENTIFIER',
    reason:
      'No reliable shared fields overlapped across both uploaded document sides to establish pairing.'
  };
}

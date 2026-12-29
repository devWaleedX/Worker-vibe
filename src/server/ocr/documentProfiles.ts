import type { IdentityDocumentType } from '../../shared/types.ts';
import { findCountryInOcrText, normalizeCountryCodeOrNull } from './countryRegistry.ts';
import type { CountryDocumentProfileConfig } from './types.ts';
import {
  extractPakistanNationalIdFields,
  PK_NATIONAL_ID_PROFILE_CONFIG,
  PK_NATIONAL_ID_PROFILE_ID,
  textIndicatesPakistanNationalId,
  type ProfileFieldExtractionInput,
  type ProfileFieldExtractionOutput
} from './profiles/pkNationalId.ts';

export const GENERIC_DOCUMENT_PROFILE_ID = 'generic-default';

export interface RegisteredDocumentProfile {
  readonly id: string;
  readonly countries: readonly string[]; // Canonical ISO-3166-1 alpha-2 codes
  readonly documentTypes: readonly IdentityDocumentType[];
  readonly config: CountryDocumentProfileConfig;
  extractFields(input: ProfileFieldExtractionInput): ProfileFieldExtractionOutput;
}

const REGISTERED_PROFILES: readonly RegisteredDocumentProfile[] = [
  {
    id: PK_NATIONAL_ID_PROFILE_ID,
    countries: ['PK'],
    documentTypes: ['NATIONAL_ID'],
    config: PK_NATIONAL_ID_PROFILE_CONFIG,
    extractFields: extractPakistanNationalIdFields
  }
];

/**
 * Lists all implemented country/document OCR profiles registered in the system.
 */
export function listRegisteredDocumentProfiles(): readonly RegisteredDocumentProfile[] {
  return REGISTERED_PROFILES;
}

/**
 * Resolves a country + document-type OCR profile using canonical ISO-3166-1 alpha-2
 * normalization. Returns null when no specialized profile is implemented (caller
 * must fall back to the existing generic parser).
 */
export function resolveDocumentProfile(params: {
  documentType: IdentityDocumentType;
  documentCountry?: string | null;
  rawText?: string | null;
}): RegisteredDocumentProfile | null {
  let canonicalCountry = normalizeCountryCodeOrNull(params.documentCountry);

  // If no valid explicit country hint was provided, inspect text strictly for
  // unambiguous country markers matching a registered profile.
  if (!canonicalCountry && params.rawText) {
    if (params.documentType === 'NATIONAL_ID' && textIndicatesPakistanNationalId(params.rawText)) {
      canonicalCountry = 'PK';
    } else {
      canonicalCountry = findCountryInOcrText(params.rawText);
    }
  }

  if (!canonicalCountry) return null;

  return (
    REGISTERED_PROFILES.find(
      (profile) =>
        profile.config.parserImplemented &&
        profile.countries.includes(canonicalCountry!) &&
        profile.documentTypes.includes(params.documentType)
    ) ?? null
  );
}

/**
 * Returns true only when an active, implemented country/document profile explicitly
 * authorizes lifetime/permanent validity (expiryPolicy === 'OPTIONAL_WHEN_PERMANENT').
 * Never allows missing or unreadable expiry dates to pass without an explicit marker.
 */
export function isPermanentExpiryAllowed(
  documentType: IdentityDocumentType,
  documentCountry: string | null | undefined
): boolean {
  const canonicalCountry = normalizeCountryCodeOrNull(documentCountry);
  if (!canonicalCountry) return false;
  const profile = resolveDocumentProfile({ documentType, documentCountry: canonicalCountry });
  return profile?.config.expiryPolicy === 'OPTIONAL_WHEN_PERMANENT';
}

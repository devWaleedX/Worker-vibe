import {
  getCountries,
  getCountryCallingCode,
  isSupportedCountry,
  parsePhoneNumberFromString,
  type CountryCode
} from 'libphonenumber-js';

export const E164_PATTERN = /^\+[1-9]\d{6,14}$/;
export const MAX_PHONE_INPUT_LENGTH = 30;

// Allow only optional leading '+', digits, spaces, hyphens, dots, and parentheses.
// Rejects letters, extension markers ('ext', 'x'), pauses (',', ';'), '*', '#', and control chars.
const ALLOWED_PHONE_CHARS_PATTERN = /^\+?[\d\s().-]+$/;
const CONTROL_CHAR_PATTERN = /[\u0000-\u001F\u007F]/;
const EXTENSION_HINT_PATTERN = /\b(ext|ex|extension)\b|;|#|,/i;

export interface PhoneCountryOption {
  code: CountryCode;
  name: string;
  callingCode: string;
  flag: string;
}

export type PhoneNormalizationSuccess = {
  ok: true;
  e164: string;
  country: CountryCode;
  callingCode: string;
};

export type PhoneNormalizationErrorCode =
  | 'PHONE_REQUIRED'
  | 'PHONE_TOO_LONG'
  | 'INVALID_COUNTRY_CODE'
  | 'COUNTRY_CODE_REQUIRED'
  | 'EXTENSION_NOT_ALLOWED'
  | 'INVALID_CHARACTERS'
  | 'INVALID_PHONE_NUMBER';

export type PhoneNormalizationFailure = {
  ok: false;
  code: PhoneNormalizationErrorCode;
  error: string;
};

export type PhoneNormalizationResult =
  | PhoneNormalizationSuccess
  | PhoneNormalizationFailure;

let cachedCountryOptions: PhoneCountryOption[] | null = null;

function countryCodeToFlag(code: string): string {
  return code
    .toUpperCase()
    .replace(/[A-Z]/g, (letter) => String.fromCodePoint(letter.charCodeAt(0) + 127397));
}

export function isSupportedPhoneCountry(code: string): code is CountryCode {
  if (typeof code !== 'string') return false;
  const normalized = code.trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(normalized)) return false;
  return isSupportedCountry(normalized);
}

/**
 * Returns sorted ISO country options supported by libphonenumber-js with dial codes.
 */
export function getPhoneCountryOptions(): PhoneCountryOption[] {
  if (cachedCountryOptions) return cachedCountryOptions;

  const regionNames = new Intl.DisplayNames(['en'], { type: 'region' });
  cachedCountryOptions = getCountries()
    .map((code) => ({
      code,
      name: regionNames.of(code) || code,
      callingCode: getCountryCallingCode(code),
      flag: countryCodeToFlag(code)
    }))
    .sort((a, b) => a.name.localeCompare(b.name));

  return cachedCountryOptions;
}

/**
 * Best-effort lookup from an English country display name (used by CountryCombobox)
 * to a supported ISO-2 country code. Returns null when no exact match exists.
 */
export function findPhoneCountryCodeByName(countryName: string): CountryCode | null {
  const target = countryName.trim().toLocaleLowerCase();
  if (!target) return null;
  const match = getPhoneCountryOptions().find(
    (option) => option.name.toLocaleLowerCase() === target
  );
  return match ? match.code : null;
}

/**
 * Strictly validates an international phone number and normalizes it to E.164.
 * Rejects empty values, malformed/unsupported country codes, extensions, and invalid numbers.
 */
export function normalizePhoneToE164(
  rawPhone: string,
  rawDefaultCountry?: string
): PhoneNormalizationResult {
  if (typeof rawPhone !== 'string') {
    return {
      ok: false,
      code: 'PHONE_REQUIRED',
      error: 'Phone number is required.'
    };
  }

  const trimmedPhone = rawPhone.trim();
  if (!trimmedPhone) {
    return {
      ok: false,
      code: 'PHONE_REQUIRED',
      error: 'Phone number is required.'
    };
  }

  if (trimmedPhone.length > MAX_PHONE_INPUT_LENGTH) {
    return {
      ok: false,
      code: 'PHONE_TOO_LONG',
      error: 'Phone number is too long.'
    };
  }

  if (CONTROL_CHAR_PATTERN.test(trimmedPhone)) {
    return {
      ok: false,
      code: 'INVALID_CHARACTERS',
      error: 'Enter a valid international phone number without special control characters.'
    };
  }

  if (EXTENSION_HINT_PATTERN.test(trimmedPhone) || /x/i.test(trimmedPhone)) {
    return {
      ok: false,
      code: 'EXTENSION_NOT_ALLOWED',
      error: 'Phone extensions are not supported. Enter your direct mobile number.'
    };
  }

  if (!ALLOWED_PHONE_CHARS_PATTERN.test(trimmedPhone)) {
    return {
      ok: false,
      code: 'INVALID_CHARACTERS',
      error: 'Enter a valid phone number using digits, spaces, hyphens, parentheses, or a leading +.'
    };
  }

  let validatedCountry: CountryCode | undefined;
  if (rawDefaultCountry !== undefined && rawDefaultCountry !== null) {
    if (typeof rawDefaultCountry !== 'string') {
      return {
        ok: false,
        code: 'INVALID_COUNTRY_CODE',
        error: 'Select a valid country calling code.'
      };
    }
    const trimmedCountry = rawDefaultCountry.trim().toUpperCase();
    if (trimmedCountry) {
      if (!isSupportedPhoneCountry(trimmedCountry)) {
        return {
          ok: false,
          code: 'INVALID_COUNTRY_CODE',
          error: 'Select a valid country calling code.'
        };
      }
      validatedCountry = trimmedCountry;
    }
  }

  const hasLeadingPlus = trimmedPhone.startsWith('+');
  if (!hasLeadingPlus && !validatedCountry) {
    return {
      ok: false,
      code: 'COUNTRY_CODE_REQUIRED',
      error: 'Select a country calling code or include a leading + country code.'
    };
  }

  // Reject malformed leading "+0..." or strings with too few digits before invoking parser
  if (hasLeadingPlus && !/^\+[1-9]/.test(trimmedPhone)) {
    return {
      ok: false,
      code: 'INVALID_PHONE_NUMBER',
      error: 'Enter a valid international phone number with a valid country code.'
    };
  }

  let parsed;
  try {
    parsed = hasLeadingPlus
      ? parsePhoneNumberFromString(trimmedPhone)
      : parsePhoneNumberFromString(trimmedPhone, validatedCountry);
  } catch {
    return {
      ok: false,
      code: 'INVALID_PHONE_NUMBER',
      error: 'Enter a valid international phone number.'
    };
  }

  if (!parsed) {
    return {
      ok: false,
      code: 'INVALID_PHONE_NUMBER',
      error: 'Enter a valid international phone number.'
    };
  }

  if (parsed.ext) {
    return {
      ok: false,
      code: 'EXTENSION_NOT_ALLOWED',
      error: 'Phone extensions are not supported. Enter your direct mobile number.'
    };
  }

  if (!parsed.country || !parsed.isValid()) {
    return {
      ok: false,
      code: 'INVALID_PHONE_NUMBER',
      error: 'Enter a valid phone number for the selected country.'
    };
  }

  const e164 = parsed.number;
  if (!E164_PATTERN.test(e164)) {
    return {
      ok: false,
      code: 'INVALID_PHONE_NUMBER',
      error: 'Enter a valid international phone number.'
    };
  }

  return {
    ok: true,
    e164,
    country: parsed.country,
    callingCode: parsed.countryCallingCode
  };
}

/**
 * Masks an E.164 phone number for safe display or logs (keeps country prefix and last 4 digits).
 */
export function maskPhoneNumber(e164: string): string {
  const trimmed = e164.trim();
  if (!E164_PATTERN.test(trimmed)) return '***';
  const lastFour = trimmed.slice(-4);
  const prefix = trimmed.slice(0, Math.min(3, trimmed.length - 4));
  const hiddenCount = Math.max(2, trimmed.length - prefix.length - 4);
  return `${prefix}${'*'.repeat(hiddenCount)}${lastFour}`;
}

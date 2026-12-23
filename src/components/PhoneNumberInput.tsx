import React, { useMemo } from 'react';
import { getPhoneCountryOptions } from '../shared/phone.ts';

interface PhoneNumberInputProps {
  id: string;
  countryCode: string;
  phoneNumber: string;
  onCountryCodeChange: (code: string) => void;
  onPhoneNumberChange: (value: string) => void;
  hasError?: boolean;
  disabled?: boolean;
}

export function PhoneNumberInput({
  id,
  countryCode,
  phoneNumber,
  onCountryCodeChange,
  onPhoneNumberChange,
  hasError = false,
  disabled = false
}: PhoneNumberInputProps) {
  const countryOptions = useMemo(() => getPhoneCountryOptions(), []);

  return (
    <div className="grid grid-cols-1 gap-2 sm:grid-cols-[minmax(0,28%)_minmax(0,1fr)] items-stretch">
      <div className="min-w-0">
        <select
          id={`${id}-country`}
          aria-label="Phone country calling code"
          value={countryCode}
          disabled={disabled}
          onChange={(e) => onCountryCodeChange(e.target.value)}
          aria-invalid={hasError}
          className="auth-field h-[2.9rem] min-w-0 text-ellipsis"
        >
          <option value="">Country code</option>
          {countryOptions.map((option) => (
            <option key={option.code} value={option.code}>
              {option.flag} {option.name} (+{option.callingCode})
            </option>
          ))}
        </select>
      </div>

      <div className="min-w-0">
        <input
          id={id}
          type="tel"
          inputMode="tel"
          required
          disabled={disabled}
          autoComplete="tel-national"
          maxLength={30}
          value={phoneNumber}
          onChange={(e) => onPhoneNumberChange(e.target.value)}
          placeholder="e.g., 300 1234567 or +44 7400 123456"
          aria-invalid={hasError}
          className="auth-field h-[2.9rem] min-w-0"
        />
      </div>
    </div>
  );
}

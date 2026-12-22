import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, Search } from 'lucide-react';

const COUNTRY_CODES = `
AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ
BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ
CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ
DE DJ DK DM DO DZ
EC EE EG EH ER ES ET
FI FJ FK FM FO FR
GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY
HK HM HN HR HT HU
ID IE IL IM IN IO IQ IR IS IT
JE JM JO JP
KE KG KH KI KM KN KP KR KW KY KZ
LA LB LC LI LK LR LS LT LU LV LY
MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ
NA NC NE NF NG NI NL NO NP NR NU NZ
OM
PA PE PF PG PH PK PL PM PN PR PS PT PW PY
QA
RE RO RS RU RW
SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ
TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ
UA UG UM US UY UZ
VA VC VE VG VI VN VU
WF WS
YE YT
ZA ZM ZW
XK
`
  .trim()
  .split(/\s+/);

const regionNames = new Intl.DisplayNames(['en'], { type: 'region' });

const COUNTRIES = COUNTRY_CODES.map((code) => ({
  code,
  name: regionNames.of(code) || code,
  flag: code
    .toUpperCase()
    .replace(/[A-Z]/g, (letter) =>
      String.fromCodePoint(letter.charCodeAt(0) + 127397)
    )
})).sort((a, b) => a.name.localeCompare(b.name));

interface CountryComboboxProps {
  value: string;
  onChange: (country: string) => void;
  ariaLabel: string;
}

export function CountryCombobox({ value, onChange, ariaLabel }: CountryComboboxProps) {
  const [query, setQuery] = useState('');
  const [isOpen, setIsOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [focused, setFocused] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const selectedCountry = COUNTRIES.find((country) => country.name === value);
  const filteredCountries = useMemo(() => {
    const normalized = query.trim().toLocaleLowerCase();
    if (!normalized) return COUNTRIES;
    return COUNTRIES.filter(
      (country) =>
        country.name.toLocaleLowerCase().includes(normalized) ||
        country.code.toLocaleLowerCase().startsWith(normalized)
    );
  }, [query]);

  useEffect(() => {
    if (!isOpen) return;
    const handlePointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && !rootRef.current?.contains(event.target)) {
        setIsOpen(false);
        setFocused(false);
      }
    };
    document.addEventListener('pointerdown', handlePointerDown);
    return () => document.removeEventListener('pointerdown', handlePointerDown);
  }, [isOpen]);

  useEffect(() => {
    if (filteredCountries.length === 0) {
      setActiveIndex(0);
      return;
    }
    setActiveIndex((index) => Math.min(index, filteredCountries.length - 1));
  }, [filteredCountries.length]);

  useEffect(() => {
    if (isOpen) optionRefs.current[activeIndex]?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, isOpen]);

  const chooseCountry = (country: (typeof COUNTRIES)[number]) => {
    onChange(country.name);
    setQuery('');
    setIsOpen(false);
    setFocused(false);
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setIsOpen(true);
      setActiveIndex((index) =>
        filteredCountries.length ? (index + 1) % filteredCountries.length : 0
      );
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setIsOpen(true);
      setActiveIndex((index) =>
        filteredCountries.length
          ? index <= 0
            ? filteredCountries.length - 1
            : index - 1
          : 0
      );
    } else if (event.key === 'Enter' && isOpen && filteredCountries[activeIndex]) {
      event.preventDefault();
      chooseCountry(filteredCountries[activeIndex]);
    } else if (event.key === 'Escape') {
      setIsOpen(false);
      setFocused(false);
      setQuery('');
    }
  };

  return (
    <div ref={rootRef} className="country-combobox">
      <div className={`country-combobox-control ${isOpen ? 'is-open' : ''}`}>
        {focused ? (
          <Search className="h-4 w-4 shrink-0 text-teal-700" aria-hidden="true" />
        ) : (
          <span className="country-combobox-flag" aria-hidden="true">
            {selectedCountry?.flag || '🌐'}
          </span>
        )}
        <input
          role="combobox"
          aria-label={ariaLabel}
          aria-autocomplete="list"
          aria-expanded={isOpen}
          aria-controls="country-combobox-options"
          aria-activedescendant={
            isOpen && filteredCountries[activeIndex]
              ? `country-option-${filteredCountries[activeIndex].code}`
              : undefined
          }
          autoComplete="off"
          value={focused ? query : value}
          placeholder={focused ? 'Type to search countries…' : 'Select a country'}
          onFocus={() => {
            setFocused(true);
            setQuery('');
            setIsOpen(true);
          }}
          onChange={(event) => {
            setQuery(event.target.value);
            setActiveIndex(0);
            setIsOpen(true);
          }}
          onKeyDown={handleKeyDown}
          className="country-combobox-input"
        />
        <button
          type="button"
          tabIndex={-1}
          aria-label={isOpen ? 'Close country list' : 'Open country list'}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            if (isOpen) {
              setIsOpen(false);
              setFocused(false);
            } else {
              setFocused(true);
              setQuery('');
              setIsOpen(true);
            }
          }}
          className="country-combobox-toggle"
        >
          <ChevronDown className={`h-4 w-4 transition-transform ${isOpen ? 'rotate-180' : ''}`} />
        </button>
      </div>

      {isOpen && (
        <div className="country-combobox-menu">
          <div className="country-combobox-count">
            {filteredCountries.length
              ? `${filteredCountries.length} countries and territories`
              : 'No countries found'}
          </div>
          {filteredCountries.length ? (
            <div id="country-combobox-options" role="listbox" className="country-combobox-list">
              {filteredCountries.map((country, index) => (
                <button
                  key={country.code}
                  ref={(element) => { optionRefs.current[index] = element; }}
                  id={`country-option-${country.code}`}
                  type="button"
                  role="option"
                  aria-selected={value === country.name}
                  onMouseDown={(event) => event.preventDefault()}
                  onMouseEnter={() => setActiveIndex(index)}
                  onClick={() => chooseCountry(country)}
                  className={`country-combobox-option ${
                    index === activeIndex ? 'is-active' : ''
                  }`}
                >
                  <span className="country-combobox-flag" aria-hidden="true">{country.flag}</span>
                  <span className="min-w-0 flex-1 truncate">{country.name}</span>
                  <span className="country-combobox-code">{country.code}</span>
                  {value === country.name && <Check className="h-4 w-4 text-teal-700" />}
                </button>
              ))}
            </div>
          ) : (
            <p className="px-4 py-6 text-center text-xs text-slate-500">
              Try a different country name or 2-letter code.
            </p>
          )}
          <p className="country-combobox-hint">↑ ↓ to navigate · Enter to select · Esc to close</p>
        </div>
      )}
    </div>
  );
}

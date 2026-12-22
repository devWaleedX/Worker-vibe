import React, { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowUpRight, LoaderCircle, Search } from 'lucide-react';
import { apiFetch } from '../lib/api.ts';

type SearchScope = 'opportunities' | 'projects';

interface SearchSuggestion {
  id: string;
  title: string;
  subtitle: string;
  href: string;
}

interface SearchSuggestionResponse {
  suggestions: SearchSuggestion[];
}

interface SearchAutocompleteProps {
  scope: SearchScope;
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  ariaLabel: string;
  inputClassName: string;
  iconClassName?: string;
}

export function SearchAutocomplete({
  scope,
  value,
  onChange,
  placeholder,
  ariaLabel,
  inputClassName,
  iconClassName = 'h-5 w-5 shrink-0 text-slate-400'
}: SearchAutocompleteProps) {
  const navigate = useNavigate();
  const requestId = useRef(0);
  const [suggestions, setSuggestions] = useState<SearchSuggestion[]>([]);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [isOpen, setIsOpen] = useState(false);
  const [isLoading, setIsLoading] = useState(false);

  useEffect(() => {
    const request = ++requestId.current;
    const query = value.trim();
    if (query.length < 2) {
      setSuggestions([]);
      setActiveIndex(-1);
      setIsOpen(false);
      setIsLoading(false);
      return;
    }

    const controller = new AbortController();
    setIsLoading(true);
    const timeout = window.setTimeout(() => {
      apiFetch<SearchSuggestionResponse>(
        `/search/suggestions?scope=${scope}&q=${encodeURIComponent(query)}`,
        { signal: controller.signal }
      )
        .then((response) => {
          if (request !== requestId.current) return;
          setSuggestions(response.suggestions);
          setActiveIndex(-1);
          setIsOpen(response.suggestions.length > 0);
        })
        .catch((error: unknown) => {
          if (controller.signal.aborted || request !== requestId.current) return;
          setSuggestions([]);
          setIsOpen(false);
          console.error('Unable to load search suggestions:', error);
        })
        .finally(() => {
          if (request === requestId.current) setIsLoading(false);
        });
    }, 180);

    return () => {
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [scope, value]);

  const chooseSuggestion = (suggestion: SearchSuggestion) => {
    setIsOpen(false);
    setActiveIndex(-1);
    navigate(suggestion.href);
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown' && suggestions.length) {
      event.preventDefault();
      setIsOpen(true);
      setActiveIndex((index) => (index + 1) % suggestions.length);
    } else if (event.key === 'ArrowUp' && suggestions.length) {
      event.preventDefault();
      setIsOpen(true);
      setActiveIndex((index) => (index <= 0 ? suggestions.length - 1 : index - 1));
    } else if (event.key === 'Enter' && isOpen && activeIndex >= 0) {
      event.preventDefault();
      event.stopPropagation();
      chooseSuggestion(suggestions[activeIndex]);
    } else if (event.key === 'Escape') {
      setIsOpen(false);
      setActiveIndex(-1);
    }
  };

  return (
    <div className="relative min-w-0 flex-1">
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <Search className={iconClassName} aria-hidden="true" />
        <input
          type="text"
          value={value}
          onChange={(event) => {
            onChange(event.target.value);
            setIsOpen(true);
          }}
          onFocus={() => {
            if (suggestions.length) setIsOpen(true);
          }}
          onBlur={() => {
            window.setTimeout(() => setIsOpen(false), 120);
          }}
          onKeyDown={handleKeyDown}
          placeholder={placeholder}
          aria-label={ariaLabel}
          aria-autocomplete="list"
          aria-expanded={isOpen}
          aria-controls={`search-suggestions-${scope}`}
          role="combobox"
          className={inputClassName}
        />
        {isLoading && <LoaderCircle className="h-4 w-4 shrink-0 animate-spin text-teal-700" aria-label="Loading suggestions" />}
      </div>

      {isOpen && suggestions.length > 0 && (
        <div
          id={`search-suggestions-${scope}`}
          role="listbox"
          className="absolute left-0 right-0 top-full z-[60] mt-3 overflow-hidden rounded-2xl border border-slate-200 bg-white p-2 text-left shadow-[0_24px_65px_-20px_rgba(15,23,42,.35)]"
        >
          <p className="px-3 pb-1.5 pt-2 text-[10px] font-bold uppercase tracking-[.15em] text-slate-400">
            {scope === 'projects' ? 'Matching paid projects' : 'Matching opportunities'}
          </p>
          {suggestions.map((suggestion, index) => (
            <button
              key={suggestion.id}
              type="button"
              role="option"
              aria-selected={activeIndex === index}
              onMouseEnter={() => setActiveIndex(index)}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => chooseSuggestion(suggestion)}
              className={`flex w-full items-center justify-between gap-3 rounded-xl px-3 py-3 text-left transition ${
                activeIndex === index ? 'bg-teal-50' : 'hover:bg-slate-50'
              }`}
            >
              <span className="min-w-0">
                <span className="block truncate text-sm font-bold text-slate-900">{suggestion.title}</span>
                <span className="mt-0.5 block truncate text-xs text-slate-500">{suggestion.subtitle}</span>
              </span>
              <ArrowUpRight className="h-4 w-4 shrink-0 text-slate-400" />
            </button>
          ))}
          <p className="px-3 pb-1 pt-2 text-[10px] text-slate-400">
            Use ↑ ↓ to navigate · Enter to open
          </p>
        </div>
      )}
    </div>
  );
}

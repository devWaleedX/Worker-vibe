import React, { useEffect, useMemo, useRef, useState } from 'react';
import { BriefcaseBusiness, Check, ChevronDown, Folder, Search, X } from 'lucide-react';
import { OPPORTUNITY_CATEGORIES } from '../shared/types.ts';

interface SearchTargetComboboxProps {
  value: string;
  onChange: (value: string) => void;
  onOpenChange: (isOpen: boolean) => void;
}

const targets = [
  { value: 'all', label: 'All jobs, projects & categories', description: 'Search everything', icon: Search },
  { value: 'jobs', label: 'Jobs & opportunities', description: 'Browse jobs and opportunities', icon: BriefcaseBusiness },
  { value: 'projects', label: 'Paid projects', description: 'Find paid freelance work', icon: BriefcaseBusiness }
];

export function SearchTargetCombobox({ value, onChange, onOpenChange }: SearchTargetComboboxProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [filter, setFilter] = useState('');
  const rootRef = useRef<HTMLDivElement>(null);

  const categories = useMemo(
    () =>
      OPPORTUNITY_CATEGORIES.filter((category) => category.slug !== 'all').filter((category) =>
        `${category.shortLabel} ${category.label}`.toLowerCase().includes(filter.trim().toLowerCase())
      ),
    [filter]
  );
  const selectedCategory = value.startsWith('category:')
    ? OPPORTUNITY_CATEGORIES.find((category) => category.slug === value.slice('category:'.length))
    : undefined;
  const selectedTarget = targets.find((target) => target.value === value);
  const selectedLabel = selectedCategory?.shortLabel || selectedTarget?.label || targets[0].label;

  useEffect(() => {
    const closeOnOutsideClick = (event: MouseEvent) => {
      if (event.target instanceof Node && !rootRef.current?.contains(event.target)) {
        setIsOpen(false);
        onOpenChange(false);
      }
    };
    document.addEventListener('mousedown', closeOnOutsideClick);
    return () => document.removeEventListener('mousedown', closeOnOutsideClick);
  }, [onOpenChange]);

  const choose = (nextValue: string) => {
    onChange(nextValue);
    setFilter('');
    setIsOpen(false);
    onOpenChange(false);
  };

  return (
    <div ref={rootRef} className="relative w-full min-w-0">
      <button
        type="button"
        onClick={() => {
          const nextOpen = !isOpen;
          setIsOpen(nextOpen);
          onOpenChange(nextOpen);
        }}
        aria-label="Choose what to search"
        aria-haspopup="dialog"
        aria-expanded={isOpen}
        aria-controls="search-target-options"
        className="flex w-full min-w-0 items-center gap-3 text-left"
      >
        <Folder className="h-5 w-5 shrink-0 text-slate-400" aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate text-sm font-medium text-slate-700">{selectedLabel}</span>
        <ChevronDown className={`h-4 w-4 shrink-0 text-slate-500 transition-transform ${isOpen ? 'rotate-180' : ''}`} aria-hidden="true" />
      </button>

      {isOpen && (
        <div
          id="search-target-options"
          role="dialog"
          aria-label="Search type and categories"
          className="absolute left-0 right-0 top-full z-[70] mt-4 max-h-[min(70vh,30rem)] overflow-hidden rounded-2xl border border-slate-200 bg-white p-2 text-left shadow-[0_24px_65px_-20px_rgba(15,23,42,.35)] md:left-1/2 md:right-auto md:w-[22rem] md:-translate-x-1/2"
        >
          <div className="flex items-center gap-2 rounded-xl border border-slate-200 px-3">
            <Search className="h-4 w-4 shrink-0 text-slate-400" aria-hidden="true" />
            <input
              type="search"
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') event.preventDefault();
              }}
              placeholder="Search categories..."
              aria-label="Search categories"
              className="h-10 min-w-0 flex-1 bg-transparent text-sm text-slate-800 outline-none placeholder:text-slate-400"
            />
            {filter && (
              <button type="button" onClick={() => setFilter('')} aria-label="Clear category search">
                <X className="h-4 w-4 text-slate-400" />
              </button>
            )}
          </div>

          <div className="mt-2 max-h-[calc(min(70vh,30rem)-4rem)] overflow-y-auto">
            <p className="px-3 pb-1 pt-2 text-[10px] font-bold uppercase tracking-[.15em] text-slate-400">
              Search type
            </p>
            {targets.map((target) => {
              const Icon = target.icon;
              return (
                <button
                  key={target.value}
                  type="button"
                  aria-pressed={value === target.value}
                  onClick={() => choose(target.value)}
                  className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition hover:bg-teal-50"
                >
                  <Icon className="h-4 w-4 shrink-0 text-teal-700" aria-hidden="true" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-semibold text-slate-800">{target.label}</span>
                    <span className="mt-0.5 block truncate text-xs text-slate-500">{target.description}</span>
                  </span>
                  {value === target.value && <Check className="h-4 w-4 shrink-0 text-teal-700" aria-hidden="true" />}
                </button>
              );
            })}

            <p className="px-3 pb-1 pt-3 text-[10px] font-bold uppercase tracking-[.15em] text-slate-400">
              Categories
            </p>
            {categories.length ? (
              categories.map((category) => {
                const categoryValue = `category:${category.slug}`;
                return (
                  <button
                    key={category.slug}
                    type="button"
                    aria-pressed={value === categoryValue}
                    onClick={() => choose(categoryValue)}
                    className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition hover:bg-teal-50"
                  >
                    <Folder className="h-4 w-4 shrink-0 text-slate-400" aria-hidden="true" />
                    <span className="min-w-0 flex-1 truncate text-sm text-slate-700">{category.shortLabel}</span>
                    {value === categoryValue && <Check className="h-4 w-4 shrink-0 text-teal-700" aria-hidden="true" />}
                  </button>
                );
              })
            ) : (
              <p className="px-3 py-4 text-sm text-slate-500">No matching categories</p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

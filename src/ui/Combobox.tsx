import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { Check, ChevronsUpDown, Search, X } from 'lucide-react';
import { cn } from './cn';

export interface ComboboxItem {
  value: string;
  /** Primary line — the short name. */
  label: string;
  /** Secondary line — the full path, e.g. `Expenses:Food:Groceries`. */
  detail?: string;
  /** Extra text the search should match but that is not displayed. */
  keywords?: string;
  /** Right-aligned annotation, e.g. a commodity code or a balance. */
  meta?: ReactNode;
  disabled?: boolean;
}

export interface ComboboxProps {
  items: readonly ComboboxItem[];
  value: string | null;
  onChange(value: string | null): void;
  label?: ReactNode;
  placeholder?: string;
  searchPlaceholder?: string;
  emptyMessage?: string;
  /** Values to float to the top when the search box is empty. */
  recent?: readonly string[];
  allowClear?: boolean;
  disabled?: boolean;
  error?: ReactNode;
  hint?: ReactNode;
  id?: string;
  className?: string;
  /** Auto-open on mount — used when the picker *is* the step, not a field. */
  autoOpen?: boolean;
}

interface Ranked {
  item: ComboboxItem;
  score: number;
}

/**
 * Rank matches so the obvious answer is first: a prefix hit on the short name
 * beats a prefix hit on the path, which beats a substring hit anywhere.
 * Typing "gro" should land on `Expenses:Food:Groceries`, not on the first
 * account that happens to contain those letters.
 */
export function rankItems(
  items: readonly ComboboxItem[],
  query: string,
  recent: readonly string[] = [],
  limit = 300,
): ComboboxItem[] {
  const needle = query.trim().toLowerCase();

  if (needle === '') {
    if (recent.length === 0) return items.slice(0, limit);
    const order = new Map(recent.map((v, i) => [v, i]));
    return [...items]
      .sort((a, b) => (order.get(a.value) ?? Infinity) - (order.get(b.value) ?? Infinity))
      .slice(0, limit);
  }

  const terms = needle.split(/\s+/).filter(Boolean);
  const ranked: Ranked[] = [];

  for (const item of items) {
    const label = item.label.toLowerCase();
    const detail = item.detail?.toLowerCase() ?? '';
    const keywords = item.keywords?.toLowerCase() ?? '';
    const haystack = `${label} ${detail} ${keywords}`;

    if (!terms.every((t) => haystack.includes(t))) continue;

    let score = 40;
    if (label.startsWith(needle)) score = 0;
    else if (label.includes(needle)) score = 10;
    else if (detail.startsWith(needle)) score = 20;
    else if (detail.includes(needle)) score = 30;

    ranked.push({ item, score });
  }

  ranked.sort((a, b) => a.score - b.score || a.item.label.localeCompare(b.item.label));
  return ranked.slice(0, limit).map((r) => r.item);
}

/**
 * A searchable, keyboard-navigable picker.
 *
 * Anchored under its trigger on a laptop; a bottom sheet on a phone — the same
 * DOM, repositioned, so there is one focus order and one set of ARIA wiring.
 */
export function Combobox({
  items,
  value,
  onChange,
  label,
  placeholder = 'Select…',
  searchPlaceholder = 'Search…',
  emptyMessage = 'No matches',
  recent = [],
  allowClear = false,
  disabled = false,
  error,
  hint,
  id,
  className,
  autoOpen = false,
}: ComboboxProps) {
  const generatedId = useId();
  const fieldId = id ?? generatedId;
  const listboxId = `${fieldId}-listbox`;

  const [open, setOpen] = useState(autoOpen);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);

  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);

  const selected = useMemo(() => items.find((i) => i.value === value) ?? null, [items, value]);
  const visible = useMemo(() => rankItems(items, query, recent), [items, query, recent]);

  useEffect(() => {
    setActive(0);
  }, [query, open]);

  // Close on an outside pointer or Escape. Both are registered only while open,
  // so a page full of pickers costs nothing.
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent): void => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open]);

  useEffect(() => {
    if (open) inputRef.current?.focus();
    else setQuery('');
  }, [open]);

  // Keep the highlighted option in view during keyboard navigation.
  useEffect(() => {
    if (!open) return;
    const node = listRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`);
    node?.scrollIntoView({ block: 'nearest' });
  }, [active, open]);

  const commit = useCallback(
    (item: ComboboxItem | undefined) => {
      if (!item || item.disabled) return;
      onChange(item.value);
      setOpen(false);
    },
    [onChange],
  );

  const onKeyDown = (event: React.KeyboardEvent): void => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActive((i) => Math.min(i + 1, visible.length - 1));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActive((i) => Math.max(i - 1, 0));
    } else if (event.key === 'Home') {
      event.preventDefault();
      setActive(0);
    } else if (event.key === 'End') {
      event.preventDefault();
      setActive(visible.length - 1);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      commit(visible[active]);
    } else if (event.key === 'Tab') {
      setOpen(false);
    }
  };

  return (
    <div className={cn('flex w-full flex-col gap-1.5', className)} ref={rootRef}>
      {label ? (
        <label htmlFor={fieldId} className="text-sm font-medium text-text">
          {label}
        </label>
      ) : null}

      <div className="relative">
        <button
          type="button"
          id={fieldId}
          disabled={disabled}
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-invalid={error ? true : undefined}
          onClick={() => setOpen((v) => !v)}
          className={cn(
            'flex h-9.5 w-full items-center justify-between gap-2 rounded-[var(--radius-card)]',
            'border bg-surface px-3 text-left text-sm transition-colors',
            'focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-accent',
            'disabled:cursor-not-allowed disabled:opacity-60',
            error ? 'border-negative' : 'border-border-strong',
          )}
        >
          <span className={cn('min-w-0 flex-1 truncate', selected ? 'text-text' : 'text-faint')}>
            {selected ? (selected.detail ?? selected.label) : placeholder}
          </span>
          <span className="flex shrink-0 items-center gap-1">
            {allowClear && selected ? (
              <span
                role="button"
                tabIndex={-1}
                aria-label="Clear"
                onClick={(e) => {
                  e.stopPropagation();
                  onChange(null);
                }}
                className="rounded p-0.5 text-muted hover:bg-surface-2 hover:text-text"
              >
                <X className="size-3.5" />
              </span>
            ) : null}
            <ChevronsUpDown className="size-4 text-muted" aria-hidden />
          </span>
        </button>

        {open ? (
          <div
            className={cn(
              'z-50 flex flex-col overflow-hidden rounded-[calc(var(--radius-card)+2px)]',
              'border border-border bg-surface shadow-[var(--shadow-card)]',
              // Phone: a sheet pinned above the bottom nav.
              'fixed inset-x-3 bottom-3 max-h-[60dvh]',
              // Laptop: anchored under the trigger.
              'md:absolute md:inset-x-auto md:top-full md:bottom-auto md:mt-1 md:max-h-80 md:w-full',
            )}
          >
            <div className="flex items-center gap-2 border-b border-border px-3">
              <Search className="size-4 shrink-0 text-faint" aria-hidden />
              <input
                ref={inputRef}
                type="text"
                role="combobox"
                aria-expanded
                aria-controls={listboxId}
                aria-autocomplete="list"
                aria-activedescendant={visible[active] ? `${listboxId}-${active}` : undefined}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={onKeyDown}
                placeholder={searchPlaceholder}
                className="h-10 w-full bg-transparent text-sm text-text outline-none placeholder:text-faint"
              />
            </div>

            <ul
              ref={listRef}
              id={listboxId}
              role="listbox"
              aria-label={typeof label === 'string' ? label : 'Options'}
              className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1"
            >
              {visible.length === 0 ? (
                <li className="px-3 py-6 text-center text-sm text-muted">{emptyMessage}</li>
              ) : (
                visible.map((item, index) => (
                  <li
                    key={item.value}
                    id={`${listboxId}-${index}`}
                    data-index={index}
                    role="option"
                    aria-selected={item.value === value}
                    aria-disabled={item.disabled || undefined}
                    onPointerDown={(e) => {
                      e.preventDefault();
                      commit(item);
                    }}
                    onPointerMove={() => setActive(index)}
                    className={cn(
                      'flex cursor-pointer items-center gap-2 rounded-md px-2.5 py-2 text-sm',
                      index === active ? 'bg-surface-2' : '',
                      item.disabled && 'pointer-events-none opacity-40',
                    )}
                  >
                    <Check
                      className={cn(
                        'size-3.5 shrink-0 text-accent',
                        item.value === value ? '' : 'invisible',
                      )}
                      aria-hidden
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-text">{item.label}</span>
                      {item.detail && item.detail !== item.label ? (
                        <span className="block truncate text-xs text-faint">{item.detail}</span>
                      ) : null}
                    </span>
                    {item.meta ? (
                      <span className="tabular shrink-0 text-xs text-muted">{item.meta}</span>
                    ) : null}
                  </li>
                ))
              )}
            </ul>
          </div>
        ) : null}
      </div>

      {error ? (
        <p className="text-xs text-negative">{error}</p>
      ) : hint ? (
        <p className="text-xs text-muted">{hint}</p>
      ) : null}
    </div>
  );
}

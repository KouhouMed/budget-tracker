/**
 * A multi-select picker.
 *
 * `ui/Combobox` is deliberately single-value — it is the entry form's "which
 * account" control, and giving it a second mode would complicate the screen
 * that matters most. This is the filter's version: the same ranking, the same
 * visual language, several values at once.
 */

import { useMemo, useRef, useState } from 'react';
import { Check, ChevronsUpDown, Search, X } from 'lucide-react';
import { rankItems, cn, type ComboboxItem } from '@/ui';

export function MultiSelect({
  items,
  value,
  onChange,
  placeholder = 'Any',
  searchPlaceholder = 'Search…',
  emptyMessage = 'Nothing matches.',
  label,
  className,
}: {
  items: readonly ComboboxItem[];
  value: readonly string[];
  onChange(next: string[]): void;
  placeholder?: string;
  searchPlaceholder?: string;
  emptyMessage?: string;
  label?: string;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const containerRef = useRef<HTMLDivElement>(null);

  const selected = useMemo(() => new Set(value), [value]);
  const ranked = useMemo(() => rankItems(items, query), [items, query]);
  const byValue = useMemo(() => new Map(items.map((i) => [i.value, i])), [items]);

  const toggle = (itemValue: string): void => {
    onChange(
      selected.has(itemValue) ? value.filter((v) => v !== itemValue) : [...value, itemValue],
    );
  };

  return (
    <div
      ref={containerRef}
      className={cn('relative', className)}
      onBlur={(event) => {
        if (!containerRef.current?.contains(event.relatedTarget as Node | null)) setOpen(false);
      }}
    >
      <button
        type="button"
        aria-label={label}
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className={cn(
          'flex min-h-9.5 w-full items-center gap-2 rounded-[var(--radius-card)] border',
          'border-border-strong bg-surface px-3 py-1.5 text-left text-sm',
          'focus-visible:outline-2 focus-visible:outline-accent',
        )}
      >
        <span className="min-w-0 flex-1 truncate">
          {value.length === 0 ? (
            <span className="text-faint">{placeholder}</span>
          ) : (
            <span className="text-text">
              {value.length === 1
                ? (byValue.get(value[0] as string)?.label ?? value[0])
                : `${value.length} selected`}
            </span>
          )}
        </span>
        <ChevronsUpDown className="size-3.5 shrink-0 text-faint" aria-hidden />
      </button>

      {value.length > 0 ? (
        <ul className="mt-1.5 flex flex-wrap gap-1">
          {value.map((v) => (
            <li key={v}>
              <span className="inline-flex items-center gap-1 rounded-full bg-surface-2 py-0.5 pr-1 pl-2 text-xs">
                <span className="max-w-[11rem] truncate">{byValue.get(v)?.label ?? v}</span>
                <button
                  type="button"
                  aria-label={`Remove ${byValue.get(v)?.label ?? v}`}
                  onClick={() => toggle(v)}
                  className="rounded-full p-0.5 text-faint hover:text-negative"
                >
                  <X className="size-3" />
                </button>
              </span>
            </li>
          ))}
        </ul>
      ) : null}

      {open ? (
        <div className="absolute z-40 mt-1 max-h-72 w-full overflow-hidden rounded-[var(--radius-card)] border border-border bg-surface shadow-[var(--shadow-card)]">
          <div className="flex items-center gap-2 border-b border-border px-3 py-2">
            <Search className="size-3.5 shrink-0 text-faint" aria-hidden />
            <input
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={searchPlaceholder}
              aria-label={searchPlaceholder}
              className="w-full bg-transparent text-sm outline-none placeholder:text-faint"
            />
          </div>
          <ul className="max-h-60 overflow-y-auto overscroll-contain py-1">
            {ranked.length === 0 ? (
              <li className="px-3 py-6 text-center text-sm text-muted">{emptyMessage}</li>
            ) : (
              ranked.map((item) => (
                <li key={item.value}>
                  <button
                    type="button"
                    onClick={() => toggle(item.value)}
                    className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm hover:bg-surface-2"
                  >
                    <Check
                      className={cn(
                        'size-3.5 shrink-0',
                        selected.has(item.value) ? 'text-accent' : 'text-transparent',
                      )}
                      aria-hidden
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-text">{item.label}</span>
                      {item.detail ? (
                        <span className="block truncate text-xs text-faint">{item.detail}</span>
                      ) : null}
                    </span>
                    {item.meta ? <span className="shrink-0 text-xs text-faint">{item.meta}</span> : null}
                  </button>
                </li>
              ))
            )}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

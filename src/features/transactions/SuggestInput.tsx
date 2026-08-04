import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { cn } from '@/ui/cn';
import { Input } from '@/ui';

export interface SuggestInputProps {
  value: string;
  onChange(value: string): void;
  /** Fired when a suggestion is chosen, as opposed to free text being typed. */
  onPick?(value: string): void;
  suggestions: readonly string[];
  label?: ReactNode;
  placeholder?: string;
  hint?: ReactNode;
  autoFocus?: boolean;
  id?: string;
  onKeyDown?(event: React.KeyboardEvent<HTMLInputElement>): void;
}

/**
 * A free-text field with history behind it.
 *
 * Unlike a `<Combobox>`, anything can be typed — a new payee is created by
 * naming it. The list is a shortcut, never a constraint.
 */
export function SuggestInput({
  value,
  onChange,
  onPick,
  suggestions,
  label,
  placeholder,
  hint,
  autoFocus,
  id,
  onKeyDown,
}: SuggestInputProps) {
  const generatedId = useId();
  const fieldId = id ?? generatedId;
  const listId = `${fieldId}-suggestions`;

  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);

  const matches = useMemo(() => {
    const needle = value.trim().toLowerCase();
    if (needle === '') return suggestions.slice(0, 8);
    return suggestions
      .filter((s) => s.toLowerCase().includes(needle))
      .sort((a, b) => {
        const aStarts = a.toLowerCase().startsWith(needle) ? 0 : 1;
        const bStarts = b.toLowerCase().startsWith(needle) ? 0 : 1;
        return aStarts - bStarts || a.length - b.length;
      })
      .slice(0, 8);
  }, [value, suggestions]);

  useEffect(() => setActive(0), [value]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent): void => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => document.removeEventListener('pointerdown', onPointerDown, true);
  }, [open]);

  const pick = (suggestion: string): void => {
    onChange(suggestion);
    onPick?.(suggestion);
    setOpen(false);
  };

  const showList = open && matches.length > 0;

  return (
    <div className="relative" ref={rootRef}>
      <Input
        id={fieldId}
        label={label}
        hint={hint}
        value={value}
        autoFocus={autoFocus}
        autoComplete="off"
        placeholder={placeholder}
        role="combobox"
        aria-expanded={showList}
        aria-controls={listId}
        aria-autocomplete="list"
        onFocus={() => setOpen(true)}
        onChange={(e) => {
          onChange(e.target.value);
          setOpen(true);
        }}
        onKeyDown={(event) => {
          if (showList && event.key === 'ArrowDown') {
            event.preventDefault();
            setActive((i) => Math.min(i + 1, matches.length - 1));
            return;
          }
          if (showList && event.key === 'ArrowUp') {
            event.preventDefault();
            setActive((i) => Math.max(i - 1, 0));
            return;
          }
          if (showList && event.key === 'Enter' && matches[active]) {
            // Only intercept Enter while a suggestion is highlighted by arrow
            // keys — otherwise Enter must still submit the form.
            if (active > 0 || matches[0]?.toLowerCase() !== value.trim().toLowerCase()) {
              event.preventDefault();
              pick(matches[active] as string);
              return;
            }
          }
          if (event.key === 'Escape' && showList) {
            event.stopPropagation();
            setOpen(false);
            return;
          }
          onKeyDown?.(event);
        }}
      />

      {showList ? (
        <ul
          id={listId}
          role="listbox"
          className={cn(
            'absolute top-full right-0 left-0 z-50 mt-1 max-h-56 overflow-y-auto',
            'rounded-[calc(var(--radius-card)+2px)] border border-border bg-surface p-1',
            'shadow-[var(--shadow-card)]',
          )}
        >
          {matches.map((suggestion, index) => (
            <li
              key={suggestion}
              role="option"
              aria-selected={index === active}
              onPointerDown={(e) => {
                e.preventDefault();
                pick(suggestion);
              }}
              onPointerMove={() => setActive(index)}
              className={cn(
                'cursor-pointer truncate rounded-md px-2.5 py-1.5 text-sm text-text',
                index === active && 'bg-surface-2',
              )}
            >
              {suggestion}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

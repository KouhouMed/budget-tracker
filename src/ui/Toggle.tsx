import { useId, type InputHTMLAttributes, type ReactNode } from 'react';
import { cn } from './cn';

export interface CheckboxProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> {
  label?: ReactNode;
}

export function Checkbox({ className, label, id, ...props }: CheckboxProps) {
  const generatedId = useId();
  const inputId = id ?? generatedId;

  return (
    <span className="inline-flex items-center gap-2">
      <input
        type="checkbox"
        id={inputId}
        className={cn(
          'size-4 shrink-0 cursor-pointer appearance-none rounded-[4px] border border-border-strong',
          'bg-surface transition-colors',
          'checked:border-accent checked:bg-accent',
          'checked:after:block checked:after:h-full checked:after:w-full',
          "checked:after:bg-[url(\"data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16' fill='none' stroke='white' stroke-width='2.5' stroke-linecap='round' stroke-linejoin='round'><path d='M3 8.5l3.5 3.5L13 4.5'/></svg>\")]",
          'checked:after:bg-contain checked:after:bg-center checked:after:bg-no-repeat',
          'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
          'disabled:cursor-not-allowed disabled:opacity-50',
          className,
        )}
        {...props}
      />
      {label ? (
        <label htmlFor={inputId} className="cursor-pointer text-sm text-text select-none">
          {label}
        </label>
      ) : null}
    </span>
  );
}

export interface SegmentOption<T extends string> {
  value: T;
  label: ReactNode;
  title?: string;
}

/**
 * A small segmented control. Used where a `<Select>` would be heavier than the
 * choice deserves — two or three mutually exclusive views.
 */
export function Segmented<T extends string>({
  value,
  onChange,
  options,
  className,
  ariaLabel,
}: {
  value: T;
  onChange(value: T): void;
  options: ReadonlyArray<SegmentOption<T>>;
  className?: string;
  ariaLabel: string;
}) {
  return (
    <div
      role="radiogroup"
      aria-label={ariaLabel}
      className={cn('inline-flex rounded-[var(--radius-card)] bg-surface-2 p-0.5', className)}
    >
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          role="radio"
          aria-checked={option.value === value}
          title={option.title}
          onClick={() => onChange(option.value)}
          className={cn(
            'rounded-[calc(var(--radius-card)-2px)] px-2.5 py-1 text-xs font-medium transition-colors',
            'focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent',
            option.value === value
              ? 'bg-surface text-text shadow-[var(--shadow-card)]'
              : 'text-muted hover:text-text',
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

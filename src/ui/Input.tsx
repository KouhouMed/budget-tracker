import { forwardRef, useId, type InputHTMLAttributes, type ReactNode } from 'react';
import { cn } from './cn';

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  label?: ReactNode;
  hint?: ReactNode;
  error?: ReactNode;
  /** Right-align and use tabular figures, for money and other numbers. */
  numeric?: boolean;
}

export const Input = forwardRef<HTMLInputElement, InputProps>(function Input(
  { className, label, hint, error, numeric = false, id, ...props },
  ref,
) {
  const generatedId = useId();
  const inputId = id ?? generatedId;
  const describedBy = error ? `${inputId}-error` : hint ? `${inputId}-hint` : undefined;

  return (
    <div className="flex w-full flex-col gap-1.5">
      {label ? (
        <label htmlFor={inputId} className="text-sm font-medium text-text">
          {label}
        </label>
      ) : null}

      <input
        ref={ref}
        id={inputId}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy}
        className={cn(
          'h-9.5 w-full rounded-[var(--radius-card)] border bg-surface px-3 text-sm text-text',
          'placeholder:text-faint transition-colors',
          'focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-accent',
          'disabled:cursor-not-allowed disabled:opacity-60',
          'file:mr-3 file:rounded-md file:border-0 file:bg-surface-2 file:px-3 file:py-1.5',
          'file:text-sm file:font-medium file:text-text',
          numeric && 'tabular text-right',
          error ? 'border-negative' : 'border-border-strong',
          className,
        )}
        {...props}
      />

      {error ? (
        <p id={`${inputId}-error`} className="text-xs text-negative">
          {error}
        </p>
      ) : hint ? (
        <p id={`${inputId}-hint`} className="text-xs text-muted">
          {hint}
        </p>
      ) : null}
    </div>
  );
});

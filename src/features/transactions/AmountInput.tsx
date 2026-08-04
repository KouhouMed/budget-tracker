import { forwardRef, useEffect, useState, type ReactNode } from 'react';
import { fromDecimalString, toDecimalString } from '@/domain/money';
import type { CommodityUnit, Minor } from '@/domain/types';
import { Input } from '@/ui';

export interface AmountInputProps {
  value: Minor;
  onChange(minor: Minor): void;
  commodity: CommodityUnit;
  label?: ReactNode;
  hint?: ReactNode;
  placeholder?: string;
  autoFocus?: boolean;
  disabled?: boolean;
  id?: string;
  className?: string;
  onKeyDown?(event: React.KeyboardEvent<HTMLInputElement>): void;
}

/**
 * A money field that never touches a float.
 *
 * The text the user is typing is held separately from the committed minor
 * amount, so a half-finished "12." is not repeatedly re-parsed and rewritten
 * under the cursor. Only a fully valid string is committed; an invalid one is
 * flagged and the previous amount stands.
 */
export const AmountInput = forwardRef<HTMLInputElement, AmountInputProps>(function AmountInput(
  { value, onChange, commodity, label, hint, placeholder = '0.00', autoFocus, disabled, id, className, onKeyDown },
  ref,
) {
  const [text, setText] = useState(() => renderAmount(value, commodity.fraction));
  const [focused, setFocused] = useState(false);
  const [invalid, setInvalid] = useState(false);

  // Adopt an amount changed from outside (auto-balance, a rate recalculation)
  // — but never while the field has focus, which would fight the typist.
  useEffect(() => {
    if (focused) return;
    setText(renderAmount(value, commodity.fraction));
    setInvalid(false);
  }, [value, commodity.fraction, focused]);

  return (
    <Input
      ref={ref}
      id={id}
      numeric
      inputMode="decimal"
      autoComplete="off"
      label={label}
      hint={invalid ? undefined : hint}
      error={invalid ? `Not a valid ${commodity.code} amount` : undefined}
      placeholder={placeholder}
      autoFocus={autoFocus}
      disabled={disabled}
      className={className}
      value={text}
      onKeyDown={onKeyDown}
      onFocus={(e) => {
        setFocused(true);
        e.target.select();
      }}
      onBlur={() => {
        setFocused(false);
        setText(renderAmount(value, commodity.fraction));
        setInvalid(false);
      }}
      onChange={(e) => {
        const next = e.target.value;
        setText(next);
        if (next.trim() === '' || next.trim() === '-') {
          setInvalid(false);
          onChange(0);
          return;
        }
        try {
          onChange(fromDecimalString(next, commodity.fraction));
          setInvalid(false);
        } catch {
          setInvalid(true);
        }
      }}
    />
  );
});

function renderAmount(minor: Minor, fraction: number): string {
  if (minor === 0) return '';
  try {
    return toDecimalString(minor, fraction);
  } catch {
    return String(minor);
  }
}

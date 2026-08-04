import { format, type FormatOptions } from '@/domain/money';
import type { CommodityUnit, Minor } from '@/domain/types';
import { cn } from './cn';

export interface MoneyProps {
  minor: Minor;
  commodity: (CommodityUnit & { symbol?: string | null }) | undefined;
  /**
   * Colour by sign. `semantic` is the ledger reading (money in green, money out
   * red); `off` leaves it in the body colour, which is right for a column where
   * every figure has the same sign and colour would just be decoration.
   */
  tone?: 'semantic' | 'off' | 'muted';
  /** Dim a zero so a column of them reads as "nothing here". */
  dimZero?: boolean;
  unit?: FormatOptions['unit'];
  signDisplay?: FormatOptions['signDisplay'];
  className?: string;
  title?: string;
}

const UNKNOWN: CommodityUnit & { symbol?: string | null } = { code: '??', fraction: 100 };

/**
 * A money amount. Always tabular figures, so a column of them lines up on the
 * decimal point without a monospace font.
 */
export function Money({
  minor,
  commodity,
  tone = 'off',
  dimZero = true,
  unit = 'symbol',
  signDisplay = 'auto',
  className,
  title,
}: MoneyProps) {
  const unitInfo = commodity ?? UNKNOWN;
  const text = format(minor, unitInfo, { unit, signDisplay });

  return (
    <span
      title={title}
      className={cn(
        'tabular whitespace-nowrap',
        tone === 'semantic' && minor > 0 && 'text-positive',
        tone === 'semantic' && minor < 0 && 'text-negative',
        tone === 'muted' && 'text-muted',
        dimZero && minor === 0 && 'text-faint',
        className,
      )}
    >
      {text}
    </span>
  );
}

/** Amount plus a second line showing the same money converted to the base currency. */
export function MoneyWithBase({
  minor,
  commodity,
  baseMinor,
  baseCommodity,
  approximate = false,
  className,
}: {
  minor: Minor;
  commodity: (CommodityUnit & { symbol?: string | null }) | undefined;
  baseMinor: Minor | null;
  baseCommodity: (CommodityUnit & { symbol?: string | null }) | undefined;
  /** Mark the base figure as converted at today's rate rather than booked. */
  approximate?: boolean;
  className?: string;
}) {
  const sameCommodity = commodity?.code === baseCommodity?.code;

  return (
    <span className={cn('inline-flex flex-col items-end leading-tight', className)}>
      <Money minor={minor} commodity={commodity} />
      {sameCommodity || baseMinor === null ? null : (
        <Money
          minor={baseMinor}
          commodity={baseCommodity}
          className="text-xs text-faint"
          title={approximate ? 'Converted at the latest known rate' : undefined}
        />
      )}
    </span>
  );
}

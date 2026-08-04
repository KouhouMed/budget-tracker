/**
 * The pieces every chart in the app is built from.
 *
 * Kept here rather than in each report so tooltips, legends and empty states
 * behave identically everywhere — a tooltip that reads differently on two
 * screens is a bug the user experiences as "the numbers disagree".
 */

import type { ReactNode } from 'react';
import { format } from '@/domain/money';
import type { CommodityUnit, Minor } from '@/domain/types';
import { cn } from '../cn';
import { seriesColor } from './palette';

export interface ChartUnit extends CommodityUnit {
  symbol?: string | null;
}

/** A money figure inside a chart's chrome. Always tabular. */
export function ChartFigure({
  minor,
  unit,
  className,
}: {
  minor: Minor;
  unit: ChartUnit;
  className?: string;
}) {
  return (
    <span className={cn('tabular font-medium whitespace-nowrap', className)}>
      {format(minor, unit, { unit: 'symbol' })}
    </span>
  );
}

export interface TooltipRow {
  label: string;
  minor: Minor;
  color?: string;
  /** Rendered instead of the money figure. */
  text?: string;
}

/**
 * The one tooltip.
 *
 * Exact figures, never the rounded axis form: the tooltip is where a reader
 * goes precisely because the axis was rounded.
 */
export function ChartTooltip({
  title,
  rows,
  unit,
  footer,
}: {
  title: ReactNode;
  rows: readonly TooltipRow[];
  unit: ChartUnit;
  footer?: ReactNode;
}) {
  if (rows.length === 0) return null;
  return (
    <div
      className={cn(
        'pointer-events-none max-w-[16rem] rounded-[var(--radius-card)] border border-border',
        'bg-surface px-3 py-2 shadow-[var(--shadow-card)]',
      )}
    >
      <p className="mb-1.5 text-xs font-medium text-muted">{title}</p>
      <div className="space-y-1">
        {rows.map((row) => (
          <p key={row.label} className="flex items-center gap-2 text-sm">
            {row.color ? (
              <span
                className="size-2 shrink-0 rounded-full"
                style={{ backgroundColor: row.color }}
                aria-hidden
              />
            ) : null}
            <span className="min-w-0 flex-1 truncate text-muted">{row.label}</span>
            {row.text ? (
              <span className="tabular font-medium text-text">{row.text}</span>
            ) : (
              <ChartFigure minor={row.minor} unit={unit} className="text-text" />
            )}
          </p>
        ))}
      </div>
      {footer ? <p className="mt-1.5 text-xs text-faint">{footer}</p> : null}
    </div>
  );
}

export interface LegendItem {
  key: string;
  label: string;
  color: string;
}

/**
 * A legend, always present for two or more series.
 *
 * Identity is never carried by colour alone — the swatch sits beside a written
 * label, and the table view under every report is the other half of that.
 */
export function ChartLegend({
  items,
  className,
  onSelect,
}: {
  items: readonly LegendItem[];
  className?: string;
  onSelect?: (key: string) => void;
}) {
  if (items.length < 2) return null;
  return (
    <ul className={cn('flex flex-wrap items-center gap-x-4 gap-y-1.5', className)}>
      {items.map((item) => {
        const content = (
          <>
            <span
              className="size-2 shrink-0 rounded-full"
              style={{ backgroundColor: item.color }}
              aria-hidden
            />
            <span className="truncate">{item.label}</span>
          </>
        );
        return (
          <li key={item.key} className="min-w-0">
            {onSelect ? (
              <button
                type="button"
                onClick={() => onSelect(item.key)}
                className="flex min-w-0 items-center gap-1.5 text-xs text-muted hover:text-text"
              >
                {content}
              </button>
            ) : (
              <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted">{content}</span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** Build legend items from labels, assigning slots in order. */
export function legendFrom(labels: readonly string[]): LegendItem[] {
  return labels.map((label, i) => ({ key: label, label, color: seriesColor(i) }));
}

/**
 * What a chart shows when the filter matched nothing.
 *
 * Distinct from a chart of zeros: "no rows" and "rows that sum to zero" are
 * different facts and must not look the same.
 */
export function ChartEmpty({ message }: { message: string }) {
  return (
    <div className="flex h-[220px] items-center justify-center rounded-[var(--radius-card)] border border-dashed border-border-strong px-6 text-center text-sm text-muted">
      {message}
    </div>
  );
}

/**
 * Where the month's money went.
 *
 * Plain DOM rather than a chart: with five to eight categories a ranked list
 * with proportional bars says everything a bar chart would, shows the exact
 * amount next to each one instead of hiding it in a tooltip, needs no charting
 * library, and reads correctly at 360px. It also renders instantly, which
 * matters because this sits above the fold.
 */

import { Link } from 'react-router';
import type { CommodityUnit } from '@/domain/types';
import { Money } from '@/ui';
import { cn } from '@/ui/cn';
import type { CategorySpend } from './summary';

/** Fallback ramp for categories the user has not given a colour. */
const RAMP = [
  'var(--bt-accent)',
  'oklch(64% 0.15 200)',
  'oklch(64% 0.14 165)',
  'oklch(70% 0.15 60)',
  'oklch(62% 0.17 350)',
  'oklch(62% 0.16 310)',
  'oklch(68% 0.15 140)',
  'oklch(58% 0.02 260)',
];

export function CategoryBreakdown({
  categories,
  unit,
  limit = 8,
}: {
  categories: readonly CategorySpend[];
  unit: CommodityUnit & { symbol?: string | null };
  limit?: number;
}) {
  const shown = categories.slice(0, limit);
  const largest = shown[0]?.minor ?? 0;
  const rest = categories.slice(limit);
  const restTotal = rest.reduce((sum, c) => sum + c.minor, 0);

  if (shown.length === 0) {
    return (
      <p className="px-3 py-8 text-center text-sm text-muted">Nothing spent this month yet.</p>
    );
  }

  return (
    <ul className="space-y-2 px-3 py-1">
      {shown.map((category, index) => (
        <li key={category.accountId}>
          <Link
            to={`/accounts/${category.accountId}`}
            className="group block rounded-md px-1 py-1 hover:bg-surface-2/60"
          >
            <span className="flex items-baseline justify-between gap-3">
              <span className="min-w-0 truncate text-sm text-text">{category.name}</span>
              <span className="flex shrink-0 items-baseline gap-2">
                <Money minor={category.minor} commodity={unit} className="text-sm font-medium" />
                <span className="tabular w-9 text-right text-xs text-faint">
                  {Math.round(category.share * 100)}%
                </span>
              </span>
            </span>
            <span
              className="mt-1 block h-1.5 overflow-hidden rounded-full bg-surface-2"
              role="presentation"
            >
              <span
                className={cn('block h-full rounded-full')}
                style={{
                  // Scaled to the largest category, not to the total: it is the
                  // ranking that is being read, not the share of a whole.
                  width: `${largest > 0 ? Math.max(2, (category.minor / largest) * 100) : 0}%`,
                  backgroundColor: category.color ?? RAMP[index % RAMP.length],
                }}
              />
            </span>
          </Link>
        </li>
      ))}

      {rest.length > 0 ? (
        <li className="flex items-baseline justify-between gap-3 px-1 pt-1 text-sm text-muted">
          <span>{rest.length} smaller categories</span>
          <Money minor={restTotal} commodity={unit} className="text-sm" />
        </li>
      ) : null}
    </ul>
  );
}

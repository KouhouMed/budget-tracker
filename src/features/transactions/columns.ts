/**
 * Register columns: what they are, how wide, in what order, and which are on.
 *
 * The layout is a user preference stored in `ui_prefs`, so it survives reloads
 * but stays on the device that set it — a phone and a laptop want different
 * columns, and syncing one over the other would be a bug, not a feature.
 */

import type { RegisterSortKey } from '@/domain/register';

export type ColumnKey =
  | 'date'
  | 'description'
  | 'payee'
  | 'other'
  | 'memo'
  | 'reconcile'
  | 'amount'
  | 'balance';

export interface ColumnMeta {
  label: string;
  /** `null` for columns that are not a sortable field. */
  sortKey: RegisterSortKey | null;
  numeric: boolean;
  minWidth: number;
  defaultWidth: number;
  /** Never hidden — the register would be unreadable without it. */
  required?: boolean;
  /** Only meaningful when the register is scoped to one account. */
  scopedOnly?: boolean;
}

/**
 * Default widths add up to roughly 900px, so the whole register fits a 1280px
 * laptop without horizontal scrolling. Wider is nicer per column but a table
 * that scrolls sideways on first sight reads as broken.
 */
export const COLUMN_META: Record<ColumnKey, ColumnMeta> = {
  date: { label: 'Date', sortKey: 'date', numeric: false, minWidth: 88, defaultWidth: 104, required: true },
  description: {
    label: 'Description',
    sortKey: 'description',
    numeric: false,
    minWidth: 160,
    defaultWidth: 220,
    required: true,
  },
  payee: { label: 'Payee', sortKey: 'payee', numeric: false, minWidth: 80, defaultWidth: 120 },
  other: { label: 'Account', sortKey: 'other', numeric: false, minWidth: 110, defaultWidth: 190 },
  memo: { label: 'Memo', sortKey: 'memo', numeric: false, minWidth: 80, defaultWidth: 140 },
  reconcile: { label: 'R', sortKey: 'reconcile', numeric: false, minWidth: 32, defaultWidth: 38 },
  amount: { label: 'Amount', sortKey: 'amount', numeric: true, minWidth: 92, defaultWidth: 116, required: true },
  balance: {
    label: 'Balance',
    sortKey: null,
    numeric: true,
    minWidth: 92,
    defaultWidth: 124,
    scopedOnly: true,
  },
};

export interface ColumnConfig {
  key: ColumnKey;
  width: number;
  visible: boolean;
}

export const DEFAULT_COLUMNS: ColumnConfig[] = (
  ['date', 'description', 'payee', 'other', 'memo', 'reconcile', 'amount', 'balance'] as ColumnKey[]
).map((key) => ({
  key,
  width: COLUMN_META[key].defaultWidth,
  visible: true,
}));

/**
 * Reconcile a stored layout with the current column set: unknown keys are
 * dropped, new ones are appended. A preference saved by an older build must
 * never leave a column permanently invisible.
 */
export function normaliseColumns(stored: readonly ColumnConfig[] | null): ColumnConfig[] {
  if (!stored || stored.length === 0) return DEFAULT_COLUMNS.map((c) => ({ ...c }));

  const known = new Set(Object.keys(COLUMN_META) as ColumnKey[]);
  const seen = new Set<ColumnKey>();
  const out: ColumnConfig[] = [];

  for (const column of stored) {
    if (!known.has(column.key) || seen.has(column.key)) continue;
    seen.add(column.key);
    const meta = COLUMN_META[column.key];
    out.push({
      key: column.key,
      width: Math.max(meta.minWidth, Math.round(column.width) || meta.defaultWidth),
      visible: meta.required ? true : Boolean(column.visible),
    });
  }

  for (const fallback of DEFAULT_COLUMNS) {
    if (!seen.has(fallback.key)) out.push({ ...fallback });
  }

  return out;
}

/** Move a column to a new index, returning a new array. */
export function reorderColumns(
  columns: readonly ColumnConfig[],
  from: ColumnKey,
  to: ColumnKey,
): ColumnConfig[] {
  const next = [...columns];
  const fromIndex = next.findIndex((c) => c.key === from);
  const toIndex = next.findIndex((c) => c.key === to);
  if (fromIndex === -1 || toIndex === -1 || fromIndex === toIndex) return next;
  const [moved] = next.splice(fromIndex, 1);
  if (moved) next.splice(toIndex, 0, moved);
  return next;
}

/** The columns actually rendered, honouring visibility and the account scope. */
export function activeColumns(
  columns: readonly ColumnConfig[],
  options: { scoped: boolean; showBalance: boolean },
): ColumnConfig[] {
  return columns.filter((column) => {
    if (!column.visible) return false;
    if (column.key === 'balance') return options.scoped && options.showBalance;
    return true;
  });
}

/** CSS `grid-template-columns` for a row of these columns. */
export function gridTemplate(columns: readonly ColumnConfig[]): string {
  return columns
    .map((column) =>
      column.key === 'description' ? `minmax(${column.width}px, 1fr)` : `${column.width}px`,
    )
    .join(' ');
}

export const RECONCILE_LABELS: Record<string, string> = {
  n: 'Not reconciled',
  c: 'Cleared',
  y: 'Reconciled',
  f: 'Frozen',
};

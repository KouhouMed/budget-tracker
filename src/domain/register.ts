/**
 * The register's row model: turning transactions + splits into the flat, sorted,
 * filtered list the virtualiser renders.
 *
 * Pure — no Dexie, no React. The register is the screen most likely to be wrong
 * in a way nobody notices (a running balance that silently means nothing, a sort
 * that reorders rows the balance depended on), so the logic is testable on its
 * own.
 */

import { runningBalance } from './ledger';
import type { IsoDate, Minor, ReconcileState } from './types';

export interface RegisterTransaction {
  id: string;
  date_posted: IsoDate;
  description: string;
  currency: string;
  payee_id: string | null;
  num: string | null;
  notes: string | null;
  tags: string[];
}

export interface RegisterSplit {
  id: string;
  transaction_id: string;
  account_id: string;
  value_minor: Minor;
  quantity_minor: Minor;
  memo: string | null;
  reconcile_state: ReconcileState;
}

/** One line in the register. */
export interface RegisterRow {
  /** Stable key: the split id when scoped to an account, else the transaction id. */
  key: string;
  transaction_id: string;
  /** The split this row speaks for. `null` in the all-accounts view. */
  split_id: string | null;
  date: IsoDate;
  description: string;
  payee_id: string | null;
  memo: string | null;
  tags: string[];
  reconcile_state: ReconcileState;
  /** Amount from this row's point of view, in `amount_commodity`. */
  amount_minor: Minor;
  amount_commodity: string;
  /** The account this row is scoped to, if any. */
  account_id: string | null;
  /** Counterpart accounts — one id renders as a name, more renders as "—Split—". */
  other_account_ids: string[];
  split_count: number;
  /** Balance after this row. Only set for a single-account, date-sorted view. */
  running_minor: Minor | null;
}

export type RegisterSortKey =
  | 'date'
  | 'description'
  | 'payee'
  | 'other'
  | 'memo'
  | 'reconcile'
  | 'amount';

export type SortDirection = 'asc' | 'desc';

export interface RegisterSort {
  key: RegisterSortKey;
  direction: SortDirection;
}

export const DEFAULT_SORT: RegisterSort = { key: 'date', direction: 'desc' };

export interface RegisterFilter {
  /** Free text over description, payee, memo and the amount. */
  text?: string;
  from?: IsoDate | null;
  to?: IsoDate | null;
  reconcile?: ReconcileState[] | null;
  /** Only rows whose account (or counterpart) is in this set. */
  accountIds?: ReadonlySet<string> | null;
  /** `true` keeps only multi-split transactions. */
  splitsOnly?: boolean;
  tags?: string[] | null;
}

export interface BuildRowsOptions {
  /** Scope to one account: one row per split in it, running balance available. */
  accountId?: string | null;
  /** Commodity of the scoped account — the row amount is stated in it. */
  accountCommodity?: string | null;
  /** Opening balance carried in from before the visible range. */
  opening?: Minor;
}

/**
 * Build the unsorted row set.
 *
 * Scoped to an account, a row is a **split**: its amount is `quantity_minor`,
 * the amount that actually moved in that account's commodity. Unscoped, a row is
 * a **transaction**: its amount is the total that moved, in the transaction's
 * currency, because no single account's perspective applies.
 */
export function buildRegisterRows(
  transactions: readonly RegisterTransaction[],
  splitsByTransaction: ReadonlyMap<string, RegisterSplit[]>,
  options: BuildRowsOptions = {},
): RegisterRow[] {
  const accountId = options.accountId ?? null;
  const rows: RegisterRow[] = [];

  for (const t of transactions) {
    const splits = splitsByTransaction.get(t.id) ?? [];
    if (splits.length === 0) continue;

    if (accountId === null) {
      // Magnitude of the transaction: the debit side, which by the balancing
      // invariant equals the credit side.
      let magnitude = 0;
      for (const s of splits) if (s.value_minor > 0) magnitude += s.value_minor;

      // Credit side first, debit side last, so a two-split transaction reads
      // "where it came from → where it went" without the caller re-deriving
      // signs it no longer has.
      const ordered = [...splits].sort((a, b) => a.value_minor - b.value_minor);

      rows.push({
        key: t.id,
        transaction_id: t.id,
        split_id: null,
        date: t.date_posted,
        description: t.description,
        payee_id: t.payee_id,
        memo: splits.map((s) => s.memo).find((m) => m) ?? null,
        tags: t.tags,
        reconcile_state: combinedReconcileState(splits),
        amount_minor: magnitude,
        amount_commodity: t.currency,
        account_id: null,
        other_account_ids: [...new Set(ordered.map((s) => s.account_id))],
        split_count: splits.length,
        running_minor: null,
      });
      continue;
    }

    for (const s of splits) {
      if (s.account_id !== accountId) continue;
      rows.push({
        key: s.id,
        transaction_id: t.id,
        split_id: s.id,
        date: t.date_posted,
        description: t.description,
        payee_id: t.payee_id,
        memo: s.memo,
        tags: t.tags,
        reconcile_state: s.reconcile_state,
        amount_minor: s.quantity_minor,
        amount_commodity: options.accountCommodity ?? t.currency,
        account_id: accountId,
        other_account_ids: [
          ...new Set(splits.filter((o) => o.id !== s.id).map((o) => o.account_id)),
        ],
        split_count: splits.length,
        running_minor: null,
      });
    }
  }

  return rows;
}

/** The strictest state shared by every split, else "not reconciled". */
function combinedReconcileState(splits: readonly RegisterSplit[]): ReconcileState {
  const first = splits[0]?.reconcile_state ?? 'n';
  return splits.every((s) => s.reconcile_state === first) ? first : 'n';
}

// ---------------------------------------------------------------------------
// Filtering
// ---------------------------------------------------------------------------

export interface RowTextIndex {
  /** Row key → the lowercased haystack searched by `filter.text`. */
  get(key: string): string | undefined;
}

/**
 * Apply a filter. `haystack` supplies the searchable text for a row (payee names
 * and account paths are resolved by the caller, which owns those lookups).
 */
export function filterRows(
  rows: readonly RegisterRow[],
  filter: RegisterFilter,
  haystack?: (row: RegisterRow) => string,
): RegisterRow[] {
  const needle = filter.text?.trim().toLowerCase() ?? '';
  const reconcile = filter.reconcile && filter.reconcile.length > 0 ? new Set(filter.reconcile) : null;
  const tags = filter.tags && filter.tags.length > 0 ? filter.tags : null;

  return rows.filter((row) => {
    if (filter.from && row.date < filter.from) return false;
    if (filter.to && row.date > filter.to) return false;
    if (reconcile && !reconcile.has(row.reconcile_state)) return false;
    if (filter.splitsOnly && row.split_count <= 2) return false;
    if (tags && !tags.every((tag) => row.tags.includes(tag))) return false;

    if (filter.accountIds) {
      const touched =
        (row.account_id !== null && filter.accountIds.has(row.account_id)) ||
        row.other_account_ids.some((id) => (filter.accountIds as ReadonlySet<string>).has(id));
      if (!touched) return false;
    }

    if (needle) {
      const text = haystack ? haystack(row) : defaultHaystack(row);
      if (!text.includes(needle)) return false;
    }

    return true;
  });
}

function defaultHaystack(row: RegisterRow): string {
  return `${row.description} ${row.memo ?? ''} ${row.tags.join(' ')}`.toLowerCase();
}

// ---------------------------------------------------------------------------
// Sorting
// ---------------------------------------------------------------------------

export interface SortContext {
  /** Payee id → display name. */
  payeeName?: (id: string | null) => string;
  /** The counterpart label a row shows, for sorting by that column. */
  otherLabel?: (row: RegisterRow) => string;
}

const RECONCILE_ORDER: Record<ReconcileState, number> = { n: 0, c: 1, y: 2, f: 3 };

function compareRows(a: RegisterRow, b: RegisterRow, key: RegisterSortKey, ctx: SortContext): number {
  switch (key) {
    case 'date':
      return a.date < b.date ? -1 : a.date > b.date ? 1 : 0;
    case 'description':
      return a.description.localeCompare(b.description);
    case 'payee':
      return (ctx.payeeName?.(a.payee_id) ?? '').localeCompare(ctx.payeeName?.(b.payee_id) ?? '');
    case 'other':
      return (ctx.otherLabel?.(a) ?? '').localeCompare(ctx.otherLabel?.(b) ?? '');
    case 'memo':
      return (a.memo ?? '').localeCompare(b.memo ?? '');
    case 'reconcile':
      return RECONCILE_ORDER[a.reconcile_state] - RECONCILE_ORDER[b.reconcile_state];
    case 'amount':
      return a.amount_minor - b.amount_minor;
  }
}

/**
 * Sort rows. Ties always fall back to date then transaction id, so the order is
 * total and stable — an unstable register makes multi-select and inline editing
 * jump under the user's cursor.
 */
export function sortRows(
  rows: readonly RegisterRow[],
  sort: RegisterSort,
  ctx: SortContext = {},
): RegisterRow[] {
  const factor = sort.direction === 'asc' ? 1 : -1;
  return [...rows].sort((a, b) => {
    const primary = compareRows(a, b, sort.key, ctx);
    if (primary !== 0) return primary * factor;
    if (sort.key !== 'date') {
      const byDate = a.date < b.date ? -1 : a.date > b.date ? 1 : 0;
      if (byDate !== 0) return byDate * factor;
    }
    return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
  });
}

/**
 * A running balance is only meaningful when the rows are one account's, in date
 * order. Anywhere else the number would be the sum of an arbitrary subset, so
 * the column is hidden rather than filled with nonsense.
 */
export function canShowRunningBalance(
  sort: RegisterSort,
  options: { accountId?: string | null; filtered?: boolean } = {},
): boolean {
  return sort.key === 'date' && Boolean(options.accountId);
}

/**
 * Fill in `running_minor`, accumulating oldest-first regardless of the display
 * direction. Returns a new array; the input is untouched.
 */
export function withRunningBalance(
  rows: readonly RegisterRow[],
  direction: SortDirection,
  opening: Minor = 0,
): RegisterRow[] {
  if (rows.length === 0) return [];

  const ascending = direction === 'asc' ? rows : [...rows].reverse();
  const balances = runningBalance(
    ascending.map((r) => r.amount_minor),
    opening,
  );
  const withBalance = ascending.map((row, i) => ({ ...row, running_minor: balances[i] as Minor }));
  return direction === 'asc' ? withBalance : withBalance.reverse();
}

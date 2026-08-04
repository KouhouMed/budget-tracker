/**
 * The shared vocabulary every report aggregation speaks.
 *
 * One row type, one currency model, one selector. A report is then a pure
 * function from `ReportRow[]` to a data structure, and the React component that
 * draws it does no arithmetic at all.
 */

import type { MonthKey } from '../dates';
import type { PriceLike } from '../fx';
import type {
  AccountType,
  CommodityUnit,
  IsoDate,
  Minor,
  ReconcileState,
} from '../types';

/**
 * How a figure is stated.
 *
 * - `native` — each amount in its own account's commodity. Exact, but two
 *   commodities cannot be added, so anything mixing them is reported as mixed.
 * - `historical` — converted to base at the rate in force **on the transaction's
 *   own date**. What the money was worth when it moved.
 * - `current` — converted to base at today's rate. What it would be worth now.
 *
 * The last two give materially different answers for a MAD account, which is
 * why the choice is explicit in the UI rather than a hidden default.
 */
export const FX_MODES = ['native', 'historical', 'current'] as const;
export type FxMode = (typeof FX_MODES)[number];

export const FX_MODE_LABELS: Record<FxMode, string> = {
  native: 'Native',
  historical: 'EUR (historical)',
  current: 'EUR (current)',
};

export const FX_MODE_HINTS: Record<FxMode, string> = {
  native: 'Each amount in its own account currency. Nothing is converted.',
  historical: 'Converted at the rate in force on each transaction date — what it was worth then.',
  current: 'Converted at the latest known rate — what it would be worth today.',
};

/** One split, with everything a report could need already resolved. */
export interface ReportRow {
  transaction_id: string;
  split_id: string;
  date: IsoDate;
  month: MonthKey;
  description: string;
  memo: string | null;
  payee_id: string | null;
  /** Resolved payee name, or the description when the ledger has no payee. */
  payee: string;
  /** The transaction's currency. */
  currency: string;
  tags: string[];
  reconcile_state: ReconcileState;
  reconcile_date: IsoDate | null;
  split_count: number;

  account_id: string;
  /** "Expenses:Food:Groceries". */
  account_name: string;
  account_type: AccountType;
  /** The account's own commodity — what `quantity_minor` is stated in. */
  commodity: string;

  /** In the account's commodity. The amount that actually moved there. */
  quantity_minor: Minor;
  /** In the transaction's currency. */
  value_minor: Minor;
  /** Converted to base at this row's own date. `null` when no rate exists. */
  base_historical: Minor | null;
  /** Converted to base at `asOf`. `null` when no rate exists. */
  base_current: Minor | null;

  /** Every account the parent transaction touches. */
  account_ids: string[];
}

/** Picks the figure a report should use, given the active currency mode. */
export type AmountSelector = (row: ReportRow) => Minor;

/**
 * A selector for `mode`.
 *
 * A missing rate yields 0 rather than a guess. `missingRateRows` counts them so
 * a report can say "this total is understated" instead of quietly being wrong.
 */
export function amountSelector(mode: FxMode): AmountSelector {
  switch (mode) {
    case 'native':
      return (row) => row.quantity_minor;
    case 'historical':
      return (row) => row.base_historical ?? 0;
    case 'current':
      return (row) => row.base_current ?? 0;
  }
}

/**
 * The transaction-currency value.
 *
 * The **only** figure in the ledger that sums to exactly zero: the balancing
 * invariant is `sum(value_minor) === 0` per transaction, so a sum over any set
 * of whole transactions is a sum of zeros. `quantity_minor` does not have this
 * property across currencies, and a converted amount does not have it either
 * once rounding is involved — which is why the trial balance judges itself on
 * this and not on whatever the user chose to look at.
 */
export const valueSelector: AmountSelector = (row) => row.value_minor;

/** Rows whose conversion failed under `mode` — the total is understated by them. */
export function missingRateRows(rows: readonly ReportRow[], mode: FxMode): ReportRow[] {
  if (mode === 'native') return [];
  const key = mode === 'historical' ? 'base_historical' : 'base_current';
  return rows.filter((r) => r[key] === null && r.quantity_minor !== 0);
}

/** The distinct commodities present — more than one means figures cannot be added. */
export function commoditiesIn(rows: readonly ReportRow[]): string[] {
  const set = new Set<string>();
  for (const r of rows) if (r.quantity_minor !== 0) set.add(r.commodity);
  return [...set].sort();
}

/** The unit a figure is stated in, for a given mode and row set. */
export function displayUnit(
  mode: FxMode,
  rows: readonly ReportRow[],
  base: CommodityUnit,
  units: ReadonlyMap<string, CommodityUnit>,
): { unit: CommodityUnit; mixed: boolean } {
  if (mode !== 'native') return { unit: base, mixed: false };
  const codes = commoditiesIn(rows);
  if (codes.length === 1) {
    return { unit: units.get(codes[0] as string) ?? base, mixed: false };
  }
  return { unit: base, mixed: codes.length > 1 };
}

/** What the row builder needs to resolve amounts into the base currency. */
export interface CurrencyContext {
  base: CommodityUnit;
  units: ReadonlyMap<string, CommodityUnit>;
  prices: readonly PriceLike[];
  /** Date used for `current` conversions. */
  asOf: IsoDate;
}

/**
 * Building the report row set — the single pass every report reads from.
 *
 * One row per split, with the account path, the payee and both base-currency
 * conversions already resolved. Doing it once here rather than inside each
 * report is what keeps eleven reports off the same data from costing eleven
 * times as much, and it is why a currency toggle re-renders instead of
 * re-converting.
 */

import { fullNameIndex, type AccountLike } from '../accounts';
import { monthOf } from '../dates';
import { convertMany, findRate } from '../fx';
import type { Rational } from '../rational';
import { applyFilter, compileFilter, type CompiledFilter, type Filter, type FilterableRow } from '../filter';
import type {
  Account,
  AccountType,
  CommodityUnit,
  IsoDate,
  Minor,
  ReconcileState,
} from '../types';
import type { CurrencyContext, ReportRow } from './types';

export interface RowTransaction {
  id: string;
  date_posted: IsoDate;
  description: string;
  currency: string;
  payee_id: string | null;
  tags: string[];
}

export interface RowSplit {
  id: string;
  transaction_id: string;
  account_id: string;
  value_minor: Minor;
  quantity_minor: Minor;
  memo: string | null;
  reconcile_state: ReconcileState;
  reconcile_date: IsoDate | null;
}

export interface RowAccount extends AccountLike {
  commodity: string;
  type: AccountType;
}

export interface BuildRowsInput {
  transactions: readonly RowTransaction[];
  splits: readonly RowSplit[];
  accounts: readonly RowAccount[];
  /** Payee id → name. */
  payeeNames?: ReadonlyMap<string, string>;
  currency: CurrencyContext;
}

/**
 * Build every report row.
 *
 * Splits whose account is not in `accounts` are dropped: a report cannot state
 * a figure for an account it cannot name, and the data-health panel already
 * reports orphans as orphans rather than hiding them in a total.
 */
export function buildReportRows(input: BuildRowsInput): ReportRow[] {
  const { transactions, splits, accounts, currency } = input;
  const payeeNames = input.payeeNames ?? new Map<string, string>();

  const accountById = new Map(accounts.map((a) => [a.id, a]));
  const fullNames = fullNameIndex(accounts);
  const transactionById = new Map(transactions.map((t) => [t.id, t]));

  const splitsByTransaction = new Map<string, RowSplit[]>();
  for (const s of splits) {
    const list = splitsByTransaction.get(s.transaction_id);
    if (list) list.push(s);
    else splitsByTransaction.set(s.transaction_id, [s]);
  }

  // A rate is a function of (commodity, date), and the same pair repeats across
  // thousands of splits. Caching the *rate* rather than a converted amount
  // turns thousands of fallback-chain walks into a few dozen.
  const rateCache = new Map<string, Rational | null>();

  const rateFor = (from: CommodityUnit, date: IsoDate): Rational | null => {
    const key = `${from.code}|${date}`;
    const cached = rateCache.get(key);
    if (cached !== undefined) return cached;
    const found = findRate(from.code, currency.base.code, date, currency.prices);
    const rate = found ? found.rate : null;
    rateCache.set(key, rate);
    return rate;
  };

  const historical = new ConversionBook();
  const current = new ConversionBook();

  /**
   * Register a row's conversion. Returns `null` when no rate exists, `0`/the
   * amount itself when nothing needs converting, and otherwise a placeholder
   * that {@link ConversionBook.settle} overwrites once the whole bucket is
   * known.
   */
  const stage = (
    book: ConversionBook,
    index: number,
    amount: Minor,
    from: CommodityUnit | undefined,
    date: IsoDate,
    bucket: string,
  ): Minor | null => {
    if (!from) return null;
    if (from.code === currency.base.code) return amount;
    if (amount === 0) return 0;
    const rate = rateFor(from, date);
    if (rate === null) return null;
    book.stage(bucket, index, amount, rate, from, currency.base);
    return 0;
  };

  const rows: ReportRow[] = [];

  for (const s of splits) {
    const t = transactionById.get(s.transaction_id);
    const account = accountById.get(s.account_id);
    if (!t || !account) continue;

    const unit = currency.units.get(account.commodity);
    const siblings = splitsByTransaction.get(t.id) ?? [];
    const index = rows.length;

    rows.push({
      transaction_id: t.id,
      split_id: s.id,
      date: t.date_posted,
      month: monthOf(t.date_posted),
      description: t.description,
      memo: s.memo,
      payee_id: t.payee_id,
      payee: (t.payee_id ? payeeNames.get(t.payee_id) : undefined) ?? t.description,
      currency: t.currency,
      tags: t.tags,
      reconcile_state: s.reconcile_state,
      reconcile_date: s.reconcile_date,
      split_count: siblings.length,

      account_id: account.id,
      account_name: fullNames.get(account.id) ?? account.name,
      account_type: account.type,
      commodity: account.commodity,

      quantity_minor: s.quantity_minor,
      value_minor: s.value_minor,
      // A rate is shared by every split in the same bucket, so historical
      // conversion buckets by the rate itself; the current-rate figure restates
      // a *balance*, and a balance belongs to an account.
      base_historical: stage(
        historical,
        index,
        s.quantity_minor,
        unit,
        t.date_posted,
        account.commodity,
      ),
      base_current: stage(current, index, s.quantity_minor, unit, currency.asOf, account.id),

      account_ids: [...new Set(siblings.map((x) => x.account_id))],
    });
  }

  historical.settle(rows, 'base_historical');
  current.settle(rows, 'base_current');

  return rows;
}

// ---------------------------------------------------------------------------
// Conversion, rounded once per bucket
// ---------------------------------------------------------------------------

/**
 * Rows sharing one rate, converted as a group.
 *
 * Every report is a fold over these rows, so the granularity at which a row's
 * base-currency figure is rounded *is* the granularity every total is rounded
 * at. Rounding per row means rounding 3,700 times, and 233 half-cents of that
 * is six euro-cents of disagreement with the account tree on the same holding.
 *
 * A bucket is the set of rows one conversion covers. {@link convertMany} then
 * rounds it once and apportions the result, so a bucket's rows add up to exactly
 * what converting the bucket's total would give:
 *
 * - **current** rate — keyed by account. The figure restates a *balance*, and
 *   an account's own balance is the smallest quantity that is a balance rather
 *   than a movement. `domain/ledger.ts` converts at the same unit, so a balance
 *   sheet, an account tree and a dashboard headline over the same accounts are
 *   identical rather than merely close.
 * - **historical** rate — keyed by commodity. Each row converts at its own
 *   date's rate, which is right; bucketing by commodity groups the rows that
 *   resolved to the same rate, so rounding happens once per distinct rate
 *   applied rather than once per row.
 */
class ConversionBook {
  /** Bucket key and rate → the rows it covers. */
  private readonly buckets = new Map<string, ConversionBucket>();

  stage(
    key: string,
    index: number,
    amount: Minor,
    rate: Rational,
    from: CommodityUnit,
    to: CommodityUnit,
  ): void {
    const bucketKey = `${key}|${rate.num}/${rate.denom}`;
    let bucket = this.buckets.get(bucketKey);
    if (!bucket) {
      bucket = { rate, from, to, indices: [], amounts: [] };
      this.buckets.set(bucketKey, bucket);
    }
    bucket.indices.push(index);
    bucket.amounts.push(amount);
  }

  /** Write each bucket's share of its single rounded conversion onto the rows. */
  settle(rows: ReportRow[], field: 'base_historical' | 'base_current'): void {
    for (const bucket of this.buckets.values()) {
      const shares = convertMany(bucket.amounts, bucket.from, bucket.to, bucket.rate);
      for (let i = 0; i < bucket.indices.length; i++) {
        const row = rows[bucket.indices[i] as number] as ReportRow;
        row[field] = shares[i] as Minor;
      }
    }
  }
}

interface ConversionBucket {
  rate: Rational;
  from: CommodityUnit;
  to: CommodityUnit;
  indices: number[];
  amounts: Minor[];
}

/** Present a report row to the filter engine. */
export function toFilterable(row: ReportRow): FilterableRow {
  return {
    date: row.date,
    description: row.description,
    memo: row.memo,
    payee: row.payee,
    currency: row.currency,
    tags: row.tags,
    reconcile_state: row.reconcile_state,
    split_count: row.split_count,
    amount_minor: row.quantity_minor,
    account_ids: row.account_ids,
  };
}

/**
 * Filter report rows.
 *
 * The filter's account clause is a **transaction-level** test — it keeps every
 * row of a transaction that touches the selected account, because a report
 * about "the current account" still needs to know which categories its money
 * went to. Narrowing to the matching split alone would leave every category
 * report empty.
 */
export function filterReportRows(
  rows: readonly ReportRow[],
  compiled: CompiledFilter,
): ReportRow[] {
  return applyFilter(
    rows.map((row) => ({ ...toFilterable(row), row })),
    compiled,
  ).map((r) => r.row);
}

/** Compile a filter with an account expander built from the account tree. */
export function compileForReports(
  filter: Filter,
  accounts: readonly Account[],
  today: IsoDate,
): CompiledFilter {
  const children = new Map<string, string[]>();
  for (const a of accounts) {
    if (!a.parent_id) continue;
    const list = children.get(a.parent_id);
    if (list) list.push(a.id);
    else children.set(a.parent_id, [a.id]);
  }

  const expand = (id: string): string[] => {
    const out: string[] = [];
    const seen = new Set<string>();
    const stack = [id];
    while (stack.length > 0) {
      const current = stack.pop() as string;
      if (seen.has(current)) continue;
      seen.add(current);
      out.push(current);
      for (const child of children.get(current) ?? []) stack.push(child);
    }
    return out;
  };

  return compileFilter(filter, { today, expandAccount: expand });
}

/**
 * Accounting reports: the three that have to be right for the ledger to be
 * trusted at all.
 *
 * These keep **raw double-entry signs** rather than the display signs the
 * charts use. A trial balance whose expenses had been flipped to read nicely
 * would not balance, and a general ledger that flipped income would disagree
 * with the register it is supposed to explain.
 */

import type { AccountType, IsoDate, Minor, ReconcileState } from '../types';
import type { AmountSelector, ReportRow } from './types';

// ---------------------------------------------------------------------------
// General ledger
// ---------------------------------------------------------------------------

export interface LedgerEntry {
  split_id: string;
  transaction_id: string;
  date: IsoDate;
  description: string;
  memo: string | null;
  /** The other accounts in the transaction. */
  counterparts: string[];
  debit: Minor;
  credit: Minor;
  /** Balance after this entry, in the account's own running order. */
  balance: Minor;
  reconcile_state: ReconcileState;
}

export interface LedgerAccountSection {
  account_id: string;
  name: string;
  type: AccountType;
  commodity: string;
  opening: Minor;
  entries: LedgerEntry[];
  debits: Minor;
  credits: Minor;
  closing: Minor;
}

export interface GeneralLedger {
  sections: LedgerAccountSection[];
  debits: Minor;
  credits: Minor;
}

/**
 * Every account, every entry, in date order, with a running balance.
 *
 * The balance is only meaningful because the entries are one account's and
 * sorted oldest-first — the same reason the register hides the column when
 * either is untrue.
 */
export function generalLedger(
  rows: readonly ReportRow[],
  amountOf: AmountSelector,
  options: { openingBalances?: ReadonlyMap<string, Minor>; nameOf?: (row: ReportRow) => string } = {},
): GeneralLedger {
  const openings = options.openingBalances ?? new Map<string, Minor>();
  const nameOf = options.nameOf ?? ((row: ReportRow) => row.account_name);

  const grouped = new Map<string, ReportRow[]>();
  for (const row of rows) {
    const list = grouped.get(row.account_id);
    if (list) list.push(row);
    else grouped.set(row.account_id, [row]);
  }

  const sections: LedgerAccountSection[] = [];
  let totalDebits = 0;
  let totalCredits = 0;

  for (const [account_id, accountRows] of grouped) {
    const sorted = [...accountRows].sort(
      (a, b) => a.date.localeCompare(b.date) || a.transaction_id.localeCompare(b.transaction_id),
    );
    const first = sorted[0] as ReportRow;

    const opening = openings.get(account_id) ?? 0;
    let balance = opening;
    let debits = 0;
    let credits = 0;

    const entries: LedgerEntry[] = sorted.map((row) => {
      const amount = amountOf(row);
      balance += amount;
      const debit = amount > 0 ? amount : 0;
      const credit = amount < 0 ? -amount : 0;
      debits += debit;
      credits += credit;

      return {
        split_id: row.split_id,
        transaction_id: row.transaction_id,
        date: row.date,
        description: row.description,
        memo: row.memo,
        counterparts: row.account_ids.filter((id) => id !== row.account_id),
        debit,
        credit,
        balance,
        reconcile_state: row.reconcile_state,
      };
    });

    totalDebits += debits;
    totalCredits += credits;

    sections.push({
      account_id,
      name: nameOf(first),
      type: first.account_type,
      commodity: first.commodity,
      opening,
      entries,
      debits,
      credits,
      closing: balance,
    });
  }

  sections.sort((a, b) => a.name.localeCompare(b.name));
  return { sections, debits: totalDebits, credits: totalCredits };
}

// ---------------------------------------------------------------------------
// Trial balance
// ---------------------------------------------------------------------------

export interface TrialBalanceRow {
  account_id: string;
  name: string;
  type: AccountType;
  /** Net balance stated as a debit, or 0. */
  debit: Minor;
  /** Net balance stated as a credit, or 0. */
  credit: Minor;
}

export interface TrialBalance {
  asOf: IsoDate;
  rows: TrialBalanceRow[];
  debits: Minor;
  credits: Minor;
  /**
   * `debits - credits` in whatever the display mode states figures in.
   *
   * This is **not** the test of a sound ledger. Under `native` it adds two
   * commodities together whenever the ledger holds more than one; under a
   * conversion each account rounds independently. A non-zero value here means
   * "these columns are stated in mixed or rounded units", not "the books are
   * wrong" — {@link TrialBalance.bookDifference} is the one that means that.
   */
  difference: Minor;
  /**
   * Sum of every `value_minor` in scope, which must be exactly 0: the ledger
   * invariant is that each transaction's values sum to zero, so any set of
   * whole transactions sums to zero too.
   */
  bookDifference: Minor;
  /** True when `bookDifference` is 0 — the books themselves balance. */
  balanced: boolean;
}

/**
 * Net balance per account at `asOf`, split into a debit and a credit column.
 *
 * Two figures, and the difference between them matters:
 *
 * - the **columns** are stated in the mode the user chose to look at, so they
 *   can be read and exported;
 * - **balance** is judged on the transaction-currency values, the only figures
 *   that are exactly zero-sum. Judging it on the columns would report a
 *   two-currency ledger as broken, and would flip to "fixed" purely because
 *   someone switched the currency toggle.
 */
export function trialBalance(
  rows: readonly ReportRow[],
  amountOf: AmountSelector,
  asOf: IsoDate,
  nameOf: (row: ReportRow) => string = (row) => row.account_name,
): TrialBalance {
  const totals = new Map<string, { name: string; type: AccountType; amount: number }>();
  let bookDifference = 0;

  for (const row of rows) {
    if (row.date > asOf) continue;
    bookDifference += row.value_minor;
    const amount = amountOf(row);
    const entry = totals.get(row.account_id);
    if (entry) entry.amount += amount;
    else totals.set(row.account_id, { name: nameOf(row), type: row.account_type, amount });
  }

  const out: TrialBalanceRow[] = [];
  let debits = 0;
  let credits = 0;

  for (const [account_id, entry] of totals) {
    if (entry.amount === 0) continue;
    const debit = entry.amount > 0 ? entry.amount : 0;
    const credit = entry.amount < 0 ? -entry.amount : 0;
    debits += debit;
    credits += credit;
    out.push({ account_id, name: entry.name, type: entry.type, debit, credit });
  }

  out.sort((a, b) => a.name.localeCompare(b.name));

  return {
    asOf,
    rows: out,
    debits,
    credits,
    difference: debits - credits,
    bookDifference,
    balanced: bookDifference === 0,
  };
}

// ---------------------------------------------------------------------------
// Reconciliation
// ---------------------------------------------------------------------------

export const AGING_BUCKETS = [
  { key: '0-30', label: '0–30 days', maxDays: 30 },
  { key: '31-60', label: '31–60 days', maxDays: 60 },
  { key: '61-90', label: '61–90 days', maxDays: 90 },
  { key: '90+', label: 'Over 90 days', maxDays: Infinity },
] as const;

export type AgingBucketKey = (typeof AGING_BUCKETS)[number]['key'];

export interface AgingBucket {
  key: AgingBucketKey;
  label: string;
  count: number;
  amount: Minor;
}

export interface ReconciliationAccount {
  account_id: string;
  name: string;
  type: AccountType;
  commodity: string;
  /** Reconciled + cleared + not-reconciled, i.e. the whole balance. */
  balance: Minor;
  /** The part that has been reconciled (`y` or `f`). */
  reconciled: Minor;
  /** Cleared but not yet reconciled. */
  cleared: Minor;
  /** Neither cleared nor reconciled — the gap a statement has to explain. */
  unreconciled: Minor;
  unreconciledCount: number;
  /** Oldest unreconciled entry, or `null` when there are none. */
  oldest: IsoDate | null;
  buckets: AgingBucket[];
}

export interface ReconciliationReport {
  asOf: IsoDate;
  accounts: ReconciliationAccount[];
  unreconciled: Minor;
  unreconciledCount: number;
  buckets: AgingBucket[];
}

/** Whole days between two `YYYY-MM-DD` dates. Calendar arithmetic, no timezone. */
export function daysBetween(from: IsoDate, to: IsoDate): number {
  const a = Date.UTC(Number(from.slice(0, 4)), Number(from.slice(5, 7)) - 1, Number(from.slice(8, 10)));
  const b = Date.UTC(Number(to.slice(0, 4)), Number(to.slice(5, 7)) - 1, Number(to.slice(8, 10)));
  return Math.round((b - a) / 86_400_000);
}

function emptyBuckets(): AgingBucket[] {
  return AGING_BUCKETS.map((b) => ({ key: b.key, label: b.label, count: 0, amount: 0 }));
}

function addToBucket(buckets: AgingBucket[], days: number, amount: Minor): void {
  for (let i = 0; i < AGING_BUCKETS.length; i++) {
    if (days <= (AGING_BUCKETS[i] as { maxDays: number }).maxDays) {
      const bucket = buckets[i] as AgingBucket;
      bucket.count += 1;
      bucket.amount += Math.abs(amount);
      return;
    }
  }
}

/**
 * What has been reconciled, what has not, and how long the gap has been open.
 *
 * Only accounts that can be reconciled against a statement are listed —
 * reconciling an expense category against nothing is not a thing anyone does,
 * and including them would bury the two accounts that matter.
 */
export function reconciliationReport(
  rows: readonly ReportRow[],
  amountOf: AmountSelector,
  asOf: IsoDate,
  options: { types?: ReadonlySet<AccountType>; nameOf?: (row: ReportRow) => string } = {},
): ReconciliationReport {
  const types =
    options.types ??
    (new Set<AccountType>(['BANK', 'CASH', 'CREDIT', 'ASSET', 'LIABILITY']) as ReadonlySet<AccountType>);
  const nameOf = options.nameOf ?? ((row: ReportRow) => row.account_name);

  const accounts = new Map<string, ReconciliationAccount>();
  const overall = emptyBuckets();
  let unreconciledTotal = 0;
  let unreconciledCount = 0;

  for (const row of rows) {
    if (!types.has(row.account_type)) continue;
    if (row.date > asOf) continue;

    let entry = accounts.get(row.account_id);
    if (!entry) {
      entry = {
        account_id: row.account_id,
        name: nameOf(row),
        type: row.account_type,
        commodity: row.commodity,
        balance: 0,
        reconciled: 0,
        cleared: 0,
        unreconciled: 0,
        unreconciledCount: 0,
        oldest: null,
        buckets: emptyBuckets(),
      };
      accounts.set(row.account_id, entry);
    }

    const amount = amountOf(row);
    entry.balance += amount;

    if (row.reconcile_state === 'y' || row.reconcile_state === 'f') {
      entry.reconciled += amount;
      continue;
    }
    if (row.reconcile_state === 'c') {
      entry.cleared += amount;
      continue;
    }

    entry.unreconciled += amount;
    entry.unreconciledCount += 1;
    if (entry.oldest === null || row.date < entry.oldest) entry.oldest = row.date;

    const days = daysBetween(row.date, asOf);
    addToBucket(entry.buckets, days, amount);
    addToBucket(overall, days, amount);
    unreconciledTotal += amount;
    unreconciledCount += 1;
  }

  return {
    asOf,
    accounts: [...accounts.values()].sort((a, b) => a.name.localeCompare(b.name)),
    unreconciled: unreconciledTotal,
    unreconciledCount,
    buckets: overall,
  };
}

/**
 * Data-health checks.
 *
 * Every check answers a question a double-entry ledger can be wrong about
 * quietly: money parked in Imbalance, a transaction that does not sum to zero,
 * a split pointing at nothing, an FX pair with no rate, a month with no income
 * at all (usually a forgotten import, occasionally the truth).
 *
 * Pure, and cheap enough to run on every ledger change.
 */

import { findImbalances } from './balance';
import { monthOf, monthRange, type MonthKey } from './dates';
import * as R from './rational';
import { findImplausiblePrices, findRate, rateOf, type PriceLike } from './fx';
import type { IsoDate, Minor } from './types';

export interface HealthAccount {
  id: string;
  name: string;
  type: string;
  commodity: string;
}

export interface HealthTransaction {
  id: string;
  date_posted: IsoDate;
  currency: string;
}

export interface HealthSplit {
  id: string;
  transaction_id: string;
  account_id: string;
  value_minor: Minor;
  quantity_minor: Minor;
}

export interface ImbalanceAccountIssue {
  account_id: string;
  name: string;
  commodity: string;
  balance_minor: Minor;
}

export interface UnbalancedTransactionIssue {
  transaction_id: string;
  date: IsoDate;
  currency: string;
  imbalance_minor: Minor;
}

export interface OrphanSplitIssue {
  split_id: string;
  transaction_id: string;
  account_id: string;
  reason: 'missing-account' | 'missing-transaction';
}

export interface MissingRateIssue {
  from: string;
  to: string;
  /** Earliest date the pair is needed. */
  date: IsoDate;
  /** How many splits depend on it. */
  count: number;
}

/** A price row the health check can act on — needs an id to delete or keep. */
export interface HealthPrice extends PriceLike {
  id: string;
}

export interface ImplausibleRateIssue {
  price_id: string;
  commodity: string;
  currency: string;
  date: IsoDate;
  /** The stored quote, `"num/denom"`. */
  value: string;
  /** Decimal rendering of the stored quote, for a reader who thinks in rates. */
  value_approx: number;
  /** The pair's median it was compared against, `"num/denom"`. */
  median: string;
  median_approx: number;
  /** How many times off the median, ≥ 1. */
  deviation: number;
  /**
   * Already flagged on the row (so lookup skips it) versus newly detected here
   * — a rate the user chose to keep can drift back into implausibility as more
   * quotes arrive, and saying "you kept this" is not the same as "this is fine".
   */
  flagged: boolean;
}

export interface ZeroIncomeMonthIssue {
  month: MonthKey;
  /** Income actually posted, in the base currency. */
  income_minor: Minor;
  /**
   * `none` — nothing at all was posted.
   * `negligible` — something was, but far below this ledger's own normal month,
   * which in practice means an import that stopped part-way.
   */
  kind: 'none' | 'negligible';
}

export interface HealthReport {
  imbalanceAccounts: ImbalanceAccountIssue[];
  unbalancedTransactions: UnbalancedTransactionIssue[];
  orphanSplits: OrphanSplitIssue[];
  missingRates: MissingRateIssue[];
  implausibleRates: ImplausibleRateIssue[];
  zeroIncomeMonths: ZeroIncomeMonthIssue[];
  /** Total number of individual problems found. */
  issueCount: number;
}

/**
 * GnuCash parks an unbalanced remainder in an auto-created `Imbalance-XXX`
 * account, and an unlinked split in `Orphan-XXX`. A non-zero balance in either
 * is money the ledger could not place.
 */
export function isImbalanceAccountName(name: string): boolean {
  return /^(imbalance|orphan)[-\s]/i.test(name);
}

export interface HealthInput {
  accounts: readonly HealthAccount[];
  transactions: readonly HealthTransaction[];
  splits: readonly HealthSplit[];
  prices: readonly HealthPrice[];
  /** Balances by account id, in the account's own commodity. */
  ownBalances: ReadonlyMap<string, Minor>;
  /** Currency every figure is reported in. */
  baseCurrency: string;
  /** Months to test for zero income. Defaults to the ledger's own span. */
  incomeMonths?: readonly MonthKey[];
  /**
   * A month counts as suspect when its income is below this fraction of the
   * ledger's median month. Default 10% — low enough that a genuinely lean month
   * is not flagged, high enough to catch an import that stopped half-way.
   */
  negligibleIncomeRatio?: number;
}

export function analyseHealth(input: HealthInput): HealthReport {
  const { accounts, transactions, splits, prices, ownBalances, baseCurrency } = input;

  const accountById = new Map(accounts.map((a) => [a.id, a]));
  const transactionById = new Map(transactions.map((t) => [t.id, t]));

  // 1. Money stranded in Imbalance / Orphan accounts.
  const imbalanceAccounts: ImbalanceAccountIssue[] = [];
  for (const account of accounts) {
    if (!isImbalanceAccountName(account.name)) continue;
    const balance = ownBalances.get(account.id) ?? 0;
    if (balance === 0) continue;
    imbalanceAccounts.push({
      account_id: account.id,
      name: account.name,
      commodity: account.commodity,
      balance_minor: balance,
    });
  }

  // 2. Transactions whose splits do not sum to zero.
  const unbalancedTransactions: UnbalancedTransactionIssue[] = findImbalances(splits).map(
    ({ transaction_id, imbalance }) => {
      const t = transactionById.get(transaction_id);
      return {
        transaction_id,
        date: t?.date_posted ?? '',
        currency: t?.currency ?? baseCurrency,
        imbalance_minor: imbalance,
      };
    },
  );

  // 3. Splits pointing at an account or transaction that is not there.
  const orphanSplits: OrphanSplitIssue[] = [];
  for (const s of splits) {
    if (!accountById.has(s.account_id)) {
      orphanSplits.push({
        split_id: s.id,
        transaction_id: s.transaction_id,
        account_id: s.account_id,
        reason: 'missing-account',
      });
    } else if (!transactionById.has(s.transaction_id)) {
      orphanSplits.push({
        split_id: s.id,
        transaction_id: s.transaction_id,
        account_id: s.account_id,
        reason: 'missing-transaction',
      });
    }
  }

  // 4. Currency pairs the ledger needs and cannot resolve.
  const needed = new Map<string, { from: string; to: string; date: IsoDate; count: number }>();
  const note = (from: string, to: string, date: IsoDate): void => {
    if (from === to) return;
    const key = `${from}>${to}`;
    const existing = needed.get(key);
    if (existing) {
      existing.count += 1;
      if (date < existing.date) existing.date = date;
    } else {
      needed.set(key, { from, to, date, count: 1 });
    }
  };

  for (const s of splits) {
    const account = accountById.get(s.account_id);
    const transaction = transactionById.get(s.transaction_id);
    if (!account || !transaction) continue;
    note(account.commodity, transaction.currency, transaction.date_posted);
    note(account.commodity, baseCurrency, transaction.date_posted);
  }

  const missingRates: MissingRateIssue[] = [];
  for (const entry of needed.values()) {
    if (findRate(entry.from, entry.to, entry.date, prices)) continue;
    missingRates.push(entry);
  }
  missingRates.sort((a, b) => b.count - a.count);

  // 5. Quotes too far from their own pair's median to be a rate.
  //
  //    Re-derived here rather than read off the `implausible` column, so a rate
  //    the user chose to keep is still shown (marked as kept) instead of
  //    silently disappearing from the list that explains why a number moved.
  const implausibleRates: ImplausibleRateIssue[] = findImplausiblePrices(prices).map(
    ({ price, median, deviation }) => ({
      price_id: price.id,
      commodity: price.commodity,
      currency: price.currency,
      date: price.date,
      value: `${price.value_num}/${price.value_denom}`,
      value_approx: R.toApproximateNumber(rateOf(price)),
      median: R.serialize(median),
      median_approx: R.toApproximateNumber(median),
      deviation,
      flagged: price.implausible === true,
    }),
  );
  implausibleRates.sort((a, b) => b.deviation - a.deviation || a.date.localeCompare(b.date));

  // 6. Months whose income is missing, or so far below this ledger's own norm
  //    that it almost certainly should not be.
  const incomeAccountIds = new Set(
    accounts.filter((a) => a.type === 'INCOME').map((a) => a.id),
  );
  const incomeByMonth = new Map<MonthKey, number>();
  for (const s of splits) {
    if (!incomeAccountIds.has(s.account_id)) continue;
    if (s.quantity_minor === 0) continue;
    const t = transactionById.get(s.transaction_id);
    if (!t) continue;
    const month = monthOf(t.date_posted);
    // Income is stored as a credit; flip it so "earned" is positive.
    incomeByMonth.set(month, (incomeByMonth.get(month) ?? 0) - s.quantity_minor);
  }

  const months = input.incomeMonths ?? ledgerMonths(transactions);
  const earned = [...incomeByMonth.values()].filter((v) => v > 0).sort((a, b) => a - b);
  const median = earned.length > 0 ? (earned[Math.floor(earned.length / 2)] as number) : 0;
  const floor = median * (input.negligibleIncomeRatio ?? 0.1);

  const zeroIncomeMonths: ZeroIncomeMonthIssue[] = [];
  for (const month of months) {
    const income = incomeByMonth.get(month) ?? 0;
    if (income <= 0) {
      zeroIncomeMonths.push({ month, income_minor: Math.max(income, 0), kind: 'none' });
    } else if (median > 0 && income < floor) {
      zeroIncomeMonths.push({ month, income_minor: income, kind: 'negligible' });
    }
  }

  return {
    imbalanceAccounts,
    unbalancedTransactions,
    orphanSplits,
    missingRates,
    implausibleRates,
    zeroIncomeMonths,
    issueCount:
      imbalanceAccounts.length +
      unbalancedTransactions.length +
      orphanSplits.length +
      missingRates.length +
      implausibleRates.length +
      zeroIncomeMonths.length,
  };
}

/** Every month between the ledger's first and last transaction, inclusive. */
export function ledgerMonths(transactions: readonly HealthTransaction[]): MonthKey[] {
  if (transactions.length === 0) return [];
  let first = transactions[0]?.date_posted as IsoDate;
  let last = first;
  for (const t of transactions) {
    if (t.date_posted < first) first = t.date_posted;
    if (t.date_posted > last) last = t.date_posted;
  }
  return monthRange(monthOf(first), monthOf(last));
}

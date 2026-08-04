/**
 * Everything the dashboard shows, computed once.
 *
 * All figures are converted into the base currency at today's rate, because the
 * dashboard's job is comparison — "is this month worse than last" is not a
 * question you can answer across two currencies otherwise. Anything the FX
 * chain cannot resolve is reported as missing rather than dropped.
 */

import { isLiquidAssetType } from '@/domain/accounts';
import { addMonths, monthOf, trailingMonths, type MonthKey } from '@/domain/dates';
import { tryConvert } from '@/domain/fx';
import { baseBalances } from '@/domain/ledger';
import type { Account, CommodityUnit, IsoDate, Minor } from '@/domain/types';
import { ACCOUNT_GROUPS, groupOfType } from '@/features/ledger/groups';
import type { LedgerSnapshot } from '@/features/ledger/LedgerContext';

export interface MonthFlow {
  month: MonthKey;
  /** Positive: money earned. */
  income: Minor;
  /** Positive: money spent. */
  expense: Minor;
  net: Minor;
}

export interface CategorySpend {
  accountId: string;
  name: string;
  minor: Minor;
  /** Share of the month's total spend, 0–1. */
  share: number;
  color: string | null;
}

export interface AccountCard {
  accountId: string;
  name: string;
  path: string;
  commodity: string;
  minor: Minor;
  baseMinor: Minor | null;
  color: string | null;
  icon: string | null;
}

export interface DashboardSummary {
  /** Base currency for every figure below. */
  base: CommodityUnit & { symbol?: string | null };
  month: MonthKey;

  netWorth: Minor;
  netWorthPrevious: Minor;
  assets: Minor;
  liabilities: Minor;
  /** Net worth at the end of each of the last 12 months. */
  netWorthSeries: Array<{ month: MonthKey; minor: Minor }>;

  thisMonth: MonthFlow;
  lastMonth: MonthFlow;
  /** Mean of the trailing 12 months, this month excluded. */
  trailingAverage: MonthFlow;
  months: MonthFlow[];

  topCategories: CategorySpend[];
  liquidAccounts: Map<string, AccountCard[]>;

  /** Commodities with no usable rate to base — every headline understates by them. */
  missingRates: string[];
}

/**
 * `asOf` defaults to the ledger's own clock so the dashboard is deterministic in
 * tests and honest about "this month" in the app.
 */
export function buildSummary(ledger: LedgerSnapshot, asOf: IsoDate = ledger.asOf): DashboardSummary {
  const month = monthOf(asOf);
  const months = trailingMonths(month, 12);
  const missing = new Set<string>();

  const toBase = (minor: Minor, commodity: string): Minor => {
    if (minor === 0) return 0;
    if (commodity === ledger.base.code) return minor;
    const unit = ledger.units.get(commodity);
    if (!unit) {
      missing.add(commodity);
      return 0;
    }
    const converted = tryConvert(minor, unit, ledger.base, asOf, ledger.prices);
    if (converted === null) {
      missing.add(commodity);
      return 0;
    }
    return converted;
  };

  // ------------------------------------------------------------ net worth
  //
  // **Aggregate, then convert — never the other way round.** Rounding does not
  // distribute over addition: converting 233 MAD splits to the cent and adding
  // the results is six cents short of converting their total once. Every figure
  // below is therefore a conversion of an already-summed native amount, and the
  // unit of conversion is the account, matching `domain/ledger.ts` and
  // `domain/reports/rows.ts` so the dashboard, the account tree and the balance
  // sheet cannot disagree.
  const balanceSheetTypes = new Set(
    ACCOUNT_GROUPS.filter((g) => g.key === 'assets' || g.key === 'liabilities').flatMap(
      (g) => g.types,
    ),
  );

  const converted = baseBalances(
    ledger.accounts,
    ledger.own,
    ledger.base,
    ledger.units,
    asOf,
    ledger.prices,
  );
  for (const codes of converted.missing.values()) {
    for (const code of codes) missing.add(code);
  }

  let assets = 0;
  let liabilities = 0;
  for (const account of ledger.accounts) {
    if (!balanceSheetTypes.has(account.type)) continue;
    const base = converted.own.get(account.id) ?? 0;
    if (base === 0) continue;
    if (groupOfType(account.type) === 'assets') assets += base;
    else liabilities += base;
  }

  // One pass over the ledger, bucketing **native** amounts per (account, month).
  // Everything monthly below reads from this, so a month's figure is one
  // conversion of that month's total per account rather than one per split.
  const nativeByAccount = new Map<string, Map<MonthKey, number>>();
  for (const transaction of ledger.transactions) {
    const bucket = monthOf(transaction.date_posted);
    for (const split of ledger.splitsByTransaction.get(transaction.id) ?? []) {
      if (split.quantity_minor === 0) continue;
      const account = ledger.accountById.get(split.account_id);
      if (!account) continue;
      const flow = account.type === 'INCOME' || account.type === 'EXPENSE';
      if (!flow && !balanceSheetTypes.has(account.type)) continue;
      let byMonth = nativeByAccount.get(account.id);
      if (!byMonth) {
        byMonth = new Map<MonthKey, number>();
        nativeByAccount.set(account.id, byMonth);
      }
      byMonth.set(bucket, (byMonth.get(bucket) ?? 0) + split.quantity_minor);
    }
  }

  const netWorthSeries: Array<{ month: MonthKey; minor: Minor }> = [];
  {
    // Walk backwards from the balance that produced the headline, removing each
    // month's native movement and re-converting what is left. Every point is
    // then a converted *balance*, not a running total of converted movements —
    // and the newest point is the headline itself, exactly.
    const running = new Map<string, Minor>();
    for (const account of ledger.accounts) {
      if (!balanceSheetTypes.has(account.type)) continue;
      const own = ledger.own.get(account.id) ?? 0;
      if (own !== 0 || nativeByAccount.has(account.id)) running.set(account.id, own);
    }

    const reversed: Array<{ month: MonthKey; minor: Minor }> = [];
    for (let i = months.length - 1; i >= 0; i--) {
      const key = months[i] as MonthKey;
      let total = 0;
      for (const [accountId, amount] of running) {
        const account = ledger.accountById.get(accountId);
        if (account) total += toBase(amount, account.commodity);
      }
      reversed.push({ month: key, minor: total });
      for (const [accountId, amount] of running) {
        const delta = nativeByAccount.get(accountId)?.get(key) ?? 0;
        if (delta !== 0) running.set(accountId, amount - delta);
      }
    }
    netWorthSeries.push(...reversed.reverse());
  }

  const previousMonthKey = addMonths(month, -1);
  const netWorthPrevious =
    netWorthSeries.find((p) => p.month === previousMonthKey)?.minor ?? assets + liabilities;

  // ----------------------------------------------------------------- flows
  const incomeByMonth = new Map<MonthKey, number>();
  const expenseByMonth = new Map<MonthKey, number>();
  const spendByAccount = new Map<string, number>();

  for (const [accountId, byMonth] of nativeByAccount) {
    const account = ledger.accountById.get(accountId);
    if (!account) continue;
    if (account.type !== 'INCOME' && account.type !== 'EXPENSE') continue;

    for (const [bucket, amount] of byMonth) {
      if (amount === 0) continue;
      const base = toBase(amount, account.commodity);
      if (account.type === 'INCOME') {
        // Income is stored as a credit; flip it so "earned" reads positive.
        incomeByMonth.set(bucket, (incomeByMonth.get(bucket) ?? 0) - base);
      } else {
        expenseByMonth.set(bucket, (expenseByMonth.get(bucket) ?? 0) + base);
        if (bucket === month) {
          spendByAccount.set(accountId, (spendByAccount.get(accountId) ?? 0) + base);
        }
      }
    }
  }

  const flowOf = (key: MonthKey): MonthFlow => {
    const income = incomeByMonth.get(key) ?? 0;
    const expense = expenseByMonth.get(key) ?? 0;
    return { month: key, income, expense, net: income - expense };
  };

  const flows = months.map(flowOf);
  const thisMonth = flowOf(month);
  const lastMonth = flowOf(previousMonthKey);

  const trailingKeys = trailingMonths(previousMonthKey, 12);
  const trailingAverage: MonthFlow = (() => {
    if (trailingKeys.length === 0) return { month, income: 0, expense: 0, net: 0 };
    let income = 0;
    let expense = 0;
    for (const key of trailingKeys) {
      income += incomeByMonth.get(key) ?? 0;
      expense += expenseByMonth.get(key) ?? 0;
    }
    const n = trailingKeys.length;
    return {
      month,
      income: Math.round(income / n),
      expense: Math.round(expense / n),
      net: Math.round((income - expense) / n),
    };
  })();

  // ------------------------------------------------------ top-level spend
  const topLevelSpend = new Map<string, number>();
  for (const [accountId, minor] of spendByAccount) {
    const top = topLevelExpenseAncestor(accountId, ledger);
    if (!top) continue;
    topLevelSpend.set(top, (topLevelSpend.get(top) ?? 0) + minor);
  }

  const totalSpend = [...topLevelSpend.values()].reduce((a, b) => a + Math.max(b, 0), 0);
  const topCategories: CategorySpend[] = [...topLevelSpend.entries()]
    .map(([accountId, minor]) => {
      const account = ledger.accountById.get(accountId);
      return {
        accountId,
        name: account?.name ?? 'Unknown',
        minor,
        share: totalSpend > 0 ? minor / totalSpend : 0,
        color: account?.color ?? null,
      };
    })
    .filter((c) => c.minor > 0)
    .sort((a, b) => b.minor - a.minor);

  // ------------------------------------------------------- account cards
  const liquidAccounts = new Map<string, AccountCard[]>();
  for (const account of ledger.accounts) {
    if (!isLiquidAssetType(account.type) || account.placeholder) continue;
    if (account.hidden || account.closed) continue;
    const balance = ledger.balances.get(account.id);
    const own = balance?.subtreeOwn ?? 0;
    if (own === 0) continue;

    const list = liquidAccounts.get(account.commodity) ?? [];
    list.push({
      accountId: account.id,
      name: account.name,
      path: ledger.fullNames.get(account.id) ?? account.name,
      commodity: account.commodity,
      minor: own,
      baseMinor: converted.subtree.get(account.id) ?? null,
      color: account.color,
      icon: account.icon,
    });
    liquidAccounts.set(account.commodity, list);
  }
  for (const list of liquidAccounts.values()) list.sort((a, b) => b.minor - a.minor);

  return {
    base: ledger.base,
    month,
    netWorth: assets + liabilities,
    netWorthPrevious,
    assets,
    liabilities,
    netWorthSeries,
    thisMonth,
    lastMonth,
    trailingAverage,
    months: flows,
    topCategories,
    liquidAccounts,
    missingRates: [...missing].sort(),
  };
}

/**
 * The category a spend reports under.
 *
 * GnuCash puts everything below a single `Expenses` account, so the *highest*
 * expense ancestor is always "Expenses" and grouping by it would produce one
 * bar. The useful level is one below that — `Expenses:Food:Groceries` reports
 * under **Food**, which is how the month is actually thought about.
 *
 * A ledger with several expense roots (no single `Expenses` parent) still works:
 * each root's children are the categories, and a root that holds splits itself
 * reports as its own category.
 */
function topLevelExpenseAncestor(accountId: string, ledger: LedgerSnapshot): string | null {
  const start: Account | undefined = ledger.accountById.get(accountId);
  if (!start || start.type !== 'EXPENSE') return null;

  // Climb to the expense root, remembering the path.
  const chain: Account[] = [start];
  const seen = new Set<string>([start.id]);
  let current = start;
  for (;;) {
    const parent = current.parent_id ? ledger.accountById.get(current.parent_id) : undefined;
    if (!parent || parent.type !== 'EXPENSE' || seen.has(parent.id)) break;
    seen.add(parent.id);
    chain.push(parent);
    current = parent;
  }

  // chain is [account, …, expenseRoot]; the category is the root's child, or
  // the root itself when the split was posted directly on it.
  return (chain[chain.length - 2] ?? chain[chain.length - 1])?.id ?? null;
}

/** Percentage change, or `null` when the baseline is zero and the ratio is undefined. */
export function percentChange(current: Minor, previous: Minor): number | null {
  if (previous === 0) return null;
  return (current - previous) / Math.abs(previous);
}

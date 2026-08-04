/**
 * Report engine tests.
 *
 * A small, hand-checked ledger: two currencies, a parent/child category tree,
 * income, expense, a credit card and a multi-split transaction. Every expected
 * figure below was worked out by hand from these rows, so a test failing means
 * the aggregation changed, not that the fixture drifted.
 */

import { describe, it, expect } from 'vitest';

import { EMPTY_FILTER, cloneFilter, type Filter } from '../filter';
import type { Account, CommodityUnit } from '../types';
import {
  accountBalanceHistory,
  amountSelector,
  balanceSheet,
  buildReportRows,
  cashFlowSankey,
  categoryBreakdown,
  categoryStats,
  categoryTrend,
  commoditiesIn,
  comparePeriods,
  compileForReports,
  currencyExposure,
  daysBetween,
  exportAmount,
  exportFileName,
  filterReportRows,
  flattenBalanceSheet,
  generalLedger,
  incomeExpenseByPeriod,
  incomeStatement,
  missingRateRows,
  monthsSpanned,
  netWorthSeries,
  overallSavingsRate,
  periodBefore,
  reconciliationReport,
  savingsRate,
  toCsv,
  toJson,
  topCategories,
  topPayees,
  trialBalance,
  valueSelector,
  yearEarlier,
  type ReportRow,
  type RowAccount,
  type RowSplit,
  type RowTransaction,
} from './index';

const EUR: CommodityUnit = { code: 'EUR', fraction: 100 };
const MAD: CommodityUnit = { code: 'MAD', fraction: 100 };
const UNITS = new Map<string, CommodityUnit>([
  ['EUR', EUR],
  ['MAD', MAD],
]);

/** MAD→EUR at 0.10 flat, so every conversion is checkable in the head. */
const PRICES = [
  { commodity: 'MAD', currency: 'EUR', date: '2026-01-01', value_num: '1', value_denom: '10' },
];

const ACCOUNTS: RowAccount[] = [
  { id: 'bank', parent_id: null, name: 'Current', type: 'BANK', commodity: 'EUR' },
  { id: 'maroc', parent_id: null, name: 'Maroc', type: 'BANK', commodity: 'MAD' },
  { id: 'card', parent_id: null, name: 'Card', type: 'CREDIT', commodity: 'EUR' },
  { id: 'expenses', parent_id: null, name: 'Expenses', type: 'EXPENSE', commodity: 'EUR' },
  { id: 'food', parent_id: 'expenses', name: 'Food', type: 'EXPENSE', commodity: 'EUR' },
  { id: 'rent', parent_id: 'expenses', name: 'Rent', type: 'EXPENSE', commodity: 'EUR' },
  { id: 'equity', parent_id: null, name: 'Opening Balances', type: 'EQUITY', commodity: 'EUR' },
  { id: 'income', parent_id: null, name: 'Income', type: 'INCOME', commodity: 'EUR' },
  { id: 'salary', parent_id: 'income', name: 'Salary', type: 'INCOME', commodity: 'EUR' },
];

let seq = 0;
const nextId = (): string => `x${++seq}`;

interface Entry {
  id: string;
  date: string;
  description: string;
  currency?: string;
  payee_id?: string | null;
  tags?: string[];
  splits: Array<{
    account: string;
    /** Raw double-entry minor amount in the account's commodity. */
    amount: number;
    value?: number;
    reconcile?: 'n' | 'c' | 'y' | 'f';
    memo?: string;
  }>;
}

function build(entries: readonly Entry[]): {
  transactions: RowTransaction[];
  splits: RowSplit[];
} {
  const transactions: RowTransaction[] = [];
  const splits: RowSplit[] = [];
  for (const e of entries) {
    transactions.push({
      id: e.id,
      date_posted: e.date,
      description: e.description,
      currency: e.currency ?? 'EUR',
      payee_id: e.payee_id ?? null,
      tags: e.tags ?? [],
    });
    for (const s of e.splits) {
      splits.push({
        id: nextId(),
        transaction_id: e.id,
        account_id: s.account,
        value_minor: s.value ?? s.amount,
        quantity_minor: s.amount,
        memo: s.memo ?? null,
        reconcile_state: s.reconcile ?? 'n',
        reconcile_date: null,
      });
    }
  }
  return { transactions, splits };
}

/**
 * The fixture.
 *
 * 2026-01  salary 2000 in, food 150 out, rent 700 out
 * 2026-02  salary 2000 in, food 200 out, rent 700 out, card buys food 50
 * 2026-03  salary 2000 in, food 900 out (the outlier), MAD 1000 spent on food
 */
const ENTRIES: Entry[] = [
  {
    id: 't1',
    date: '2026-01-05',
    description: 'Salary January',
    payee_id: 'p-employer',
    splits: [
      { account: 'bank', amount: 200_000, reconcile: 'y' },
      { account: 'salary', amount: -200_000, reconcile: 'y' },
    ],
  },
  {
    id: 't2',
    date: '2026-01-10',
    description: 'Marjane',
    payee_id: 'p-marjane',
    tags: ['groceries'],
    splits: [
      { account: 'food', amount: 15_000 },
      { account: 'bank', amount: -15_000 },
    ],
  },
  {
    id: 't3',
    date: '2026-01-31',
    description: 'Rent January',
    payee_id: 'p-landlord',
    splits: [
      { account: 'rent', amount: 70_000, reconcile: 'y' },
      { account: 'bank', amount: -70_000, reconcile: 'y' },
    ],
  },
  {
    id: 't4',
    date: '2026-02-05',
    description: 'Salary February',
    payee_id: 'p-employer',
    splits: [
      { account: 'bank', amount: 200_000, reconcile: 'c' },
      { account: 'salary', amount: -200_000, reconcile: 'c' },
    ],
  },
  {
    id: 't5',
    date: '2026-02-12',
    description: 'Marjane',
    payee_id: 'p-marjane',
    splits: [
      { account: 'food', amount: 20_000 },
      { account: 'bank', amount: -20_000 },
    ],
  },
  {
    id: 't6',
    date: '2026-02-28',
    description: 'Rent February',
    payee_id: 'p-landlord',
    splits: [
      { account: 'rent', amount: 70_000 },
      { account: 'bank', amount: -70_000 },
    ],
  },
  {
    id: 't7',
    date: '2026-02-20',
    description: 'Card groceries',
    payee_id: 'p-marjane',
    splits: [
      { account: 'food', amount: 5_000 },
      { account: 'card', amount: -5_000 },
    ],
  },
  {
    id: 't8',
    date: '2026-03-05',
    description: 'Salary March',
    payee_id: 'p-employer',
    splits: [
      { account: 'bank', amount: 200_000 },
      { account: 'salary', amount: -200_000 },
    ],
  },
  {
    id: 't9',
    date: '2026-03-15',
    description: 'Big shop',
    payee_id: 'p-marjane',
    splits: [
      { account: 'food', amount: 90_000 },
      { account: 'bank', amount: -90_000 },
    ],
  },
  {
    // MAD 1000.00 spent from the Moroccan account; at 0.10 that is EUR 100.00.
    id: 't10',
    date: '2026-03-20',
    description: 'Marrakech',
    currency: 'MAD',
    splits: [
      { account: 'food', amount: 10_000, value: 100_000 },
      { account: 'maroc', amount: -100_000, value: -100_000 },
    ],
  },
];

const PAYEES = new Map([
  ['p-employer', 'Employer'],
  ['p-marjane', 'Marjane'],
  ['p-landlord', 'Landlord'],
]);

function rows(): ReportRow[] {
  seq = 0;
  const { transactions, splits } = build(ENTRIES);
  return buildReportRows({
    transactions,
    splits,
    accounts: ACCOUNTS,
    payeeNames: PAYEES,
    currency: { base: EUR, units: UNITS, prices: PRICES, asOf: '2026-04-01' },
  });
}

const ROWS = rows();
const native = amountSelector('native');
const historical = amountSelector('historical');
const current = amountSelector('current');
const MONTHS = ['2026-01', '2026-02', '2026-03'];

describe('buildReportRows', () => {
  it('emits one row per split', () => {
    expect(ROWS).toHaveLength(20);
  });

  it('resolves the account full name', () => {
    const food = ROWS.find((r) => r.account_id === 'food') as ReportRow;
    expect(food.account_name).toBe('Expenses:Food');
  });

  it('resolves the payee, falling back to the description', () => {
    expect(ROWS.find((r) => r.transaction_id === 't2')?.payee).toBe('Marjane');
    expect(ROWS.find((r) => r.transaction_id === 't10')?.payee).toBe('Marrakech');
  });

  it('keeps the native amount in the account commodity', () => {
    const maroc = ROWS.find((r) => r.account_id === 'maroc') as ReportRow;
    expect(maroc.commodity).toBe('MAD');
    expect(maroc.quantity_minor).toBe(-100_000);
  });

  it('converts to base at the transaction date', () => {
    const maroc = ROWS.find((r) => r.account_id === 'maroc') as ReportRow;
    // MAD -1000.00 at 0.10 = EUR -100.00
    expect(maroc.base_historical).toBe(-10_000);
  });

  it('leaves an already-base amount untouched by conversion', () => {
    const bank = ROWS.find((r) => r.transaction_id === 't1' && r.account_id === 'bank') as ReportRow;
    expect(bank.base_historical).toBe(200_000);
    expect(bank.base_current).toBe(200_000);
  });

  it('records every account the transaction touches', () => {
    const row = ROWS.find((r) => r.transaction_id === 't2') as ReportRow;
    expect(row.account_ids.sort()).toEqual(['bank', 'food']);
  });

  it('drops a split whose account is not in the set', () => {
    const { transactions, splits } = build([
      { id: 'z', date: '2026-01-01', description: 'ghost', splits: [{ account: 'nope', amount: 1 }] },
    ]);
    const built = buildReportRows({
      transactions,
      splits,
      accounts: ACCOUNTS,
      currency: { base: EUR, units: UNITS, prices: PRICES, asOf: '2026-04-01' },
    });
    expect(built).toEqual([]);
  });

  it('reports a null conversion rather than a guessed one', () => {
    const { transactions, splits } = build([
      { id: 'z', date: '2026-01-01', description: 'x', splits: [{ account: 'maroc', amount: 100 }] },
    ]);
    const built = buildReportRows({
      transactions,
      splits,
      accounts: ACCOUNTS,
      currency: { base: EUR, units: UNITS, prices: [], asOf: '2026-04-01' },
    });
    expect(built[0]?.base_historical).toBeNull();
    expect(missingRateRows(built, 'historical')).toHaveLength(1);
    expect(missingRateRows(built, 'native')).toHaveLength(0);
  });
});

describe('commoditiesIn', () => {
  it('lists every commodity a row set touches', () => {
    expect(commoditiesIn(ROWS)).toEqual(['EUR', 'MAD']);
  });
});

describe('filterReportRows', () => {
  const filtered = (patch: Partial<Filter>) =>
    filterReportRows(
      ROWS,
      compileForReports(
        { ...cloneFilter(EMPTY_FILTER), ...patch },
        ACCOUNTS as unknown as Account[],
        '2026-04-01',
      ),
    );

  it('keeps everything for an empty filter', () => {
    expect(filtered({})).toHaveLength(ROWS.length);
  });

  it('narrows by date', () => {
    const result = filtered({ date: { preset: 'custom', from: '2026-02-01', to: '2026-02-28' } });
    expect(new Set(result.map((r) => r.transaction_id))).toEqual(new Set(['t4', 't5', 't6', 't7']));
  });

  it('keeps both sides of a transaction that touches a selected account', () => {
    const result = filtered({ categories: { ids: ['food'], includeChildren: false } });
    // Every row of every transaction hitting Food — both legs, so a category
    // report can still see where the money came from.
    expect(result.some((r) => r.account_id === 'bank')).toBe(true);
    expect(result.some((r) => r.account_id === 'food')).toBe(true);
  });

  it('expands a parent category to its children', () => {
    const result = filtered({ categories: { ids: ['expenses'], includeChildren: true } });
    const touched = new Set(result.map((r) => r.account_id));
    expect(touched.has('food')).toBe(true);
    expect(touched.has('rent')).toBe(true);
  });

  it('narrows by text', () => {
    const result = filtered({ text: { query: 'rent', mode: 'contains', fields: [] } });
    expect(new Set(result.map((r) => r.transaction_id))).toEqual(new Set(['t3', 't6']));
  });

  it('narrows by currency', () => {
    const result = filtered({ currencies: ['MAD'] });
    expect(new Set(result.map((r) => r.transaction_id))).toEqual(new Set(['t10']));
  });
});

describe('monthsSpanned', () => {
  it('covers first to last inclusively', () => {
    expect(monthsSpanned(ROWS)).toEqual(MONTHS);
  });

  it('is empty for no rows', () => {
    expect(monthsSpanned([])).toEqual([]);
  });
});

describe('incomeExpenseByPeriod', () => {
  it('reports income and expense as positive magnitudes', () => {
    const flows = incomeExpenseByPeriod(ROWS, native, MONTHS);
    // January: income 2000, expense 150 + 700 = 850
    expect(flows[0]).toEqual({ period: '2026-01', income: 200_000, expense: 85_000, net: 115_000 });
  });

  it('counts a card purchase as expense in the month it happened', () => {
    const flows = incomeExpenseByPeriod(ROWS, native, MONTHS);
    // February: 200 + 700 + 50 = 950
    expect(flows[1]?.expense).toBe(95_000);
  });

  it('emits a zero row for a month with no activity', () => {
    const flows = incomeExpenseByPeriod(ROWS, native, ['2025-12', ...MONTHS]);
    expect(flows[0]).toEqual({ period: '2025-12', income: 0, expense: 0, net: 0 });
  });

  it('states the MAD expense in EUR under historical conversion', () => {
    const flows = incomeExpenseByPeriod(ROWS, historical, MONTHS);
    // March: 900 (EUR) + 100 (MAD 1000 at 0.10) = 1000
    expect(flows[2]?.expense).toBe(100_000);
  });

  it('adds MAD at face value under native, which is why native says mixed', () => {
    const flows = incomeExpenseByPeriod(ROWS, native, MONTHS);
    // 900.00 EUR + 100.00 MAD as raw minor units — meaningless as one figure,
    // which is exactly what `commoditiesIn` is for.
    expect(flows[2]?.expense).toBe(100_000);
  });
});

describe('savingsRate', () => {
  it('is net over income', () => {
    const points = savingsRate(ROWS, historical, MONTHS);
    // January: (2000 - 850) / 2000
    expect(points[0]?.rate).toBeCloseTo(0.575, 5);
  });

  it('is null when there was no income', () => {
    const points = savingsRate(ROWS, historical, ['2025-12']);
    expect(points[0]?.rate).toBeNull();
  });

  it('overall is total net over total income, not a mean of rates', () => {
    const points = savingsRate(ROWS, historical, MONTHS);
    // income 6000, expense 850 + 950 + 1000 = 2800, net 3200
    expect(overallSavingsRate(points)).toBeCloseTo(3200 / 6000, 6);
  });
});

describe('netWorthSeries', () => {
  it('accumulates rather than restating each month', () => {
    const series = netWorthSeries(ROWS, historical, MONTHS);
    // Jan: bank 2000 - 150 - 700 = 1150
    expect(series[0]).toEqual({
      month: '2026-01',
      assets: 115_000,
      liabilities: 0,
      net: 115_000,
    });
  });

  it('reports liabilities as a positive magnitude and subtracts them', () => {
    const series = netWorthSeries(ROWS, historical, MONTHS);
    // Feb assets: 1150 + 2000 - 200 - 700 = 2250; card owes 50
    expect(series[1]?.assets).toBe(225_000);
    expect(series[1]?.liabilities).toBe(5_000);
    expect(series[1]?.net).toBe(220_000);
  });

  it('includes a foreign-currency account at its converted value', () => {
    const series = netWorthSeries(ROWS, historical, MONTHS);
    // Mar assets: 2250 + 2000 - 900 - 100 (MAD leg) = 3250; liabilities 50
    expect(series[2]?.assets).toBe(325_000);
    expect(series[2]?.net).toBe(320_000);
  });

  it('does not count equity as a liability', () => {
    // Opening Balances is the other leg of the entry that seeded the asset
    // accounts, not a debt. Treating "not an asset" as "a liability" would
    // subtract it a second time and understate net worth by its whole size.
    const { transactions, splits } = build([
      {
        id: 'open',
        date: '2026-01-01',
        description: 'Opening balance',
        splits: [
          { account: 'bank', amount: 500_000 },
          { account: 'equity', amount: -500_000 },
        ],
      },
    ]);
    const opened = buildReportRows({
      transactions,
      splits,
      accounts: ACCOUNTS,
      currency: { base: EUR, units: UNITS, prices: PRICES, asOf: '2026-04-01' },
    });

    const series = netWorthSeries(opened, historical, ['2026-01']);
    expect(series[0]?.assets).toBe(500_000);
    expect(series[0]?.liabilities).toBe(0);
    expect(series[0]?.net).toBe(500_000);
  });

  it('keeps equity out of currency exposure too, so it still totals to net worth', () => {
    const { transactions, splits } = build([
      {
        id: 'open',
        date: '2026-01-01',
        description: 'Opening balance',
        splits: [
          { account: 'bank', amount: 500_000 },
          { account: 'equity', amount: -500_000 },
        ],
      },
    ]);
    const opened = buildReportRows({
      transactions,
      splits,
      accounts: ACCOUNTS,
      currency: { base: EUR, units: UNITS, prices: PRICES, asOf: '2026-04-01' },
    });

    const exposure = currencyExposure(opened, historical, ['2026-01']);
    expect(exposure.points[0]?.total).toBe(500_000);
    expect(exposure.points[0]?.byCommodity.get('EUR')).toBe(500_000);
  });

  it('ignores income and expense accounts entirely', () => {
    const onlyFlows = ROWS.filter(
      (r) => r.account_type === 'INCOME' || r.account_type === 'EXPENSE',
    );
    expect(netWorthSeries(onlyFlows, historical, MONTHS).at(-1)?.net).toBe(0);
  });
});

describe('balanceSheet', () => {
  const sheet = balanceSheet(ROWS, ACCOUNTS, historical, '2026-03-31');

  it('totals assets and liabilities separately', () => {
    expect(sheet.assets).toBe(325_000);
    expect(sheet.liabilities).toBe(5_000);
    expect(sheet.net).toBe(320_000);
  });

  it('states a liability as a positive amount owed', () => {
    const liabilities = sheet.sections.find((s) => s.key === 'liabilities');
    expect(liabilities?.nodes[0]?.total).toBe(5_000);
  });

  it('respects the as-of date', () => {
    const january = balanceSheet(ROWS, ACCOUNTS, historical, '2026-01-31');
    expect(january.assets).toBe(115_000);
    expect(january.liabilities).toBe(0);
  });

  it('keeps assets and liabilities in separate sections', () => {
    const assetNames = flattenBalanceSheet(
      sheet.sections.find((s) => s.key === 'assets')?.nodes ?? [],
    ).map((n) => n.name);
    expect(assetNames).toContain('Current');
    expect(assetNames).not.toContain('Card');
  });

  it('leaves out income and expense accounts', () => {
    const all = sheet.sections.flatMap((s) => flattenBalanceSheet(s.nodes)).map((n) => n.name);
    expect(all).not.toContain('Food');
  });
});

describe('accountBalanceHistory', () => {
  it('gives every requested account a point in every month', () => {
    const history = accountBalanceHistory(ROWS, ['bank', 'card'], historical, MONTHS);
    expect(history.points).toHaveLength(3);
    for (const point of history.points) {
      expect(point.balances.has('bank')).toBe(true);
      expect(point.balances.has('card')).toBe(true);
    }
  });

  it('accumulates the balance', () => {
    const history = accountBalanceHistory(ROWS, ['bank'], historical, MONTHS);
    // Jan +2000 -150 -700; Feb +2000 -200 -700; Mar +2000 -900 (the MAD leg
    // hits Maroc, not Current).
    expect(history.points.map((p) => p.balances.get('bank'))).toEqual([115_000, 225_000, 335_000]);
  });

  it('sign-corrects a credit account so a debt reads positive', () => {
    const history = accountBalanceHistory(ROWS, ['card'], historical, MONTHS);
    expect(history.points.at(-1)?.balances.get('card')).toBe(5_000);
  });
});

describe('currencyExposure', () => {
  const exposure = currencyExposure(ROWS, historical, MONTHS);

  it('lists the commodities held', () => {
    expect(exposure.commodities).toEqual(['EUR', 'MAD']);
  });

  it('reports the MAD holding in the base currency', () => {
    // The only MAD movement is -1000.00 MAD in March = -100.00 EUR.
    expect(exposure.points.at(-1)?.byCommodity.get('MAD')).toBe(-10_000);
  });

  it('nets a liability against the holding in the same commodity', () => {
    // EUR: bank 3350 held, card 50 owed → 3300 net.
    expect(exposure.points.at(-1)?.byCommodity.get('EUR')).toBe(330_000);
  });

  it('totals to net worth', () => {
    const net = netWorthSeries(ROWS, historical, MONTHS).at(-1)?.net;
    expect(exposure.points.at(-1)?.total).toBe(net);
  });
});

describe('categoryBreakdown', () => {
  const breakdown = categoryBreakdown(ROWS, ACCOUNTS, historical, 'expense');

  it('totals all expenses', () => {
    // 150 + 700 + 200 + 700 + 50 + 900 + 100 = 2800
    expect(breakdown.total).toBe(280_000);
  });

  it('rolls children into the parent', () => {
    const expenses = breakdown.tree.find((n) => n.account_id === 'expenses');
    expect(expenses?.amount).toBe(280_000);
    expect(expenses?.children.map((c) => c.name)).toEqual(['Food', 'Rent']);
  });

  it('shares sum to 1 across the top level', () => {
    const sum = breakdown.tree.reduce((s, n) => s + n.share, 0);
    expect(sum).toBeCloseTo(1, 10);
  });

  it('leaves add up to the total', () => {
    const sum = breakdown.leaves.reduce((s, l) => s + l.amount, 0);
    expect(sum).toBe(breakdown.total);
  });

  it('orders leaves largest first', () => {
    expect(breakdown.leaves[0]?.name).toBe('Food');
    expect(breakdown.leaves[0]?.amount).toBe(140_000); // 150+200+50+900+100
  });

  it('reports income when asked', () => {
    const income = categoryBreakdown(ROWS, ACCOUNTS, historical, 'income');
    expect(income.total).toBe(600_000);
  });

  it('is empty for no rows', () => {
    const empty = categoryBreakdown([], ACCOUNTS, historical, 'expense');
    expect(empty.total).toBe(0);
    expect(empty.tree).toEqual([]);
  });
});

describe('categoryTrend', () => {
  it('produces one value per month per series', () => {
    const trend = categoryTrend(ROWS, historical, { months: MONTHS });
    for (const series of trend.series) expect(series.values).toHaveLength(3);
  });

  it('tracks a category month by month', () => {
    const trend = categoryTrend(ROWS, historical, { months: MONTHS });
    const food = trend.series.find((s) => s.name === 'Expenses:Food');
    expect(food?.values).toEqual([15_000, 25_000, 100_000]);
  });

  it('folds everything past the limit into Other', () => {
    const trend = categoryTrend(ROWS, historical, { months: MONTHS, limit: 1 });
    expect(trend.series).toHaveLength(1);
    expect(trend.other?.total).toBe(140_000); // Rent
  });

  it('has no Other when everything fits', () => {
    expect(categoryTrend(ROWS, historical, { months: MONTHS, limit: 10 }).other).toBeNull();
  });
});

describe('topPayees and topCategories', () => {
  it('ranks payees by spend', () => {
    const payees = topPayees(ROWS, historical);
    // Landlord 700 + 700 = 1400; Marjane 150 + 200 + 50 + 900 = 1300.
    expect(payees.map((p) => p.label).slice(0, 2)).toEqual(['Landlord', 'Marjane']);
    expect(payees[0]?.amount).toBe(140_000);
    expect(payees[1]?.amount).toBe(130_000);
  });

  it('falls back to the description when there is no payee', () => {
    const payees = topPayees(ROWS, historical);
    expect(payees.map((p) => p.label)).toContain('Marrakech');
  });

  it('shares sum to 1', () => {
    const sum = topPayees(ROWS, historical).reduce((s, p) => s + p.share, 0);
    expect(sum).toBeCloseTo(1, 10);
  });

  it('ranks categories by spend', () => {
    const categories = topCategories(ROWS, historical);
    expect(categories[0]?.label).toBe('Expenses:Food');
    expect(categories[0]?.amount).toBe(140_000);
  });

  it('honours the limit', () => {
    expect(topCategories(ROWS, historical, 1)).toHaveLength(1);
  });
});

describe('incomeStatement', () => {
  const statement = incomeStatement(ROWS, ACCOUNTS, historical, MONTHS);

  it('has one column per period', () => {
    expect(statement.periods).toEqual(MONTHS);
    expect(statement.incomeTotals).toHaveLength(3);
  });

  it('totals income and expense', () => {
    expect(statement.incomeTotal).toBe(600_000);
    expect(statement.expenseTotal).toBe(280_000);
    expect(statement.netTotal).toBe(320_000);
  });

  it('nets each period independently', () => {
    expect(statement.netTotals).toEqual([115_000, 105_000, 100_000]);
  });

  it('agrees with incomeExpenseByPeriod', () => {
    const flows = incomeExpenseByPeriod(ROWS, historical, MONTHS);
    expect(statement.incomeTotals).toEqual(flows.map((f) => f.income));
    expect(statement.expenseTotals).toEqual(flows.map((f) => f.expense));
  });

  it('rolls child categories into the parent row', () => {
    const expenses = statement.expenses[0];
    expect(expenses?.name).toBe('Expenses');
    expect(expenses?.total).toBe(280_000);
    expect(expenses?.children.map((c) => c.name)).toEqual(['Food', 'Rent']);
  });
});

describe('cashFlowSankey', () => {
  const sankey = cashFlowSankey(ROWS, ACCOUNTS, historical);

  it('balances income against expense plus savings', () => {
    expect(sankey.income).toBe(600_000);
    expect(sankey.expense).toBe(280_000);
    expect(sankey.saved).toBe(320_000);
  });

  it('routes everything through one pool node', () => {
    const pool = sankey.nodes.find((n) => n.column === 1);
    expect(pool).toBeDefined();
    for (const link of sankey.links) {
      expect(link.source === pool?.id || link.target === pool?.id || link.source.startsWith('top:')).toBe(
        true,
      );
    }
  });

  it('links into and out of the pool sum to the same figure', () => {
    const pool = sankey.nodes.find((n) => n.column === 1)?.id as string;
    const into = sankey.links.filter((l) => l.target === pool).reduce((s, l) => s + l.value, 0);
    const outOf = sankey.links.filter((l) => l.source === pool).reduce((s, l) => s + l.value, 0);
    expect(into).toBe(outOf);
  });

  it('breaks a top-level category into its leaves', () => {
    const top = sankey.nodes.find((n) => n.id === 'top:expenses');
    expect(top?.value).toBe(280_000);
    const leaves = sankey.links.filter((l) => l.source === 'top:expenses');
    expect(leaves.reduce((s, l) => s + l.value, 0)).toBe(280_000);
  });

  it('has no Saved node when everything was spent', () => {
    const spent = cashFlowSankey(
      ROWS.filter((r) => r.account_type !== 'INCOME'),
      ACCOUNTS,
      historical,
    );
    expect(spent.nodes.some((n) => n.id === 'saved')).toBe(false);
  });
});

describe('comparePeriods', () => {
  it('reports the delta per category', () => {
    const comparison = comparePeriods(ROWS, historical, ['2026-02'], ['2026-01']);
    const food = comparison.entries.find((e) => e.name === 'Expenses:Food');
    expect(food?.current).toBe(25_000);
    expect(food?.previous).toBe(15_000);
    expect(food?.delta).toBe(10_000);
    expect(food?.percent).toBeCloseTo(2 / 3, 6);
  });

  it('totals both sides', () => {
    const comparison = comparePeriods(ROWS, historical, ['2026-02'], ['2026-01']);
    expect(comparison.currentTotal).toBe(95_000);
    expect(comparison.previousTotal).toBe(85_000);
    expect(comparison.delta).toBe(10_000);
  });

  it('reports a null percentage when the previous period was empty', () => {
    const comparison = comparePeriods(ROWS, historical, ['2026-01'], ['2025-01']);
    expect(comparison.percent).toBeNull();
    expect(comparison.entries.every((e) => e.percent === null)).toBe(true);
  });

  it('keeps a category that only appears on one side', () => {
    const comparison = comparePeriods(ROWS, historical, ['2026-03'], ['2026-01']);
    const names = comparison.entries.map((e) => e.name);
    expect(names).toContain('Expenses:Rent'); // present in Jan, absent in Mar
    const rent = comparison.entries.find((e) => e.name === 'Expenses:Rent');
    expect(rent?.current).toBe(0);
    expect(rent?.previous).toBe(70_000);
  });
});

describe('yearEarlier and periodBefore', () => {
  it('shifts a year back', () => {
    expect(yearEarlier(['2026-01', '2026-02'])).toEqual(['2025-01', '2025-02']);
  });

  it('takes the immediately preceding window of the same length', () => {
    expect(periodBefore(['2026-03'])).toEqual(['2026-02']);
    expect(periodBefore(['2026-02', '2026-03'])).toEqual(['2025-12', '2026-01']);
  });

  it('crosses a year boundary', () => {
    expect(periodBefore(['2026-01'])).toEqual(['2025-12']);
  });

  it('is empty for an empty window', () => {
    expect(periodBefore([])).toEqual([]);
  });
});

describe('categoryStats', () => {
  const stats = categoryStats(ROWS, historical, { months: MONTHS });

  it('divides by every month in the window, not just the active ones', () => {
    const rent = stats.find((s) => s.name === 'Expenses:Rent') as (typeof stats)[number];
    // 700 + 700 + 0 over three months
    expect(rent.total).toBe(140_000);
    expect(rent.mean).toBe(Math.round(140_000 / 3));
    expect(rent.months).toBe(2);
  });

  it('computes the standard deviation', () => {
    const food = stats.find((s) => s.name === 'Expenses:Food') as (typeof stats)[number];
    // values 150, 250, 1000 (minor: 15000, 25000, 100000); mean 46666.67
    expect(food.mean).toBe(46_667);
    expect(food.stdev).toBeGreaterThan(0);
    expect(food.max).toBe(100_000);
    expect(food.min).toBe(15_000);
  });

  it('flags no outliers when there are too few points to have one', () => {
    const rent = stats.find((s) => s.name === 'Expenses:Rent') as (typeof stats)[number];
    expect(rent.outliers).toEqual([]);
  });

  it('flags an outlier month at a low enough threshold', () => {
    const loose = categoryStats(ROWS, historical, { months: MONTHS, threshold: 1 });
    const food = loose.find((s) => s.name === 'Expenses:Food') as (typeof loose)[number];
    expect(food.outliers.map((o) => o.month)).toEqual(['2026-03']);
  });

  it('orders by total spend', () => {
    expect(stats[0]?.name).toBe('Expenses:Food');
  });
});

describe('generalLedger', () => {
  const ledger = generalLedger(ROWS, native);

  it('groups by account', () => {
    expect(ledger.sections.map((s) => s.name)).toContain('Current');
    expect(ledger.sections.map((s) => s.name)).toContain('Expenses:Food');
  });

  it('keeps raw double-entry signs, so debits equal credits within a currency', () => {
    const eurOnly = generalLedger(
      ROWS.filter((r) => r.currency === 'EUR'),
      native,
    );
    expect(eurOnly.debits).toBe(eurOnly.credits);
  });

  it('does not balance on native amounts once two commodities are mixed', () => {
    // MAD 1000.00 against EUR 100.00: the quantities differ by construction,
    // which is exactly why the trial balance judges itself on `value_minor`.
    expect(ledger.debits).not.toBe(ledger.credits);
    expect(generalLedger(ROWS, valueSelector).debits).toBe(
      generalLedger(ROWS, valueSelector).credits,
    );
  });

  it('runs a balance down each account', () => {
    const bank = ledger.sections.find((s) => s.name === 'Current');
    expect(bank?.entries.map((e) => e.balance)).toEqual([
      200_000, 185_000, 115_000, 315_000, 295_000, 225_000, 425_000, 335_000,
    ]);
    expect(bank?.closing).toBe(335_000);
  });

  it('orders entries oldest first', () => {
    const bank = ledger.sections.find((s) => s.name === 'Current');
    const dates = bank?.entries.map((e) => e.date) ?? [];
    expect([...dates].sort()).toEqual(dates);
  });

  it('applies an opening balance', () => {
    const opened = generalLedger(ROWS, native, {
      openingBalances: new Map([['bank', 100_000]]),
    });
    const bank = opened.sections.find((s) => s.name === 'Current');
    expect(bank?.entries[0]?.balance).toBe(300_000);
  });

  it('lists the counterpart accounts', () => {
    const food = ledger.sections.find((s) => s.name === 'Expenses:Food');
    expect(food?.entries[0]?.counterparts).toEqual(['bank']);
  });
});

describe('trialBalance', () => {
  it('balances on the transaction-currency values, whatever the display mode', () => {
    for (const selector of [native, historical, current]) {
      const trial = trialBalance(ROWS, selector, '2026-03-31');
      expect(trial.balanced).toBe(true);
      expect(trial.bookDifference).toBe(0);
    }
  });

  it('reports a non-zero column difference when the modes mix commodities', () => {
    // Native adds MAD minor units to EUR minor units; the columns cannot agree,
    // and saying so is the point.
    expect(trialBalance(ROWS, native, '2026-03-31').difference).not.toBe(0);
    expect(trialBalance(ROWS, historical, '2026-03-31').difference).toBe(0);
  });

  it('states each account on one side only', () => {
    const trial = trialBalance(ROWS, native, '2026-03-31');
    for (const row of trial.rows) expect(row.debit === 0 || row.credit === 0).toBe(true);
  });

  it('respects the as-of date', () => {
    const trial = trialBalance(ROWS, native, '2026-01-31');
    const bank = trial.rows.find((r) => r.name === 'Current');
    expect(bank?.debit).toBe(115_000);
    expect(trial.balanced).toBe(true);
  });

  it('detects a genuinely unbalanced transaction', () => {
    const broken = ROWS.map((r) =>
      r.transaction_id === 't2' && r.account_id === 'bank'
        ? { ...r, value_minor: r.value_minor + 1 }
        : r,
    );
    const trial = trialBalance(broken, native, '2026-03-31');
    expect(trial.balanced).toBe(false);
    expect(trial.bookDifference).toBe(1);
  });

  it('omits accounts with a zero net balance', () => {
    const trial = trialBalance(ROWS, native, '2026-03-31');
    expect(trial.rows.every((r) => r.debit !== 0 || r.credit !== 0)).toBe(true);
  });
});

describe('reconciliationReport', () => {
  const report = reconciliationReport(ROWS, native, '2026-04-01');

  it('lists only reconcilable accounts', () => {
    expect(report.accounts.map((a) => a.name).sort()).toEqual(['Card', 'Current', 'Maroc']);
  });

  it('splits reconciled, cleared and unreconciled', () => {
    const bank = report.accounts.find((a) => a.name === 'Current');
    // t1 and t3 are reconciled (+2000, -700); t4 is cleared (+2000)
    expect(bank?.reconciled).toBe(130_000);
    expect(bank?.cleared).toBe(200_000);
    expect(bank?.balance).toBe(335_000);
    expect((bank?.reconciled ?? 0) + (bank?.cleared ?? 0) + (bank?.unreconciled ?? 0)).toBe(
      335_000,
    );
  });

  it('records the oldest unreconciled entry', () => {
    const bank = report.accounts.find((a) => a.name === 'Current');
    expect(bank?.oldest).toBe('2026-01-10');
  });

  it('ages unreconciled entries into buckets', () => {
    const total = report.buckets.reduce((s, b) => s + b.count, 0);
    expect(total).toBe(report.unreconciledCount);
    expect(report.buckets.map((b) => b.key)).toEqual(['0-30', '31-60', '61-90', '90+']);
  });

  it('puts a recent entry in the first bucket', () => {
    const recent = reconciliationReport(ROWS, native, '2026-03-25');
    const first = recent.buckets.find((b) => b.key === '0-30');
    expect(first?.count).toBeGreaterThan(0);
  });
});

describe('daysBetween', () => {
  it('counts whole days', () => {
    expect(daysBetween('2026-01-01', '2026-01-31')).toBe(30);
  });

  it('crosses a leap day', () => {
    expect(daysBetween('2024-02-28', '2024-03-01')).toBe(2);
  });

  it('is zero for the same day', () => {
    expect(daysBetween('2026-01-01', '2026-01-01')).toBe(0);
  });
});

describe('currency modes', () => {
  it('historical and current differ when the rate moved', () => {
    const moved = [
      { commodity: 'MAD', currency: 'EUR', date: '2026-01-01', value_num: '1', value_denom: '10' },
      { commodity: 'MAD', currency: 'EUR', date: '2026-04-01', value_num: '1', value_denom: '5' },
    ];
    const { transactions, splits } = build([
      {
        id: 'z',
        date: '2026-03-20',
        description: 'MAD spend',
        currency: 'MAD',
        splits: [
          { account: 'food', amount: 10_000, value: 100_000 },
          { account: 'maroc', amount: -100_000, value: -100_000 },
        ],
      },
    ]);
    const built = buildReportRows({
      transactions,
      splits,
      accounts: ACCOUNTS,
      currency: { base: EUR, units: UNITS, prices: moved, asOf: '2026-04-01' },
    });
    const maroc = built.find((r) => r.account_id === 'maroc') as ReportRow;
    // At 0.10 that is -100.00 EUR; at 0.20 it is -200.00.
    expect(maroc.base_historical).toBe(-10_000);
    expect(maroc.base_current).toBe(-20_000);
  });

  it('the three selectors read three different fields', () => {
    const maroc = ROWS.find((r) => r.account_id === 'maroc') as ReportRow;
    expect(native(maroc)).toBe(-100_000);
    expect(historical(maroc)).toBe(-10_000);
    expect(current(maroc)).toBe(-10_000);
  });
});

describe('export', () => {
  it('writes RFC 4180 CSV', () => {
    const csv = toCsv({
      name: 'Test',
      columns: ['Date', 'Description', 'Amount'],
      rows: [['2026-01-05', 'Salary', '2000.00']],
    });
    expect(csv).toBe('Date,Description,Amount\r\n2026-01-05,Salary,2000.00\r\n');
  });

  it('quotes a field containing a comma', () => {
    const csv = toCsv({ name: 'x', columns: ['a'], rows: [['one, two']] });
    expect(csv).toContain('"one, two"');
  });

  it('doubles an inner quote', () => {
    const csv = toCsv({ name: 'x', columns: ['a'], rows: [['say "hi"']] });
    expect(csv).toContain('"say ""hi"""');
  });

  it('neutralises a formula so a spreadsheet cannot run it', () => {
    const csv = toCsv({ name: 'x', columns: ['a'], rows: [['=1+1']] });
    expect(csv).toContain('"\t=1+1"');
  });

  it('renders null as empty', () => {
    const csv = toCsv({ name: 'x', columns: ['a', 'b'], rows: [['v', null]] });
    expect(csv).toBe('a,b\r\nv,\r\n');
  });

  it('serializes a Map to an object in JSON', () => {
    expect(toJson({ m: new Map([['a', 1]]) })).toContain('"a": 1');
  });

  it('exports an amount as a plain decimal a spreadsheet can sum', () => {
    expect(exportAmount(200_000, EUR)).toBe('2000.00');
    expect(exportAmount(-1, EUR)).toBe('-0.01');
  });

  it('builds a safe file name', () => {
    expect(exportFileName('Income vs Expense', 'csv', '2026-08-04')).toBe(
      'income-vs-expense-2026-08-04.csv',
    );
  });
});

describe('performance', () => {
  it('aggregates a ledger the size of the real one without blowing up', () => {
    // 2,000 transactions × 2 splits — larger than the user's 1,875.
    const entries: Entry[] = [];
    for (let i = 0; i < 2000; i++) {
      const month = String((i % 12) + 1).padStart(2, '0');
      entries.push({
        id: `p${i}`,
        date: `2026-${month}-15`,
        description: `Transaction ${i}`,
        splits: [
          { account: i % 3 === 0 ? 'food' : 'rent', amount: 1000 + i },
          { account: 'bank', amount: -(1000 + i) },
        ],
      });
    }
    const { transactions, splits } = build(entries);
    const big = buildReportRows({
      transactions,
      splits,
      accounts: ACCOUNTS,
      currency: { base: EUR, units: UNITS, prices: PRICES, asOf: '2026-12-31' },
    });
    expect(big).toHaveLength(4000);

    const months = monthsSpanned(big);
    const started = performance.now();
    netWorthSeries(big, historical, months);
    incomeExpenseByPeriod(big, historical, months);
    categoryBreakdown(big, ACCOUNTS, historical);
    categoryTrend(big, historical, { months });
    incomeStatement(big, ACCOUNTS, historical, months);
    cashFlowSankey(big, ACCOUNTS, historical);
    topPayees(big, historical);
    categoryStats(big, historical, { months });
    trialBalance(big, native, '2026-12-31');
    generalLedger(big, native);
    reconciliationReport(big, native, '2026-12-31');
    const elapsed = performance.now() - started;

    // Every aggregation in the suite, over twice the real ledger, in one pass.
    //
    // This is a **smoke test for algorithmic blow-up, not a benchmark**. The
    // whole suite runs in well under 30ms on an idle machine; the threshold is
    // set ~10x above that because the number it measures is wall clock on a
    // shared CI runner with other suites in flight, and a tight bound would
    // fail on scheduling noise rather than on a regression. What it catches is
    // the change that turns one of these folds quadratic — that costs seconds,
    // not milliseconds, and no amount of headroom hides it.
    expect(elapsed).toBeLessThan(400);
  });
});

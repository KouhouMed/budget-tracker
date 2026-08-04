import { describe, it, expect } from 'vitest';
import {
  actualsByPeriod,
  amountsFromRows,
  applyPercentChange,
  applyReallocation,
  budgetPeriods,
  buildBudgetGrid,
  burnDown,
  copyFromActuals,
  copyPeriod,
  currentPeriod,
  fillDown,
  flattenBudgetLines,
  periodIndexOf,
  starterBudget,
  trailingAverages,
  type BudgetAccount,
  type BudgetAmountRow,
} from './budget';
import type { ReportRow } from './reports/types';

const account = (id: string, parent_id: string | null = null): BudgetAccount => ({
  id,
  parent_id,
  name: id,
  type: 'EXPENSE',
});

const ACCOUNTS: BudgetAccount[] = [
  account('expenses'),
  account('food', 'expenses'),
  account('groceries', 'food'),
  account('dining', 'food'),
  account('home', 'expenses'),
];

const row = (accountId: string, month: string, quantity: number): ReportRow => ({
  transaction_id: `t-${month}-${accountId}-${quantity}`,
  split_id: `s-${month}-${accountId}-${quantity}`,
  date: `${month}-15`,
  month,
  description: '',
  memo: null,
  payee_id: null,
  payee: '',
  currency: 'EUR',
  tags: [],
  reconcile_state: 'n',
  reconcile_date: null,
  split_count: 2,
  account_id: accountId,
  account_name: accountId,
  account_type: 'EXPENSE',
  commodity: 'EUR',
  quantity_minor: quantity,
  value_minor: quantity,
  base_historical: quantity,
  base_current: quantity,
  account_ids: [accountId],
});

const native = (r: ReportRow): number => r.quantity_minor;

describe('budgetPeriods', () => {
  it('lays out twelve months from the start date', () => {
    const periods = budgetPeriods({ period: 'monthly', start_date: '2026-01-01', num_periods: 12 });
    expect(periods).toHaveLength(12);
    expect(periods[0]).toMatchObject({ start: '2026-01-01', end: '2026-01-31', label: 'Jan 2026' });
    expect(periods[1]).toMatchObject({ start: '2026-02-01', end: '2026-02-28' });
    expect(periods[11]).toMatchObject({ start: '2026-12-01', end: '2026-12-31' });
  });

  it('lays out quarters and years', () => {
    const q = budgetPeriods({ period: 'quarterly', start_date: '2026-01-01', num_periods: 4 });
    expect(q[0]).toMatchObject({ start: '2026-01-01', end: '2026-03-31', label: 'Q1 2026' });
    expect(q[3]).toMatchObject({ start: '2026-10-01', end: '2026-12-31', label: 'Q4 2026' });

    const y = budgetPeriods({ period: 'yearly', start_date: '2026-01-01', num_periods: 2 });
    expect(y[1]).toMatchObject({ start: '2027-01-01', end: '2027-12-31', label: '2027' });
  });

  it('makes a custom budget one span of the stated length', () => {
    const periods = budgetPeriods({ period: 'custom', start_date: '2026-03-15', num_periods: 2 });
    expect(periods).toHaveLength(1);
    expect(periods[0]).toMatchObject({ start: '2026-03-15', end: '2026-05-14' });
  });

  it('starts a mid-month budget on the same day each month', () => {
    const periods = budgetPeriods({ period: 'monthly', start_date: '2026-01-15', num_periods: 3 });
    expect(periods[0]).toMatchObject({ start: '2026-01-15', end: '2026-02-14' });
    expect(periods[1]).toMatchObject({ start: '2026-02-15', end: '2026-03-14' });
  });

  it('finds the period a date falls in, and reports none outside the budget', () => {
    const periods = budgetPeriods({ period: 'monthly', start_date: '2026-01-01', num_periods: 3 });
    expect(periodIndexOf(periods, '2026-02-10')).toBe(1);
    expect(periodIndexOf(periods, '2027-01-01')).toBeNull();
  });

  it('falls back to the last started period when today is past the end', () => {
    const periods = budgetPeriods({ period: 'monthly', start_date: '2026-01-01', num_periods: 3 });
    expect(currentPeriod(periods, '2026-02-10')?.index).toBe(1);
    expect(currentPeriod(periods, '2030-01-01')?.index).toBe(2);
    expect(currentPeriod(periods, '2000-01-01')?.index).toBe(0);
  });
});

describe('populate helpers', () => {
  const rows: BudgetAmountRow[] = [
    { account_id: 'food', period_index: 0, amount_minor: 30_000, rollover: true },
    { account_id: 'home', period_index: 0, amount_minor: 70_000, rollover: false },
  ];

  it('reads stored rows into a dense grid', () => {
    const amounts = amountsFromRows(rows, 3);
    expect(amounts.get('food')).toEqual([30_000, 0, 0]);
    expect(amounts.get('home')).toEqual([70_000, 0, 0]);
  });

  it('copies one period into another without touching the rest', () => {
    const next = copyPeriod(amountsFromRows(rows, 3), 3, 0, 2);
    expect(next.get('food')).toEqual([30_000, 0, 30_000]);
  });

  it('fills a period forward across every later one', () => {
    const next = fillDown(amountsFromRows(rows, 4), 4, 0);
    expect(next.get('home')).toEqual([70_000, 70_000, 70_000, 70_000]);
  });

  it('changes a selection by a percentage, rounding away from zero', () => {
    const next = applyPercentChange(amountsFromRows(rows, 2), 2, 10, {
      accountIds: ['food'],
      periods: [0],
    });
    expect(next.get('food')).toEqual([33_000, 0]);
    expect(next.get('home')).toEqual([70_000, 0]);

    const cut = applyPercentChange(new Map([['x', [101]]]), 1, -50);
    expect(cut.get('x')).toEqual([-(-51)]);
  });

  it('sets a selection from trailing actuals', () => {
    const next = copyFromActuals(new Map(), 3, new Map([['food', 37_500]]), { periods: [0, 1] });
    expect(next.get('food')).toEqual([37_500, 37_500, 0]);
  });

  it('moves budget between categories without changing the period total', () => {
    const start = amountsFromRows(rows, 2);
    const next = applyReallocation(start, 2, {
      from_account_id: 'home',
      to_account_id: 'food',
      period_index: 0,
      amount_minor: 5_000,
    });
    expect(next.get('food')?.[0]).toBe(35_000);
    expect(next.get('home')?.[0]).toBe(65_000);
    expect((next.get('food')?.[0] ?? 0) + (next.get('home')?.[0] ?? 0)).toBe(100_000);
  });

  it('never mutates the grid it was given', () => {
    const start = amountsFromRows(rows, 2);
    copyPeriod(start, 2, 0, 1);
    applyPercentChange(start, 2, 50);
    expect(start.get('food')).toEqual([30_000, 0]);
  });
});

describe('actuals', () => {
  const periods = budgetPeriods({ period: 'monthly', start_date: '2026-01-01', num_periods: 3 });
  const rows = [
    row('groceries', '2026-01', 12_000),
    row('groceries', '2026-01', 8_000),
    row('dining', '2026-02', 5_000),
    row('home', '2026-12', 99_000), // outside the budget
  ];

  it('buckets spend into periods and leaves the hierarchy alone', () => {
    const actuals = actualsByPeriod(rows, periods, native);
    expect(actuals.get('groceries')).toEqual([20_000, 0, 0]);
    expect(actuals.get('dining')).toEqual([0, 5_000, 0]);
    expect(actuals.has('food')).toBe(false);
    expect(actuals.has('home')).toBe(false);
  });

  it('averages over every month in the window, not only the busy ones', () => {
    const months = ['2026-01', '2026-02', '2026-03', '2026-04'];
    const averages = trailingAverages(rows, months, native);
    // 20,000 spent once across four months is 5,000 a month.
    expect(averages.get('groceries')).toBe(5_000);
    expect(averages.get('dining')).toBe(1_250);
  });
});

describe('buildBudgetGrid', () => {
  const periods = budgetPeriods({ period: 'monthly', start_date: '2026-01-01', num_periods: 3 });

  it('rolls child budgets and actuals up to the parent', () => {
    const grid = buildBudgetGrid({
      accounts: ACCOUNTS,
      periods,
      amounts: new Map([
        ['groceries', [30_000, 30_000, 30_000]],
        ['dining', [10_000, 10_000, 10_000]],
        ['home', [70_000, 70_000, 70_000]],
      ]),
      actuals: new Map([['groceries', [28_000, 35_000, 0]]]),
    });

    const flat = flattenBudgetLines(grid.lines);
    const food = flat.find((l) => l.account_id === 'food');
    expect(food?.own).toEqual([0, 0, 0]);
    expect(food?.budgeted).toEqual([40_000, 40_000, 40_000]);
    expect(food?.actual).toEqual([28_000, 35_000, 0]);
    expect(food?.variance).toEqual([12_000, 5_000, 40_000]);

    expect(grid.budgeted).toEqual([110_000, 110_000, 110_000]);
    expect(grid.actual).toEqual([28_000, 35_000, 0]);
  });

  it('reports the share used, and nothing when nothing was budgeted', () => {
    const grid = buildBudgetGrid({
      accounts: [account('home')],
      periods,
      amounts: new Map([['home', [10_000, 0, 0]]]),
      actuals: new Map([['home', [5_000, 1_000, 0]]]),
    });
    expect(grid.lines[0]?.used).toEqual([0.5, null, null]);
  });

  it('carries the unspent remainder forward when rollover is on', () => {
    const grid = buildBudgetGrid({
      accounts: [account('home')],
      periods,
      amounts: new Map([['home', [10_000, 10_000, 10_000]]]),
      actuals: new Map([['home', [4_000, 0, 0]]]),
      rollover: new Set(['home']),
    });
    const line = grid.lines[0];
    expect(line?.carried).toEqual([0, 6_000, 16_000]);
    expect(line?.available).toEqual([10_000, 16_000, 26_000]);
  });

  it('carries an overspend forward too, as a debt', () => {
    const grid = buildBudgetGrid({
      accounts: [account('home')],
      periods,
      amounts: new Map([['home', [10_000, 10_000, 10_000]]]),
      actuals: new Map([['home', [15_000, 0, 0]]]),
      rollover: new Set(['home']),
    });
    expect(grid.lines[0]?.carried).toEqual([0, -5_000, 5_000]);
  });

  it('carries nothing when rollover is off', () => {
    const grid = buildBudgetGrid({
      accounts: [account('home')],
      periods,
      amounts: new Map([['home', [10_000, 10_000, 10_000]]]),
      actuals: new Map([['home', [4_000, 0, 0]]]),
    });
    expect(grid.lines[0]?.carried).toEqual([0, 0, 0]);
    expect(grid.lines[0]?.available).toEqual([10_000, 10_000, 10_000]);
  });
});

describe('burnDown', () => {
  const period = budgetPeriods({ period: 'monthly', start_date: '2026-01-01', num_periods: 1 })[0]!;

  it('measures spend against a straight line through the period', () => {
    const b = burnDown(period, 31_000, 10_000, '2026-01-10');
    expect(b.daysTotal).toBe(31);
    expect(b.daysElapsed).toBe(10);
    expect(b.daysRemaining).toBe(21);
    expect(b.expected).toBe(10_000);
    expect(b.pace).toBe(0);
    expect(b.dailyAllowance).toBe(1_000);
  });

  it('flags spending ahead of the pace', () => {
    expect(burnDown(period, 31_000, 20_000, '2026-01-10').pace).toBe(10_000);
  });

  it('offers no daily allowance once the budget is gone or the period is over', () => {
    expect(burnDown(period, 10_000, 12_000, '2026-01-10').dailyAllowance).toBeNull();
    expect(burnDown(period, 10_000, 1_000, '2026-01-31').dailyAllowance).toBeNull();
  });

  it('clamps a date outside the period rather than reporting nonsense', () => {
    expect(burnDown(period, 31_000, 0, '2025-06-01').daysElapsed).toBe(0);
    expect(burnDown(period, 31_000, 0, '2027-06-01').daysElapsed).toBe(31);
  });
});

describe('starterBudget', () => {
  it('proposes a monthly figure per top group from trailing actuals', () => {
    const months = ['2026-01', '2026-02'];
    const rows = [
      row('groceries', '2026-01', 40_000),
      row('dining', '2026-02', 35_000),
      row('home', '2026-01', 141_800),
    ];
    const lines = starterBudget(rows, ACCOUNTS, months, native);

    expect(lines.map((l) => l.account_id)).toEqual(['home', 'food']);
    // Food: (40,000 + 35,000) over two months.
    expect(lines.find((l) => l.account_id === 'food')?.monthly).toBe(37_500);
    expect(lines.find((l) => l.account_id === 'home')?.monthly).toBe(70_900);
  });

  it('drops categories below the minimum', () => {
    const rows = [row('groceries', '2026-01', 100)];
    expect(starterBudget(rows, ACCOUNTS, ['2026-01'], native, { minimum: 1_000 })).toEqual([]);
  });
});

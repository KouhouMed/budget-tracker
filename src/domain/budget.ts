/**
 * Budgets: the forecast side of planning.
 *
 * A budget is a grid — categories down, periods across — plus the actuals the
 * ledger already knows. Everything here is a pure fold over `ReportRow[]` and
 * plain arrays, so the React grid does no arithmetic and every figure in it is
 * testable without a DOM.
 *
 * A budget forecasts *spend*. Envelopes (see `envelope.ts`) allocate money that
 * already exists. The two are deliberately separate models over the same ledger.
 */

import { signFactor } from './accounts';
import {
  addDays,
  addMonthsToDate,
  daysBetween,
  formatMonth,
  monthOf,
  monthRange,
  type MonthKey,
} from './dates';
import type { AmountSelector, ReportRow } from './reports/types';
import type { AccountType, BudgetPeriod, IsoDate, Minor } from './types';

/** One column of the grid. */
export interface BudgetPeriodSpan {
  /** 0-based, matching `budget_amounts.period_index`. */
  index: number;
  start: IsoDate;
  /** Inclusive. */
  end: IsoDate;
  label: string;
  /** The month buckets this period covers, for matching report rows. */
  months: MonthKey[];
}

export interface BudgetShape {
  period: BudgetPeriod;
  start_date: IsoDate;
  num_periods: number;
}

/** Months in one period of each kind. `custom` is handled separately. */
const MONTHS_PER_PERIOD: Record<Exclude<BudgetPeriod, 'custom'>, number> = {
  monthly: 1,
  quarterly: 3,
  yearly: 12,
};

/**
 * The periods a budget covers.
 *
 * `custom` is a **single** span running `num_periods` months from the start
 * date. The schema carries no period-length field, so a custom budget is one
 * window the user defines by its start and its length — a trip, a renovation, a
 * year that does not begin in January. Pretending otherwise would mean inventing
 * a column the data model does not have.
 */
export function budgetPeriods(budget: BudgetShape): BudgetPeriodSpan[] {
  const count = Math.max(1, Math.trunc(budget.num_periods));

  if (budget.period === 'custom') {
    const end = addDays(addMonthsToDate(budget.start_date, count), -1);
    return [
      {
        index: 0,
        start: budget.start_date,
        end,
        label: `${budget.start_date} → ${end}`,
        months: monthRange(monthOf(budget.start_date), monthOf(end)),
      },
    ];
  }

  const step = MONTHS_PER_PERIOD[budget.period];
  const out: BudgetPeriodSpan[] = [];
  for (let i = 0; i < count; i++) {
    const start = addMonthsToDate(budget.start_date, i * step);
    const end = addDays(addMonthsToDate(budget.start_date, (i + 1) * step), -1);
    const months = monthRange(monthOf(start), monthOf(end));
    out.push({ index: i, start, end, label: periodLabel(budget.period, start), months });
  }
  return out;
}

function periodLabel(period: BudgetPeriod, start: IsoDate): string {
  if (period === 'monthly') return formatMonth(monthOf(start));
  if (period === 'yearly') return start.slice(0, 4);
  const quarter = Math.floor((Number(start.slice(5, 7)) - 1) / 3) + 1;
  return `Q${quarter} ${start.slice(0, 4)}`;
}

/** The period a date falls in, or `null` when it is outside the budget. */
export function periodIndexOf(periods: readonly BudgetPeriodSpan[], date: IsoDate): number | null {
  for (const p of periods) {
    if (date >= p.start && date <= p.end) return p.index;
  }
  return null;
}

/** The period covering `today`, or the last one that has started. */
export function currentPeriod(
  periods: readonly BudgetPeriodSpan[],
  today: IsoDate,
): BudgetPeriodSpan | null {
  const exact = periods.find((p) => today >= p.start && today <= p.end);
  if (exact) return exact;
  const started = periods.filter((p) => p.start <= today);
  return started[started.length - 1] ?? periods[0] ?? null;
}

// ---------------------------------------------------------------------------
// Amounts
// ---------------------------------------------------------------------------

/** Account id → one amount per period, in period order. */
export type BudgetAmounts = ReadonlyMap<string, readonly Minor[]>;

export interface BudgetAmountRow {
  account_id: string;
  period_index: number;
  amount_minor: Minor;
  rollover: boolean;
}

const emptyRow = (length: number): Minor[] => new Array<Minor>(length).fill(0);

/** Stored rows → the dense grid the UI edits. */
export function amountsFromRows(
  rows: readonly BudgetAmountRow[],
  periodCount: number,
): Map<string, Minor[]> {
  const out = new Map<string, Minor[]>();
  for (const row of rows) {
    if (row.period_index < 0 || row.period_index >= periodCount) continue;
    let series = out.get(row.account_id);
    if (!series) {
      series = emptyRow(periodCount);
      out.set(row.account_id, series);
    }
    series[row.period_index] = row.amount_minor;
  }
  return out;
}

/** Which accounts have rollover switched on. A row per account decides it. */
export function rolloverFromRows(rows: readonly BudgetAmountRow[]): Set<string> {
  const out = new Set<string>();
  for (const row of rows) if (row.rollover) out.add(row.account_id);
  return out;
}

function cloned(amounts: BudgetAmounts, periodCount: number): Map<string, Minor[]> {
  const out = new Map<string, Minor[]>();
  for (const [id, series] of amounts) {
    const copy = emptyRow(periodCount);
    for (let i = 0; i < Math.min(series.length, periodCount); i++) copy[i] = series[i] as Minor;
    out.set(id, copy);
  }
  return out;
}

export interface EditScope {
  /** Accounts to touch. Omitted means every account in the grid. */
  accountIds?: readonly string[];
  /** Periods to touch. Omitted means every period. */
  periods?: readonly number[];
}

function scopeOf(amounts: BudgetAmounts, periodCount: number, scope: EditScope) {
  const accountIds = scope.accountIds ?? [...amounts.keys()];
  const periods =
    scope.periods ?? Array.from({ length: periodCount }, (_, i) => i);
  return { accountIds, periods };
}

/** Copy one period's amounts into another. */
export function copyPeriod(
  amounts: BudgetAmounts,
  periodCount: number,
  from: number,
  to: number,
  scope: EditScope = {},
): Map<string, Minor[]> {
  const next = cloned(amounts, periodCount);
  if (from === to || to < 0 || to >= periodCount) return next;
  const { accountIds } = scopeOf(amounts, periodCount, scope);
  for (const id of accountIds) {
    const series = next.get(id);
    if (!series) continue;
    series[to] = series[from] ?? 0;
  }
  return next;
}

/** Copy a period's amounts forward into every later period. */
export function fillDown(
  amounts: BudgetAmounts,
  periodCount: number,
  from: number,
  scope: EditScope = {},
): Map<string, Minor[]> {
  let next: Map<string, Minor[]> = cloned(amounts, periodCount);
  for (let i = from + 1; i < periodCount; i++) {
    next = copyPeriod(next, periodCount, from, i, scope);
  }
  return next;
}

/**
 * Change a selection by a percentage.
 *
 * `percent` is the change, not the multiplier: `+10` raises by a tenth, `-5`
 * cuts by a twentieth. Rounded half away from zero so a cut of a single cent
 * does not vanish.
 */
export function applyPercentChange(
  amounts: BudgetAmounts,
  periodCount: number,
  percent: number,
  scope: EditScope = {},
): Map<string, Minor[]> {
  const next = cloned(amounts, periodCount);
  const { accountIds, periods } = scopeOf(amounts, periodCount, scope);
  const factor = 1 + percent / 100;
  for (const id of accountIds) {
    const series = next.get(id);
    if (!series) continue;
    for (const i of periods) {
      if (i < 0 || i >= periodCount) continue;
      const value = series[i] ?? 0;
      const scaled = value * factor;
      series[i] = scaled < 0 ? -Math.round(-scaled) : Math.round(scaled);
    }
  }
  return next;
}

/** Set a selection from a trailing average of what was actually spent. */
export function copyFromActuals(
  amounts: BudgetAmounts,
  periodCount: number,
  averages: ReadonlyMap<string, Minor>,
  scope: EditScope = {},
): Map<string, Minor[]> {
  const next = cloned(amounts, periodCount);
  const periods = scope.periods ?? Array.from({ length: periodCount }, (_, i) => i);
  const accountIds = scope.accountIds ?? [...averages.keys()];
  for (const id of accountIds) {
    const average = averages.get(id);
    if (average === undefined) continue;
    let series = next.get(id);
    if (!series) {
      series = emptyRow(periodCount);
      next.set(id, series);
    }
    for (const i of periods) {
      if (i >= 0 && i < periodCount) series[i] = average;
    }
  }
  return next;
}

/** A mid-period move of budget from one category to another. */
export interface Reallocation {
  from_account_id: string;
  to_account_id: string;
  period_index: number;
  /** Always positive — the direction is in the two account ids. */
  amount_minor: Minor;
}

/**
 * Move budget between two categories in one period.
 *
 * The total for the period is unchanged by construction, which is the whole
 * point of calling it a reallocation rather than an edit. The audit row that
 * records it is written by the caller (see `planning_transfers`).
 */
export function applyReallocation(
  amounts: BudgetAmounts,
  periodCount: number,
  move: Reallocation,
): Map<string, Minor[]> {
  const next = cloned(amounts, periodCount);
  const { period_index: index, amount_minor: amount } = move;
  if (index < 0 || index >= periodCount || amount === 0) return next;

  const take = next.get(move.from_account_id) ?? emptyRow(periodCount);
  const give = next.get(move.to_account_id) ?? emptyRow(periodCount);
  take[index] = (take[index] ?? 0) - amount;
  give[index] = (give[index] ?? 0) + amount;
  next.set(move.from_account_id, take);
  next.set(move.to_account_id, give);
  return next;
}

// ---------------------------------------------------------------------------
// Actuals
// ---------------------------------------------------------------------------

export interface BudgetAccount {
  id: string;
  parent_id: string | null;
  name: string;
  type: AccountType;
}

/**
 * What was actually spent per (account, period), as a positive magnitude.
 *
 * Only the account the split landed on is credited; the hierarchy is rolled up
 * later, so a parent never double-counts a child.
 */
export function actualsByPeriod(
  rows: readonly ReportRow[],
  periods: readonly BudgetPeriodSpan[],
  amountOf: AmountSelector,
): Map<string, Minor[]> {
  const periodOfMonth = new Map<MonthKey, number>();
  for (const p of periods) for (const m of p.months) periodOfMonth.set(m, p.index);

  const out = new Map<string, Minor[]>();
  for (const row of rows) {
    if (row.account_type !== 'EXPENSE' && row.account_type !== 'INCOME') continue;
    const index = periodOfMonth.get(row.month);
    if (index === undefined) continue;
    const value = amountOf(row) * signFactor(row.account_type);
    if (value === 0) continue;
    let series = out.get(row.account_id);
    if (!series) {
      series = emptyRow(periods.length);
      out.set(row.account_id, series);
    }
    series[index] = (series[index] as number) + value;
  }
  return out;
}

/** Mean monthly spend per account over `months`, including the empty months. */
export function trailingAverages(
  rows: readonly ReportRow[],
  months: readonly MonthKey[],
  amountOf: AmountSelector,
  kind: 'expense' | 'income' = 'expense',
): Map<string, Minor> {
  const wanted = new Set(months);
  const type: AccountType = kind === 'expense' ? 'EXPENSE' : 'INCOME';
  const totals = new Map<string, number>();

  for (const row of rows) {
    if (row.account_type !== type) continue;
    if (!wanted.has(row.month)) continue;
    const value = amountOf(row) * signFactor(row.account_type);
    if (value === 0) continue;
    totals.set(row.account_id, (totals.get(row.account_id) ?? 0) + value);
  }

  const n = Math.max(1, months.length);
  const out = new Map<string, Minor>();
  for (const [id, total] of totals) {
    // The mean divides by every month in the window, not by the months with
    // activity: a category spent in three months of twelve does not have a
    // monthly budget four times its real cost.
    const mean = total / n;
    out.set(id, mean < 0 ? -Math.round(-mean) : Math.round(mean));
  }
  return out;
}

// ---------------------------------------------------------------------------
// The grid
// ---------------------------------------------------------------------------

export interface BudgetLine {
  account_id: string;
  name: string;
  path: string;
  depth: number;
  type: AccountType;
  /** Budgeted directly on this account. */
  own: Minor[];
  /** This account plus every descendant — what a parent row shows. */
  budgeted: Minor[];
  /** Unspent (or overspent) budget carried in from the previous period. */
  carried: Minor[];
  /** `budgeted + carried` — what may actually be spent. */
  available: Minor[];
  actual: Minor[];
  /** `available - actual`. Negative means over budget. */
  variance: Minor[];
  /** Share of `available` used, 0–1. `null` when nothing was budgeted. */
  used: Array<number | null>;
  rollover: boolean;
  children: BudgetLine[];
}

export interface BudgetGrid {
  periods: BudgetPeriodSpan[];
  lines: BudgetLine[];
  /** Column totals across every top-level line. */
  budgeted: Minor[];
  carried: Minor[];
  available: Minor[];
  actual: Minor[];
  variance: Minor[];
}

export interface BuildGridInput {
  accounts: readonly BudgetAccount[];
  periods: readonly BudgetPeriodSpan[];
  amounts: BudgetAmounts;
  actuals: ReadonlyMap<string, readonly Minor[]>;
  rollover?: ReadonlySet<string>;
  /** Which side of the ledger the budget covers. */
  kind?: 'expense' | 'income';
}

/**
 * Build the whole grid: hierarchy, roll-ups, rollover carry and variance.
 *
 * **Rollover carries signed.** An overspend is carried as a negative just as an
 * underspend is carried as a positive — a budget that forgave overspending
 * every month would be a budget that cannot be missed, and the user would find
 * out at the end of the year instead of at the end of the month.
 */
export function buildBudgetGrid(input: BuildGridInput): BudgetGrid {
  const { periods, amounts, actuals } = input;
  const rollover = input.rollover ?? new Set<string>();
  const kind = input.kind ?? 'expense';
  const wantedType: AccountType = kind === 'expense' ? 'EXPENSE' : 'INCOME';

  const relevant = input.accounts.filter((a) => a.type === wantedType);
  const byId = new Map(relevant.map((a) => [a.id, a]));
  const children = new Map<string, BudgetAccount[]>();
  const roots: BudgetAccount[] = [];
  for (const a of relevant) {
    const parent = a.parent_id ? byId.get(a.parent_id) : undefined;
    if (parent && parent.id !== a.id) {
      const list = children.get(parent.id);
      if (list) list.push(a);
      else children.set(parent.id, [a]);
    } else {
      roots.push(a);
    }
  }

  const n = periods.length;
  const zeros = (): Minor[] => emptyRow(n);

  const build = (account: BudgetAccount, depth: number, prefix: string): BudgetLine => {
    const path = prefix ? `${prefix}:${account.name}` : account.name;
    const kids = (children.get(account.id) ?? [])
      .map((c) => build(c, depth + 1, path))
      .sort((a, b) => a.name.localeCompare(b.name));

    const own = [...(amounts.get(account.id) ?? zeros())].slice(0, n);
    while (own.length < n) own.push(0);

    const budgeted = [...own];
    const actual = [...(actuals.get(account.id) ?? zeros())].slice(0, n);
    while (actual.length < n) actual.push(0);

    for (const kid of kids) {
      for (let i = 0; i < n; i++) {
        budgeted[i] = (budgeted[i] as number) + (kid.budgeted[i] as number);
        actual[i] = (actual[i] as number) + (kid.actual[i] as number);
      }
    }

    const carries = rollover.has(account.id);
    const carried = zeros();
    const available = zeros();
    const variance = zeros();
    const used: Array<number | null> = new Array<number | null>(n).fill(null);

    for (let i = 0; i < n; i++) {
      carried[i] = carries && i > 0 ? (variance[i - 1] as number) : 0;
      available[i] = (budgeted[i] as number) + (carried[i] as number);
      variance[i] = (available[i] as number) - (actual[i] as number);
      used[i] = available[i] === 0 ? null : (actual[i] as number) / (available[i] as number);
    }

    return {
      account_id: account.id,
      name: account.name,
      path,
      depth,
      type: account.type,
      own,
      budgeted,
      carried,
      available,
      actual,
      variance,
      used,
      rollover: carries,
      children: kids,
    };
  };

  const lines = roots
    .map((r) => build(r, 0, ''))
    .sort((a, b) => a.name.localeCompare(b.name));

  const totalOf = (pick: (line: BudgetLine) => readonly Minor[]): Minor[] => {
    const out = emptyRow(n);
    for (const line of lines) {
      const values = pick(line);
      for (let i = 0; i < n; i++) out[i] = (out[i] as number) + (values[i] as number);
    }
    return out;
  };

  return {
    periods: [...periods],
    lines,
    budgeted: totalOf((l) => l.budgeted),
    carried: totalOf((l) => l.carried),
    available: totalOf((l) => l.available),
    actual: totalOf((l) => l.actual),
    variance: totalOf((l) => l.variance),
  };
}

/** Depth-first flatten, parents before children — the table's row order. */
export function flattenBudgetLines(lines: readonly BudgetLine[]): BudgetLine[] {
  const out: BudgetLine[] = [];
  const walk = (line: BudgetLine): void => {
    out.push(line);
    for (const child of line.children) walk(child);
  };
  for (const line of lines) walk(line);
  return out;
}

// ---------------------------------------------------------------------------
// Burn-down
// ---------------------------------------------------------------------------

export interface BurnDown {
  period: BudgetPeriodSpan;
  available: Minor;
  actual: Minor;
  remaining: Minor;
  daysTotal: number;
  daysElapsed: number;
  daysRemaining: number;
  /** Straight-line spend the period is "meant" to have reached by `today`. */
  expected: Minor;
  /** `actual - expected`. Positive means spending faster than the period allows. */
  pace: Minor;
  /**
   * What may be spent per remaining day and still land on budget. `null` once
   * the period is over, or when it is already overspent — there is no daily
   * allowance that fixes a budget already gone.
   */
  dailyAllowance: Minor | null;
}

/**
 * Where a period stands today, against a straight line through it.
 *
 * The straight line is a yardstick, not a prediction: nobody spends their rent
 * evenly across the month. It is here so "60% spent on day 10" reads as the
 * warning it is, and the report says `expected` rather than `should`.
 */
export function burnDown(
  period: BudgetPeriodSpan,
  available: Minor,
  actual: Minor,
  today: IsoDate,
): BurnDown {
  const daysTotal = daysBetween(period.start, period.end) + 1;
  const rawElapsed = daysBetween(period.start, today) + 1;
  const daysElapsed = Math.min(Math.max(rawElapsed, 0), daysTotal);
  const daysRemaining = Math.max(daysTotal - daysElapsed, 0);

  const expected = daysTotal > 0 ? Math.round((available * daysElapsed) / daysTotal) : 0;
  const remaining = available - actual;

  return {
    period,
    available,
    actual,
    remaining,
    daysTotal,
    daysElapsed,
    daysRemaining,
    expected,
    pace: actual - expected,
    dailyAllowance:
      daysRemaining > 0 && remaining > 0 ? Math.floor(remaining / daysRemaining) : null,
  };
}

// ---------------------------------------------------------------------------
// Starter budget
// ---------------------------------------------------------------------------

export interface StarterLine {
  account_id: string;
  name: string;
  path: string;
  /** Mean monthly spend over the window. */
  monthly: Minor;
}

/**
 * A first budget, proposed from what the ledger says the last year cost.
 *
 * Proposed at the **top group** level (`Expenses:Food`, not
 * `Expenses:Food:Groceries`): a starting budget with forty leaf categories is a
 * spreadsheet nobody fills in, and the leaves can be split out later.
 */
export function starterBudget(
  rows: readonly ReportRow[],
  accounts: readonly BudgetAccount[],
  months: readonly MonthKey[],
  amountOf: AmountSelector,
  options: { kind?: 'expense' | 'income'; minimum?: Minor } = {},
): StarterLine[] {
  const kind = options.kind ?? 'expense';
  const minimum = options.minimum ?? 0;
  const type: AccountType = kind === 'expense' ? 'EXPENSE' : 'INCOME';

  const byId = new Map(accounts.map((a) => [a.id, a]));
  const averages = trailingAverages(rows, months, amountOf, kind);

  const grouped = new Map<string, number>();
  for (const [id, mean] of averages) {
    const group = topGroupOf(id, byId, type);
    if (!group) continue;
    grouped.set(group, (grouped.get(group) ?? 0) + mean);
  }

  const names = pathIndex(accounts);
  return [...grouped.entries()]
    .filter(([, mean]) => Math.abs(mean) >= minimum && mean !== 0)
    .map(([id, mean]) => ({
      account_id: id,
      name: byId.get(id)?.name ?? id,
      path: names.get(id) ?? byId.get(id)?.name ?? id,
      monthly: Math.round(mean),
    }))
    .sort((a, b) => b.monthly - a.monthly);
}

/**
 * The category an account reports under: the child of its own type's root.
 *
 * GnuCash hangs everything below one `Expenses` account, so the highest ancestor
 * is always "Expenses" and grouping by it gives one row. One level below that is
 * the level people actually think in — Food, Home, Transport.
 */
export function topGroupOf(
  accountId: string,
  byId: ReadonlyMap<string, BudgetAccount>,
  type: AccountType,
): string | null {
  const start = byId.get(accountId);
  if (!start || start.type !== type) return null;

  const chain: BudgetAccount[] = [start];
  const seen = new Set<string>([start.id]);
  let current = start;
  for (;;) {
    const parent = current.parent_id ? byId.get(current.parent_id) : undefined;
    if (!parent || parent.type !== type || seen.has(parent.id)) break;
    seen.add(parent.id);
    chain.push(parent);
    current = parent;
  }
  return (chain[chain.length - 2] ?? chain[chain.length - 1])?.id ?? null;
}

/** Account id → colon-joined path, for labels. */
export function pathIndex(accounts: readonly BudgetAccount[]): Map<string, string> {
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const out = new Map<string, string>();
  for (const account of accounts) {
    const parts: string[] = [];
    const seen = new Set<string>();
    let current: BudgetAccount | undefined = account;
    while (current && !seen.has(current.id)) {
      seen.add(current.id);
      parts.unshift(current.name);
      current = current.parent_id ? byId.get(current.parent_id) : undefined;
    }
    out.set(account.id, parts.join(':'));
  }
  return out;
}

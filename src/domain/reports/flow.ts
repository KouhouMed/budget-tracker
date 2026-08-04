/**
 * Flow reports: what came in, what went out, and where it went.
 *
 * Sign convention throughout: **income and expense are reported as positive
 * magnitudes.** Stored signs are raw double-entry (income is a credit, so
 * negative; expense is a debit, so positive), which is correct for the ledger
 * and unreadable on a chart. Every function here flips once, at the edge, and
 * says so — so no caller has to guess whether a number has been flipped yet.
 */

import { signFactor } from '../accounts';
import { monthRange, type MonthKey } from '../dates';
import type { AccountType, Minor } from '../types';
import type { AmountSelector, ReportRow } from './types';
import { monthsSpanned } from './position';

const isIncome = (type: AccountType): boolean => type === 'INCOME';
const isExpense = (type: AccountType): boolean => type === 'EXPENSE';

/** Positive magnitude of a flow row. Income and expense both come out ≥ 0. */
function magnitude(row: ReportRow, amountOf: AmountSelector): Minor {
  return amountOf(row) * signFactor(row.account_type);
}

// ---------------------------------------------------------------------------
// Income vs expense per period
// ---------------------------------------------------------------------------

export interface PeriodFlow {
  period: MonthKey;
  income: Minor;
  expense: Minor;
  /** `income - expense`. Negative means the period spent more than it earned. */
  net: Minor;
}

/**
 * Income and expense per month.
 *
 * Months with no activity are still emitted, at zero: a bar chart that silently
 * skips an empty month compresses time and makes a gap look like a busy period.
 */
export function incomeExpenseByPeriod(
  rows: readonly ReportRow[],
  amountOf: AmountSelector,
  months: readonly MonthKey[] = monthsSpanned(rows),
): PeriodFlow[] {
  const income = new Map<MonthKey, number>();
  const expense = new Map<MonthKey, number>();

  for (const row of rows) {
    const value = magnitude(row, amountOf);
    if (value === 0) continue;
    if (isIncome(row.account_type)) income.set(row.month, (income.get(row.month) ?? 0) + value);
    else if (isExpense(row.account_type)) {
      expense.set(row.month, (expense.get(row.month) ?? 0) + value);
    }
  }

  return months.map((period) => {
    const inflow = income.get(period) ?? 0;
    const outflow = expense.get(period) ?? 0;
    return { period, income: inflow, expense: outflow, net: inflow - outflow };
  });
}

// ---------------------------------------------------------------------------
// Savings rate
// ---------------------------------------------------------------------------

export interface SavingsPoint extends PeriodFlow {
  /**
   * Share of income not spent, 0–1. `null` when there was no income — a rate
   * with a zero denominator is undefined, not zero, and plotting it as zero
   * would draw a cliff in every month between jobs.
   */
  rate: number | null;
}

export function savingsRate(
  rows: readonly ReportRow[],
  amountOf: AmountSelector,
  months?: readonly MonthKey[],
): SavingsPoint[] {
  return incomeExpenseByPeriod(rows, amountOf, months).map((flow) => ({
    ...flow,
    rate: flow.income > 0 ? flow.net / flow.income : null,
  }));
}

/** Savings rate over the whole set, which is not the mean of the monthly rates. */
export function overallSavingsRate(points: readonly SavingsPoint[]): number | null {
  let income = 0;
  let net = 0;
  for (const p of points) {
    income += p.income;
    net += p.net;
  }
  return income > 0 ? net / income : null;
}

// ---------------------------------------------------------------------------
// Category breakdown
// ---------------------------------------------------------------------------

export interface CategorySlice {
  account_id: string;
  name: string;
  path: string;
  depth: number;
  /** Positive magnitude. */
  amount: Minor;
  /** Share of the section total, 0–1. */
  share: number;
  children: CategorySlice[];
}

export interface CategoryBreakdown {
  total: Minor;
  /** Hierarchical — what a treemap and a sunburst both need. */
  tree: CategorySlice[];
  /** Leaves only, largest first — what a pie and a ranked bar need. */
  leaves: CategorySlice[];
}

export interface CategoryAccount {
  id: string;
  parent_id: string | null;
  name: string;
  type: AccountType;
}

/**
 * Spend (or income) per category, hierarchical and flat from the same fold.
 *
 * Treemap, sunburst and pie are three drawings of one number set; computing it
 * once means switching between them cannot change the figures.
 */
export function categoryBreakdown(
  rows: readonly ReportRow[],
  accounts: readonly CategoryAccount[],
  amountOf: AmountSelector,
  kind: 'expense' | 'income' = 'expense',
): CategoryBreakdown {
  const keep = kind === 'expense' ? isExpense : isIncome;

  const own = new Map<string, number>();
  for (const row of rows) {
    if (!keep(row.account_type)) continue;
    const value = magnitude(row, amountOf);
    if (value === 0) continue;
    own.set(row.account_id, (own.get(row.account_id) ?? 0) + value);
  }

  const relevant = accounts.filter((a) => keep(a.type));
  const byId = new Map(relevant.map((a) => [a.id, a]));
  const children = new Map<string, CategoryAccount[]>();
  const roots: CategoryAccount[] = [];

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

  const leaves: CategorySlice[] = [];

  const build = (account: CategoryAccount, depth: number, prefix: string): CategorySlice => {
    const path = prefix ? `${prefix}:${account.name}` : account.name;
    const kids = (children.get(account.id) ?? []).map((c) => build(c, depth + 1, path));
    const ownAmount = own.get(account.id) ?? 0;
    const amount = kids.reduce((sum, k) => sum + k.amount, ownAmount);

    const slice: CategorySlice = {
      account_id: account.id,
      name: account.name,
      path,
      depth,
      amount,
      share: 0,
      children: kids.filter((k) => k.amount !== 0).sort((a, b) => b.amount - a.amount),
    };

    // A parent that also holds its own splits contributes a leaf of its own, so
    // the leaf figures still add up to the tree total.
    if (kids.length === 0) {
      if (ownAmount !== 0) leaves.push({ ...slice, amount: ownAmount });
    } else if (ownAmount !== 0) {
      leaves.push({ ...slice, name: `${account.name} (direct)`, amount: ownAmount, children: [] });
    }

    return slice;
  };

  const tree = roots
    .map((r) => build(r, 0, ''))
    .filter((n) => n.amount !== 0)
    .sort((a, b) => b.amount - a.amount);

  const total = tree.reduce((sum, n) => sum + n.amount, 0);

  const withShare = (nodes: CategorySlice[]): CategorySlice[] =>
    nodes.map((n) => ({
      ...n,
      share: total === 0 ? 0 : n.amount / total,
      children: withShare(n.children),
    }));

  return {
    total,
    tree: withShare(tree),
    leaves: leaves
      .map((l) => ({ ...l, share: total === 0 ? 0 : l.amount / total }))
      .sort((a, b) => b.amount - a.amount),
  };
}

// ---------------------------------------------------------------------------
// Category trend
// ---------------------------------------------------------------------------

export interface CategoryTrendSeries {
  account_id: string;
  name: string;
  total: Minor;
  /** One value per month in `months`, in order. */
  values: Minor[];
}

export interface CategoryTrend {
  months: MonthKey[];
  series: CategoryTrendSeries[];
  /** Everything outside the top N, folded together. `null` when nothing was. */
  other: CategoryTrendSeries | null;
}

/**
 * Monthly spend per category, for the stacked area chart.
 *
 * Only the top `limit` categories get their own band; the rest fold into
 * "Other". A stacked area with forty bands is a colour wheel, not a chart.
 */
export function categoryTrend(
  rows: readonly ReportRow[],
  amountOf: AmountSelector,
  options: {
    months?: readonly MonthKey[];
    limit?: number;
    kind?: 'expense' | 'income';
    nameOf?: (row: ReportRow) => string;
  } = {},
): CategoryTrend {
  const months = options.months ?? monthsSpanned(rows);
  const limit = options.limit ?? 8;
  const keep = (options.kind ?? 'expense') === 'expense' ? isExpense : isIncome;
  const nameOf = options.nameOf ?? ((row: ReportRow) => row.account_name);

  const monthIndex = new Map(months.map((m, i) => [m, i]));
  const totals = new Map<string, number>();
  const names = new Map<string, string>();
  const byAccount = new Map<string, number[]>();

  for (const row of rows) {
    if (!keep(row.account_type)) continue;
    const index = monthIndex.get(row.month);
    if (index === undefined) continue;
    const value = magnitude(row, amountOf);
    if (value === 0) continue;

    names.set(row.account_id, nameOf(row));
    totals.set(row.account_id, (totals.get(row.account_id) ?? 0) + value);

    let series = byAccount.get(row.account_id);
    if (!series) {
      series = new Array<number>(months.length).fill(0);
      byAccount.set(row.account_id, series);
    }
    series[index] = (series[index] as number) + value;
  }

  const ranked = [...totals.entries()].sort((a, b) => b[1] - a[1]);
  const top = ranked.slice(0, limit);
  const rest = ranked.slice(limit);

  const series: CategoryTrendSeries[] = top.map(([id, total]) => ({
    account_id: id,
    name: names.get(id) ?? id,
    total,
    values: byAccount.get(id) ?? new Array<number>(months.length).fill(0),
  }));

  let other: CategoryTrendSeries | null = null;
  if (rest.length > 0) {
    const values = new Array<number>(months.length).fill(0);
    let total = 0;
    for (const [id, amount] of rest) {
      total += amount;
      const source = byAccount.get(id) ?? [];
      for (let i = 0; i < values.length; i++) {
        values[i] = (values[i] as number) + (source[i] ?? 0);
      }
    }
    other = { account_id: '__other__', name: `Other (${rest.length})`, total, values };
  }

  return { months: [...months], series, other };
}

// ---------------------------------------------------------------------------
// Rankings
// ---------------------------------------------------------------------------

export interface RankedEntry {
  key: string;
  label: string;
  amount: Minor;
  count: number;
  share: number;
}

function rank(
  rows: readonly ReportRow[],
  amountOf: AmountSelector,
  keep: (row: ReportRow) => boolean,
  keyOf: (row: ReportRow) => { key: string; label: string },
  limit: number,
): RankedEntry[] {
  const totals = new Map<string, { label: string; amount: number; count: number }>();

  for (const row of rows) {
    if (!keep(row)) continue;
    const value = magnitude(row, amountOf);
    if (value === 0) continue;
    const { key, label } = keyOf(row);
    const entry = totals.get(key);
    if (entry) {
      entry.amount += value;
      entry.count += 1;
    } else {
      totals.set(key, { label, amount: value, count: 1 });
    }
  }

  let sum = 0;
  for (const entry of totals.values()) sum += entry.amount;

  return [...totals.entries()]
    .map(([key, entry]) => ({
      key,
      label: entry.label,
      amount: entry.amount,
      count: entry.count,
      share: sum === 0 ? 0 : entry.amount / sum,
    }))
    .sort((a, b) => b.amount - a.amount)
    .slice(0, limit);
}

/** Biggest payees by spend. Falls back to the description when unset. */
export function topPayees(
  rows: readonly ReportRow[],
  amountOf: AmountSelector,
  limit = 15,
): RankedEntry[] {
  return rank(
    rows,
    amountOf,
    (row) => isExpense(row.account_type),
    (row) => ({ key: row.payee_id ?? `desc:${row.payee}`, label: row.payee }),
    limit,
  );
}

export function topCategories(
  rows: readonly ReportRow[],
  amountOf: AmountSelector,
  limit = 15,
  kind: 'expense' | 'income' = 'expense',
): RankedEntry[] {
  const keep = kind === 'expense' ? isExpense : isIncome;
  return rank(
    rows,
    amountOf,
    (row) => keep(row.account_type),
    (row) => ({ key: row.account_id, label: row.account_name }),
    limit,
  );
}

// ---------------------------------------------------------------------------
// Income statement
// ---------------------------------------------------------------------------

export interface IncomeStatementRow {
  account_id: string;
  name: string;
  path: string;
  depth: number;
  type: AccountType;
  /** One figure per period, in order. Positive magnitudes. */
  values: Minor[];
  total: Minor;
  children: IncomeStatementRow[];
}

export interface IncomeStatement {
  periods: MonthKey[];
  income: IncomeStatementRow[];
  expenses: IncomeStatementRow[];
  incomeTotals: Minor[];
  expenseTotals: Minor[];
  netTotals: Minor[];
  incomeTotal: Minor;
  expenseTotal: Minor;
  netTotal: Minor;
}

/** A hierarchical P&L: category rows down, periods across, totals on both. */
export function incomeStatement(
  rows: readonly ReportRow[],
  accounts: readonly CategoryAccount[],
  amountOf: AmountSelector,
  periods: readonly MonthKey[] = monthsSpanned(rows),
): IncomeStatement {
  const periodIndex = new Map(periods.map((p, i) => [p, i]));
  const own = new Map<string, number[]>();

  for (const row of rows) {
    if (!isIncome(row.account_type) && !isExpense(row.account_type)) continue;
    const index = periodIndex.get(row.month);
    if (index === undefined) continue;
    const value = magnitude(row, amountOf);
    if (value === 0) continue;
    let series = own.get(row.account_id);
    if (!series) {
      series = new Array<number>(periods.length).fill(0);
      own.set(row.account_id, series);
    }
    series[index] = (series[index] as number) + value;
  }

  const buildSide = (keep: (type: AccountType) => boolean): IncomeStatementRow[] => {
    const relevant = accounts.filter((a) => keep(a.type));
    const byId = new Map(relevant.map((a) => [a.id, a]));
    const children = new Map<string, CategoryAccount[]>();
    const roots: CategoryAccount[] = [];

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

    const build = (account: CategoryAccount, depth: number, prefix: string): IncomeStatementRow => {
      const path = prefix ? `${prefix}:${account.name}` : account.name;
      const kids = (children.get(account.id) ?? []).map((c) => build(c, depth + 1, path));
      const values = [...(own.get(account.id) ?? new Array<number>(periods.length).fill(0))];
      for (const kid of kids) {
        for (let i = 0; i < values.length; i++) {
          values[i] = (values[i] as number) + (kid.values[i] as number);
        }
      }
      return {
        account_id: account.id,
        name: account.name,
        path,
        depth,
        type: account.type,
        values,
        total: values.reduce((s, v) => s + v, 0),
        children: kids.filter((k) => k.total !== 0).sort((a, b) => b.total - a.total),
      };
    };

    return roots
      .map((r) => build(r, 0, ''))
      .filter((r) => r.total !== 0)
      .sort((a, b) => b.total - a.total);
  };

  const income = buildSide(isIncome);
  const expenses = buildSide(isExpense);

  const totalsOf = (side: readonly IncomeStatementRow[]): Minor[] =>
    periods.map((_, i) => side.reduce((sum, r) => sum + (r.values[i] as number), 0));

  const incomeTotals = totalsOf(income);
  const expenseTotals = totalsOf(expenses);
  const netTotals = periods.map((_, i) => (incomeTotals[i] as number) - (expenseTotals[i] as number));

  return {
    periods: [...periods],
    income,
    expenses,
    incomeTotals,
    expenseTotals,
    netTotals,
    incomeTotal: incomeTotals.reduce((s, v) => s + v, 0),
    expenseTotal: expenseTotals.reduce((s, v) => s + v, 0),
    netTotal: netTotals.reduce((s, v) => s + v, 0),
  };
}

/** Depth-first flatten of a P&L side. */
export function flattenIncomeStatement(
  rows: readonly IncomeStatementRow[],
): IncomeStatementRow[] {
  const out: IncomeStatementRow[] = [];
  const walk = (row: IncomeStatementRow): void => {
    out.push(row);
    for (const child of row.children) walk(child);
  };
  for (const row of rows) walk(row);
  return out;
}

// ---------------------------------------------------------------------------
// Cash-flow Sankey
// ---------------------------------------------------------------------------

export interface SankeyNode {
  id: string;
  label: string;
  /** 0 = income sources, 1 = the pool, 2 = top-level categories, 3 = leaves. */
  column: number;
  value: Minor;
}

export interface SankeyLink {
  source: string;
  target: string;
  value: Minor;
}

export interface SankeyData {
  nodes: SankeyNode[];
  links: SankeyLink[];
  income: Minor;
  expense: Minor;
  /** Income not accounted for by any expense — what was saved. */
  saved: Minor;
}

/**
 * Income → the pool → top-level categories → leaves.
 *
 * A middle "pool" node is what makes the diagram honest: money is fungible, and
 * drawing a link from a specific salary to a specific grocery bill would claim
 * a traceability the ledger does not have. Everything left over flows to a
 * `Saved` node, so the two sides balance and the diagram cannot silently lose
 * money.
 */
export function cashFlowSankey(
  rows: readonly ReportRow[],
  accounts: readonly CategoryAccount[],
  amountOf: AmountSelector,
  options: { maxSources?: number; maxLeaves?: number } = {},
): SankeyData {
  const maxSources = options.maxSources ?? 6;
  const maxLeaves = options.maxLeaves ?? 4;

  const byId = new Map(accounts.map((a) => [a.id, a]));
  /** Walk up to the highest ancestor of the same type. */
  const topLevelOf = (accountId: string): CategoryAccount | undefined => {
    let current = byId.get(accountId);
    if (!current) return undefined;
    const seen = new Set<string>();
    while (current.parent_id && !seen.has(current.id)) {
      seen.add(current.id);
      const parent = byId.get(current.parent_id);
      if (!parent || parent.type !== current.type) break;
      current = parent;
    }
    return current;
  };

  const incomeByAccount = new Map<string, number>();
  const expenseByTop = new Map<string, number>();
  const expenseByLeaf = new Map<string, { top: string; amount: number }>();
  const labels = new Map<string, string>();

  for (const row of rows) {
    const value = magnitude(row, amountOf);
    if (value <= 0) continue;

    if (isIncome(row.account_type)) {
      const top = topLevelOf(row.account_id);
      const key = top?.id ?? row.account_id;
      labels.set(key, top?.name ?? row.account_name);
      incomeByAccount.set(key, (incomeByAccount.get(key) ?? 0) + value);
      continue;
    }

    if (!isExpense(row.account_type)) continue;

    const top = topLevelOf(row.account_id);
    const topKey = top?.id ?? row.account_id;
    labels.set(topKey, top?.name ?? row.account_name);
    expenseByTop.set(topKey, (expenseByTop.get(topKey) ?? 0) + value);

    if (row.account_id !== topKey) {
      labels.set(row.account_id, row.account_name.split(':').pop() ?? row.account_name);
      const leaf = expenseByLeaf.get(row.account_id);
      if (leaf) leaf.amount += value;
      else expenseByLeaf.set(row.account_id, { top: topKey, amount: value });
    }
  }

  const nodes: SankeyNode[] = [];
  const links: SankeyLink[] = [];
  const POOL = '__pool__';

  let income = 0;
  const sources = [...incomeByAccount.entries()].sort((a, b) => b[1] - a[1]);
  const keptSources = sources.slice(0, maxSources);
  const otherSources = sources.slice(maxSources);

  for (const [id, amount] of keptSources) {
    nodes.push({ id: `in:${id}`, label: labels.get(id) ?? id, column: 0, value: amount });
    links.push({ source: `in:${id}`, target: POOL, value: amount });
    income += amount;
  }
  if (otherSources.length > 0) {
    const amount = otherSources.reduce((s, [, v]) => s + v, 0);
    nodes.push({ id: 'in:__other__', label: `Other income (${otherSources.length})`, column: 0, value: amount });
    links.push({ source: 'in:__other__', target: POOL, value: amount });
    income += amount;
  }

  let expense = 0;
  const tops = [...expenseByTop.entries()].sort((a, b) => b[1] - a[1]);
  for (const [id, amount] of tops) {
    const nodeId = `top:${id}`;
    nodes.push({ id: nodeId, label: labels.get(id) ?? id, column: 2, value: amount });
    links.push({ source: POOL, target: nodeId, value: amount });
    expense += amount;

    const leaves = [...expenseByLeaf.entries()]
      .filter(([, leaf]) => leaf.top === id)
      .sort((a, b) => b[1].amount - a[1].amount);
    const kept = leaves.slice(0, maxLeaves);
    const rest = leaves.slice(maxLeaves);

    for (const [leafId, leaf] of kept) {
      nodes.push({
        id: `leaf:${leafId}`,
        label: labels.get(leafId) ?? leafId,
        column: 3,
        value: leaf.amount,
      });
      links.push({ source: nodeId, target: `leaf:${leafId}`, value: leaf.amount });
    }
    if (rest.length > 0) {
      const amountRest = rest.reduce((s, [, l]) => s + l.amount, 0);
      nodes.push({
        id: `leaf:${id}:__other__`,
        label: `Other (${rest.length})`,
        column: 3,
        value: amountRest,
      });
      links.push({ source: nodeId, target: `leaf:${id}:__other__`, value: amountRest });
    }
  }

  const saved = income - expense;
  if (saved > 0) {
    nodes.push({ id: 'saved', label: 'Saved', column: 2, value: saved });
    links.push({ source: POOL, target: 'saved', value: saved });
  }

  nodes.push({ id: POOL, label: 'Money in', column: 1, value: Math.max(income, expense) });

  return { nodes, links, income, expense, saved };
}

// ---------------------------------------------------------------------------
// Comparison
// ---------------------------------------------------------------------------

export interface ComparisonEntry {
  account_id: string;
  name: string;
  current: Minor;
  previous: Minor;
  delta: Minor;
  /** Fractional change. `null` when the previous period was zero. */
  percent: number | null;
}

export interface Comparison {
  label: string;
  currentPeriods: MonthKey[];
  previousPeriods: MonthKey[];
  entries: ComparisonEntry[];
  currentTotal: Minor;
  previousTotal: Minor;
  delta: Minor;
  percent: number | null;
}

/**
 * Two period sets, category by category, with deltas.
 *
 * Categories present in only one of the two still appear, at zero on the other
 * side — a category that started or stopped is exactly the change worth seeing.
 */
export function comparePeriods(
  rows: readonly ReportRow[],
  amountOf: AmountSelector,
  currentPeriods: readonly MonthKey[],
  previousPeriods: readonly MonthKey[],
  options: { label?: string; kind?: 'expense' | 'income' } = {},
): Comparison {
  const keep = (options.kind ?? 'expense') === 'expense' ? isExpense : isIncome;
  const current = new Set(currentPeriods);
  const previous = new Set(previousPeriods);

  const totals = new Map<string, { name: string; current: number; previous: number }>();

  for (const row of rows) {
    if (!keep(row.account_type)) continue;
    const inCurrent = current.has(row.month);
    const inPrevious = previous.has(row.month);
    if (!inCurrent && !inPrevious) continue;
    const value = magnitude(row, amountOf);
    if (value === 0) continue;

    let entry = totals.get(row.account_id);
    if (!entry) {
      entry = { name: row.account_name, current: 0, previous: 0 };
      totals.set(row.account_id, entry);
    }
    if (inCurrent) entry.current += value;
    if (inPrevious) entry.previous += value;
  }

  const entries: ComparisonEntry[] = [...totals.entries()]
    .map(([account_id, entry]) => ({
      account_id,
      name: entry.name,
      current: entry.current,
      previous: entry.previous,
      delta: entry.current - entry.previous,
      percent: entry.previous === 0 ? null : (entry.current - entry.previous) / entry.previous,
    }))
    .sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));

  const currentTotal = entries.reduce((s, e) => s + e.current, 0);
  const previousTotal = entries.reduce((s, e) => s + e.previous, 0);

  return {
    label: options.label ?? '',
    currentPeriods: [...currentPeriods],
    previousPeriods: [...previousPeriods],
    entries,
    currentTotal,
    previousTotal,
    delta: currentTotal - previousTotal,
    percent: previousTotal === 0 ? null : (currentTotal - previousTotal) / previousTotal,
  };
}

/** The same months one year earlier — the year-over-year comparison. */
export function yearEarlier(months: readonly MonthKey[]): MonthKey[] {
  return months.map((m) => {
    const year = Number(m.slice(0, 4)) - 1;
    return `${String(year).padStart(4, '0')}-${m.slice(5, 7)}`;
  });
}

/** The `count` months immediately before `months` — the month-over-month one. */
export function periodBefore(months: readonly MonthKey[]): MonthKey[] {
  if (months.length === 0) return [];
  const first = months[0] as MonthKey;
  const year = Number(first.slice(0, 4));
  const month = Number(first.slice(5, 7));
  const endTotal = year * 12 + (month - 1) - 1;
  const startTotal = endTotal - (months.length - 1);
  const key = (total: number): MonthKey => {
    const y = Math.floor(total / 12);
    const m = total - y * 12 + 1;
    return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}`;
  };
  return monthRange(key(startTotal), key(endTotal));
}

// ---------------------------------------------------------------------------
// Average spend and outliers
// ---------------------------------------------------------------------------

export interface CategoryStats {
  account_id: string;
  name: string;
  /** Months with any activity. */
  months: number;
  total: Minor;
  /** Mean over the months in the window, including the empty ones. */
  mean: Minor;
  median: Minor;
  /** Population standard deviation, in minor units. */
  stdev: Minor;
  min: Minor;
  max: Minor;
  /** Months more than `threshold` standard deviations from the mean. */
  outliers: Array<{ month: MonthKey; amount: Minor; z: number }>;
}

/**
 * Per-category monthly statistics, with outlier months flagged.
 *
 * The mean divides by every month in the window, not by the months that had
 * activity: a category spent in three months out of twelve has a low monthly
 * average, and reporting it as the average of those three would overstate it
 * fourfold.
 *
 * `stdev` is the population deviation over the same window. A category with
 * fewer than three active months gets no outliers — with two points every point
 * is an outlier.
 */
export function categoryStats(
  rows: readonly ReportRow[],
  amountOf: AmountSelector,
  options: { months?: readonly MonthKey[]; threshold?: number; kind?: 'expense' | 'income' } = {},
): CategoryStats[] {
  const months = options.months ?? monthsSpanned(rows);
  const threshold = options.threshold ?? 2;
  const keep = (options.kind ?? 'expense') === 'expense' ? isExpense : isIncome;
  const monthIndex = new Map(months.map((m, i) => [m, i]));

  const series = new Map<string, { name: string; values: number[] }>();

  for (const row of rows) {
    if (!keep(row.account_type)) continue;
    const index = monthIndex.get(row.month);
    if (index === undefined) continue;
    const value = magnitude(row, amountOf);
    if (value === 0) continue;

    let entry = series.get(row.account_id);
    if (!entry) {
      entry = { name: row.account_name, values: new Array<number>(months.length).fill(0) };
      series.set(row.account_id, entry);
    }
    entry.values[index] = (entry.values[index] as number) + value;
  }

  const out: CategoryStats[] = [];

  for (const [account_id, entry] of series) {
    const values = entry.values;
    const active = values.filter((v) => v !== 0);
    const total = values.reduce((s, v) => s + v, 0);
    const mean = values.length === 0 ? 0 : total / values.length;

    const sorted = [...values].sort((a, b) => a - b);
    const mid = sorted.length >> 1;
    const median =
      sorted.length === 0
        ? 0
        : sorted.length % 2 === 1
          ? (sorted[mid] as number)
          : ((sorted[mid - 1] as number) + (sorted[mid] as number)) / 2;

    const variance =
      values.length === 0
        ? 0
        : values.reduce((s, v) => s + (v - mean) ** 2, 0) / values.length;
    const stdev = Math.sqrt(variance);

    const outliers =
      active.length >= 3 && stdev > 0
        ? values
            .map((amount, i) => ({
              month: months[i] as MonthKey,
              amount: Math.round(amount),
              z: (amount - mean) / stdev,
            }))
            .filter((p) => Math.abs(p.z) > threshold && p.amount !== 0)
        : [];

    out.push({
      account_id,
      name: entry.name,
      months: active.length,
      total: Math.round(total),
      mean: Math.round(mean),
      median: Math.round(median),
      stdev: Math.round(stdev),
      min: active.length === 0 ? 0 : Math.round(Math.min(...active)),
      max: active.length === 0 ? 0 : Math.round(Math.max(...active)),
      outliers,
    });
  }

  return out.sort((a, b) => b.total - a.total);
}

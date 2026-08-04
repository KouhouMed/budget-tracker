/**
 * Position reports: what is held, and what it was worth over time.
 *
 * Every function is a pure fold over `ReportRow[]`. Balances are cumulative by
 * construction — a net-worth point at the end of March is every row on or
 * before 31 March, not March's rows — because a balance that only summed its
 * own month would be a flow wearing a balance's name.
 */

import { isBalanceSheetType, signFactor, type AccountLike } from '../accounts';
import { monthEnd, monthRange, type MonthKey } from '../dates';
import type { AccountType, Minor } from '../types';
import type { AmountSelector, ReportRow } from './types';

/** Account types that count as an asset on a balance sheet. */
const ASSET_TYPES: ReadonlySet<AccountType> = new Set<AccountType>([
  'ASSET',
  'BANK',
  'CASH',
  'STOCK',
  'MUTUAL',
  'RECEIVABLE',
]);

/** Account types that count as a liability. */
const LIABILITY_TYPES: ReadonlySet<AccountType> = new Set<AccountType>([
  'CREDIT',
  'LIABILITY',
  'PAYABLE',
]);

export function isAssetType(type: AccountType): boolean {
  return ASSET_TYPES.has(type);
}

export function isLiabilityType(type: AccountType): boolean {
  return LIABILITY_TYPES.has(type);
}

/**
 * Types that make up net worth: what is held, minus what is owed.
 *
 * **`EQUITY` is deliberately excluded.** Equity is the accounting residual —
 * `Opening Balances` is the other leg of the entry that put the starting
 * balances into the asset accounts, not a debt to anyone. Counting it as a
 * liability (which "everything on the balance sheet that is not an asset" would
 * do) subtracts the opening balances from net worth a second time and
 * understates it by exactly their size.
 */
export function isNetWorthType(type: AccountType): boolean {
  return ASSET_TYPES.has(type) || LIABILITY_TYPES.has(type);
}

/** The months a row set spans, oldest first. Empty for no rows. */
export function monthsSpanned(rows: readonly ReportRow[]): MonthKey[] {
  if (rows.length === 0) return [];
  let first = rows[0]?.month as MonthKey;
  let last = first;
  for (const r of rows) {
    if (r.month < first) first = r.month;
    if (r.month > last) last = r.month;
  }
  return monthRange(first, last);
}

// ---------------------------------------------------------------------------
// Net worth over time
// ---------------------------------------------------------------------------

export interface NetWorthPoint {
  month: MonthKey;
  /** End-of-month cumulative total, sign-corrected so both read positive. */
  assets: Minor;
  liabilities: Minor;
  net: Minor;
}

/**
 * Cumulative assets, liabilities and net worth at the end of each month.
 *
 * Liabilities are reported as a positive magnitude (a €500 card balance is
 * `500`, not `-500`), and `net = assets - liabilities`, so the area chart reads
 * the way a person reads a balance sheet.
 */
export function netWorthSeries(
  rows: readonly ReportRow[],
  amountOf: AmountSelector,
  months: readonly MonthKey[] = monthsSpanned(rows),
): NetWorthPoint[] {
  const assetsByMonth = new Map<MonthKey, number>();
  const liabilitiesByMonth = new Map<MonthKey, number>();

  for (const row of rows) {
    if (!isNetWorthType(row.account_type)) continue;
    const amount = amountOf(row);
    if (amount === 0) continue;
    const bucket = isAssetType(row.account_type) ? assetsByMonth : liabilitiesByMonth;
    bucket.set(row.month, (bucket.get(row.month) ?? 0) + amount);
  }

  const out: NetWorthPoint[] = [];
  let assets = 0;
  let liabilities = 0;

  for (const month of months) {
    assets += assetsByMonth.get(month) ?? 0;
    // Liabilities are stored credit-normal (negative); flip so the series is a
    // magnitude the chart can stack.
    liabilities += -(liabilitiesByMonth.get(month) ?? 0);
    out.push({ month, assets, liabilities, net: assets - liabilities });
  }

  return out;
}

// ---------------------------------------------------------------------------
// Balance sheet
// ---------------------------------------------------------------------------

export interface BalanceSheetNode {
  account_id: string;
  name: string;
  /** Full path, for a flat export. */
  path: string;
  type: AccountType;
  depth: number;
  /** This account's own splits. */
  own: Minor;
  /** This account plus every descendant. */
  total: Minor;
  children: BalanceSheetNode[];
}

export interface BalanceSheetSection {
  key: 'assets' | 'liabilities' | 'equity';
  label: string;
  total: Minor;
  nodes: BalanceSheetNode[];
}

export interface BalanceSheet {
  asOf: string;
  sections: BalanceSheetSection[];
  assets: Minor;
  liabilities: Minor;
  equity: Minor;
  net: Minor;
}

export interface BalanceSheetAccount extends AccountLike {
  commodity: string;
  type: AccountType;
}

/**
 * A point-in-time balance sheet, hierarchical.
 *
 * Rows dated after `asOf` are excluded here rather than by the caller's filter,
 * because a balance sheet's date is not the same thing as a report filter's
 * range: "net worth on 31 December" needs every row from the beginning of the
 * ledger, not December's.
 */
export function balanceSheet(
  rows: readonly ReportRow[],
  accounts: readonly BalanceSheetAccount[],
  amountOf: AmountSelector,
  asOf: string,
): BalanceSheet {
  const own = new Map<string, number>();
  for (const row of rows) {
    if (row.date > asOf) continue;
    if (!isBalanceSheetType(row.account_type)) continue;
    const amount = amountOf(row);
    if (amount === 0) continue;
    own.set(row.account_id, (own.get(row.account_id) ?? 0) + amount);
  }

  const relevant = accounts.filter((a) => isBalanceSheetType(a.type));
  const byId = new Map(relevant.map((a) => [a.id, a]));
  const children = new Map<string, BalanceSheetAccount[]>();
  const roots: BalanceSheetAccount[] = [];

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

  const build = (account: BalanceSheetAccount, depth: number, prefix: string): BalanceSheetNode => {
    const path = prefix ? `${prefix}:${account.name}` : account.name;
    const kids = (children.get(account.id) ?? [])
      .map((c) => build(c, depth + 1, path))
      .sort((a, b) => a.name.localeCompare(b.name));

    // Sign-corrected so a liability and an asset both read as a positive
    // holding; the section they sit in says which side of the sheet they are.
    const ownAmount = (own.get(account.id) ?? 0) * signFactor(account.type);
    const total = kids.reduce((sum, k) => sum + k.total, ownAmount);

    return {
      account_id: account.id,
      name: account.name,
      path,
      type: account.type,
      depth,
      own: ownAmount,
      total,
      children: kids,
    };
  };

  const tree = roots.map((r) => build(r, 0, '')).sort((a, b) => a.name.localeCompare(b.name));

  // A node belongs to the section its own type names; a placeholder parent
  // appears in whichever sections its descendants carry balances in.
  const section = (
    key: BalanceSheetSection['key'],
    label: string,
    keep: (type: AccountType) => boolean,
  ): BalanceSheetSection => {
    const nodes = pruneTo(tree, keep);
    return { key, label, total: nodes.reduce((s, n) => s + n.total, 0), nodes };
  };

  const sections = [
    section('assets', 'Assets', isAssetType),
    section('liabilities', 'Liabilities', isLiabilityType),
    section('equity', 'Equity', (t) => t === 'EQUITY'),
  ];

  const assets = sections[0]?.total ?? 0;
  const liabilities = sections[1]?.total ?? 0;
  const equity = sections[2]?.total ?? 0;

  return { asOf, sections, assets, liabilities, equity, net: assets - liabilities };
}

/**
 * Keep only the branches that reach an account of a wanted type, so the Assets
 * section does not carry an empty copy of the Liabilities tree.
 */
function pruneTo(
  nodes: readonly BalanceSheetNode[],
  keep: (type: AccountType) => boolean,
): BalanceSheetNode[] {
  const out: BalanceSheetNode[] = [];
  for (const node of nodes) {
    const children = pruneTo(node.children, keep);
    const self = keep(node.type);
    if (!self && children.length === 0) continue;
    const own = self ? node.own : 0;
    out.push({
      ...node,
      own,
      children,
      total: children.reduce((s, c) => s + c.total, own),
    });
  }
  return out;
}

/** Depth-first flatten, parents before children — the export and table order. */
export function flattenBalanceSheet(nodes: readonly BalanceSheetNode[]): BalanceSheetNode[] {
  const out: BalanceSheetNode[] = [];
  const walk = (node: BalanceSheetNode): void => {
    out.push(node);
    for (const child of node.children) walk(child);
  };
  for (const node of nodes) walk(node);
  return out;
}

// ---------------------------------------------------------------------------
// Account balance history
// ---------------------------------------------------------------------------

export interface BalanceHistoryPoint {
  month: MonthKey;
  /** Account id → cumulative end-of-month balance, sign-corrected. */
  balances: Map<string, Minor>;
}

export interface BalanceHistory {
  accountIds: string[];
  points: BalanceHistoryPoint[];
}

/**
 * Cumulative end-of-month balance for each of `accountIds`.
 *
 * Accounts with no activity still get a point in every month, so a multi-line
 * chart has continuous lines rather than lines that vanish in quiet months.
 */
export function accountBalanceHistory(
  rows: readonly ReportRow[],
  accountIds: readonly string[],
  amountOf: AmountSelector,
  months: readonly MonthKey[] = monthsSpanned(rows),
  signOf: (type: AccountType) => number = signFactor,
): BalanceHistory {
  const wanted = new Set(accountIds);
  const byMonth = new Map<MonthKey, Map<string, number>>();

  for (const row of rows) {
    if (!wanted.has(row.account_id)) continue;
    const amount = amountOf(row) * signOf(row.account_type);
    if (amount === 0) continue;
    let bucket = byMonth.get(row.month);
    if (!bucket) {
      bucket = new Map<string, number>();
      byMonth.set(row.month, bucket);
    }
    bucket.set(row.account_id, (bucket.get(row.account_id) ?? 0) + amount);
  }

  const running = new Map<string, number>(accountIds.map((id) => [id, 0]));
  const points: BalanceHistoryPoint[] = [];

  for (const month of months) {
    const delta = byMonth.get(month);
    if (delta) {
      for (const [id, amount] of delta) running.set(id, (running.get(id) ?? 0) + amount);
    }
    points.push({ month, balances: new Map(running) });
  }

  return { accountIds: [...accountIds], points };
}

// ---------------------------------------------------------------------------
// Currency exposure
// ---------------------------------------------------------------------------

export interface CurrencyExposurePoint {
  month: MonthKey;
  /** Commodity code → end-of-month asset holding, stated in the base currency. */
  byCommodity: Map<string, Minor>;
  total: Minor;
}

export interface CurrencyExposure {
  commodities: string[];
  points: CurrencyExposurePoint[];
}

/**
 * How much of the balance sheet sits in each commodity, month by month.
 *
 * Always stated in the base currency — the whole question is "how much of my
 * money is in dirhams", and that cannot be answered in dirhams. `historical`
 * shows the exposure as it was; `current` restates it at today's rate.
 *
 * Amounts keep their **raw** double-entry sign here rather than being flipped
 * per account type: raw signs already make an asset positive and a liability
 * negative, which is precisely the net position in that commodity. Flipping
 * liabilities to a magnitude would count a euro credit card as euros held, and
 * the series would no longer total to net worth.
 */
export function currencyExposure(
  rows: readonly ReportRow[],
  amountOf: AmountSelector,
  months: readonly MonthKey[] = monthsSpanned(rows),
): CurrencyExposure {
  const codes = new Set<string>();
  const byMonth = new Map<MonthKey, Map<string, number>>();

  for (const row of rows) {
    // Same exclusion as net worth: equity is the residual, not a holding, and
    // including it would make the series total to something that is not net
    // worth.
    if (!isNetWorthType(row.account_type)) continue;
    const amount = amountOf(row);
    if (amount === 0) continue;
    codes.add(row.commodity);
    let bucket = byMonth.get(row.month);
    if (!bucket) {
      bucket = new Map<string, number>();
      byMonth.set(row.month, bucket);
    }
    bucket.set(row.commodity, (bucket.get(row.commodity) ?? 0) + amount);
  }

  const commodities = [...codes].sort();
  const running = new Map<string, number>(commodities.map((c) => [c, 0]));
  const points: CurrencyExposurePoint[] = [];

  for (const month of months) {
    const delta = byMonth.get(month);
    if (delta) {
      for (const [code, amount] of delta) running.set(code, (running.get(code) ?? 0) + amount);
    }
    let total = 0;
    for (const value of running.values()) total += value;
    points.push({ month, byCommodity: new Map(running), total });
  }

  return { commodities, points };
}

/** Last day of the month a series ends in — the balance sheet's natural `asOf`. */
export function endOfSeries(months: readonly MonthKey[]): string | null {
  const last = months[months.length - 1];
  return last ? monthEnd(last) : null;
}

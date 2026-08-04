/**
 * Balance aggregation: per-account totals, subtree roll-ups, running balances.
 *
 * Pure and incremental by construction — every function here takes plain arrays
 * and returns plain maps, so the UI can memoise each stage separately and a
 * keystroke in a filter box never re-sums the ledger.
 *
 * Roll-ups keep **one total per commodity** rather than collapsing to a single
 * number. A parent of a EUR account and a MAD account genuinely holds two
 * amounts; flattening them early would bake a conversion into a stored figure
 * and lose the fact that a conversion happened at all.
 */

import { descendantIds, indexById, type AccountLike } from './accounts';
import { sum } from './money';
import { tryConvert, type PriceLike } from './fx';
import type { CommodityUnit, IsoDate, Minor } from './types';

/** The minimum a balance routine needs from a split. */
export interface BalanceSplit {
  account_id: string;
  /** In the account's own commodity — the amount that actually sits there. */
  quantity_minor: Minor;
}

/** The minimum a balance routine needs from an account. */
export interface BalanceAccount extends AccountLike {
  commodity: string;
}

/** Totals keyed by commodity code. Never contains a zero entry. */
export type CommodityTotals = ReadonlyMap<string, Minor>;

export interface AccountBalance {
  /** Sum of this account's own splits, in its own commodity. */
  own: Minor;
  /** This account plus every descendant, one total per commodity. */
  subtree: CommodityTotals;
  /** Subtree total in this account's own commodity. */
  subtreeOwn: Minor;
  /** True when the subtree spans more than one commodity. */
  mixed: boolean;
}

/**
 * Sum `quantity_minor` per account. Splits on unknown accounts are kept — the
 * orphan detector reports them; discarding them here would hide the problem.
 */
export function ownBalances(splits: readonly BalanceSplit[]): Map<string, Minor> {
  // Accumulating with `+` on plain numbers is exact for integers well inside
  // 2^53; `sum()` is reserved for the final, auditable totals.
  const out = new Map<string, number>();
  for (const s of splits) {
    out.set(s.account_id, (out.get(s.account_id) ?? 0) + s.quantity_minor);
  }
  return out;
}

/** As {@link ownBalances}, but only counting splits dated on or before `asOf`. */
export function ownBalancesAsOf<T extends BalanceSplit>(
  splits: readonly T[],
  dateOf: (split: T) => IsoDate,
  asOf: IsoDate,
): Map<string, Minor> {
  return ownBalances(splits.filter((s) => dateOf(s) <= asOf));
}

function addTo(totals: Map<string, number>, commodity: string, amount: Minor): void {
  totals.set(commodity, (totals.get(commodity) ?? 0) + amount);
}

/**
 * Children by parent id, plus the forest's roots.
 *
 * An account whose `parent_id` names no account we hold — or names itself — is
 * a root: a broken parent link must not strand a balance outside every total.
 */
function childIndex<T extends AccountLike>(
  accounts: readonly T[],
): { children: Map<string, T[]>; roots: T[] } {
  const byId = indexById(accounts);
  const children = new Map<string, T[]>();
  const roots: T[] = [];
  for (const a of accounts) {
    const parent = a.parent_id ? byId.get(a.parent_id) : undefined;
    if (parent && parent.id !== a.id) {
      const list = children.get(parent.id);
      if (list) list.push(a);
      else children.set(parent.id, [a]);
    } else {
      roots.push(a);
    }
  }
  return { children, roots };
}

/**
 * Roll own balances up the tree, in one post-order pass.
 *
 * O(accounts): each account's subtree map is merged into its parent's exactly
 * once, so a 116-account tree costs 116 merges, not 116 subtree walks.
 */
export function rollUpBalances<T extends BalanceAccount>(
  accounts: readonly T[],
  own: ReadonlyMap<string, Minor>,
): Map<string, AccountBalance> {
  const { children, roots } = childIndex(accounts);

  const totals = new Map<string, Map<string, number>>();
  const result = new Map<string, AccountBalance>();

  // Iterative post-order: a deep tree must not blow the call stack.
  const visited = new Set<string>();
  const stack: Array<{ account: T; expanded: boolean }> = roots.map((account) => ({
    account,
    expanded: false,
  }));

  while (stack.length > 0) {
    const frame = stack.pop() as { account: T; expanded: boolean };
    const { account } = frame;

    if (!frame.expanded) {
      if (visited.has(account.id)) continue;
      visited.add(account.id);
      stack.push({ account, expanded: true });
      for (const child of children.get(account.id) ?? []) {
        if (!visited.has(child.id)) stack.push({ account: child, expanded: false });
      }
      continue;
    }

    const ownMinor = own.get(account.id) ?? 0;
    const subtree = new Map<string, number>();
    if (ownMinor !== 0) addTo(subtree, account.commodity, ownMinor);

    for (const child of children.get(account.id) ?? []) {
      const childTotals = totals.get(child.id);
      if (!childTotals) continue;
      for (const [code, amount] of childTotals) addTo(subtree, code, amount);
    }

    for (const [code, amount] of [...subtree]) {
      if (amount === 0) subtree.delete(code);
    }

    totals.set(account.id, subtree);
    result.set(account.id, {
      own: ownMinor,
      subtree,
      subtreeOwn: subtree.get(account.commodity) ?? 0,
      mixed: subtree.size > 1,
    });
  }

  // Accounts stranded by a parent cycle never reach the walk above; give them
  // their own balance rather than dropping them out of the tree entirely.
  for (const a of accounts) {
    if (result.has(a.id)) continue;
    const ownMinor = own.get(a.id) ?? 0;
    const subtree = new Map<string, number>();
    if (ownMinor !== 0) subtree.set(a.commodity, ownMinor);
    result.set(a.id, { own: ownMinor, subtree, subtreeOwn: ownMinor, mixed: false });
  }

  return result;
}

export interface ConvertedTotal {
  minor: Minor;
  /** Commodities whose rate was missing, so the total is understated. */
  missing: string[];
}

/**
 * Collapse per-commodity totals into one amount in `to`.
 *
 * Missing rates are reported rather than assumed to be 1.0 — a silently
 * mis-converted net worth is worse than a flagged one.
 */
export function convertTotals(
  totals: CommodityTotals,
  to: CommodityUnit,
  units: ReadonlyMap<string, CommodityUnit>,
  date: IsoDate,
  prices: readonly PriceLike[],
): ConvertedTotal {
  let acc = 0;
  const missing: string[] = [];

  for (const [code, amount] of totals) {
    if (amount === 0) continue;
    if (code === to.code) {
      acc += amount;
      continue;
    }
    const from = units.get(code);
    if (!from) {
      missing.push(code);
      continue;
    }
    const converted = tryConvert(amount, from, to, date, prices);
    if (converted === null) missing.push(code);
    else acc += converted;
  }

  return { minor: acc, missing };
}

/**
 * Base-currency balances, converted **once per account**.
 *
 * This is the rounding granularity the whole app agrees on, and the reason it
 * exists is arithmetic rather than taste. A conversion rounds to the cent, and
 * rounding is not distributive: converting 233 individual MAD splits and adding
 * the results gives €475.83, while converting their €5,063.50 total once gives
 * €475.89. Whichever figure a screen shows, every other screen must show the
 * same one, so the ledger fixes the unit of conversion at the **account's own
 * balance** — the smallest quantity that is a balance rather than a movement.
 *
 * Everything above that is plain addition of already-converted amounts, so a
 * parent equals the sum of its children exactly, a group total equals the sum
 * of its rows, and net worth equals the sum of the accounts it is made of.
 *
 * @see `domain/reports/rows.ts`, which holds report rows to the same unit.
 */
export interface BaseBalances {
  /** Account id → its own balance, converted into the base currency once. */
  own: Map<string, Minor>;
  /** Account id → that account plus every descendant, in the base currency. */
  subtree: Map<string, Minor>;
  /** Account id → commodities in its subtree that had no usable rate. */
  missing: Map<string, string[]>;
}

/**
 * Convert every account's own balance once, then roll the converted amounts up
 * the tree by addition.
 *
 * Missing rates are reported per subtree rather than assumed to be 1.0, exactly
 * as {@link convertTotals} does — a silently mis-converted total is worse than
 * a flagged one.
 */
export function baseBalances<T extends BalanceAccount>(
  accounts: readonly T[],
  own: ReadonlyMap<string, Minor>,
  to: CommodityUnit,
  units: ReadonlyMap<string, CommodityUnit>,
  date: IsoDate,
  prices: readonly PriceLike[],
): BaseBalances {
  const { children, roots } = childIndex(accounts);

  const ownBase = new Map<string, Minor>();
  const subtree = new Map<string, Minor>();
  const missing = new Map<string, string[]>();

  const visited = new Set<string>();
  const stack: Array<{ account: T; expanded: boolean }> = roots.map((account) => ({
    account,
    expanded: false,
  }));

  const finish = (account: T): void => {
    const amount = own.get(account.id) ?? 0;
    let base = 0;
    const gaps = new Set<string>();

    if (amount !== 0) {
      if (account.commodity === to.code) {
        base = amount;
      } else {
        const from = units.get(account.commodity);
        const converted = from ? tryConvert(amount, from, to, date, prices) : null;
        if (converted === null) gaps.add(account.commodity);
        else base = converted;
      }
    }

    let total = base;
    for (const child of children.get(account.id) ?? []) {
      total += subtree.get(child.id) ?? 0;
      for (const code of missing.get(child.id) ?? []) gaps.add(code);
    }

    ownBase.set(account.id, base);
    subtree.set(account.id, total);
    if (gaps.size > 0) missing.set(account.id, [...gaps].sort());
  };

  while (stack.length > 0) {
    const frame = stack.pop() as { account: T; expanded: boolean };
    const { account } = frame;
    if (!frame.expanded) {
      if (visited.has(account.id)) continue;
      visited.add(account.id);
      stack.push({ account, expanded: true });
      for (const child of children.get(account.id) ?? []) {
        if (!visited.has(child.id)) stack.push({ account: child, expanded: false });
      }
      continue;
    }
    finish(account);
  }

  // Accounts stranded by a parent cycle never reach the walk; give them their
  // own converted balance rather than dropping them out of every total.
  for (const account of accounts) {
    if (!subtree.has(account.id)) finish(account);
  }

  return { own: ownBase, subtree, missing };
}

/**
 * Total of `accountIds` in `to`, summing each account's *own* balance so a
 * parent and its children are never double-counted.
 */
export function totalInCurrency<T extends BalanceAccount>(
  accountIds: readonly string[],
  accounts: ReadonlyMap<string, T>,
  own: ReadonlyMap<string, Minor>,
  to: CommodityUnit,
  units: ReadonlyMap<string, CommodityUnit>,
  date: IsoDate,
  prices: readonly PriceLike[],
): ConvertedTotal {
  const totals = new Map<string, number>();
  for (const id of accountIds) {
    const account = accounts.get(id);
    const amount = own.get(id) ?? 0;
    if (!account || amount === 0) continue;
    addTo(totals, account.commodity, amount);
  }
  return convertTotals(totals, to, units, date, prices);
}

// ---------------------------------------------------------------------------
// Running balance
// ---------------------------------------------------------------------------

/**
 * Cumulative balance after each entry, in the order given.
 *
 * The caller is responsible for passing rows that are (a) all from one account
 * and (b) sorted oldest-first — a running balance over anything else is a
 * meaningless number, which is why the register hides the column instead of
 * computing one.
 */
export function runningBalance(
  amounts: readonly Minor[],
  opening: Minor = 0,
): Minor[] {
  const out: Minor[] = new Array<Minor>(amounts.length);
  let acc = opening;
  for (let i = 0; i < amounts.length; i++) {
    acc += amounts[i] as Minor;
    out[i] = acc;
  }
  // One audited sum at the end catches an accumulation that left safe-integer
  // range, which the running `+` above would have silently rounded.
  if (out.length > 0) sum([opening, ...amounts]);
  return out;
}

/**
 * Running balances for rows presented newest-first: accumulates oldest-first
 * and returns the results back in the caller's order.
 */
export function runningBalanceDescending(
  amounts: readonly Minor[],
  opening: Minor = 0,
): Minor[] {
  const ascending = runningBalance([...amounts].reverse(), opening);
  return ascending.reverse();
}

// ---------------------------------------------------------------------------
// Monthly flows
// ---------------------------------------------------------------------------

export interface FlowSplit extends BalanceSplit {
  date: IsoDate;
}

/**
 * Sum splits into `YYYY-MM` buckets per account, for the trend charts and the
 * zero-income month detector.
 */
export function monthlyTotals(
  splits: readonly FlowSplit[],
  keep: (accountId: string) => boolean,
): Map<string, Minor> {
  const out = new Map<string, number>();
  for (const s of splits) {
    if (!keep(s.account_id)) continue;
    const month = s.date.slice(0, 7);
    out.set(month, (out.get(month) ?? 0) + s.quantity_minor);
  }
  return out;
}

/** Ids of every account in `rootIds` and below — the usual "include children" set. */
export function subtreeSet<T extends AccountLike>(
  rootIds: readonly string[],
  accounts: readonly T[],
): Set<string> {
  const out = new Set<string>();
  for (const id of rootIds) {
    out.add(id);
    for (const child of descendantIds(id, accounts)) out.add(child);
  }
  return out;
}

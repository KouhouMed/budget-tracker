/**
 * Account tree construction, naming, traversal and sign conventions.
 */

import type { Account, AccountType, Minor } from './types';

/** The minimum a tree routine needs from an account row. */
export interface AccountLike {
  id: string;
  parent_id: string | null;
  name: string;
  type: AccountType;
  sort_order?: number;
  hidden?: boolean;
  closed?: boolean;
  deleted_at?: string | null;
}

export interface AccountNode<T extends AccountLike = Account> {
  account: T;
  children: Array<AccountNode<T>>;
  /** 0 for roots. */
  depth: number;
  /** "Expenses:Food:Groceries" — derived, never stored. */
  fullName: string;
}

export const FULL_NAME_SEPARATOR = ':';

export function indexById<T extends AccountLike>(accounts: readonly T[]): Map<string, T> {
  const byId = new Map<string, T>();
  for (const a of accounts) byId.set(a.id, a);
  return byId;
}

/**
 * Colon-joined path from the top of the tree, excluding `ROOT` accounts (the
 * GnuCash tree root is structural, not something a user ever names).
 *
 * Stops cleanly on a broken or cyclic parent chain rather than looping forever.
 */
export function fullName<T extends AccountLike>(
  account: T,
  byId: ReadonlyMap<string, T>,
  separator: string = FULL_NAME_SEPARATOR,
): string {
  const parts: string[] = [];
  const seen = new Set<string>();
  let current: T | undefined = account;

  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    if (current.type !== 'ROOT') parts.push(current.name);
    current = current.parent_id ? byId.get(current.parent_id) : undefined;
  }

  return parts.reverse().join(separator);
}

/** Map of account id → full name, computed once for a whole account set. */
export function fullNameIndex<T extends AccountLike>(
  accounts: readonly T[],
  separator: string = FULL_NAME_SEPARATOR,
): Map<string, string> {
  const byId = indexById(accounts);
  const out = new Map<string, string>();
  for (const a of accounts) out.set(a.id, fullName(a, byId, separator));
  return out;
}

function compareSiblings<T extends AccountLike>(a: T, b: T): number {
  const sa = a.sort_order ?? 0;
  const sb = b.sort_order ?? 0;
  if (sa !== sb) return sa - sb;
  return a.name.localeCompare(b.name);
}

/**
 * Build the forest from flat rows. Accounts whose `parent_id` points at a
 * missing (or cyclic) account are promoted to roots rather than dropped —
 * losing an account silently would be worse than showing it in the wrong place.
 */
export function buildTree<T extends AccountLike>(
  accounts: readonly T[],
  separator: string = FULL_NAME_SEPARATOR,
): Array<AccountNode<T>> {
  const byId = indexById(accounts);
  const cyclic = accountsInCycles(accounts);

  const nodes = new Map<string, AccountNode<T>>();
  for (const a of accounts) {
    nodes.set(a.id, { account: a, children: [], depth: 0, fullName: '' });
  }

  const roots: Array<AccountNode<T>> = [];
  for (const a of accounts) {
    const node = nodes.get(a.id) as AccountNode<T>;
    const parentId = a.parent_id;
    const parentNode = parentId && !cyclic.has(a.id) ? nodes.get(parentId) : undefined;
    if (parentNode && parentNode !== node) parentNode.children.push(node);
    else roots.push(node);
  }

  const assign = (node: AccountNode<T>, depth: number): void => {
    node.depth = depth;
    node.fullName = fullName(node.account, byId, separator);
    node.children.sort((x, y) => compareSiblings(x.account, y.account));
    for (const c of node.children) assign(c, depth + 1);
  };

  roots.sort((x, y) => compareSiblings(x.account, y.account));
  for (const r of roots) assign(r, 0);

  return roots;
}

/** Depth-first flatten of a forest, parents before children. */
export function flattenTree<T extends AccountLike>(
  roots: readonly AccountNode<T>[],
): Array<AccountNode<T>> {
  const out: Array<AccountNode<T>> = [];
  const walk = (n: AccountNode<T>): void => {
    out.push(n);
    for (const c of n.children) walk(c);
  };
  for (const r of roots) walk(r);
  return out;
}

/** Children indexed by parent id. */
export function childrenByParent<T extends AccountLike>(
  accounts: readonly T[],
): Map<string | null, T[]> {
  const map = new Map<string | null, T[]>();
  for (const a of accounts) {
    const key = a.parent_id;
    const list = map.get(key);
    if (list) list.push(a);
    else map.set(key, [a]);
  }
  return map;
}

/**
 * Ids of every account below `rootId`, excluding `rootId` itself. Cycle-safe.
 */
export function descendantIds<T extends AccountLike>(
  rootId: string,
  accounts: readonly T[],
): string[] {
  const children = childrenByParent(accounts);
  const out: string[] = [];
  const seen = new Set<string>([rootId]);
  const stack = [rootId];

  while (stack.length > 0) {
    const id = stack.pop() as string;
    for (const child of children.get(id) ?? []) {
      if (seen.has(child.id)) continue;
      seen.add(child.id);
      out.push(child.id);
      stack.push(child.id);
    }
  }
  return out;
}

/** `rootId` plus every descendant — the usual "include sub-accounts" set. */
export function subtreeIds<T extends AccountLike>(
  rootId: string,
  accounts: readonly T[],
): string[] {
  return [rootId, ...descendantIds(rootId, accounts)];
}

/** Ancestor ids from the immediate parent upward. Cycle-safe. */
export function ancestorIds<T extends AccountLike>(
  accountId: string,
  byId: ReadonlyMap<string, T>,
): string[] {
  const out: string[] = [];
  const seen = new Set<string>([accountId]);
  let current = byId.get(accountId)?.parent_id ?? null;
  while (current && !seen.has(current)) {
    seen.add(current);
    out.push(current);
    current = byId.get(current)?.parent_id ?? null;
  }
  return out;
}

/**
 * Every account that sits on a parent cycle. Empty for a healthy tree.
 *
 * Cycles cannot arise from normal use, but they can arise from a bad merge, and
 * a naive tree walk would hang. Detection is cheap; hanging is not.
 */
export function accountsInCycles<T extends AccountLike>(
  accounts: readonly T[],
): Set<string> {
  const byId = indexById(accounts);
  const state = new Map<string, 0 | 1 | 2>(); // 0 unvisited, 1 on stack, 2 done
  const cyclic = new Set<string>();

  for (const a of accounts) {
    if (state.get(a.id) === 2) continue;

    const path: string[] = [];
    let current: string | null = a.id;

    while (current !== null) {
      const s = state.get(current) ?? 0;
      if (s === 1) {
        // Found a cycle: everything from `current` onward in `path` is on it.
        const start = path.indexOf(current);
        for (let i = start; i < path.length; i++) cyclic.add(path[i] as string);
        break;
      }
      if (s === 2) break;
      state.set(current, 1);
      path.push(current);
      current = byId.get(current)?.parent_id ?? null;
    }

    for (const id of path) state.set(id, 2);
  }

  return cyclic;
}

/** True when the tree has no parent cycles. */
export function hasNoCycles<T extends AccountLike>(accounts: readonly T[]): boolean {
  return accountsInCycles(accounts).size === 0;
}

/**
 * Would setting `account`'s parent to `newParentId` create a cycle?
 * Guards the account move UI.
 */
export function wouldCreateCycle<T extends AccountLike>(
  accountId: string,
  newParentId: string | null,
  accounts: readonly T[],
): boolean {
  if (newParentId === null) return false;
  if (newParentId === accountId) return true;
  return subtreeIds(accountId, accounts).includes(newParentId);
}

// ---------------------------------------------------------------------------
// Sign conventions
// ---------------------------------------------------------------------------

const DEBIT_NORMAL: ReadonlySet<AccountType> = new Set<AccountType>([
  'ASSET',
  'BANK',
  'CASH',
  'STOCK',
  'MUTUAL',
  'RECEIVABLE',
  'EXPENSE',
]);

/**
 * True when a positive stored amount is an increase for this account type.
 *
 * Stored signs are raw double-entry: debits positive. Assets and expenses grow
 * with debits; liabilities, equity and income grow with credits.
 */
export function isDebitNormal(type: AccountType): boolean {
  return DEBIT_NORMAL.has(type);
}

/** `+1` for debit-normal types, `-1` for credit-normal ones. */
export function signFactor(type: AccountType): 1 | -1 {
  return isDebitNormal(type) ? 1 : -1;
}

/**
 * Convert a raw stored amount into the amount the UI should show.
 *
 * Income is stored as a credit (negative) and expense as a debit (positive);
 * after this both read as positive when money moved the expected way, so a
 * €40 grocery run shows as `40`, not `-40`, and a €2000 salary shows as `2000`.
 */
export function displaySign(type: AccountType, minor: Minor): Minor {
  const v = minor * signFactor(type);
  return v === 0 ? 0 : v;
}

/** Types that represent real balances on a balance sheet. */
export function isBalanceSheetType(type: AccountType): boolean {
  return (
    type === 'ASSET' ||
    type === 'BANK' ||
    type === 'CASH' ||
    type === 'CREDIT' ||
    type === 'LIABILITY' ||
    type === 'EQUITY' ||
    type === 'STOCK' ||
    type === 'MUTUAL' ||
    type === 'RECEIVABLE' ||
    type === 'PAYABLE'
  );
}

/** Types that represent flows on an income statement. */
export function isIncomeStatementType(type: AccountType): boolean {
  return type === 'INCOME' || type === 'EXPENSE';
}

/** Liquid asset types — the pool envelope budgeting draws from. */
export function isLiquidAssetType(type: AccountType): boolean {
  return type === 'BANK' || type === 'CASH' || type === 'ASSET';
}

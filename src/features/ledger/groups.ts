/**
 * Presentation concerns shared by the tree, the register and the dashboard:
 * which top-level group an account belongs to, and how to offer accounts in a
 * picker.
 */

import type { ComboboxItem } from '@/ui/Combobox';
import type { AccountNode } from '@/domain/accounts';
import type { Account, AccountType } from '@/domain/types';

export type AccountGroupKey = 'assets' | 'liabilities' | 'income' | 'expenses' | 'equity';

export interface AccountGroup {
  key: AccountGroupKey;
  label: string;
  types: readonly AccountType[];
  /** Balance-sheet groups roll into net worth; flow groups do not. */
  balanceSheet: boolean;
}

/**
 * The five groups a double-entry ledger presents, in balance-sheet-then-flow
 * order. GnuCash's twelve account types collapse into these for display; the
 * stored type is untouched.
 */
export const ACCOUNT_GROUPS: readonly AccountGroup[] = [
  {
    key: 'assets',
    label: 'Assets',
    types: ['ASSET', 'BANK', 'CASH', 'STOCK', 'MUTUAL', 'RECEIVABLE'],
    balanceSheet: true,
  },
  {
    key: 'liabilities',
    label: 'Liabilities',
    types: ['CREDIT', 'LIABILITY', 'PAYABLE'],
    balanceSheet: true,
  },
  { key: 'income', label: 'Income', types: ['INCOME'], balanceSheet: false },
  { key: 'expenses', label: 'Expenses', types: ['EXPENSE'], balanceSheet: false },
  { key: 'equity', label: 'Equity', types: ['EQUITY'], balanceSheet: true },
];

const GROUP_OF_TYPE = new Map<AccountType, AccountGroupKey>();
for (const group of ACCOUNT_GROUPS) {
  for (const type of group.types) GROUP_OF_TYPE.set(type, group.key);
}

export function groupOfType(type: AccountType): AccountGroupKey | null {
  return GROUP_OF_TYPE.get(type) ?? null;
}

/**
 * Split the forest into the five groups.
 *
 * `ROOT` nodes are unwrapped rather than shown: GnuCash's tree root is a
 * storage artifact, and the user never named it.
 */
export function groupTree(
  roots: readonly AccountNode<Account>[],
): Map<AccountGroupKey, Array<AccountNode<Account>>> {
  const out = new Map<AccountGroupKey, Array<AccountNode<Account>>>();
  for (const group of ACCOUNT_GROUPS) out.set(group.key, []);

  const place = (node: AccountNode<Account>): void => {
    if (node.account.type === 'ROOT') {
      for (const child of node.children) place(child);
      return;
    }
    const key = groupOfType(node.account.type);
    if (key) out.get(key)?.push(node);
  };

  for (const root of roots) place(root);
  return out;
}

export interface AccountOptionsOptions {
  /** Hide placeholders — they cannot hold splits. */
  excludePlaceholders?: boolean;
  /** Hide accounts flagged hidden or closed. */
  excludeHidden?: boolean;
  /** Never offer these (the account being edited, and its descendants). */
  exclude?: ReadonlySet<string>;
  /** Restrict to these types. */
  types?: readonly AccountType[];
}

/** Accounts as picker options, labelled with their full path. */
export function accountOptions(
  accounts: readonly Account[],
  fullNames: ReadonlyMap<string, string>,
  options: AccountOptionsOptions = {},
): ComboboxItem[] {
  const typeFilter = options.types ? new Set(options.types) : null;

  return accounts
    .filter((a) => a.type !== 'ROOT')
    .filter((a) => !(options.excludePlaceholders && a.placeholder))
    .filter((a) => !(options.excludeHidden && (a.hidden || a.closed)))
    .filter((a) => !options.exclude?.has(a.id))
    .filter((a) => !typeFilter || typeFilter.has(a.type))
    .map((a) => ({
      value: a.id,
      label: a.name,
      detail: fullNames.get(a.id) ?? a.name,
      keywords: `${a.code ?? ''} ${a.description ?? ''} ${a.commodity}`,
      meta: a.commodity,
    }))
    .sort((a, b) => (a.detail ?? '').localeCompare(b.detail ?? ''));
}

/** Human label for an account type, for forms and the tree legend. */
export const ACCOUNT_TYPE_LABELS: Record<AccountType, string> = {
  ASSET: 'Asset',
  BANK: 'Bank',
  CASH: 'Cash',
  CREDIT: 'Credit card',
  LIABILITY: 'Liability',
  EQUITY: 'Equity',
  INCOME: 'Income',
  EXPENSE: 'Expense',
  STOCK: 'Stock',
  MUTUAL: 'Mutual fund',
  RECEIVABLE: 'Receivable',
  PAYABLE: 'Payable',
  ROOT: 'Root',
};

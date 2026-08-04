import { describe, it, expect } from 'vitest';
import {
  indexById,
  fullName,
  fullNameIndex,
  buildTree,
  flattenTree,
  descendantIds,
  subtreeIds,
  ancestorIds,
  accountsInCycles,
  hasNoCycles,
  wouldCreateCycle,
  isDebitNormal,
  signFactor,
  displaySign,
  isBalanceSheetType,
  isIncomeStatementType,
  isLiquidAssetType,
  type AccountLike,
} from './accounts';
import type { AccountType } from './types';

const acct = (
  id: string,
  name: string,
  type: AccountType,
  parent_id: string | null,
  sort_order = 0,
): AccountLike => ({ id, name, type, parent_id, sort_order });

// root
//  ├─ Assets (ASSET)
//  │   └─ Bank (BANK)
//  │       └─ Current (BANK)
//  └─ Expenses (EXPENSE)
//      ├─ Food (EXPENSE)
//      │   └─ Groceries (EXPENSE)
//      └─ Rent (EXPENSE)
const TREE: AccountLike[] = [
  acct('root', 'Root Account', 'ROOT', null),
  acct('assets', 'Assets', 'ASSET', 'root', 0),
  acct('bank', 'Bank', 'BANK', 'assets', 0),
  acct('current', 'Current', 'BANK', 'bank', 0),
  acct('expenses', 'Expenses', 'EXPENSE', 'root', 1),
  acct('food', 'Food', 'EXPENSE', 'expenses', 0),
  acct('groceries', 'Groceries', 'EXPENSE', 'food', 0),
  acct('rent', 'Rent', 'EXPENSE', 'expenses', 1),
];

describe('fullName', () => {
  const byId = indexById(TREE);

  it('joins the path with colons', () => {
    expect(fullName(byId.get('groceries') as AccountLike, byId)).toBe('Expenses:Food:Groceries');
    expect(fullName(byId.get('current') as AccountLike, byId)).toBe('Assets:Bank:Current');
  });

  it('excludes the ROOT account from the path', () => {
    expect(fullName(byId.get('assets') as AccountLike, byId)).toBe('Assets');
    expect(fullName(byId.get('root') as AccountLike, byId)).toBe('');
  });

  it('accepts a custom separator', () => {
    expect(fullName(byId.get('groceries') as AccountLike, byId, ' / ')).toBe(
      'Expenses / Food / Groceries',
    );
  });

  it('stops on a dangling parent instead of throwing', () => {
    const orphan = acct('orphan', 'Orphan', 'EXPENSE', 'does-not-exist');
    expect(fullName(orphan, indexById([orphan]))).toBe('Orphan');
  });

  it('stops on a cyclic parent chain instead of hanging', () => {
    const a = acct('a', 'A', 'EXPENSE', 'b');
    const b = acct('b', 'B', 'EXPENSE', 'a');
    const byIdCyclic = indexById([a, b]);
    expect(fullName(a, byIdCyclic)).toBe('B:A');
  });

  it('indexes every account', () => {
    const index = fullNameIndex(TREE);
    expect(index.get('rent')).toBe('Expenses:Rent');
    expect(index.size).toBe(TREE.length);
  });
});

describe('buildTree', () => {
  it('builds the forest from flat rows', () => {
    const roots = buildTree(TREE);
    expect(roots).toHaveLength(1);
    expect(roots[0]?.account.id).toBe('root');
    expect(roots[0]?.depth).toBe(0);
    expect(roots[0]?.children.map((c) => c.account.id)).toEqual(['assets', 'expenses']);
  });

  it('assigns depth and full names', () => {
    const flat = flattenTree(buildTree(TREE));
    const groceries = flat.find((n) => n.account.id === 'groceries');
    expect(groceries?.depth).toBe(3);
    expect(groceries?.fullName).toBe('Expenses:Food:Groceries');
  });

  it('orders siblings by sort_order then name', () => {
    const rows = [
      acct('p', 'P', 'EXPENSE', null),
      acct('z', 'Zebra', 'EXPENSE', 'p', 0),
      acct('a', 'Apple', 'EXPENSE', 'p', 0),
      acct('m', 'Mango', 'EXPENSE', 'p', -1),
    ];
    const roots = buildTree(rows);
    expect(roots[0]?.children.map((c) => c.account.name)).toEqual(['Mango', 'Apple', 'Zebra']);
  });

  it('promotes accounts with a missing parent to roots rather than dropping them', () => {
    const rows = [...TREE, acct('orphan', 'Orphan', 'EXPENSE', 'ghost')];
    const roots = buildTree(rows);
    expect(roots.map((r) => r.account.id)).toContain('orphan');
    expect(flattenTree(roots)).toHaveLength(rows.length);
  });

  it('does not hang on a cycle and keeps every account reachable', () => {
    const rows = [
      acct('a', 'A', 'EXPENSE', 'c'),
      acct('b', 'B', 'EXPENSE', 'a'),
      acct('c', 'C', 'EXPENSE', 'b'),
      acct('d', 'D', 'EXPENSE', null),
    ];
    const roots = buildTree(rows);
    expect(flattenTree(roots)).toHaveLength(4);
  });

  it('flattens parents before children', () => {
    const ids = flattenTree(buildTree(TREE)).map((n) => n.account.id);
    expect(ids.indexOf('expenses')).toBeLessThan(ids.indexOf('food'));
    expect(ids.indexOf('food')).toBeLessThan(ids.indexOf('groceries'));
  });
});

describe('descendants and ancestors', () => {
  it('collects descendants', () => {
    expect(descendantIds('expenses', TREE).sort()).toEqual(['food', 'groceries', 'rent']);
    expect(descendantIds('groceries', TREE)).toEqual([]);
  });

  it('includes the root in a subtree', () => {
    expect(subtreeIds('food', TREE).sort()).toEqual(['food', 'groceries']);
  });

  it('collects ancestors from the immediate parent upward', () => {
    expect(ancestorIds('groceries', indexById(TREE))).toEqual(['food', 'expenses', 'root']);
    expect(ancestorIds('root', indexById(TREE))).toEqual([]);
  });

  it('is cycle-safe', () => {
    const rows = [
      acct('a', 'A', 'EXPENSE', 'c'),
      acct('b', 'B', 'EXPENSE', 'a'),
      acct('c', 'C', 'EXPENSE', 'b'),
    ];
    expect(descendantIds('a', rows).sort()).toEqual(['b', 'c']);
    expect(ancestorIds('a', indexById(rows)).sort()).toEqual(['b', 'c']);
  });
});

describe('cycle detection', () => {
  it('finds nothing in a healthy tree', () => {
    expect(accountsInCycles(TREE).size).toBe(0);
    expect(hasNoCycles(TREE)).toBe(true);
  });

  it('finds the members of a cycle', () => {
    const rows = [
      acct('a', 'A', 'EXPENSE', 'c'),
      acct('b', 'B', 'EXPENSE', 'a'),
      acct('c', 'C', 'EXPENSE', 'b'),
      acct('d', 'D', 'EXPENSE', 'a'),
      acct('e', 'E', 'EXPENSE', null),
    ];
    const cyclic = accountsInCycles(rows);
    expect([...cyclic].sort()).toEqual(['a', 'b', 'c']);
    expect(hasNoCycles(rows)).toBe(false);
  });

  it('finds a self-parent', () => {
    const rows = [acct('a', 'A', 'EXPENSE', 'a')];
    expect([...accountsInCycles(rows)]).toEqual(['a']);
  });

  it('guards account moves', () => {
    expect(wouldCreateCycle('expenses', 'groceries', TREE)).toBe(true);
    expect(wouldCreateCycle('expenses', 'expenses', TREE)).toBe(true);
    expect(wouldCreateCycle('expenses', 'assets', TREE)).toBe(false);
    expect(wouldCreateCycle('expenses', null, TREE)).toBe(false);
  });
});

describe('sign conventions', () => {
  it('classifies debit-normal types', () => {
    for (const t of ['ASSET', 'BANK', 'CASH', 'STOCK', 'MUTUAL', 'RECEIVABLE', 'EXPENSE'] as const) {
      expect(isDebitNormal(t)).toBe(true);
      expect(signFactor(t)).toBe(1);
    }
  });

  it('classifies credit-normal types', () => {
    for (const t of ['LIABILITY', 'CREDIT', 'PAYABLE', 'EQUITY', 'INCOME'] as const) {
      expect(isDebitNormal(t)).toBe(false);
      expect(signFactor(t)).toBe(-1);
    }
  });

  it('makes expenses and income read naturally', () => {
    // A 40.00 grocery spend is stored as a +4000 debit on the expense account.
    expect(displaySign('EXPENSE', 4000)).toBe(4000);
    // A 2000.00 salary is stored as a -200000 credit on the income account.
    expect(displaySign('INCOME', -200_000)).toBe(200_000);
    // A refund flips back to negative on an expense account.
    expect(displaySign('EXPENSE', -1500)).toBe(-1500);
  });

  it('leaves asset balances alone and flips liabilities', () => {
    expect(displaySign('BANK', 150_000)).toBe(150_000);
    expect(displaySign('CREDIT', -50_000)).toBe(50_000);
  });

  it('never produces negative zero', () => {
    expect(Object.is(displaySign('INCOME', 0), 0)).toBe(true);
  });

  it('classifies statement membership', () => {
    expect(isBalanceSheetType('BANK')).toBe(true);
    expect(isBalanceSheetType('EXPENSE')).toBe(false);
    expect(isIncomeStatementType('INCOME')).toBe(true);
    expect(isIncomeStatementType('ASSET')).toBe(false);
    expect(isLiquidAssetType('CASH')).toBe(true);
    expect(isLiquidAssetType('STOCK')).toBe(false);
  });
});

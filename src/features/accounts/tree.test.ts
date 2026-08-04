import { describe, it, expect } from 'vitest';
import { buildTree } from '@/domain/accounts';
import type { Account } from '@/domain/types';
import { allNodeIds, flattenVisible, idsToDepth, pruneTree } from './tree';

const account = (id: string, parent_id: string | null, extra: Partial<Account> = {}): Account => ({
  id,
  user_id: '',
  updated_at: '',
  deleted_at: null,
  parent_id,
  name: id,
  type: 'EXPENSE',
  commodity: 'EUR',
  code: null,
  description: null,
  notes: null,
  placeholder: false,
  hidden: false,
  color: null,
  icon: null,
  sort_order: 0,
  closed: false,
  legacy_id: null,
  ...extra,
});

//  expenses
//  ├── food
//  │   ├── groceries
//  │   └── cafes        (hidden)
//  └── home
const ACCOUNTS: Account[] = [
  account('expenses', null),
  account('food', 'expenses'),
  account('groceries', 'food'),
  account('cafes', 'food', { hidden: true }),
  account('home', 'expenses'),
];

const TREE = buildTree(ACCOUNTS);

describe('pruneTree', () => {
  it('keeps a parent whose child matched, even though the parent did not', () => {
    const pruned = pruneTree(TREE, (node) => node.account.id === 'groceries');
    expect(allNodeIds(pruned).sort()).toEqual(['expenses', 'food', 'groceries']);
  });

  it('drops a whole branch when nothing in it matches', () => {
    const pruned = pruneTree(TREE, (node) => node.account.id === 'home');
    expect(allNodeIds(pruned).sort()).toEqual(['expenses', 'home']);
  });

  it('removes hidden leaves without removing their siblings', () => {
    const pruned = pruneTree(TREE, (node) => !node.account.hidden);
    expect(allNodeIds(pruned)).not.toContain('cafes');
    expect(allNodeIds(pruned)).toContain('groceries');
  });

  it('returns nothing when nothing matches', () => {
    expect(pruneTree(TREE, () => false)).toEqual([]);
  });

  it('does not mutate the source tree', () => {
    pruneTree(TREE, (node) => node.account.id === 'home');
    expect(allNodeIds(TREE)).toHaveLength(5);
  });
});

describe('flattenVisible', () => {
  it('shows only roots when nothing is expanded', () => {
    expect(flattenVisible(TREE, new Set()).map((r) => r.node.account.id)).toEqual(['expenses']);
  });

  it('walks depth-first, parents before children', () => {
    const rows = flattenVisible(TREE, new Set(['expenses', 'food']));
    expect(rows.map((r) => r.node.account.id)).toEqual([
      'expenses',
      'food',
      'cafes',
      'groceries',
      'home',
    ]);
  });

  it('reports depth relative to the group root', () => {
    const rows = flattenVisible(TREE, new Set(['expenses', 'food']));
    expect(rows.find((r) => r.node.account.id === 'groceries')?.depth).toBe(2);
  });

  it('marks a childless node as having no children', () => {
    const rows = flattenVisible(TREE, new Set(['expenses']));
    expect(rows.find((r) => r.node.account.id === 'home')?.hasChildren).toBe(false);
    expect(rows.find((r) => r.node.account.id === 'food')?.hasChildren).toBe(true);
  });

  it('does not expand a node that is in the set but has no children', () => {
    const rows = flattenVisible(TREE, new Set(['expenses', 'home']));
    expect(rows.find((r) => r.node.account.id === 'home')?.expanded).toBe(false);
  });
});

describe('idsToDepth', () => {
  it('collects only down to the requested depth', () => {
    expect(idsToDepth(TREE, 0).sort()).toEqual(['expenses']);
    expect(idsToDepth(TREE, 1).sort()).toEqual(['expenses', 'food', 'home']);
  });
});

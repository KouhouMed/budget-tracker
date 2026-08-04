import { describe, it, expect } from 'vitest';
import {
  sumValues,
  isBalanced,
  imbalanceOf,
  autoBalance,
  validateSplits,
  findImbalances,
  type SplitLike,
} from './balance';

const split = (account_id: string, value_minor: number): SplitLike => ({
  account_id,
  value_minor,
  quantity_minor: value_minor,
});

describe('sumValues / isBalanced / imbalanceOf', () => {
  it('sums a balanced two-split transaction to zero', () => {
    const splits = [split('a', 4000), split('b', -4000)];
    expect(sumValues(splits)).toBe(0);
    expect(imbalanceOf(splits)).toBe(0);
    expect(isBalanced(splits)).toBe(true);
  });

  it('sums an N-split transaction', () => {
    const splits = [split('a', -10_000), split('b', 3000), split('c', 7000)];
    expect(sumValues(splits)).toBe(0);
    expect(isBalanced(splits)).toBe(true);
  });

  it('reports the imbalance of an unbalanced set', () => {
    const splits = [split('a', 4000), split('b', -3999)];
    expect(imbalanceOf(splits)).toBe(1);
    expect(isBalanced(splits)).toBe(false);
  });

  it('treats an empty set as balanced at zero', () => {
    expect(sumValues([])).toBe(0);
    expect(isBalanced([])).toBe(true);
  });
});

describe('autoBalance', () => {
  it('appends a split that zeroes the transaction', () => {
    const splits = [split('a', 4000), split('b', -3999)];
    const balanced = autoBalance(splits, 'imbalance-eur');

    expect(balanced).toHaveLength(3);
    expect(balanced[2]).toMatchObject({
      account_id: 'imbalance-eur',
      value_minor: -1,
      quantity_minor: -1,
      reconcile_state: 'n',
    });
    expect(isBalanced(balanced)).toBe(true);
  });

  it('balances a one-sided split', () => {
    const balanced = autoBalance([split('a', 12_345)], 'target');
    expect(balanced).toHaveLength(2);
    expect(balanced[1]?.value_minor).toBe(-12_345);
    expect(isBalanced(balanced)).toBe(true);
  });

  it('handles a negative imbalance', () => {
    const balanced = autoBalance([split('a', -500)], 'target');
    expect(balanced[1]?.value_minor).toBe(500);
    expect(isBalanced(balanced)).toBe(true);
  });

  it('returns an unchanged copy when already balanced', () => {
    const splits = [split('a', 4000), split('b', -4000)];
    const balanced = autoBalance(splits, 'target');
    expect(balanced).toHaveLength(2);
    expect(balanced).toEqual(splits);
    expect(balanced).not.toBe(splits);
  });

  it('does not mutate the input', () => {
    const splits = [split('a', 1)];
    autoBalance(splits, 'target');
    expect(splits).toHaveLength(1);
  });

  it('is idempotent', () => {
    const once = autoBalance([split('a', 777)], 'target');
    const twice = autoBalance(once, 'target');
    expect(twice).toEqual(once);
  });
});

describe('validateSplits', () => {
  it('accepts a balanced pair', () => {
    expect(validateSplits([split('a', 100), split('b', -100)])).toEqual([]);
  });

  it('rejects an empty or single-split transaction', () => {
    expect(validateSplits([]).length).toBeGreaterThan(0);
    expect(validateSplits([split('a', 100)]).some((p) => p.includes('at least two'))).toBe(true);
  });

  it('reports a missing account', () => {
    const problems = validateSplits([split('', 100), split('b', -100)]);
    expect(problems.some((p) => p.includes('no account'))).toBe(true);
  });

  it('reports non-integer amounts', () => {
    const problems = validateSplits([split('a', 100.5), split('b', -100.5)]);
    expect(problems.some((p) => p.includes('non-integer value_minor'))).toBe(true);
  });

  it('reports an imbalance with the amount', () => {
    const problems = validateSplits([split('a', 100), split('b', -99)]);
    expect(problems.some((p) => p.includes('sum(value_minor) = 1'))).toBe(true);
  });
});

describe('findImbalances', () => {
  it('finds only the unbalanced transactions', () => {
    const splits = [
      { transaction_id: 't1', account_id: 'a', value_minor: 100 },
      { transaction_id: 't1', account_id: 'b', value_minor: -100 },
      { transaction_id: 't2', account_id: 'a', value_minor: 500 },
      { transaction_id: 't2', account_id: 'b', value_minor: -400 },
    ];
    expect(findImbalances(splits)).toEqual([{ transaction_id: 't2', imbalance: 100 }]);
  });

  it('returns nothing for a healthy ledger', () => {
    expect(
      findImbalances([
        { transaction_id: 't1', account_id: 'a', value_minor: 1 },
        { transaction_id: 't1', account_id: 'b', value_minor: -1 },
      ]),
    ).toEqual([]);
  });
});

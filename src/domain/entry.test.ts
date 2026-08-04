import { describe, it, expect } from 'vitest';
import {
  emptySplitDraft,
  draftImbalance,
  isDraftBalanced,
  validateDraft,
  autoBalanceDraft,
  deriveCrossCurrency,
  parseRate,
  formatRate,
  type SplitDraft,
} from './entry';
import * as R from './rational';
import type { CommodityUnit } from './types';

const EUR: CommodityUnit = { code: 'EUR', fraction: 100 };
const MAD: CommodityUnit = { code: 'MAD', fraction: 100 };

const line = (key: string, account_id: string | null, value: number, quantity = value): SplitDraft => ({
  ...emptySplitDraft(key),
  account_id,
  value_minor: value,
  quantity_minor: quantity,
});

describe('draftImbalance', () => {
  it('is zero for a balanced pair', () => {
    const draft = [line('a', 'bank', -4000), line('b', 'food', 4000)];
    expect(draftImbalance(draft)).toBe(0);
    expect(isDraftBalanced(draft)).toBe(true);
  });

  it('reports the remainder of an incomplete split', () => {
    const draft = [line('a', 'bank', -10_000), line('b', 'food', 6000)];
    expect(draftImbalance(draft)).toBe(-4000);
  });

  it('ignores lines that have no account yet', () => {
    const draft = [line('a', 'bank', -4000), line('b', 'food', 4000), line('c', null, 999)];
    expect(draftImbalance(draft)).toBe(0);
  });
});

describe('validateDraft', () => {
  it('accepts a balanced two-line draft', () => {
    expect(validateDraft([line('a', 'bank', -4000), line('b', 'food', 4000)])).toEqual([]);
  });

  it('refuses a single-line draft', () => {
    expect(validateDraft([line('a', 'bank', -4000)])).toContain(
      'A transaction needs at least two lines with an account.',
    );
  });

  it('refuses an amount with no account', () => {
    const problems = validateDraft([
      line('a', 'bank', -4000),
      line('b', 'food', 4000),
      line('c', null, 500),
    ]);
    expect(problems).toContain('Every line with an amount needs an account.');
  });

  it('refuses an unbalanced draft', () => {
    expect(validateDraft([line('a', 'bank', -4000), line('b', 'food', 3000)])).toContain(
      'The splits do not balance yet.',
    );
  });
});

describe('autoBalanceDraft', () => {
  it('appends a line carrying the remainder', () => {
    const draft = [line('a', 'bank', -10_000), line('b', 'food', 6000)];
    const balanced = autoBalanceDraft(draft, { account_id: 'home' });
    expect(balanced).toHaveLength(3);
    expect(balanced[2]).toMatchObject({ account_id: 'home', value_minor: 4000, quantity_minor: 4000 });
    expect(isDraftBalanced(balanced)).toBe(true);
  });

  it('folds the remainder into an existing line when told which', () => {
    const draft = [line('a', 'bank', -10_000), line('b', 'food', 6000)];
    const balanced = autoBalanceDraft(draft, { key: 'b', account_id: 'food' });
    expect(balanced).toHaveLength(2);
    expect(balanced[1]?.value_minor).toBe(10_000);
    expect(isDraftBalanced(balanced)).toBe(true);
  });

  it('takes an explicit quantity for a cross-currency target', () => {
    const draft = [line('a', 'bank', -10_000), line('b', 'food', 6000)];
    const balanced = autoBalanceDraft(draft, { account_id: 'maroc', quantity_minor: 43_000 });
    expect(balanced[2]).toMatchObject({ value_minor: 4000, quantity_minor: 43_000 });
  });

  it('is a no-op on a draft that already balances', () => {
    const draft = [line('a', 'bank', -4000), line('b', 'food', 4000)];
    expect(autoBalanceDraft(draft, { account_id: 'home' })).toHaveLength(2);
  });

  it('does not mutate the draft it was given', () => {
    const draft = [line('a', 'bank', -10_000), line('b', 'food', 6000)];
    autoBalanceDraft(draft, { key: 'b', account_id: 'food' });
    expect(draft[1]?.value_minor).toBe(6000);
  });
});

describe('deriveCrossCurrency', () => {
  it('derives the quantity from a rate', () => {
    const result = deriveCrossCurrency({
      value_minor: 10_000, // 100.00 EUR
      valueUnit: EUR,
      quantityUnit: MAD,
      known: 'rate',
      rate: R.make(1075n, 100n), // 10.75 MAD per EUR
    });
    expect(result.quantity_minor).toBe(107_500);
    expect(R.serialize(result.rate as R.Rational)).toBe('43/4');
  });

  it('derives the rate from a typed quantity', () => {
    const result = deriveCrossCurrency({
      value_minor: 10_000,
      valueUnit: EUR,
      quantityUnit: MAD,
      known: 'quantity',
      quantity_minor: 108_000,
    });
    expect(result.quantity_minor).toBe(108_000);
    // 1080.00 / 100.00 = 10.8 exactly, kept as a rational.
    expect(R.serialize(result.rate as R.Rational)).toBe('54/5');
  });

  it('rounds the derived quantity into whole minor units', () => {
    const result = deriveCrossCurrency({
      value_minor: 333,
      valueUnit: EUR,
      quantityUnit: MAD,
      known: 'rate',
      rate: R.make(3125n, 294n),
    });
    // 3.33 * 3125/294 = 35.395... → 35.40 MAD
    expect(result.quantity_minor).toBe(3540);
  });

  it('keeps the stored pair as the source of truth for the rate', () => {
    const result = deriveCrossCurrency({
      value_minor: 333,
      valueUnit: EUR,
      quantityUnit: MAD,
      known: 'rate',
      rate: R.make(3125n, 294n),
    });
    // The re-derived rate matches 3540/333, not the rate that was typed.
    expect(R.serialize(result.rate as R.Rational)).toBe(R.serialize(R.make(3540n, 333n)));
  });

  it('returns a null rate when the value is zero', () => {
    const result = deriveCrossCurrency({
      value_minor: 0,
      valueUnit: EUR,
      quantityUnit: MAD,
      known: 'quantity',
      quantity_minor: 0,
    });
    expect(result.rate).toBeNull();
  });
});

describe('parseRate', () => {
  it('parses a decimal exactly, without touching a float', () => {
    expect(R.serialize(parseRate('10.75') as R.Rational)).toBe('43/4');
    expect(R.serialize(parseRate('0.1') as R.Rational)).toBe('1/10');
  });

  it('accepts a comma decimal separator', () => {
    expect(R.serialize(parseRate('10,75') as R.Rational)).toBe('43/4');
  });

  it('accepts a GnuCash-style fraction', () => {
    expect(R.serialize(parseRate('3125/294') as R.Rational)).toBe('3125/294');
  });

  it('rejects junk and empty input', () => {
    expect(parseRate('')).toBeNull();
    expect(parseRate('abc')).toBeNull();
    expect(parseRate('1/0')).toBeNull();
  });
});

describe('formatRate', () => {
  it('trims trailing zeros', () => {
    expect(formatRate(R.make(43n, 4n))).toBe('10.75');
    expect(formatRate(R.make(2n, 1n))).toBe('2');
  });

  it('renders a repeating rate to the requested precision', () => {
    expect(formatRate(R.make(3125n, 294n), 4)).toBe('10.6293');
  });
});

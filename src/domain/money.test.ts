import { describe, it, expect } from 'vitest';
import {
  add,
  sub,
  negate,
  sum,
  abs,
  compare,
  multiply,
  allocate,
  allocateEvenly,
  fromDecimalString,
  toDecimalString,
  decimalDigits,
  format,
  NBSP,
  MoneyError,
} from './money';

const EUR = { code: 'EUR', fraction: 100, symbol: '€' };
const BTC = { code: 'BTC', fraction: 100_000_000, symbol: '₿' };
const JPY = { code: 'JPY', fraction: 1, symbol: '¥' };

describe('arithmetic', () => {
  it('adds, subtracts and negates exactly', () => {
    expect(add(1250, 375)).toBe(1625);
    expect(sub(1250, 375)).toBe(875);
    expect(sub(375, 1250)).toBe(-875);
    expect(negate(1250)).toBe(-1250);
    expect(negate(-1250)).toBe(1250);
  });

  it('never produces negative zero', () => {
    expect(Object.is(negate(0), 0)).toBe(true);
    expect(Object.is(abs(-0), 0)).toBe(true);
  });

  it('sums a list', () => {
    expect(sum([100, -40, -60])).toBe(0);
    expect(sum([])).toBe(0);
  });

  it('compares', () => {
    expect(compare(1, 2)).toBe(-1);
    expect(compare(2, 1)).toBe(1);
    expect(compare(2, 2)).toBe(0);
  });

  it('multiplies by an integer factor', () => {
    expect(multiply(1999, 3)).toBe(5997);
    expect(multiply(-1999, 3)).toBe(-5997);
  });

  it('rejects non-integer input', () => {
    expect(() => add(1.5, 1)).toThrow(MoneyError);
    expect(() => sub(1, Number.NaN)).toThrow(MoneyError);
    expect(() => multiply(1, 1.5)).toThrow(MoneyError);
  });

  it('rejects results outside the safe integer range', () => {
    expect(() => add(Number.MAX_SAFE_INTEGER, 1)).toThrow(MoneyError);
  });
});

describe('allocate', () => {
  it('splits evenly when it divides cleanly', () => {
    expect(allocate(1000, [1, 1, 1, 1])).toEqual([250, 250, 250, 250]);
  });

  it('distributes the remainder by largest remainder, earliest index first', () => {
    // 100 / 3 = 33.33 -> 34, 33, 33
    expect(allocate(100, [1, 1, 1])).toEqual([34, 33, 33]);
    expect(sum(allocate(100, [1, 1, 1]))).toBe(100);
  });

  it('respects proportional weights', () => {
    expect(allocate(10_000, [1, 3])).toEqual([2500, 7500]);
    // 5 / (1+1+1) with weights 70/20/10 of 999
    expect(sum(allocate(999, [70, 20, 10]))).toBe(999);
  });

  it('is exact for negative amounts', () => {
    expect(allocate(-100, [1, 1, 1])).toEqual([-34, -33, -33]);
    expect(sum(allocate(-100, [1, 1, 1]))).toBe(-100);
  });

  it('is exact for a wide sweep of amounts and weights', () => {
    const weightSets = [
      [1, 1, 1],
      [1, 2, 3],
      [7, 11, 13, 17],
      [1, 0, 0, 1],
      [999, 1],
      [5],
    ];
    for (const weights of weightSets) {
      for (let amount = -250; amount <= 250; amount++) {
        const parts = allocate(amount, weights);
        expect(parts).toHaveLength(weights.length);
        expect(sum(parts)).toBe(amount);
        for (const p of parts) expect(Number.isInteger(p)).toBe(true);
      }
    }
  });

  it('gives zero-weight entries nothing when there is no remainder pressure', () => {
    expect(allocate(1000, [1, 0])).toEqual([1000, 0]);
  });

  it('handles a zero amount', () => {
    expect(allocate(0, [3, 5, 7])).toEqual([0, 0, 0]);
  });

  it('allocateEvenly is remainder-safe', () => {
    expect(allocateEvenly(10, 3)).toEqual([4, 3, 3]);
    expect(sum(allocateEvenly(9999, 7))).toBe(9999);
  });

  it('rejects degenerate weights', () => {
    expect(() => allocate(100, [])).toThrow(MoneyError);
    expect(() => allocate(100, [0, 0])).toThrow(MoneyError);
    expect(() => allocate(100, [-1, 2])).toThrow(MoneyError);
    expect(() => allocate(100, [1.5, 2])).toThrow(MoneyError);
    expect(() => allocateEvenly(100, 0)).toThrow(MoneyError);
  });
});

describe('decimalDigits', () => {
  it('counts digits for powers of ten', () => {
    expect(decimalDigits(1)).toBe(0);
    expect(decimalDigits(100)).toBe(2);
    expect(decimalDigits(1000)).toBe(3);
    expect(decimalDigits(100_000_000)).toBe(8);
  });

  it('handles non-power-of-ten terminating fractions', () => {
    expect(decimalDigits(8)).toBe(3); // 1/8 = 0.125
    expect(decimalDigits(20)).toBe(2); // 1/20 = 0.05
  });

  it('rejects fractions with no terminating decimal', () => {
    expect(() => decimalDigits(3)).toThrow(MoneyError);
    expect(() => decimalDigits(0)).toThrow(MoneyError);
  });
});

describe('fromDecimalString', () => {
  it('parses plain decimals', () => {
    expect(fromDecimalString('123.45', 100)).toBe(12345);
    expect(fromDecimalString('0.01', 100)).toBe(1);
    expect(fromDecimalString('0', 100)).toBe(0);
    expect(fromDecimalString('7', 100)).toBe(700);
    expect(fromDecimalString('7.5', 100)).toBe(750);
  });

  it('parses signs', () => {
    expect(fromDecimalString('-123.45', 100)).toBe(-12345);
    expect(fromDecimalString('+123.45', 100)).toBe(12345);
    expect(fromDecimalString('−123.45', 100)).toBe(-12345); // unicode minus
  });

  it('strips grouping whitespace and apostrophes', () => {
    expect(fromDecimalString('1 234.56', 100)).toBe(123456);
    expect(fromDecimalString('1 234.56', 100)).toBe(123456);
    expect(fromDecimalString("1'234.56", 100)).toBe(123456);
  });

  it('treats the rightmost of . and , as the decimal separator', () => {
    expect(fromDecimalString('1.234,56', 100)).toBe(123456);
    expect(fromDecimalString('1,234.56', 100)).toBe(123456);
    expect(fromDecimalString('1.234.567,89', 100)).toBe(123456789);
  });

  it('reads a lone comma as a decimal separator unless it looks like grouping', () => {
    expect(fromDecimalString('123,45', 100)).toBe(12345);
    expect(fromDecimalString('1,5', 100)).toBe(150);
    expect(fromDecimalString('1,234', 100)).toBe(123400); // ambiguous -> grouping
  });

  it('handles high-precision commodities', () => {
    expect(fromDecimalString('0.00000001', 100_000_000)).toBe(1);
    expect(fromDecimalString('1.5', 100_000_000)).toBe(150_000_000);
  });

  it('handles zero-decimal commodities', () => {
    expect(fromDecimalString('1500', 1)).toBe(1500);
  });

  it('throws rather than rounding away precision', () => {
    expect(() => fromDecimalString('1.005', 100)).toThrow(MoneyError);
    expect(() => fromDecimalString('0.5', 1)).toThrow(MoneyError);
    expect(() => fromDecimalString('0.000000001', 100_000_000)).toThrow(MoneyError);
  });

  it('rejects junk', () => {
    expect(() => fromDecimalString('', 100)).toThrow(MoneyError);
    expect(() => fromDecimalString('abc', 100)).toThrow(MoneyError);
    expect(() => fromDecimalString('1.2.3', 100)).toThrow(MoneyError);
    expect(() => fromDecimalString('12.34', 0)).toThrow(MoneyError);
  });
});

describe('toDecimalString', () => {
  it('renders with the commodity precision', () => {
    expect(toDecimalString(12345, 100)).toBe('123.45');
    expect(toDecimalString(1, 100)).toBe('0.01');
    expect(toDecimalString(0, 100)).toBe('0.00');
    expect(toDecimalString(-12345, 100)).toBe('-123.45');
    expect(toDecimalString(1500, 1)).toBe('1500');
    expect(toDecimalString(1, 100_000_000)).toBe('0.00000001');
  });

  it('round-trips through fromDecimalString', () => {
    for (const v of [0, 1, -1, 999, -999, 100_000, -123_456_789]) {
      expect(fromDecimalString(toDecimalString(v, 100), 100)).toBe(v);
    }
  });
});

describe('format', () => {
  // The symbol and grouping separators are non-breaking spaces so an amount
  // never wraps mid-number.
  const N = NBSP;

  it('groups and attaches the symbol', () => {
    expect(format(123_456_789, EUR)).toBe(`€${N}1${N}234${N}567.89`);
    expect(format(-123_456_789, EUR)).toBe(`-€${N}1${N}234${N}567.89`);
  });

  it('uses a non-breaking space by default', () => {
    expect(NBSP.charCodeAt(0)).toBe(0x00a0);
    expect(format(100, EUR)).toBe(`€${N}1.00`);
    expect(format(100, EUR)).not.toContain(' ');
  });

  it('honours unit and separator options', () => {
    expect(format(123_456_789, EUR, { unit: 'code', groupSeparator: ',' })).toBe(
      `1,234,567.89${N}EUR`,
    );
    expect(format(12345, EUR, { unit: 'none' })).toBe('123.45');
    expect(format(12345, EUR, { grouping: false, decimalSeparator: ',' })).toBe(`€${N}123,45`);
    expect(format(12345, EUR, { signDisplay: 'always' })).toBe(`+€${N}123.45`);
    expect(format(-12345, EUR, { signDisplay: 'always' })).toBe(`-€${N}123.45`);
    expect(format(0, EUR, { signDisplay: 'always' })).toBe(`€${N}0.00`);
  });

  it('falls back to the code when a commodity has no symbol', () => {
    expect(format(12345, { code: 'MAD', fraction: 100 })).toBe(`MAD${N}123.45`);
  });

  it('formats other commodities', () => {
    expect(format(150_000_000, BTC, { unit: 'code', grouping: false })).toBe(
      `1.50000000${N}BTC`,
    );
    expect(format(1500, JPY, { unit: 'code', grouping: false })).toBe(`1500${N}JPY`);
  });
});

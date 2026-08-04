import { describe, it, expect } from 'vitest';
import * as R from './rational';
import { RationalError } from './rational';

describe('parse / serialize', () => {
  it('parses GnuCash rationals', () => {
    expect(R.parse('3125/294')).toEqual({ num: 3125n, denom: 294n });
    expect(R.parse('-1591/100')).toEqual({ num: -1591n, denom: 100n });
    expect(R.parse('0/100')).toEqual({ num: 0n, denom: 1n });
  });

  it('parses bare integers', () => {
    expect(R.parse('5')).toEqual({ num: 5n, denom: 1n });
    expect(R.parse('-5')).toEqual({ num: -5n, denom: 1n });
  });

  it('reduces on parse', () => {
    expect(R.parse('50/100')).toEqual({ num: 1n, denom: 2n });
    expect(R.parse('-200/100')).toEqual({ num: -2n, denom: 1n });
  });

  it('keeps big values exact', () => {
    // Numerator is coprime with 7, so reduce() leaves it alone. A float64 would
    // have lost the low-order digits long before this point.
    const big = R.parse('123456789012345678901234567891/7');
    expect(R.serialize(big)).toBe('123456789012345678901234567891/7');
    expect(big.num).toBe(123456789012345678901234567891n);
  });

  it('round-trips', () => {
    expect(R.serialize(R.parse('3125/294'))).toBe('3125/294');
  });

  it('rejects junk and zero denominators', () => {
    expect(() => R.parse('')).toThrow(RationalError);
    expect(() => R.parse('1/0')).toThrow(RationalError);
    expect(() => R.parse('1.5')).toThrow(RationalError);
    expect(() => R.parse('a/b')).toThrow(RationalError);
  });
});

describe('reduce', () => {
  it('normalises the sign onto the numerator', () => {
    expect(R.reduce({ num: 1n, denom: -2n })).toEqual({ num: -1n, denom: 2n });
    expect(R.reduce({ num: -1n, denom: -2n })).toEqual({ num: 1n, denom: 2n });
  });

  it('canonicalises zero', () => {
    expect(R.reduce({ num: 0n, denom: 99n })).toEqual({ num: 0n, denom: 1n });
  });

  it('rejects a zero denominator', () => {
    expect(() => R.reduce({ num: 1n, denom: 0n })).toThrow(RationalError);
  });
});

describe('arithmetic', () => {
  const a = R.make(3125, 294);
  const b = R.make(2, 3);

  it('multiplies exactly', () => {
    expect(R.multiply(a, b)).toEqual(R.make(6250, 882));
    expect(R.multiply(a, R.ZERO)).toEqual(R.ZERO);
  });

  it('divides exactly', () => {
    expect(R.divide(a, b)).toEqual(R.make(9375, 588));
    expect(() => R.divide(a, R.ZERO)).toThrow(RationalError);
  });

  it('inverts', () => {
    expect(R.invert(a)).toEqual({ num: 294n, denom: 3125n });
    expect(R.invert(R.invert(a))).toEqual(a);
    expect(R.invert(R.make(-1, 2))).toEqual({ num: -2n, denom: 1n });
    expect(() => R.invert(R.ZERO)).toThrow(RationalError);
  });

  it('adds and subtracts', () => {
    expect(R.addR(R.make(1, 2), R.make(1, 3))).toEqual(R.make(5, 6));
    expect(R.subR(R.make(1, 2), R.make(1, 3))).toEqual(R.make(1, 6));
    expect(R.subR(a, a)).toEqual(R.ZERO);
  });

  it('negates and tests zero', () => {
    expect(R.negate(R.make(1, 2))).toEqual({ num: -1n, denom: 2n });
    expect(R.isZero(R.ZERO)).toBe(true);
    expect(R.isZero(R.ONE)).toBe(false);
  });

  it('compares without floats', () => {
    expect(R.compare(R.make(1, 3), R.make(1, 2))).toBe(-1);
    expect(R.compare(R.make(1, 2), R.make(1, 3))).toBe(1);
    expect(R.compare(R.make(2, 4), R.make(1, 2))).toBe(0);
    expect(R.equals(R.make(2, 4), R.make(1, 2))).toBe(true);
    // Values that would collide as float64.
    const x = R.make(10n ** 20n + 1n, 10n ** 20n);
    const y = R.make(10n ** 20n + 2n, 10n ** 20n);
    expect(R.compare(x, y)).toBe(-1);
  });
});

describe('toMinor', () => {
  it('converts exact values', () => {
    expect(R.toMinor(R.parse('1591/100'), 100)).toBe(1591);
    expect(R.toMinor(R.parse('-1591/100'), 100)).toBe(-1591);
    expect(R.toMinor(R.parse('0/100'), 100)).toBe(0);
    expect(R.toMinor(R.parse('5'), 100)).toBe(500);
    expect(R.toMinor(R.parse('1/8'), 100_000_000)).toBe(12_500_000);
  });

  it('throws on a remainder instead of rounding', () => {
    // 1/3 EUR cannot be expressed in cents.
    expect(() => R.toMinor(R.parse('1/3'), 100)).toThrow(RationalError);
    expect(() => R.toMinor(R.parse('3125/294'), 100)).toThrow(RationalError);
    // The error must name the offending value.
    expect(() => R.toMinor(R.parse('1/3'), 100)).toThrow(/1\/3/);
    expect(() => R.toMinor(R.parse('1/3'), 100)).toThrow(/refusing to round/);
  });

  it('rejects bad fractions', () => {
    expect(() => R.toMinor(R.ONE, 0)).toThrow(RationalError);
    expect(() => R.toMinor(R.ONE, -100)).toThrow(RationalError);
    expect(() => R.toMinor(R.ONE, 1.5)).toThrow(RationalError);
  });

  it('rejects values that overflow safe integers', () => {
    expect(() => R.toMinor(R.make(10n ** 20n, 1n), 100)).toThrow(RationalError);
  });
});

describe('toMinorRounded', () => {
  it('rounds half away from zero', () => {
    expect(R.toMinorRounded(R.parse('1/3'), 100)).toBe(33);
    expect(R.toMinorRounded(R.parse('2/3'), 100)).toBe(67);
    expect(R.toMinorRounded(R.parse('-1/3'), 100)).toBe(-33);
    expect(R.toMinorRounded(R.parse('-2/3'), 100)).toBe(-67);
    expect(R.toMinorRounded(R.parse('1/200'), 100)).toBe(1); // 0.005 -> 1
    expect(R.toMinorRounded(R.parse('-1/200'), 100)).toBe(-1);
  });

  it('agrees with toMinor when the division is exact', () => {
    for (const s of ['1591/100', '-1591/100', '0/1', '5']) {
      expect(R.toMinorRounded(R.parse(s), 100)).toBe(R.toMinor(R.parse(s), 100));
    }
  });
});

describe('fromMinor', () => {
  it('builds a reduced rational', () => {
    expect(R.fromMinor(1591, 100)).toEqual({ num: 1591n, denom: 100n });
    expect(R.fromMinor(100, 100)).toEqual({ num: 1n, denom: 1n });
    expect(R.fromMinor(-50, 100)).toEqual({ num: -1n, denom: 2n });
  });

  it('round-trips through toMinor', () => {
    for (const v of [0, 1, -1, 999, -123_456]) {
      expect(R.toMinor(R.fromMinor(v, 100), 100)).toBe(v);
    }
  });

  it('rejects non-integers', () => {
    expect(() => R.fromMinor(1.5, 100)).toThrow(RationalError);
  });
});

describe('toApproximateNumber', () => {
  it('approximates for display', () => {
    expect(R.toApproximateNumber(R.parse('3125/294'))).toBeCloseTo(10.6292517, 6);
    expect(R.toApproximateNumber(R.parse('1/2'))).toBe(0.5);
  });
});

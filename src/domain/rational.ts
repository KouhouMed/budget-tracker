/**
 * Exact rational arithmetic on `bigint`.
 *
 * GnuCash stores every amount and price as a `"num/denom"` string. Keeping them
 * as exact rationals means an imported price like `3125/294` is never rounded
 * into a float and back.
 */

import type { Minor } from './types';

export interface Rational {
  num: bigint;
  denom: bigint;
}

export class RationalError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RationalError';
  }
}

function gcd(a: bigint, b: bigint): bigint {
  let x = a < 0n ? -a : a;
  let y = b < 0n ? -b : b;
  while (y !== 0n) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x;
}

/**
 * Reduce to lowest terms with a positive denominator.
 */
export function reduce(r: Rational): Rational {
  if (r.denom === 0n) throw new RationalError('rational denominator must not be zero');
  let { num, denom } = r;
  if (denom < 0n) {
    num = -num;
    denom = -denom;
  }
  if (num === 0n) return { num: 0n, denom: 1n };
  const g = gcd(num, denom);
  return { num: num / g, denom: denom / g };
}

/** Construct a reduced rational. */
export function make(num: bigint | number | string, denom: bigint | number | string = 1n): Rational {
  return reduce({ num: BigInt(num), denom: BigInt(denom) });
}

export const ZERO: Rational = { num: 0n, denom: 1n };
export const ONE: Rational = { num: 1n, denom: 1n };

const RATIONAL_RE = /^\s*([+-]?\d+)\s*(?:\/\s*(\d+))?\s*$/;

/**
 * Parse a GnuCash rational string: `"3125/294"`, `"-1591/100"`, or a bare
 * integer `"5"`.
 */
export function parse(input: string): Rational {
  const m = RATIONAL_RE.exec(input);
  if (!m) throw new RationalError(`cannot parse "${input}" as a rational`);
  const num = BigInt(m[1] as string);
  const denom = m[2] === undefined ? 1n : BigInt(m[2]);
  if (denom === 0n) throw new RationalError(`rational "${input}" has a zero denominator`);
  return reduce({ num, denom });
}

/** Render as `"num/denom"` (GnuCash form). */
export function serialize(r: Rational): string {
  return `${r.num}/${r.denom}`;
}

export function multiply(a: Rational, b: Rational): Rational {
  return reduce({ num: a.num * b.num, denom: a.denom * b.denom });
}

export function divide(a: Rational, b: Rational): Rational {
  if (b.num === 0n) throw new RationalError('division by a zero rational');
  return reduce({ num: a.num * b.denom, denom: a.denom * b.num });
}

/** Multiplicative inverse. Throws on zero. */
export function invert(r: Rational): Rational {
  if (r.num === 0n) throw new RationalError('cannot invert a zero rational');
  return reduce({ num: r.denom, denom: r.num });
}

export function addR(a: Rational, b: Rational): Rational {
  return reduce({ num: a.num * b.denom + b.num * a.denom, denom: a.denom * b.denom });
}

export function subR(a: Rational, b: Rational): Rational {
  return reduce({ num: a.num * b.denom - b.num * a.denom, denom: a.denom * b.denom });
}

export function negate(r: Rational): Rational {
  return { num: -r.num, denom: r.denom };
}

export function isZero(r: Rational): boolean {
  return r.num === 0n;
}

export function equals(a: Rational, b: Rational): boolean {
  return compare(a, b) === 0;
}

export function compare(a: Rational, b: Rational): number {
  const left = a.num * b.denom;
  const right = b.num * a.denom;
  return left < right ? -1 : left > right ? 1 : 0;
}

/**
 * Convert to minor units of a commodity with the given `fraction`.
 *
 * **Asserts the division is exact.** A remainder means the commodity fraction
 * is wrong for this value, and the importer must fail loudly rather than round
 * (see docs/DATA-MODEL.md "Migration from GnuCash", step 4).
 */
export function toMinor(r: Rational, fraction: number): Minor {
  if (!Number.isSafeInteger(fraction) || fraction <= 0) {
    throw new RationalError(`commodity fraction must be a positive integer, got ${fraction}`);
  }
  const f = BigInt(fraction);
  const numerator = r.num * f;
  if (numerator % r.denom !== 0n) {
    throw new RationalError(
      `${serialize(r)} is not an exact multiple of 1/${fraction} — refusing to round`,
    );
  }
  const minor = numerator / r.denom;
  if (minor > BigInt(Number.MAX_SAFE_INTEGER) || minor < -BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new RationalError(`${serialize(r)} overflows the safe integer range in minor units`);
  }
  return Number(minor);
}

/**
 * Convert to minor units, rounding half away from zero. Only for genuine
 * conversions (FX), never for reading stored ledger values.
 */
export function toMinorRounded(r: Rational, fraction: number): Minor {
  if (!Number.isSafeInteger(fraction) || fraction <= 0) {
    throw new RationalError(`commodity fraction must be a positive integer, got ${fraction}`);
  }
  const f = BigInt(fraction);
  const numerator = r.num * f;
  const denom = r.denom; // always positive after reduce()

  const negative = numerator < 0n;
  const magnitude = negative ? -numerator : numerator;
  const q = magnitude / denom;
  const rem = magnitude - q * denom;
  const rounded = rem * 2n >= denom ? q + 1n : q;
  const signed = negative ? -rounded : rounded;
  if (signed > BigInt(Number.MAX_SAFE_INTEGER) || signed < -BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new RationalError(`${serialize(r)} overflows the safe integer range in minor units`);
  }
  return Number(signed);
}

/** Build a rational from a minor amount, e.g. `1591` @ 100 → `1591/100`. */
export function fromMinor(minor: Minor, fraction: number): Rational {
  if (!Number.isSafeInteger(minor)) {
    throw new RationalError(`minor amount must be a safe integer, got ${minor}`);
  }
  return make(BigInt(minor), BigInt(fraction));
}

/**
 * Approximate as a JS number. Display and charting only — never feed the result
 * back into ledger math.
 */
export function toApproximateNumber(r: Rational): number {
  return Number(r.num) / Number(r.denom);
}

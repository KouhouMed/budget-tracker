/**
 * Minor-unit integer money arithmetic.
 *
 * Every amount is an integer in the commodity's smallest unit. **No floating
 * point appears in any code path here** — parsing, formatting, allocation and
 * rounding are all done with `bigint` and integer `number` operations.
 */

import type { CommodityUnit, Minor } from './types';

export class MoneyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MoneyError';
  }
}

/** JS integers are exact to 2^53-1; every minor amount must stay inside that. */
const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);
const MIN_SAFE = -MAX_SAFE;

function assertInteger(value: number, what: string): void {
  if (!Number.isInteger(value)) {
    throw new MoneyError(`${what} must be an integer minor amount, got ${value}`);
  }
  if (!Number.isSafeInteger(value)) {
    throw new MoneyError(`${what} exceeds the safe integer range: ${value}`);
  }
}

function toSafeNumber(value: bigint, what: string): number {
  if (value > MAX_SAFE || value < MIN_SAFE) {
    throw new MoneyError(`${what} overflows the safe integer range: ${value}`);
  }
  return Number(value);
}

// ---------------------------------------------------------------------------
// Arithmetic
// ---------------------------------------------------------------------------

export function add(a: Minor, b: Minor): Minor {
  assertInteger(a, 'add(a)');
  assertInteger(b, 'add(b)');
  return toSafeNumber(BigInt(a) + BigInt(b), 'add result');
}

export function sub(a: Minor, b: Minor): Minor {
  assertInteger(a, 'sub(a)');
  assertInteger(b, 'sub(b)');
  return toSafeNumber(BigInt(a) - BigInt(b), 'sub result');
}

export function negate(a: Minor): Minor {
  assertInteger(a, 'negate(a)');
  // -0 is not a useful money value.
  return a === 0 ? 0 : -a;
}

export function sum(values: readonly Minor[]): Minor {
  let acc = 0n;
  for (const v of values) {
    assertInteger(v, 'sum element');
    acc += BigInt(v);
  }
  return toSafeNumber(acc, 'sum result');
}

export function abs(a: Minor): Minor {
  assertInteger(a, 'abs(a)');
  return a < 0 ? -a : a === 0 ? 0 : a;
}

export function compare(a: Minor, b: Minor): number {
  assertInteger(a, 'compare(a)');
  assertInteger(b, 'compare(b)');
  return a < b ? -1 : a > b ? 1 : 0;
}

export function isZero(a: Minor): boolean {
  return a === 0;
}

/**
 * Multiply a minor amount by an integer factor.
 */
export function multiply(a: Minor, factor: number): Minor {
  assertInteger(a, 'multiply(a)');
  assertInteger(factor, 'multiply(factor)');
  return toSafeNumber(BigInt(a) * BigInt(factor), 'multiply result');
}

// ---------------------------------------------------------------------------
// Allocation
// ---------------------------------------------------------------------------

/**
 * Split `amount` across `weights` proportionally, distributing the indivisible
 * remainder by the largest-remainder method (ties broken by index order).
 *
 * **Invariant:** `sum(allocate(amount, weights)) === amount`, exactly, for every
 * input — including negative amounts and weights that do not divide evenly.
 *
 * @param amount  minor units to distribute
 * @param weights non-negative integers, at least one of which is > 0
 */
export function allocate(amount: Minor, weights: readonly number[]): Minor[] {
  assertInteger(amount, 'allocate(amount)');
  if (weights.length === 0) {
    throw new MoneyError('allocate requires at least one weight');
  }

  let total = 0n;
  const w: bigint[] = [];
  for (const raw of weights) {
    if (!Number.isSafeInteger(raw) || raw < 0) {
      throw new MoneyError(`allocate weights must be non-negative integers, got ${raw}`);
    }
    const b = BigInt(raw);
    w.push(b);
    total += b;
  }
  if (total === 0n) {
    throw new MoneyError('allocate weights must not all be zero');
  }

  // Work on the magnitude so floor-division bias is symmetric for +/- amounts,
  // then re-apply the sign. This is what makes the sum exact in both directions.
  const negative = amount < 0;
  const magnitude = BigInt(negative ? -amount : amount);

  const base: bigint[] = new Array<bigint>(w.length);
  const remainder: bigint[] = new Array<bigint>(w.length);
  let distributed = 0n;

  for (let i = 0; i < w.length; i++) {
    const wi = w[i] as bigint;
    const product = magnitude * wi;
    const q = product / total; // bigint division truncates; operands are >= 0
    base[i] = q;
    remainder[i] = product - q * total;
    distributed += q;
  }

  let leftover = magnitude - distributed;

  // Hand out the leftover units to the largest fractional remainders first.
  const order = base.map((_, i) => i).sort((x, y) => {
    const rx = remainder[x] as bigint;
    const ry = remainder[y] as bigint;
    if (rx === ry) return x - y;
    return rx > ry ? -1 : 1;
  });

  for (const idx of order) {
    if (leftover <= 0n) break;
    base[idx] = (base[idx] as bigint) + 1n;
    leftover -= 1n;
  }

  return base.map((v, i) =>
    toSafeNumber(negative ? -v : v, `allocate result[${i}]`),
  );
}

/** Split `amount` into `n` equal parts, remainder-safe. */
export function allocateEvenly(amount: Minor, n: number): Minor[] {
  if (!Number.isSafeInteger(n) || n <= 0) {
    throw new MoneyError(`allocateEvenly requires a positive count, got ${n}`);
  }
  return allocate(amount, new Array<number>(n).fill(1));
}

// ---------------------------------------------------------------------------
// Decimal string conversion
// ---------------------------------------------------------------------------

function pow10(n: number): bigint {
  let r = 1n;
  for (let i = 0; i < n; i++) r *= 10n;
  return r;
}

function assertFraction(fraction: number): bigint {
  if (!Number.isSafeInteger(fraction) || fraction <= 0) {
    throw new MoneyError(`commodity fraction must be a positive integer, got ${fraction}`);
  }
  return BigInt(fraction);
}

/** Number of decimal digits needed to render 1/fraction, when it terminates. */
export function decimalDigits(fraction: number): number {
  assertFraction(fraction);
  let f = fraction;
  let twos = 0;
  let fives = 0;
  while (f % 2 === 0) {
    f /= 2;
    twos++;
  }
  while (f % 5 === 0) {
    f /= 5;
    fives++;
  }
  if (f !== 1) {
    throw new MoneyError(
      `commodity fraction ${fraction} has no terminating decimal representation`,
    );
  }
  return Math.max(twos, fives);
}

const NUMBER_RE = /^([+-]?)(\d+)(?:\.(\d+))?$/;

/**
 * Parse a human decimal string into minor units. Exact — throws rather than
 * rounds when the value has more precision than the commodity allows.
 *
 * Accepts an optional sign, ASCII/typographic minus, spaces (incl. NBSP) and
 * `_` as grouping, and `.` or `,` as the decimal separator. When both `.` and
 * `,` are present the **last** one is the decimal separator and the other is a
 * grouping separator. When only `,` is present it is read as a decimal
 * separator unless it is followed by exactly three digits (ambiguous with
 * European grouping), in which case it is read as grouping.
 */
export function fromDecimalString(input: string, fraction: number): Minor {
  const f = assertFraction(fraction);

  let s = String(input)
    .replace(/[−‒–—]/g, '-') // unicode minus / dashes
    .replace(/[\s_]/g, '') // \s already covers NBSP and narrow NBSP
    .replace(/[’']/g, ''); // apostrophe grouping (fr-CH)

  if (s === '') throw new MoneyError('cannot parse an empty amount');

  const lastDot = s.lastIndexOf('.');
  const lastComma = s.lastIndexOf(',');

  if (lastDot >= 0 && lastComma >= 0) {
    // The rightmost of the two is the decimal separator; the other is grouping.
    const decimalAt = Math.max(lastDot, lastComma);
    const head = s.slice(0, decimalAt).replace(/[.,]/g, '');
    const tail = s.slice(decimalAt + 1);
    s = `${head}.${tail}`;
  } else if (lastComma >= 0) {
    const decimals = s.length - lastComma - 1;
    const onlyOne = s.indexOf(',') === lastComma;
    if (onlyOne && decimals !== 3) {
      s = `${s.slice(0, lastComma)}.${s.slice(lastComma + 1)}`;
    } else {
      s = s.replace(/,/g, '');
    }
  }

  const m = NUMBER_RE.exec(s);
  if (!m) throw new MoneyError(`cannot parse "${input}" as a decimal amount`);

  const sign = m[1] === '-' ? -1n : 1n;
  const whole = m[2] as string;
  const frac = m[3] ?? '';

  // value = whole.frac = (whole * 10^d + frac) / 10^d
  const scaled = BigInt(whole + frac);
  const denom = pow10(frac.length);

  const numerator = scaled * f;
  if (numerator % denom !== 0n) {
    throw new MoneyError(
      `"${input}" has more precision than fraction ${fraction} can represent exactly`,
    );
  }
  return toSafeNumber(sign * (numerator / denom), 'fromDecimalString result');
}

/**
 * Render minor units as an exact plain decimal string (no grouping, `.` as the
 * decimal separator, always `decimalDigits(fraction)` decimals).
 */
export function toDecimalString(minor: Minor, fraction: number): string {
  assertInteger(minor, 'toDecimalString(minor)');
  const f = assertFraction(fraction);
  const digits = decimalDigits(fraction);

  const negative = minor < 0;
  const magnitude = BigInt(negative ? -minor : minor);

  const scale = pow10(digits);
  // magnitude/f expressed with `digits` decimals: magnitude * scale / f
  const scaled = magnitude * scale;
  if (scaled % f !== 0n) {
    throw new MoneyError(
      `minor amount ${minor} is not exactly representable with fraction ${fraction}`,
    );
  }
  const total = scaled / f;

  const whole = total / scale;
  const rest = total % scale;
  const body = digits === 0 ? `${whole}` : `${whole}.${rest.toString().padStart(digits, '0')}`;
  return negative ? `-${body}` : body;
}

// ---------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------

/**
 * Non-breaking space. Used between the symbol and the amount, and as the
 * default grouping separator, so a formatted amount never wraps mid-number.
 */
export const NBSP = '\u00A0';

export interface FormatOptions {
  /** Show a grouping separator in the integer part. Default `true`. */
  grouping?: boolean;
  groupSeparator?: string;
  decimalSeparator?: string;
  /** Prefix/suffix the commodity symbol or code. Default `'symbol'`. */
  unit?: 'symbol' | 'code' | 'none';
  /** Force a leading `+` on positive amounts. */
  signDisplay?: 'auto' | 'always';
}

function group(digitsStr: string, separator: string): string {
  let out = '';
  for (let i = 0; i < digitsStr.length; i++) {
    if (i > 0 && (digitsStr.length - i) % 3 === 0) out += separator;
    out += digitsStr[i];
  }
  return out;
}

/**
 * Format a minor amount for display. Built from the exact decimal string, so
 * no float ever touches the value.
 */
export function format(
  minor: Minor,
  commodity: CommodityUnit & { symbol?: string | null },
  options: FormatOptions = {},
): string {
  const {
    grouping = true,
    groupSeparator = NBSP,
    decimalSeparator = '.',
    unit = 'symbol',
    signDisplay = 'auto',
  } = options;

  const plain = toDecimalString(minor, commodity.fraction);
  const negative = plain.startsWith('-');
  const bare = negative ? plain.slice(1) : plain;
  const dot = bare.indexOf('.');
  const whole = dot === -1 ? bare : bare.slice(0, dot);
  const frac = dot === -1 ? '' : bare.slice(dot + 1);

  let body = grouping ? group(whole, groupSeparator) : whole;
  if (frac) body += decimalSeparator + frac;

  const sign = negative ? '-' : signDisplay === 'always' && minor > 0 ? '+' : '';

  if (unit === 'none') return sign + body;
  if (unit === 'code') return `${sign}${body}${NBSP}${commodity.code}`;
  const symbol = commodity.symbol || commodity.code;
  return `${sign}${symbol}${NBSP}${body}`;
}

/** Convenience alias matching the domain vocabulary. */
export const parse = fromDecimalString;

/**
 * Reading amounts written by a bank.
 *
 * A statement export states the same number a dozen ways: `1,234.56`,
 * `1.234,56`, `1 234,56` (with a non-breaking or narrow space), `€1.234,56`,
 * `1234,56 EUR`, `1234.56-` for a debit, `(1.234,56)` for the same thing in an
 * accountant's hand. All of them are the same quantity, and none of them is a
 * float.
 *
 * Everything here normalises the text and then hands it to
 * {@link fromDecimalString}, so there is exactly one conversion from characters
 * to minor units in the whole app and it is the exact, bigint one. Nothing in
 * this module multiplies by 100.
 */

import { decimalDigits, fromDecimalString, MoneyError } from '../money';
import type { Minor } from '../types';

export class AmountParseError extends Error {
  /** The text that could not be read, for the preview's error column. */
  readonly input: string;
  constructor(input: string, detail: string) {
    super(`cannot read "${input}" as an amount: ${detail}`);
    this.name = 'AmountParseError';
    this.input = input;
  }
}

/**
 * How the file separates decimals.
 *
 * `auto` decides per value and is right for almost every file; the two explicit
 * settings exist because one ambiguous file — every amount a round thousand —
 * cannot be decided from the data, and guessing silently would be off by 1000×.
 */
export const DECIMAL_STYLES = ['auto', 'dot', 'comma'] as const;
export type DecimalStyle = (typeof DECIMAL_STYLES)[number];

export const DECIMAL_STYLE_LABELS: Record<DecimalStyle, string> = {
  auto: 'Detect per value',
  dot: '1,234.56 — dot decimal',
  comma: '1.234,56 — comma decimal',
};

/**
 * Characters that are grouping separators and never part of the number.
 * `\s` already covers NBSP and the narrow NBSP that French and Swiss locales
 * group with, so they do not need listing.
 */
const GROUPING = /[\s_'’]/g;

/** Currency symbols, ISO codes and stray brackets a bank glues onto the amount. */
const UNIT_TEXT = /[^\d.,+-]/g;

/** Unicode minus signs and dashes a spreadsheet may have introduced. */
const UNICODE_MINUS = /[−‒–—]/g;

export interface NormalizedAmount {
  /** Unsigned, `.` as the decimal separator, no grouping. */
  digits: string;
  negative: boolean;
}

/**
 * Strip everything that is not the number, and decide which separator is the
 * decimal one.
 *
 * `maxDecimals` is the commodity's precision, and it is what resolves the one
 * genuinely ambiguous case: a single separator followed by exactly three
 * digits. `1.234` is 1234 in a two-decimal currency because 1.234 is not
 * expressible there at all, and 1.234 in an eight-decimal one. Deciding it from
 * the commodity rather than from a guess is the difference between an exact
 * answer and a 1000× error.
 */
export function normalizeAmountText(
  raw: string,
  options: { style?: DecimalStyle; maxDecimals?: number } = {},
): NormalizedAmount {
  const style = options.style ?? 'auto';
  const maxDecimals = options.maxDecimals ?? 2;

  let s = String(raw).replace(UNICODE_MINUS, '-').trim();
  if (s === '') throw new AmountParseError(raw, 'it is empty');

  // Parentheses are the accountant's minus. Detect before stripping symbols,
  // because `(1.234,56)` and `-1.234,56` must reach the same place.
  let negative = false;
  const parenthesised = /^\((.*)\)$/.exec(s);
  if (parenthesised) {
    negative = true;
    s = (parenthesised[1] ?? '').trim();
  }

  // A trailing minus (`1234.56-`) is what mainframe-era exports emit; a leading
  // one is what everything else does. Both are the same sign.
  if (s.endsWith('-')) {
    negative = !negative;
    s = s.slice(0, -1).trim();
  }
  if (s.startsWith('-')) {
    negative = !negative;
    s = s.slice(1).trim();
  }
  if (s.startsWith('+')) s = s.slice(1).trim();

  // "DB"/"CR" suffixes, currency symbols, ISO codes — none of them are digits.
  const upper = s.toUpperCase();
  if (/\bDB\b|\bDR\b/.test(upper)) negative = true;
  s = s.replace(UNIT_TEXT, '').trim();
  s = s.replace(GROUPING, '');

  // A second sign may have been hiding behind a symbol ("€-12,50").
  if (s.startsWith('-')) {
    negative = !negative;
    s = s.slice(1);
  }
  if (s.startsWith('+')) s = s.slice(1);

  if (s === '') throw new AmountParseError(raw, 'it contains no digits');
  if (/[^\d.,]/.test(s)) throw new AmountParseError(raw, 'it contains characters that are not digits');
  // `12,,34` is a damaged field, not a number with an empty group.
  if (/[.,]{2,}/.test(s)) throw new AmountParseError(raw, 'it has two separators in a row');

  const lastDot = s.lastIndexOf('.');
  const lastComma = s.lastIndexOf(',');

  let digits: string;

  if (style === 'dot') {
    digits = s.replace(/,/g, '');
  } else if (style === 'comma') {
    digits = s.replace(/\./g, '').replace(/,/g, '.');
  } else if (lastDot >= 0 && lastComma >= 0) {
    // Both present: the rightmost one is the decimal separator and the other is
    // grouping. No ambiguity is possible.
    const decimalAt = Math.max(lastDot, lastComma);
    digits = `${s.slice(0, decimalAt).replace(/[.,]/g, '')}.${s.slice(decimalAt + 1)}`;
  } else if (lastDot >= 0 || lastComma >= 0) {
    const separator = lastDot >= 0 ? '.' : ',';
    const occurrences = s.split(separator).length - 1;
    const tail = s.length - Math.max(lastDot, lastComma) - 1;

    if (occurrences > 1) {
      // `1.234.567` — repeated, so it can only be grouping.
      digits = s.replace(/[.,]/g, '');
    } else if (tail === 3 && maxDecimals < 3 && s.length - tail - 1 > 0) {
      // The ambiguous case, resolved by the commodity: three decimals do not
      // exist here, so this is a thousands separator.
      digits = s.replace(/[.,]/g, '');
    } else {
      digits = `${s.slice(0, Math.max(lastDot, lastComma)).replace(/[.,]/g, '')}.${s.slice(Math.max(lastDot, lastComma) + 1)}`;
    }
  } else {
    digits = s;
  }

  if (digits.startsWith('.')) digits = `0${digits}`;
  if (digits.endsWith('.')) digits = digits.slice(0, -1);
  if (digits === '' || !/^\d+(\.\d+)?$/.test(digits)) {
    throw new AmountParseError(raw, 'it is not a number');
  }

  // -0 is not a sign, it is a zero.
  if (/^0+(\.0+)?$/.test(digits)) negative = false;

  return { digits, negative };
}

/**
 * Parse a bank's amount into exact minor units.
 *
 * @throws {AmountParseError} when the text is not a number, or carries more
 * precision than the commodity can hold — a statement stating tenths of a cent
 * is a statement this app must not silently round.
 */
export function parseAmount(
  raw: string,
  fraction: number,
  style: DecimalStyle = 'auto',
): Minor {
  let maxDecimals = 2;
  try {
    maxDecimals = decimalDigits(fraction);
  } catch {
    // A fraction with no terminating decimal is the money layer's problem, and
    // it will raise it below. Two decimals is the right assumption meanwhile.
  }

  const { digits, negative } = normalizeAmountText(raw, { style, maxDecimals });
  try {
    return fromDecimalString(negative ? `-${digits}` : digits, fraction);
  } catch (err) {
    throw new AmountParseError(raw, err instanceof MoneyError ? err.message : String(err));
  }
}

/** `parseAmount` that returns `null` for blank input rather than throwing. */
export function parseAmountOrNull(
  raw: string | null | undefined,
  fraction: number,
  style: DecimalStyle = 'auto',
): Minor | null {
  if (raw === null || raw === undefined || String(raw).trim() === '') return null;
  return parseAmount(raw, fraction, style);
}

/**
 * Fold a debit column and a credit column into one signed amount.
 *
 * Banks that split the two write the magnitude in both, so a debit is negated
 * here. A row with figures in both columns is not a row this can interpret, and
 * saying so beats netting them and hoping.
 */
export function combineDebitCredit(
  debit: string | null | undefined,
  credit: string | null | undefined,
  fraction: number,
  style: DecimalStyle = 'auto',
): Minor {
  const d = parseAmountOrNull(debit, fraction, style);
  const c = parseAmountOrNull(credit, fraction, style);

  if (d !== null && c !== null && d !== 0 && c !== 0) {
    throw new AmountParseError(
      `${String(debit)} / ${String(credit)}`,
      'both the debit and the credit column carry a value',
    );
  }
  if (d !== null && d !== 0) return d < 0 ? d : -d;
  if (c !== null && c !== 0) return c < 0 ? -c : c;
  if (d === null && c === null) {
    throw new AmountParseError('', 'both the debit and the credit column are empty');
  }
  return 0;
}

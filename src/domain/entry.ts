/**
 * Transaction-entry maths: the split draft model, cross-currency derivation and
 * rate parsing.
 *
 * The form owns the pixels; this module owns the arithmetic, so "is it balanced
 * yet" and "what is the third number" are answerable without rendering anything.
 */

import { imbalanceOf } from './balance';
import { impliedRate } from './fx';
import { negate } from './money';
import * as R from './rational';
import type { Rational } from './rational';
import type { CommodityUnit, Minor, ReconcileState } from './types';

/** A split as the entry form holds it — ids are local until saved. */
export interface SplitDraft {
  /** Stable key while editing. Reused as the row id on save when it is a uuid. */
  key: string;
  /** Existing split id, or `null` for a new row. */
  id: string | null;
  account_id: string | null;
  /** In the transaction currency. */
  value_minor: Minor;
  /** In the account's commodity. Equal to `value_minor` for same-currency rows. */
  quantity_minor: Minor;
  memo: string | null;
  reconcile_state: ReconcileState;
}

export function emptySplitDraft(key: string): SplitDraft {
  return {
    key,
    id: null,
    account_id: null,
    value_minor: 0,
    quantity_minor: 0,
    memo: null,
    reconcile_state: 'n',
  };
}

/**
 * How far the draft is from balancing. `0` means it can be saved; the sign tells
 * the user which way the missing amount runs.
 */
export function draftImbalance(splits: readonly SplitDraft[]): Minor {
  return imbalanceOf(splits.filter((s) => s.account_id !== null));
}

export function isDraftBalanced(splits: readonly SplitDraft[]): boolean {
  return draftImbalance(splits) === 0;
}

/** Reasons a draft cannot be saved, in the order the form should surface them. */
export function validateDraft(splits: readonly SplitDraft[]): string[] {
  const problems: string[] = [];
  const usable = splits.filter((s) => s.account_id !== null);

  if (usable.length < 2) {
    problems.push('A transaction needs at least two lines with an account.');
  }
  if (splits.some((s) => s.account_id === null && s.value_minor !== 0)) {
    problems.push('Every line with an amount needs an account.');
  }
  const imbalance = draftImbalance(splits);
  if (usable.length >= 2 && imbalance !== 0) {
    problems.push('The splits do not balance yet.');
  }
  return problems;
}

/**
 * Add the imbalance to `targetKey`'s line, or append a new line for it.
 *
 * `quantity_minor` tracks `value_minor` only when the target account shares the
 * transaction currency — otherwise the caller must supply the converted amount,
 * because inventing a rate here would fabricate FX history.
 */
export function autoBalanceDraft(
  splits: readonly SplitDraft[],
  target: { key?: string; account_id: string; quantity_minor?: Minor },
  newKey = 'auto-balance',
): SplitDraft[] {
  const imbalance = draftImbalance(splits);
  if (imbalance === 0) return [...splits];
  const delta = negate(imbalance);

  if (target.key) {
    return splits.map((s) => {
      if (s.key !== target.key) return s;
      const value_minor = s.value_minor + delta;
      return {
        ...s,
        account_id: target.account_id,
        value_minor,
        quantity_minor: target.quantity_minor ?? value_minor,
      };
    });
  }

  return [
    ...splits,
    {
      ...emptySplitDraft(newKey),
      account_id: target.account_id,
      value_minor: delta,
      quantity_minor: target.quantity_minor ?? delta,
    },
  ];
}

// ---------------------------------------------------------------------------
// Cross-currency entry
// ---------------------------------------------------------------------------

/**
 * A cross-currency line has three related numbers and the user supplies two:
 * the amount in the transaction currency, the amount in the account's
 * commodity, and the rate between them. Whichever one was not typed is derived.
 */
export type CrossCurrencyKnown = 'rate' | 'quantity';

export interface CrossCurrencyInput {
  /** Amount in the transaction currency. Always known — it is what was spent. */
  value_minor: Minor;
  valueUnit: CommodityUnit;
  quantityUnit: CommodityUnit;
  /** Which of the other two the user supplied. */
  known: CrossCurrencyKnown;
  /** Units of `quantityUnit` per one unit of `valueUnit`. Used when `known === 'rate'`. */
  rate?: Rational | null;
  /** Amount in the account's commodity. Used when `known === 'quantity'`. */
  quantity_minor?: Minor | null;
}

export interface CrossCurrencyResult {
  value_minor: Minor;
  quantity_minor: Minor;
  /** The rate actually implied by the stored pair — this is what gets written back. */
  rate: Rational | null;
}

/**
 * Derive the missing member of the (value, quantity, rate) triple.
 *
 * The returned `rate` is always re-derived from the final integer pair, not the
 * rate that was typed: the stored pair is the truth, and a rate that does not
 * match it to the cent would be a lie in the price history.
 */
export function deriveCrossCurrency(input: CrossCurrencyInput): CrossCurrencyResult {
  const { value_minor, valueUnit, quantityUnit } = input;

  let quantity_minor: Minor;
  if (input.known === 'quantity') {
    quantity_minor = input.quantity_minor ?? 0;
  } else if (input.rate && !R.isZero(input.rate)) {
    quantity_minor = R.toMinorRounded(
      R.multiply(R.fromMinor(value_minor, valueUnit.fraction), input.rate),
      quantityUnit.fraction,
    );
  } else {
    quantity_minor = 0;
  }

  return {
    value_minor,
    quantity_minor,
    rate: impliedRate(value_minor, valueUnit, quantity_minor, quantityUnit),
  };
}

const RATE_RE = /^\s*([+-]?\d+(?:[.,]\d+)?)\s*$/;

/**
 * Parse a rate the user typed. Decimal input is kept exact by reading it as
 * `digits / 10^places` rather than through `parseFloat`.
 */
export function parseRate(input: string): Rational | null {
  const trimmed = input.trim();
  if (trimmed === '') return null;

  const fraction = /^\s*([+-]?\d+)\s*\/\s*(\d+)\s*$/.exec(trimmed);
  if (fraction) {
    const denom = BigInt(fraction[2] as string);
    if (denom === 0n) return null;
    return R.make(BigInt(fraction[1] as string), denom);
  }

  const m = RATE_RE.exec(trimmed);
  if (!m) return null;
  const normalised = (m[1] as string).replace(',', '.');
  const dot = normalised.indexOf('.');
  if (dot === -1) return R.make(BigInt(normalised), 1n);

  const digits = normalised.slice(0, dot) + normalised.slice(dot + 1);
  const places = normalised.length - dot - 1;
  let denom = 1n;
  for (let i = 0; i < places; i++) denom *= 10n;
  return R.make(BigInt(digits), denom);
}

/** Render a rate for an input box — six decimals, trailing zeros trimmed. */
export function formatRate(rate: Rational, decimals = 6): string {
  let scale = 1n;
  for (let i = 0; i < decimals; i++) scale *= 10n;
  const scaled = R.toMinorRounded(rate, Number(scale));
  const negative = scaled < 0;
  const digits = String(Math.abs(scaled)).padStart(decimals + 1, '0');
  const whole = digits.slice(0, digits.length - decimals);
  const frac = digits.slice(digits.length - decimals).replace(/0+$/, '');
  return `${negative ? '-' : ''}${whole}${frac ? `.${frac}` : ''}`;
}

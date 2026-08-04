/**
 * Price lookup and currency conversion.
 *
 * Rates are exact rationals (see rational.ts) and are never collapsed into a
 * float. Only the final conversion to minor units rounds, and it says so.
 */

import * as R from './rational';
import type { Rational } from './rational';
import type { CommodityUnit, IsoDate, Minor } from './types';

/** The base currency used as the pivot for triangulation. */
export const BASE_CURRENCY = 'EUR';

/** The subset of a `Price` row that rate lookup needs. */
export interface PriceLike {
  /** What is being priced, e.g. "EUR". */
  commodity: string;
  /** Priced in, e.g. "MAD". */
  currency: string;
  date: IsoDate;
  value_num: string | number | bigint;
  value_denom: string | number | bigint;
}

/** How a rate was obtained — surfaced in the UI so a rate is never a mystery. */
export type RateProvenance = 'direct' | 'later' | 'inverse' | 'triangulated' | 'identity';

export interface RateResult {
  /** Units of `to` per one unit of `from`. */
  rate: Rational;
  provenance: RateProvenance;
  /** Date of the price row used. `null` for identity and triangulated pairs. */
  date: IsoDate | null;
}

export interface RateOptions {
  /** Pivot currency for triangulation. Defaults to `BASE_CURRENCY`. */
  base?: string;
}

function rationalOf(p: PriceLike): Rational {
  return R.make(BigInt(p.value_num), BigInt(p.value_denom));
}

/**
 * Most recent price at or before `date`; falls back to the nearest later price.
 * Returns `null` when the exact ordered pair has no rows at all.
 */
function lookupOrderedPair(
  commodity: string,
  currency: string,
  date: IsoDate,
  prices: readonly PriceLike[],
): { rate: Rational; provenance: 'direct' | 'later'; date: IsoDate } | null {
  let atOrBefore: PriceLike | null = null;
  let nearestLater: PriceLike | null = null;

  for (const p of prices) {
    if (p.commodity !== commodity || p.currency !== currency) continue;
    if (p.date <= date) {
      if (atOrBefore === null || p.date > atOrBefore.date) atOrBefore = p;
    } else {
      if (nearestLater === null || p.date < nearestLater.date) nearestLater = p;
    }
  }

  if (atOrBefore) {
    return { rate: rationalOf(atOrBefore), provenance: 'direct', date: atOrBefore.date };
  }
  if (nearestLater) {
    return { rate: rationalOf(nearestLater), provenance: 'later', date: nearestLater.date };
  }
  return null;
}

/**
 * Find the rate to convert `from` into `to` on `date`.
 *
 * Fallback chain, in order:
 * 1. identity (`from === to`)
 * 2. direct pair — most recent price at or before `date`
 * 3. direct pair — nearest later price
 * 4. inverse pair, inverted
 * 5. triangulation through the base currency (`from → base → to`)
 *
 * Returns `null` when no chain yields a rate.
 */
export function findRate(
  from: string,
  to: string,
  date: IsoDate,
  prices: readonly PriceLike[],
  options: RateOptions = {},
): RateResult | null {
  if (from === to) return { rate: R.ONE, provenance: 'identity', date: null };

  const direct = lookupOrderedPair(from, to, date, prices);
  if (direct) return direct;

  const inverse = lookupOrderedPair(to, from, date, prices);
  if (inverse && !R.isZero(inverse.rate)) {
    return { rate: R.invert(inverse.rate), provenance: 'inverse', date: inverse.date };
  }

  const base = options.base ?? BASE_CURRENCY;
  if (from !== base && to !== base) {
    const fromBase = findRateWithoutTriangulation(from, base, date, prices);
    const baseTo = findRateWithoutTriangulation(base, to, date, prices);
    if (fromBase && baseTo) {
      return {
        rate: R.multiply(fromBase.rate, baseTo.rate),
        provenance: 'triangulated',
        date: null,
      };
    }
  }

  return null;
}

/** Steps 1–4 of the chain, used as the legs of a triangulation. */
function findRateWithoutTriangulation(
  from: string,
  to: string,
  date: IsoDate,
  prices: readonly PriceLike[],
): RateResult | null {
  if (from === to) return { rate: R.ONE, provenance: 'identity', date: null };
  const direct = lookupOrderedPair(from, to, date, prices);
  if (direct) return direct;
  const inverse = lookupOrderedPair(to, from, date, prices);
  if (inverse && !R.isZero(inverse.rate)) {
    return { rate: R.invert(inverse.rate), provenance: 'inverse', date: inverse.date };
  }
  return null;
}

export class MissingRateError extends Error {
  readonly from: string;
  readonly to: string;
  readonly date: IsoDate;
  constructor(from: string, to: string, date: IsoDate) {
    super(`no exchange rate available for ${from}→${to} on ${date}`);
    this.name = 'MissingRateError';
    this.from = from;
    this.to = to;
    this.date = date;
  }
}

/**
 * Convert a minor amount from one commodity to another at the rate in effect on
 * `date`.
 *
 * The rate is applied as an exact rational; only the final step rounds (half
 * away from zero) into `to`'s minor units, because a converted amount genuinely
 * may not land on a whole minor unit.
 *
 * Throws {@link MissingRateError} when the fallback chain finds nothing —
 * silently substituting 1.0 would corrupt reports.
 */
export function convert(
  amount: Minor,
  from: CommodityUnit,
  to: CommodityUnit,
  date: IsoDate,
  prices: readonly PriceLike[],
  options: RateOptions = {},
): Minor {
  if (from.code === to.code && from.fraction === to.fraction) return amount;

  const found = findRate(from.code, to.code, date, prices, options);
  if (!found) throw new MissingRateError(from.code, to.code, date);

  // amountInFrom = amount / from.fraction
  // amountInTo   = amountInFrom * rate
  // minorInTo    = amountInTo * to.fraction
  const asRational = R.fromMinor(amount, from.fraction);
  const converted = R.multiply(asRational, found.rate);
  return R.toMinorRounded(converted, to.fraction);
}

/**
 * Like {@link convert} but returns `null` instead of throwing. For report code
 * that wants to flag missing rates rather than abort.
 */
export function tryConvert(
  amount: Minor,
  from: CommodityUnit,
  to: CommodityUnit,
  date: IsoDate,
  prices: readonly PriceLike[],
  options: RateOptions = {},
): Minor | null {
  try {
    return convert(amount, from, to, date, prices, options);
  } catch (err) {
    if (err instanceof MissingRateError) return null;
    throw err;
  }
}

/**
 * The rate a cross-currency split actually used, derived from the stored
 * value/quantity pair. This is why both amounts are stored: historical FX is
 * never recomputed.
 */
export function impliedRate(
  valueMinor: Minor,
  valueUnit: CommodityUnit,
  quantityMinor: Minor,
  quantityUnit: CommodityUnit,
): Rational | null {
  if (valueMinor === 0) return null;
  const value = R.fromMinor(valueMinor, valueUnit.fraction);
  const quantity = R.fromMinor(quantityMinor, quantityUnit.fraction);
  return R.divide(quantity, value);
}

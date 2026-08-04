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
  /**
   * Flagged by the plausibility guard as too far from the pair's median to be a
   * real quote. Kept in the ledger (deleting it would hide real data) but
   * skipped by rate lookup — see {@link findImplausiblePrices}.
   */
  implausible?: boolean;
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
  /**
   * Use rates the plausibility guard flagged. Off by default: a quote that is
   * 10× the pair's median is an entry-dialog artefact, and converting through
   * one silently multiplies a whole report by ten.
   */
  includeImplausible?: boolean;
}

/** The exact rate a price row states. */
export function rateOf(p: PriceLike): Rational {
  return R.make(BigInt(p.value_num), BigInt(p.value_denom));
}

const rationalOf = rateOf;

/**
 * Most recent price at or before `date`; falls back to the nearest later price.
 * Returns `null` when the exact ordered pair has no rows at all.
 */
function lookupOrderedPair(
  commodity: string,
  currency: string,
  date: IsoDate,
  prices: readonly PriceLike[],
  includeImplausible = false,
): { rate: Rational; provenance: 'direct' | 'later'; date: IsoDate } | null {
  let atOrBefore: PriceLike | null = null;
  let nearestLater: PriceLike | null = null;

  for (const p of prices) {
    if (p.commodity !== commodity || p.currency !== currency) continue;
    // A flagged rate falls through to the rest of the chain rather than
    // resolving the date, so an implausible quote on the exact day does not
    // shadow a sound one from the day before.
    if (p.implausible === true && !includeImplausible) continue;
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

  const loose = options.includeImplausible ?? false;

  const direct = lookupOrderedPair(from, to, date, prices, loose);
  if (direct) return direct;

  const inverse = lookupOrderedPair(to, from, date, prices, loose);
  if (inverse && !R.isZero(inverse.rate)) {
    return { rate: R.invert(inverse.rate), provenance: 'inverse', date: inverse.date };
  }

  const base = options.base ?? BASE_CURRENCY;
  if (from !== base && to !== base) {
    const fromBase = findRateWithoutTriangulation(from, base, date, prices, loose);
    const baseTo = findRateWithoutTriangulation(base, to, date, prices, loose);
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
  includeImplausible = false,
): RateResult | null {
  if (from === to) return { rate: R.ONE, provenance: 'identity', date: null };
  const direct = lookupOrderedPair(from, to, date, prices, includeImplausible);
  if (direct) return direct;
  const inverse = lookupOrderedPair(to, from, date, prices, includeImplausible);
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
 * Convert several amounts of one commodity at one rate, rounding **once**.
 *
 * Rounding does not distribute over addition. Converting 233 MAD splits to the
 * cent and adding the results gives €475.83; converting their €5,063.50 total
 * once gives €475.89. Any two screens that pick different granularities will
 * therefore disagree about the same holding, which is why conversion granularity
 * is a decision the domain makes rather than one each report makes by accident.
 *
 * The results here:
 *
 * 1. sum to exactly `convert(Σ amounts)` — one rounding, at the end; and
 * 2. sit within one minor unit of each amount's own exact converted value.
 *
 * Each amount takes the floor of its exact conversion, and the units left over —
 * always fewer than there are amounts — go to the largest fractional parts
 * (largest-remainder apportionment, ties broken by index so the answer does not
 * depend on the order the ledger happened to arrive in). Negative amounts are
 * handled by flooring towards minus infinity, so a mixed set of debits and
 * credits still adds up.
 */
export function convertMany(
  amounts: readonly Minor[],
  from: CommodityUnit,
  to: CommodityUnit,
  rate: Rational,
): Minor[] {
  // converted = amount / from.fraction × rate × to.fraction, exactly.
  const num = rate.num * BigInt(to.fraction);
  const denom = rate.denom * BigInt(from.fraction);
  if (denom === 0n) throw new R.RationalError('conversion denominator must not be zero');

  const floors = new Array<bigint>(amounts.length);
  const remainders = new Array<bigint>(amounts.length);
  let total = 0n;
  let floorSum = 0n;

  for (let i = 0; i < amounts.length; i++) {
    const amount = BigInt(amounts[i] as Minor);
    const scaled = amount * num;
    const whole = floorDiv(scaled, denom);
    floors[i] = whole;
    remainders[i] = scaled - whole * denom;
    floorSum += whole;
    total += amount;
  }

  const target = R.toMinorRounded(R.multiply(R.make(total, BigInt(from.fraction)), rate), to.fraction);
  // `target - floorSum` lands in [0, amounts.length]: every exact value sits in
  // [floor, floor + 1), so their sum sits in [floorSum, floorSum + length).
  let spare = target - Number(floorSum);

  const order = amounts.map((_, i) => i);
  order.sort((a, b) => {
    const ra = remainders[a] as bigint;
    const rb = remainders[b] as bigint;
    return ra === rb ? a - b : ra > rb ? -1 : 1;
  });

  const out = floors.map((whole) => Number(whole));
  for (const index of order) {
    if (spare <= 0) break;
    out[index] = (out[index] as number) + 1;
    spare -= 1;
  }
  return out;
}

/** Integer division rounding towards minus infinity. `b` must be positive. */
function floorDiv(a: bigint, b: bigint): bigint {
  const q = a / b;
  return a % b !== 0n && a < 0n ? q - 1n : q;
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

// ---------------------------------------------------------------------------
// Plausibility
// ---------------------------------------------------------------------------

/**
 * How far a quote may sit from its pair's median before it is treated as an
 * artefact rather than a rate.
 *
 * 4× either way. Wide enough that a genuinely volatile pair (or a year of
 * ordinary drift) is never flagged; narrow enough to catch the transfer-dialog
 * `1/1` quotes GnuCash writes when the user types an amount instead of a rate,
 * which for MAD→EUR are ~10× the truth.
 */
export const DEFAULT_PLAUSIBILITY_FACTOR = 4;

export interface PlausibilityOptions {
  /**
   * A quote is implausible when it is more than this many times the median, or
   * less than the median divided by it. Defaults to
   * {@link DEFAULT_PLAUSIBILITY_FACTOR}.
   */
  factor?: number;
  /**
   * A median over one or two quotes is not a median. Pairs with fewer than this
   * many quotes are never flagged. Default 3.
   */
  minSamples?: number;
}

/** `commodity|currency` — the key a pair's quotes are grouped under. */
export function pairKey(commodity: string, currency: string): string {
  return `${commodity}|${currency}`;
}

/**
 * Median of a list of exact rationals.
 *
 * Odd counts take the middle value; even counts average the two middle ones,
 * exactly (`(a + b) / 2` as a rational — no float, so the median of two
 * GnuCash rationals is itself a GnuCash-precision rational).
 *
 * Returns `null` for an empty list.
 */
export function medianRational(values: readonly Rational[]): Rational | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort(R.compare);
  const mid = sorted.length >> 1;
  if (sorted.length % 2 === 1) return sorted[mid] as Rational;
  const lower = sorted[mid - 1] as Rational;
  const upper = sorted[mid] as Rational;
  return R.divide(R.addR(lower, upper), R.make(2n));
}

/**
 * Median quote per `(commodity, currency)` pair, keyed by {@link pairKey}.
 *
 * Non-positive quotes are excluded: they are not rates, and letting one into
 * the median would drag the yardstick the outliers are measured against.
 */
export function medianRatesByPair(
  prices: readonly PriceLike[],
): Map<string, Rational> {
  const grouped = new Map<string, Rational[]>();
  for (const p of prices) {
    const rate = rateOf(p);
    if (rate.num <= 0n) continue;
    const key = pairKey(p.commodity, p.currency);
    const list = grouped.get(key);
    if (list) list.push(rate);
    else grouped.set(key, [rate]);
  }

  const out = new Map<string, Rational>();
  for (const [key, rates] of grouped) {
    const median = medianRational(rates);
    if (median && median.num > 0n) out.set(key, median);
  }
  return out;
}

/**
 * Is `rate` more than `factor`× away from `median`, in either direction?
 *
 * Compared as exact rationals: `rate > median * factor` or
 * `rate * factor < median`.
 */
export function isImplausibleRate(
  rate: Rational,
  median: Rational,
  factor: number = DEFAULT_PLAUSIBILITY_FACTOR,
): boolean {
  if (median.num <= 0n) return false;
  if (rate.num <= 0n) return true;
  const f = R.make(Math.round(factor * 1_000_000), 1_000_000);
  if (R.compare(rate, R.multiply(median, f)) > 0) return true;
  if (R.compare(R.multiply(rate, f), median) < 0) return true;
  return false;
}

export interface ImplausiblePrice<T extends PriceLike = PriceLike> {
  price: T;
  /** The pair's median, which this quote was compared against. */
  median: Rational;
  /**
   * How many times off the median the quote is, always ≥ 1. Approximate — for
   * display only; the flag itself is decided exactly.
   */
  deviation: number;
}

/**
 * Every quote that deviates from its own pair's median by more than `factor`.
 *
 * The median is taken per `(commodity, currency)` pair and never hardcoded to a
 * currency, so this catches the same class of bug in any pair the user adds
 * later. Quotes are reported, never dropped: an implausible rate that vanished
 * on import would be indistinguishable from one that was never there.
 */
export function findImplausiblePrices<T extends PriceLike>(
  prices: readonly T[],
  options: PlausibilityOptions = {},
): Array<ImplausiblePrice<T>> {
  const factor = options.factor ?? DEFAULT_PLAUSIBILITY_FACTOR;
  const minSamples = options.minSamples ?? 3;

  const counts = new Map<string, number>();
  for (const p of prices) {
    if (rateOf(p).num <= 0n) continue;
    const key = pairKey(p.commodity, p.currency);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }

  const medians = medianRatesByPair(prices);
  const out: Array<ImplausiblePrice<T>> = [];

  for (const price of prices) {
    const key = pairKey(price.commodity, price.currency);
    if ((counts.get(key) ?? 0) < minSamples) continue;
    const median = medians.get(key);
    if (!median) continue;
    const rate = rateOf(price);
    if (!isImplausibleRate(rate, median, factor)) continue;

    const ratio = R.toApproximateNumber(rate) / R.toApproximateNumber(median);
    out.push({
      price,
      median,
      deviation: ratio >= 1 ? ratio : ratio > 0 ? 1 / ratio : Infinity,
    });
  }

  return out;
}

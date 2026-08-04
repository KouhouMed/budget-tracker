/**
 * Forecast: where the balances go from here.
 *
 * The report is built out of two materially different things, and **the whole
 * design is about never letting them blur together**:
 *
 * - **Scheduled** — money the user has already told the app about, through a
 *   scheduled transaction. The date and the amount are known. This is a fact
 *   about a plan, and it is drawn solid.
 * - **Extrapolated** — a trailing average of what each unscheduled category has
 *   cost per month. This is a guess, drawn dashed, inside a band, and labelled
 *   as a guess everywhere it appears.
 *
 * Every point therefore carries both figures separately as well as combined,
 * and `knownShare` says what fraction of the projection is fact. A forecast
 * that presents an extrapolation as a balance is worse than no forecast: it is
 * a number people plan against.
 *
 * The band is a random walk, not a fixed percentage: monthly variation
 * accumulates as the square root of the number of months, so the cone widens
 * the way uncertainty actually does rather than linearly.
 */

import { addMonths, monthEnd, monthRange, type MonthKey } from '../dates';
import type { IsoDate, Minor } from '../types';

/** One scheduled movement, already resolved to a date and an amount. */
export interface ScheduledMovement {
  date: IsoDate;
  /** Signed, in the forecast's unit: negative leaves the account. */
  amount_minor: Minor;
  /** Which scheduled transaction produced it. */
  schedule_id: string;
  name: string;
  /**
   * True when the amount came from the schedule's own history rather than from
   * the template. Still scheduled — the timing is known — but the figure is an
   * estimate, and the report says so.
   */
  estimated: boolean;
}

/** What one category has cost per month lately. */
export interface TrailingAverage {
  account_id: string;
  account_name: string;
  /** Signed monthly mean over `months` months. Expenses are negative here. */
  monthly_minor: Minor;
  /** Population standard deviation of the monthly figures. */
  stdev_minor: Minor;
  /** How many months the mean is over. Fewer than three is barely an average. */
  months: number;
}

export interface ForecastPoint {
  month: MonthKey;
  /** Net of the scheduled movements landing in this month. Known. */
  scheduled: Minor;
  /** Net of the trailing averages for this month. A guess. */
  extrapolated: Minor;
  /** Closing balance counting scheduled movements only — the known floor. */
  scheduledBalance: Minor;
  /** Closing balance counting both. The headline line. */
  projected: Minor;
  /** Lower edge of the band. */
  low: Minor;
  /** Upper edge of the band. */
  high: Minor;
  /** True once this month is entirely a projection. */
  future: boolean;
}

export interface ForecastRun {
  points: ForecastPoint[];
  /** Balance the projection starts from. */
  opening: Minor;
  /** 0–1: share of the total projected movement that is scheduled, not guessed. */
  knownShare: number;
  /** Months of history the averages rest on. */
  historyMonths: number;
  /** Half-width of the band at the final month — the honest error bar. */
  finalUncertainty: Minor;
  /** Things that make the projection weaker than it looks. */
  caveats: string[];
}

export interface ForecastOptions {
  /** Balance at the start of the first forecast month. */
  opening: Minor;
  /** Months to project, oldest first. */
  months: readonly MonthKey[];
  scheduled: readonly ScheduledMovement[];
  trailing: readonly TrailingAverage[];
  /**
   * Band width in standard deviations. Default 1, which is roughly a 68% band
   * for a normal spread — stated in the UI rather than dressed up as 95%.
   */
  sigmas?: number;
  /** Months of history behind `trailing`, for the caveats. */
  historyMonths?: number;
  /** The month the projection starts from; earlier months are marked past. */
  from?: MonthKey;
}

/**
 * Project balances forward.
 *
 * Scheduled movements are placed in the month they fall in. Trailing averages
 * are applied whole to every month — an average is a per-month figure by
 * construction, and spreading it any other way would be inventing a shape the
 * data does not have.
 */
export function forecastBalances(options: ForecastOptions): ForecastRun {
  const sigmas = options.sigmas ?? 1;
  const months = [...options.months];
  const caveats: string[] = [];

  const scheduledByMonth = new Map<MonthKey, number>();
  let estimatedScheduled = 0;
  for (const movement of options.scheduled) {
    const month = movement.date.slice(0, 7);
    scheduledByMonth.set(month, (scheduledByMonth.get(month) ?? 0) + movement.amount_minor);
    if (movement.estimated) estimatedScheduled += 1;
  }

  const monthlyExtrapolated = options.trailing.reduce((sum, t) => sum + t.monthly_minor, 0);
  // Independent categories: variances add, deviations do not.
  const monthlyVariance = options.trailing.reduce((sum, t) => sum + t.stdev_minor ** 2, 0);
  const monthlyStdev = Math.sqrt(monthlyVariance);

  const points: ForecastPoint[] = [];
  let scheduledBalance = options.opening;
  let projected = options.opening;
  let scheduledTotal = 0;
  let extrapolatedTotal = 0;

  months.forEach((month, i) => {
    const scheduled = Math.round(scheduledByMonth.get(month) ?? 0);
    const extrapolated = Math.round(monthlyExtrapolated);

    scheduledBalance += scheduled;
    projected += scheduled + extrapolated;
    scheduledTotal += Math.abs(scheduled);
    extrapolatedTotal += Math.abs(extrapolated);

    // A random walk: the spread after n months is sigma * sqrt(n), not
    // sigma * n. Drawing it linearly would overstate the uncertainty of the
    // far months and understate the near ones.
    const spread = Math.round(sigmas * monthlyStdev * Math.sqrt(i + 1));

    points.push({
      month,
      scheduled,
      extrapolated,
      scheduledBalance: Math.round(scheduledBalance),
      projected: Math.round(projected),
      low: Math.round(projected - spread),
      high: Math.round(projected + spread),
      future: options.from === undefined || month >= options.from,
    });
  });

  const movement = scheduledTotal + extrapolatedTotal;
  const historyMonths = options.historyMonths ?? Math.max(0, ...options.trailing.map((t) => t.months));

  if (options.scheduled.length === 0) {
    caveats.push(
      'No scheduled transactions cover this window, so every figure here is extrapolated from past averages.',
    );
  }
  if (historyMonths > 0 && historyMonths < 3) {
    caveats.push(
      `The averages rest on ${historyMonths} month${historyMonths === 1 ? '' : 's'} of history. That is not enough to be an average.`,
    );
  }
  if (estimatedScheduled > 0) {
    caveats.push(
      `${estimatedScheduled} scheduled transaction${estimatedScheduled === 1 ? ' has' : 's have'} no fixed amount and were filled in from their own history.`,
    );
  }
  if (monthlyStdev === 0 && options.trailing.length > 0) {
    caveats.push(
      'Every category was flat over the history window, so the band is zero wide. That is a property of the history, not a promise about the future.',
    );
  }

  const last = points[points.length - 1];

  return {
    points,
    opening: options.opening,
    knownShare: movement === 0 ? 1 : scheduledTotal / movement,
    historyMonths,
    finalUncertainty: last ? Math.round((last.high - last.low) / 2) : 0,
    caveats,
  };
}

// ---------------------------------------------------------------------------
// Building the inputs
// ---------------------------------------------------------------------------

export interface HistoryRow {
  month: MonthKey;
  account_id: string;
  account_name: string;
  /** Signed as the forecast wants it: negative is money leaving. */
  amount_minor: Minor;
}

/**
 * Monthly mean and deviation per category, over a fixed window of months.
 *
 * The mean divides by **every** month in the window, not by the months that had
 * activity — the same rule `categoryStats` follows, and for the same reason: a
 * category spent in three months out of twelve costs a quarter of what the
 * average of those three would suggest.
 *
 * `exclude` drops categories that a scheduled transaction already covers, so a
 * rent that is both scheduled and historic is not counted twice.
 */
export function trailingAverages(
  history: readonly HistoryRow[],
  months: readonly MonthKey[],
  exclude: ReadonlySet<string> = new Set(),
): TrailingAverage[] {
  if (months.length === 0) return [];
  const window = new Set(months);
  const series = new Map<string, { name: string; values: Map<MonthKey, number> }>();

  for (const row of history) {
    if (!window.has(row.month)) continue;
    if (exclude.has(row.account_id)) continue;
    let entry = series.get(row.account_id);
    if (!entry) {
      entry = { name: row.account_name, values: new Map() };
      series.set(row.account_id, entry);
    }
    entry.values.set(row.month, (entry.values.get(row.month) ?? 0) + row.amount_minor);
  }

  const out: TrailingAverage[] = [];
  for (const [account_id, entry] of series) {
    const values = months.map((m) => entry.values.get(m) ?? 0);
    const total = values.reduce((s, v) => s + v, 0);
    if (total === 0) continue;
    const mean = total / values.length;
    const variance = values.reduce((s, v) => s + (v - mean) ** 2, 0) / values.length;
    out.push({
      account_id,
      account_name: entry.name,
      monthly_minor: Math.round(mean),
      stdev_minor: Math.round(Math.sqrt(variance)),
      months: months.length,
    });
  }

  return out.sort((a, b) => a.monthly_minor - b.monthly_minor);
}

/** The months a forecast covers: `count` months starting after `from`. */
export function forecastMonths(from: MonthKey, count: number): MonthKey[] {
  if (count <= 0) return [];
  return monthRange(addMonths(from, 1), addMonths(from, count));
}

/** Last day of the final forecast month — the horizon a schedule expands to. */
export function forecastHorizon(months: readonly MonthKey[]): IsoDate | null {
  const last = months[months.length - 1];
  return last ? monthEnd(last) : null;
}

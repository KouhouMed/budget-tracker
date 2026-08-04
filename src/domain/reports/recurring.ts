/**
 * Recurring-spend detection: the subscriptions you forgot you had.
 *
 * Three signals, and a candidate needs all three:
 *
 * 1. **The same payee.** Descriptions are grouped on their comparable core, so
 *    a card terminal's changing reference numbers do not make every charge look
 *    unique.
 * 2. **A stable amount.** A €9.99 charge every month is a subscription; a
 *    supermarket you visit monthly for a different figure each time is not.
 * 3. **A regular interval.** Measured as the deviation of the gaps from their
 *    own median, with the month's own irregularity (28–31 days) allowed for.
 *
 * **Ranked by how easy something is to overlook, not by how much it costs.**
 * Ranking by size puts rent first, and nobody has ever forgotten their rent.
 * The thing this report exists to find is the €4.99 that has been leaving every
 * month for two years — small, regular, and never large enough to notice on a
 * statement. `overlook` encodes exactly that, and the size ranking is still
 * available by sorting on `total` if it is ever wanted.
 */

import { addDays, addMonthsToDate, daysBetween, monthOf, type MonthKey } from '../dates';
import { normalise } from '../rules';
import type { IsoDate, Minor } from '../types';
import type { AmountSelector, ReportRow } from './types';

export const CADENCES = [
  'weekly',
  'fortnightly',
  'monthly',
  'quarterly',
  'yearly',
  'irregular',
] as const;
export type Cadence = (typeof CADENCES)[number];

export const CADENCE_LABELS: Record<Cadence, string> = {
  weekly: 'Weekly',
  fortnightly: 'Fortnightly',
  monthly: 'Monthly',
  quarterly: 'Quarterly',
  yearly: 'Yearly',
  irregular: 'Irregular',
};

/** Nominal gap in days, and how far a real gap may stray and still count. */
const CADENCE_SHAPES: Array<{ cadence: Cadence; days: number; tolerance: number }> = [
  { cadence: 'weekly', days: 7, tolerance: 2 },
  { cadence: 'fortnightly', days: 14, tolerance: 3 },
  { cadence: 'monthly', days: 30.4, tolerance: 5 },
  { cadence: 'quarterly', days: 91.3, tolerance: 12 },
  { cadence: 'yearly', days: 365.25, tolerance: 30 },
];

/** The nearest named cadence to a median gap, or `irregular`. */
export function cadenceFor(medianGapDays: number): Cadence {
  for (const shape of CADENCE_SHAPES) {
    if (Math.abs(medianGapDays - shape.days) <= shape.tolerance) return shape.cadence;
  }
  return 'irregular';
}

export interface RecurringOccurrence {
  date: IsoDate;
  /** Positive magnitude, in the report's active unit. */
  amount: Minor;
  transaction_id: string;
  description: string;
}

export interface RecurringCandidate {
  /** Stable across runs — what a dismissal is remembered by. */
  key: string;
  /** The clearest of the descriptions seen, for display. */
  label: string;
  /** The category most of the charges landed in. */
  account_id: string;
  account_name: string;

  occurrences: RecurringOccurrence[];
  count: number;
  /** Positive magnitude. */
  averageAmount: Minor;
  /** Largest deviation from the average, as a share of it. 0 means identical. */
  amountSpread: number;
  total: Minor;
  /** What one year of this costs at the detected cadence. */
  annualised: Minor;

  cadence: Cadence;
  /** Median gap between charges, in days. */
  intervalDays: number;
  lastSeen: IsoDate;
  /** Where the next one is due, from the last one plus the cadence. */
  nextExpected: IsoDate;
  /** True when `nextExpected` is already in the past by more than a tolerance. */
  overdue: boolean;

  /** 0–1: how confident the detection is that this is a recurring charge. */
  confidence: number;
  /** 0–1: how easy this is to overlook. The report's sort order. */
  overlook: number;
  /** Why it scored as it did — shown, so the ranking is not a black box. */
  notes: string[];
}

export interface RecurringOptions {
  /** Fewest charges before something counts as recurring. Default 3. */
  minOccurrences?: number;
  /** Amount spread above which a group is rejected, 0–1. Default 0.25. */
  maxSpread?: number;
  /** Confidence below which a candidate is dropped. Default 0.5. */
  minConfidence?: number;
  /**
   * Keys the user has dismissed. They are excluded from the result rather than
   * flagged, and `dismissedCount` reports how many so the UI can offer them
   * back.
   */
  dismissed?: readonly string[];
  /**
   * Charges at or above this are treated as impossible to overlook regardless
   * of regularity. Defaults to the median charge in the data, which adapts to
   * the ledger instead of hardcoding a euro figure.
   */
  referenceAmount?: Minor;
  /**
   * Category names that are never a forgotten subscription. Matched
   * case-insensitively against the full account path.
   */
  essentialPatterns?: readonly string[];
  /** Today, for `overdue` and `nextExpected`. */
  today?: IsoDate;
}

/**
 * Categories nobody forgets.
 *
 * Rent and a mortgage are the most regular payments in any ledger and would
 * otherwise top a "regular payments" list forever. They are down-weighted, not
 * hidden: the report still lists them, far enough down that the €4.99 is above
 * them.
 */
const DEFAULT_ESSENTIAL = [
  'rent', 'mortgage', 'loan', 'salary', 'wage', 'tax', 'impot',
  'insurance', 'assurance', 'utilities', 'electricity', 'water', 'gas',
  'school', 'tuition', 'childcare', 'health',
];

function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1
    ? (sorted[mid] as number)
    : ((sorted[mid - 1] as number) + (sorted[mid] as number)) / 2;
}

/**
 * Find the recurring charges.
 *
 * `amountOf` is the report's active selector, so the figures obey the currency
 * mode like every other report. Only expense rows are considered: a salary is
 * recurring and is not something anyone needs reminding of.
 */
export function detectRecurring(
  rows: readonly ReportRow[],
  amountOf: AmountSelector,
  options: RecurringOptions = {},
): { candidates: RecurringCandidate[]; dismissedCount: number } {
  const minOccurrences = Math.max(2, options.minOccurrences ?? 3);
  const maxSpread = options.maxSpread ?? 0.25;
  const minConfidence = options.minConfidence ?? 0.5;
  const dismissed = new Set(options.dismissed ?? []);
  const essential = options.essentialPatterns ?? DEFAULT_ESSENTIAL;

  // Group by the comparable core of the payee. One row per *transaction*, so a
  // split charge is one occurrence rather than three.
  interface Group {
    key: string;
    labels: Map<string, number>;
    accounts: Map<string, { name: string; count: number }>;
    byTransaction: Map<string, RecurringOccurrence>;
  }
  const groups = new Map<string, Group>();
  const allAmounts: number[] = [];

  for (const row of rows) {
    if (row.account_type !== 'EXPENSE') continue;
    const amount = amountOf(row);
    if (amount <= 0) continue;

    const key = normalise(row.payee || row.description);
    if (key.length < 3) continue;

    let group = groups.get(key);
    if (!group) {
      group = { key, labels: new Map(), accounts: new Map(), byTransaction: new Map() };
      groups.set(key, group);
    }

    group.labels.set(row.payee, (group.labels.get(row.payee) ?? 0) + 1);
    const account = group.accounts.get(row.account_id);
    if (account) account.count += 1;
    else group.accounts.set(row.account_id, { name: row.account_name, count: 1 });

    // Splits of one transaction sum into a single occurrence.
    const seen = group.byTransaction.get(row.transaction_id);
    if (seen) {
      seen.amount += amount;
    } else {
      group.byTransaction.set(row.transaction_id, {
        date: row.date,
        amount,
        transaction_id: row.transaction_id,
        description: row.description,
      });
    }
    allAmounts.push(amount);
  }

  // A zero reference would divide by nothing in `smallness`; 1 minor unit is
  // the smallest reference that keeps the ratio meaningful.
  const reference = options.referenceAmount ?? Math.max(1, Math.round(median(allAmounts)));
  const today = options.today ?? rows.reduce((latest, r) => (r.date > latest ? r.date : latest), '');

  const candidates: RecurringCandidate[] = [];
  let dismissedCount = 0;

  for (const group of groups.values()) {
    const occurrences = [...group.byTransaction.values()].sort((a, b) =>
      a.date < b.date ? -1 : a.date > b.date ? 1 : 0,
    );
    if (occurrences.length < minOccurrences) continue;

    const amounts = occurrences.map((o) => o.amount);
    const total = amounts.reduce((s, v) => s + v, 0);
    const average = total / amounts.length;
    if (average <= 0) continue;

    const spread = Math.max(...amounts.map((a) => Math.abs(a - average))) / average;
    if (spread > maxSpread) continue;

    const gaps: number[] = [];
    for (let i = 1; i < occurrences.length; i++) {
      gaps.push(
        daysBetween(
          (occurrences[i - 1] as RecurringOccurrence).date,
          (occurrences[i] as RecurringOccurrence).date,
        ),
      );
    }
    if (gaps.length === 0) continue;

    const medianGap = median(gaps);
    if (medianGap <= 0) continue;
    const cadence = cadenceFor(medianGap);

    // Regularity: the mean absolute deviation of the gaps from their median,
    // as a share of the median. A monthly charge's gaps are 28–31 days, which
    // is a 5% deviation and should score as regular, not as noise.
    const deviation =
      gaps.reduce((s, g) => s + Math.abs(g - medianGap), 0) / gaps.length / medianGap;
    const regularity = Math.max(0, 1 - deviation * 3);
    const stability = Math.max(0, 1 - spread / Math.max(maxSpread, 0.0001));
    // More occurrences is more evidence, with diminishing returns: six charges
    // are much better than three, twenty are barely better than twelve.
    const evidence = Math.min(1, Math.log2(occurrences.length) / Math.log2(8));

    const confidence = clamp01(0.45 * regularity + 0.35 * stability + 0.2 * evidence);
    if (confidence < minConfidence) continue;

    const lastSeen = (occurrences[occurrences.length - 1] as RecurringOccurrence).date;
    const nextExpected = advance(lastSeen, cadence, medianGap);
    const overdue = today !== '' && daysBetween(nextExpected, today) > toleranceFor(cadence);

    let bestAccount = { id: '', name: '', count: -1 };
    for (const [id, entry] of group.accounts) {
      if (entry.count > bestAccount.count) bestAccount = { id, name: entry.name, count: entry.count };
    }
    let bestLabel = { text: group.key, count: -1 };
    for (const [text, count] of group.labels) {
      if (count > bestLabel.count) bestLabel = { text, count };
    }

    const isEssential = essential.some((pattern) =>
      bestAccount.name.toLowerCase().includes(pattern) || bestLabel.text.toLowerCase().includes(pattern),
    );

    // How easy is this to miss?
    //   small        — an amount well under the ledger's typical charge
    //   infrequent   — a yearly renewal is far easier to forget than a weekly one
    //   non-essential— rent is regular and nobody forgets it
    const smallness = reference / (reference + average);
    const rarity = cadence === 'weekly' ? 0.5 : cadence === 'fortnightly' ? 0.7 : cadence === 'monthly' ? 1 : 1.15;
    const overlook = clamp01(confidence * smallness * rarity * (isEssential ? 0.3 : 1));

    const notes: string[] = [];
    notes.push(`${occurrences.length} charges, median gap ${Math.round(medianGap)} days`);
    if (spread === 0) notes.push('every charge is exactly the same amount');
    else notes.push(`amounts vary by up to ${Math.round(spread * 100)}%`);
    if (isEssential) notes.push('looks essential, so ranked lower — nobody forgets these');
    if (overdue) notes.push('the next charge is already overdue');

    const perYear = periodsPerYear(cadence, medianGap);

    candidates.push({
      key: group.key,
      label: bestLabel.text,
      account_id: bestAccount.id,
      account_name: bestAccount.name,
      occurrences,
      count: occurrences.length,
      averageAmount: Math.round(average),
      amountSpread: spread,
      total: Math.round(total),
      annualised: Math.round(average * perYear),
      cadence,
      intervalDays: Math.round(medianGap),
      lastSeen,
      nextExpected,
      overdue,
      confidence,
      overlook,
      notes,
    });
  }

  const kept = candidates.filter((c) => {
    if (dismissed.has(c.key)) {
      dismissedCount += 1;
      return false;
    }
    return true;
  });

  kept.sort((a, b) => b.overlook - a.overlook || b.annualised - a.annualised);
  return { candidates: kept, dismissedCount };
}

function clamp01(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

/**
 * How many charges a year.
 *
 * Taken from the **named cadence** rather than from `365.25 / medianGap`,
 * because a monthly charge happens twelve times a year by definition. Dividing
 * by a 31-day median would report 11.8, which is not wrong by much and is
 * wrong in a way that makes an annual figure look arbitrary.
 */
function periodsPerYear(cadence: Cadence, medianGap: number): number {
  switch (cadence) {
    case 'weekly':
      return 365.25 / 7;
    case 'fortnightly':
      return 365.25 / 14;
    case 'monthly':
      return 12;
    case 'quarterly':
      return 4;
    case 'yearly':
      return 1;
    case 'irregular':
      return medianGap > 0 ? 365.25 / medianGap : 0;
  }
}

function toleranceFor(cadence: Cadence): number {
  const shape = CADENCE_SHAPES.find((s) => s.cadence === cadence);
  return shape ? shape.tolerance : 14;
}

/**
 * The next date after `from` at this cadence.
 *
 * Monthly and longer step by whole months so a charge on the 31st stays on the
 * month end rather than drifting two days a year — the same clamping rule
 * `domain/dates.ts` uses for schedules, and for the same reason.
 */
function advance(from: IsoDate, cadence: Cadence, medianGap: number): IsoDate {
  switch (cadence) {
    case 'monthly':
      return addMonthsToDate(from, 1);
    case 'quarterly':
      return addMonthsToDate(from, 3);
    case 'yearly':
      return addMonthsToDate(from, 12);
    default:
      return addDays(from, Math.round(medianGap));
  }
}

/** Total annual cost of a set of candidates — the headline figure. */
export function annualTotal(candidates: readonly RecurringCandidate[]): Minor {
  return candidates.reduce((sum, c) => sum + c.annualised, 0);
}

/** Which month a candidate's next charge falls in, for the calendar strip. */
export function nextMonthOf(candidate: RecurringCandidate): MonthKey {
  return monthOf(candidate.nextExpected);
}

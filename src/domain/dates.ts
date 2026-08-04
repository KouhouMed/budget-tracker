/**
 * Calendar helpers for the ledger's economic dates.
 *
 * Everything here works on `YYYY-MM-DD` strings, never on `Date`. A `Date`
 * carries a timezone, and a posting date does not — parsing "2026-08-04" into a
 * `Date` in a UTC+1 browser and formatting it back is how a transaction ends up
 * in the wrong month.
 */

import type { IsoDate } from './types';

/** `YYYY-MM` — the key every monthly aggregation is bucketed by. */
export type MonthKey = string;

const MONTH_NAMES = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

/** Today in the user's local calendar, as `YYYY-MM-DD`. */
export function today(now: Date = new Date()): IsoDate {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** The `YYYY-MM` bucket a date falls in. */
export function monthOf(date: IsoDate): MonthKey {
  return date.slice(0, 7);
}

/** First day of a month bucket. */
export function monthStart(month: MonthKey): IsoDate {
  return `${month}-01`;
}

/** Last day of a month bucket, leap years included. */
export function monthEnd(month: MonthKey): IsoDate {
  const year = Number(month.slice(0, 4));
  const m = Number(month.slice(5, 7));
  const days = new Date(Date.UTC(year, m, 0)).getUTCDate();
  return `${month}-${String(days).padStart(2, '0')}`;
}

/** Shift a month bucket by `delta` months (negative goes back). */
export function addMonths(month: MonthKey, delta: number): MonthKey {
  const year = Number(month.slice(0, 4));
  const m = Number(month.slice(5, 7));
  const total = year * 12 + (m - 1) + delta;
  const y2 = Math.floor(total / 12);
  const m2 = total - y2 * 12 + 1;
  return `${String(y2).padStart(4, '0')}-${String(m2).padStart(2, '0')}`;
}

/** Inclusive list of month buckets from `from` to `to`. */
export function monthRange(from: MonthKey, to: MonthKey): MonthKey[] {
  const out: MonthKey[] = [];
  let cursor = from;
  // Guard against a reversed range rather than looping forever.
  for (let i = 0; i < 1200 && cursor <= to; i++) {
    out.push(cursor);
    cursor = addMonths(cursor, 1);
  }
  return out;
}

/** The `count` months ending at (and including) `month`. */
export function trailingMonths(month: MonthKey, count: number): MonthKey[] {
  return monthRange(addMonths(month, -(count - 1)), month);
}

/** "Aug 2026" — short, unambiguous, locale-independent. */
export function formatMonth(month: MonthKey): string {
  const m = Number(month.slice(5, 7));
  return `${MONTH_NAMES[m - 1] ?? month} ${month.slice(0, 4)}`;
}

/** "Aug" — for dense chart axes where the year is already established. */
export function formatMonthShort(month: MonthKey): string {
  return MONTH_NAMES[Number(month.slice(5, 7)) - 1] ?? month;
}

/** "4 Aug 2026" — the register's date column. */
export function formatDate(date: IsoDate): string {
  if (date.length < 10) return date;
  const day = Number(date.slice(8, 10));
  const month = MONTH_NAMES[Number(date.slice(5, 7)) - 1] ?? '';
  return `${day} ${month} ${date.slice(0, 4)}`;
}

/** `true` when `date` lies inside `[from, to]`; open-ended when a bound is null. */
export function inDateRange(
  date: IsoDate,
  from: IsoDate | null,
  to: IsoDate | null,
): boolean {
  if (from !== null && date < from) return false;
  if (to !== null && date > to) return false;
  return true;
}

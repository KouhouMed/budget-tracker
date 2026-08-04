/**
 * Recurrence rules, as a pure function of the calendar.
 *
 * A small, honest subset of RFC 5545: `FREQ`, `INTERVAL`, `BYDAY`, `BYMONTHDAY`,
 * `BYMONTH`, `COUNT`, `UNTIL`, `WKST`. Stored as an RRULE string because that is
 * what `scheduled_transactions.rrule` says it is, and because a rule the user
 * exports should mean the same thing in every other calendar tool.
 *
 * No dependency does this: a recurrence library is tens of kilobytes and would
 * arrive with its own `Date` semantics. Everything here is arithmetic on
 * `YYYY-MM-DD` strings, exactly as `dates.ts` already does, so a schedule can
 * never drift a day because the browser is in UTC+1.
 *
 * **Month ends.** A monthly rule with no `BYMONTHDAY` is anchored on its start
 * date's day of the month and clamps: 31 January recurs on 28 February (29 in a
 * leap year) and back to 31 March. An explicit `BYMONTHDAY=31` follows RFC 5545
 * instead and **skips** months without a 31st, because that is what the user
 * asked for by naming the day. `BYMONTHDAY=-1` means the last day, whatever it
 * is.
 */

import {
  addDays,
  addMonthsToDate,
  addYearsToDate,
  daysInMonth,
  isoDate,
  partsOf,
  weekdayOf,
} from './dates';
import type { IsoDate } from './types';

export const FREQUENCIES = ['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'] as const;
export type Frequency = (typeof FREQUENCIES)[number];

/** RFC 5545 weekday codes, Monday first — the order `weekdayOf` returns. */
export const WEEKDAYS = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'] as const;
export type Weekday = (typeof WEEKDAYS)[number];

export const WEEKDAY_LABELS: Record<Weekday, string> = {
  MO: 'Monday',
  TU: 'Tuesday',
  WE: 'Wednesday',
  TH: 'Thursday',
  FR: 'Friday',
  SA: 'Saturday',
  SU: 'Sunday',
};

export interface Recurrence {
  freq: Frequency;
  /** Every `interval` periods. At least 1. */
  interval: number;
  /** Weekly: which days. Empty means "the start date's own weekday". */
  byWeekday: Weekday[];
  /** Monthly/yearly: which days of the month. `-1` is the last day. */
  byMonthDay: number[];
  /** Yearly: which months (1–12). Empty means the start date's month. */
  byMonth: number[];
  /** Stop after this many occurrences. Mutually exclusive with `until`. */
  count: number | null;
  /** Stop on or before this date. */
  until: IsoDate | null;
  /** First day of the week, for weekly intervals. Defaults to Monday. */
  weekStart: Weekday;
}

export const DEFAULT_RECURRENCE: Recurrence = {
  freq: 'MONTHLY',
  interval: 1,
  byWeekday: [],
  byMonthDay: [],
  byMonth: [],
  count: null,
  until: null,
  weekStart: 'MO',
};

export class RecurrenceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RecurrenceError';
  }
}

/** A recurrence with every field filled in, from a partial one. */
export function recurrence(partial: Partial<Recurrence> = {}): Recurrence {
  return { ...DEFAULT_RECURRENCE, ...partial };
}

// ---------------------------------------------------------------------------
// RRULE text
// ---------------------------------------------------------------------------

const isFrequency = (v: string): v is Frequency => (FREQUENCIES as readonly string[]).includes(v);
const isWeekday = (v: string): v is Weekday => (WEEKDAYS as readonly string[]).includes(v);

/** `20260804` or `20260804T120000Z` → `2026-08-04`. */
function parseUntil(raw: string): IsoDate {
  const compact = raw.trim().replace(/[-:]/g, '');
  const m = /^(\d{4})(\d{2})(\d{2})/.exec(compact);
  if (!m) throw new RecurrenceError(`cannot read UNTIL "${raw}" as a date`);
  return `${m[1]}-${m[2]}-${m[3]}`;
}

/**
 * Parse an RRULE string.
 *
 * Tolerates a leading `RRULE:` and unknown parts (which are ignored rather than
 * rejected — a rule written by a fuller implementation should still run here,
 * approximately, instead of failing to load at all).
 */
export function parseRRule(text: string): Recurrence {
  const body = text.trim().replace(/^RRULE:/i, '');
  if (body === '') throw new RecurrenceError('an empty string is not a recurrence rule');

  const out: Recurrence = { ...DEFAULT_RECURRENCE, byWeekday: [], byMonthDay: [], byMonth: [] };
  let sawFreq = false;

  for (const part of body.split(';')) {
    if (part.trim() === '') continue;
    const [rawKey, rawValue = ''] = part.split('=');
    const key = (rawKey ?? '').trim().toUpperCase();
    const value = rawValue.trim();

    switch (key) {
      case 'FREQ': {
        const freq = value.toUpperCase();
        if (!isFrequency(freq)) throw new RecurrenceError(`unsupported FREQ "${value}"`);
        out.freq = freq;
        sawFreq = true;
        break;
      }
      case 'INTERVAL': {
        const n = Number(value);
        if (!Number.isInteger(n) || n < 1) {
          throw new RecurrenceError(`INTERVAL must be a positive integer, got "${value}"`);
        }
        out.interval = n;
        break;
      }
      case 'BYDAY':
        for (const raw of value.split(',')) {
          // Strip an ordinal prefix (`2FR`): the ordinal forms are not
          // supported, and dropping it is closer to the user's intent than
          // refusing to load the schedule.
          const day = raw.trim().replace(/^[+-]?\d+/, '').toUpperCase();
          if (day === '') continue;
          if (!isWeekday(day)) throw new RecurrenceError(`unknown BYDAY value "${raw}"`);
          if (!out.byWeekday.includes(day)) out.byWeekday.push(day);
        }
        break;
      case 'BYMONTHDAY':
        for (const raw of value.split(',')) {
          const n = Number(raw.trim());
          if (!Number.isInteger(n) || n === 0 || n < -31 || n > 31) {
            throw new RecurrenceError(`BYMONTHDAY must be ±1…31, got "${raw}"`);
          }
          if (!out.byMonthDay.includes(n)) out.byMonthDay.push(n);
        }
        break;
      case 'BYMONTH':
        for (const raw of value.split(',')) {
          const n = Number(raw.trim());
          if (!Number.isInteger(n) || n < 1 || n > 12) {
            throw new RecurrenceError(`BYMONTH must be 1…12, got "${raw}"`);
          }
          if (!out.byMonth.includes(n)) out.byMonth.push(n);
        }
        break;
      case 'COUNT': {
        const n = Number(value);
        if (!Number.isInteger(n) || n < 1) {
          throw new RecurrenceError(`COUNT must be a positive integer, got "${value}"`);
        }
        out.count = n;
        break;
      }
      case 'UNTIL':
        out.until = parseUntil(value);
        break;
      case 'WKST': {
        const day = value.toUpperCase();
        if (isWeekday(day)) out.weekStart = day;
        break;
      }
      default:
        // Unknown part: ignored on purpose. See the doc comment.
        break;
    }
  }

  if (!sawFreq) throw new RecurrenceError('a recurrence rule must state a FREQ');
  // COUNT and UNTIL together are ambiguous; the earlier bound is the honest
  // reading, and `expand` applies both, so nothing is silently ignored.
  return out;
}

/** Render as an RRULE string. Round-trips through {@link parseRRule}. */
export function formatRRule(rule: Recurrence): string {
  const parts = [`FREQ=${rule.freq}`];
  if (rule.interval !== 1) parts.push(`INTERVAL=${rule.interval}`);
  if (rule.byWeekday.length > 0) {
    const ordered = WEEKDAYS.filter((d) => rule.byWeekday.includes(d));
    parts.push(`BYDAY=${ordered.join(',')}`);
  }
  if (rule.byMonthDay.length > 0) {
    parts.push(`BYMONTHDAY=${[...rule.byMonthDay].sort((a, b) => a - b).join(',')}`);
  }
  if (rule.byMonth.length > 0) {
    parts.push(`BYMONTH=${[...rule.byMonth].sort((a, b) => a - b).join(',')}`);
  }
  if (rule.count !== null) parts.push(`COUNT=${rule.count}`);
  if (rule.until !== null) parts.push(`UNTIL=${rule.until.replace(/-/g, '')}`);
  if (rule.weekStart !== 'MO') parts.push(`WKST=${rule.weekStart}`);
  return parts.join(';');
}

// ---------------------------------------------------------------------------
// Expansion
// ---------------------------------------------------------------------------

export interface ExpandOptions {
  /** Ignore occurrences before this date. Does **not** change `COUNT`. */
  from?: IsoDate;
  /** Stop at this date, inclusive. */
  to?: IsoDate;
  /** Hard cap on the number returned. Defaults to 500. */
  limit?: number;
}

/** Guards a `COUNT`-less, `UNTIL`-less rule from running forever. */
const DEFAULT_LIMIT = 500;
/** Periods examined before giving up when every one of them is empty. */
const MAX_EMPTY_PERIODS = 2_000;

function monthDaysFor(year: number, month: number, rule: Recurrence, anchorDay: number): number[] {
  const length = daysInMonth(year, month);
  if (rule.byMonthDay.length === 0) {
    // No BYMONTHDAY: clamp the anchor, so the 31st means "the 31st, or the last
    // day when the month is shorter".
    return [Math.min(anchorDay, length)];
  }
  const out: number[] = [];
  for (const day of rule.byMonthDay) {
    const resolved = day > 0 ? day : length + day + 1;
    // An explicit day that this month does not have is skipped, per RFC 5545.
    if (resolved >= 1 && resolved <= length && !out.includes(resolved)) out.push(resolved);
  }
  return out.sort((a, b) => a - b);
}

/**
 * Every occurrence of `rule` starting at `start`.
 *
 * `start` is itself an occurrence whenever it satisfies the rule; a start that
 * does not (a Wednesday under `BYDAY=MO,FR`) yields the first day that does,
 * which is how every calendar behaves and how a user reads "starting from".
 *
 * `COUNT` counts from the start of the series, not from `options.from` — a
 * window into a series must not change how long the series is.
 */
export function expandRecurrence(
  rule: Recurrence,
  start: IsoDate,
  options: ExpandOptions = {},
): IsoDate[] {
  const limit = options.limit ?? DEFAULT_LIMIT;
  if (limit <= 0) return [];
  const interval = Math.max(1, Math.trunc(rule.interval));

  const out: IsoDate[] = [];
  let produced = 0;
  let emptyPeriods = 0;

  /** @returns false when the series has ended and iteration must stop. */
  const emit = (date: IsoDate): boolean => {
    if (date < start) return true;
    if (rule.until !== null && date > rule.until) return false;
    if (rule.count !== null && produced >= rule.count) return false;
    produced += 1;
    if (options.from !== undefined && date < options.from) return true;
    if (options.to !== undefined && date > options.to) return false;
    out.push(date);
    return out.length < limit;
  };

  const anchor = partsOf(start);

  if (rule.freq === 'DAILY') {
    for (let k = 0; ; k++) {
      if (!emit(addDays(start, k * interval))) break;
      if (k > MAX_EMPTY_PERIODS + limit * interval) break;
    }
    return out;
  }

  if (rule.freq === 'WEEKLY') {
    const days =
      rule.byWeekday.length > 0
        ? WEEKDAYS.map((d, i) => ({ d, i })).filter((x) => rule.byWeekday.includes(x.d))
        : [{ d: WEEKDAYS[weekdayOf(start)] as Weekday, i: weekdayOf(start) }];
    const wkst = WEEKDAYS.indexOf(rule.weekStart);
    // Back up to the first day of the start's own week, so INTERVAL counts
    // weeks rather than seven-day blocks from an arbitrary day.
    const offsetIntoWeek = (weekdayOf(start) - wkst + 7) % 7;
    const firstWeek = addDays(start, -offsetIntoWeek);

    for (let k = 0; ; k++) {
      const weekStart = addDays(firstWeek, k * interval * 7);
      let any = false;
      let stop = false;
      for (const day of days) {
        const date = addDays(weekStart, (day.i - wkst + 7) % 7);
        if (date < start) continue;
        any = true;
        if (!emit(date)) {
          stop = true;
          break;
        }
      }
      if (stop) break;
      emptyPeriods = any ? 0 : emptyPeriods + 1;
      if (emptyPeriods > MAX_EMPTY_PERIODS) break;
    }
    return out;
  }

  if (rule.freq === 'MONTHLY') {
    for (let k = 0; ; k++) {
      const cursor = addMonthsToDate(`${start.slice(0, 7)}-01`, k * interval);
      const { year, month } = partsOf(cursor);
      const days = monthDaysFor(year, month, rule, anchor.day);
      let any = false;
      let stop = false;
      for (const day of days) {
        const date = isoDate(year, month, day);
        if (date < start) continue;
        any = true;
        if (!emit(date)) {
          stop = true;
          break;
        }
      }
      if (stop) break;
      emptyPeriods = any ? 0 : emptyPeriods + 1;
      if (emptyPeriods > MAX_EMPTY_PERIODS) break;
    }
    return out;
  }

  // YEARLY
  const months = rule.byMonth.length > 0 ? [...rule.byMonth].sort((a, b) => a - b) : [anchor.month];
  for (let k = 0; ; k++) {
    const year = partsOf(addYearsToDate(`${start.slice(0, 4)}-01-01`, k * interval)).year;
    let any = false;
    let stop = false;
    for (const month of months) {
      for (const day of monthDaysFor(year, month, rule, anchor.day)) {
        const date = isoDate(year, month, day);
        if (date < start) continue;
        any = true;
        if (!emit(date)) {
          stop = true;
          break;
        }
      }
      if (stop) break;
    }
    if (stop) break;
    emptyPeriods = any ? 0 : emptyPeriods + 1;
    if (emptyPeriods > MAX_EMPTY_PERIODS) break;
  }
  return out;
}

/** The first occurrence strictly after `after`, or `null` when the series ends. */
export function nextOccurrence(
  rule: Recurrence,
  start: IsoDate,
  after: IsoDate,
): IsoDate | null {
  const found = expandRecurrence(rule, start, { from: addDays(after, 1), limit: 1 });
  return found[0] ?? null;
}

/**
 * Occurrences that are due but not yet created — the "since you were away"
 * catch-up set.
 *
 * `lastCreated` is exclusive: an occurrence on the same date has already been
 * created. `advanceDays` pulls the horizon forward so a schedule with a lead
 * time offers next week's rent before it is due.
 */
export function dueOccurrences(
  rule: Recurrence,
  start: IsoDate,
  options: { lastCreated?: IsoDate | null; today: IsoDate; advanceDays?: number; limit?: number },
): IsoDate[] {
  const horizon = addDays(options.today, Math.max(0, options.advanceDays ?? 0));
  const from = options.lastCreated ? addDays(options.lastCreated, 1) : start;
  if (from > horizon) return [];
  return expandRecurrence(rule, start, { from, to: horizon, limit: options.limit ?? 200 });
}

// ---------------------------------------------------------------------------
// Description
// ---------------------------------------------------------------------------

const ORDINAL_SUFFIX = (n: number): string => {
  const abs = Math.abs(n);
  if (abs % 100 >= 11 && abs % 100 <= 13) return 'th';
  return ['th', 'st', 'nd', 'rd'][abs % 10] ?? 'th';
};

/** `31` → `31st`, `-1` → `last day`. */
export function describeMonthDay(day: number): string {
  if (day === -1) return 'last day';
  if (day < 0) return `${Math.abs(day)}${ORDINAL_SUFFIX(day)} from last`;
  return `${day}${ORDINAL_SUFFIX(day)}`;
}

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
] as const;

/** A sentence a person can check against what they meant. */
export function describeRecurrence(rule: Recurrence, start?: IsoDate): string {
  const n = Math.max(1, Math.trunc(rule.interval));
  const every = (unit: string): string => (n === 1 ? `Every ${unit}` : `Every ${n} ${unit}s`);

  let text: string;
  switch (rule.freq) {
    case 'DAILY':
      text = every('day');
      break;
    case 'WEEKLY': {
      const days =
        rule.byWeekday.length > 0
          ? WEEKDAYS.filter((d) => rule.byWeekday.includes(d)).map((d) => WEEKDAY_LABELS[d])
          : start
            ? [WEEKDAY_LABELS[WEEKDAYS[weekdayOf(start)] as Weekday]]
            : [];
      text = days.length > 0 ? `${every('week')} on ${list(days)}` : every('week');
      break;
    }
    case 'MONTHLY': {
      const days =
        rule.byMonthDay.length > 0
          ? rule.byMonthDay.map(describeMonthDay)
          : start
            ? [describeMonthDay(partsOf(start).day)]
            : [];
      text = days.length > 0 ? `${every('month')} on the ${list(days)}` : every('month');
      break;
    }
    case 'YEARLY': {
      const months =
        rule.byMonth.length > 0
          ? rule.byMonth.map((m) => MONTH_NAMES[m - 1] ?? String(m))
          : start
            ? [MONTH_NAMES[partsOf(start).month - 1] as string]
            : [];
      const days =
        rule.byMonthDay.length > 0
          ? rule.byMonthDay.map(describeMonthDay)
          : start
            ? [describeMonthDay(partsOf(start).day)]
            : [];
      text = every('year');
      if (months.length > 0) text += ` in ${list(months)}`;
      if (days.length > 0) text += ` on the ${list(days)}`;
      break;
    }
  }

  if (rule.count !== null) text += `, ${rule.count} time${rule.count === 1 ? '' : 's'}`;
  if (rule.until !== null) text += `, until ${rule.until}`;
  return text;
}

function list(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? '';
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

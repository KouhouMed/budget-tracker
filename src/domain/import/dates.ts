/**
 * Reading dates written by a bank.
 *
 * `03/04/2026` is the 3rd of April to most of the world and the 4th of March in
 * the United States, and no amount of cleverness can tell them apart from one
 * value. So this module does two separate things: it **parses** against a
 * format the user has chosen, and it **detects** which format the file is most
 * likely in — reporting how sure it is, and how many rows would parse
 * differently under the runner-up. The picker in the UI shows the parsed dates
 * live, so the ambiguity is resolved by a person looking at the answer rather
 * than by a heuristic hoping.
 *
 * As everywhere else in the domain, the output is a `YYYY-MM-DD` string and no
 * `Date` object is ever constructed from user text — see `domain/dates.ts` for
 * why.
 */

import { daysInMonth } from '../dates';
import type { IsoDate } from '../types';

/** The format patterns offered in the picker, in the order they are offered. */
export const DATE_FORMATS = [
  'YYYY-MM-DD',
  'DD/MM/YYYY',
  'MM/DD/YYYY',
  'DD.MM.YYYY',
  'DD-MM-YYYY',
  'DD/MM/YY',
  'MM/DD/YY',
  'YYYY/MM/DD',
  'YYYYMMDD',
  'DD MMM YYYY',
  'MMM DD YYYY',
] as const;
export type DateFormat = (typeof DATE_FORMATS)[number];

export const DATE_FORMAT_LABELS: Record<DateFormat, string> = {
  'YYYY-MM-DD': 'YYYY-MM-DD — 2026-08-04',
  'DD/MM/YYYY': 'DD/MM/YYYY — 04/08/2026',
  'MM/DD/YYYY': 'MM/DD/YYYY — 08/04/2026',
  'DD.MM.YYYY': 'DD.MM.YYYY — 04.08.2026',
  'DD-MM-YYYY': 'DD-MM-YYYY — 04-08-2026',
  'DD/MM/YY': 'DD/MM/YY — 04/08/26',
  'MM/DD/YY': 'MM/DD/YY — 08/04/26',
  'YYYY/MM/DD': 'YYYY/MM/DD — 2026/08/04',
  YYYYMMDD: 'YYYYMMDD — 20260804',
  'DD MMM YYYY': 'DD MMM YYYY — 4 Aug 2026',
  'MMM DD YYYY': 'MMM DD YYYY — Aug 4, 2026',
};

const MONTH_ABBREVIATIONS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
  jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
  // The handful of non-English abbreviations a European bank actually emits.
  fev: 2, mrz: 3, mai: 5, juin: 6, juil: 7, aou: 8, okt: 10, dez: 12, dic: 12,
  ene: 1, abr: 4, ago: 8, set: 9, gen: 1, mag: 5, giu: 6, lug: 7, ott: 10,
};

/**
 * Two-digit years.
 *
 * A ledger holds the past and a little of the future, so `70`–`99` is the
 * twentieth century and everything else is the twenty-first. A statement from
 * 1970 and one from 2070 cannot both be handled, and only one of them exists.
 */
function expandYear(value: number): number {
  if (value >= 100) return value;
  return value >= 70 ? 1900 + value : 2000 + value;
}

interface DateParts {
  year: number;
  month: number;
  day: number;
}

/** Is this a real calendar date? 31 February is a typo, not a date. */
function valid(parts: DateParts): boolean {
  const { year, month, day } = parts;
  if (!Number.isInteger(year) || year < 1000 || year > 9999) return false;
  if (!Number.isInteger(month) || month < 1 || month > 12) return false;
  if (!Number.isInteger(day) || day < 1) return false;
  return day <= daysInMonth(year, month);
}

function iso(parts: DateParts): IsoDate {
  return `${String(parts.year).padStart(4, '0')}-${String(parts.month).padStart(2, '0')}-${String(parts.day).padStart(2, '0')}`;
}

/** Split a date string into its numeric/alphabetic tokens. */
function tokenize(raw: string): string[] {
  return raw
    .trim()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((t) => t !== '');
}

function monthFromName(token: string): number | null {
  // NFD splits "é" into "e" + a combining accent, and the `[^a-z]` filter then
  // drops the accent — so "févr" and "fevr" reach the same key without a
  // per-language table.
  const key = token.toLowerCase().normalize('NFD').replace(/[^a-z]/g, '').slice(0, 4);
  return MONTH_ABBREVIATIONS[key] ?? MONTH_ABBREVIATIONS[key.slice(0, 3)] ?? null;
}

/**
 * Parse `raw` as `format`. Returns `null` when it does not fit — the preview
 * shows that as an error on the row rather than dropping it.
 *
 * A trailing time component is ignored: `2026-08-04T00:00:00` and
 * `04/08/2026 13:22` are the same posting date, and the ledger has no time.
 */
export function parseImportDate(raw: string, format: DateFormat): IsoDate | null {
  // A posting date has no time. Strip one when a bank supplies it, rather than
  // letting `13:22` become a fourth field the token reader chokes on.
  const text = String(raw ?? '')
    .trim()
    .replace(/[T\s]\d{1,2}:\d{2}(:\d{2})?.*$/i, '');
  if (text === '') return null;

  if (format === 'YYYYMMDD') {
    const m = /^(\d{4})(\d{2})(\d{2})/.exec(text.replace(/\D/g, ''));
    if (!m) return null;
    const parts = { year: Number(m[1]), month: Number(m[2]), day: Number(m[3]) };
    return valid(parts) ? iso(parts) : null;
  }

  const tokens = tokenize(text);
  if (tokens.length < 3) return null;

  const [a, b, c] = tokens as [string, string, string];

  const numeric = (token: string): number => (/^\d+$/.test(token) ? Number(token) : Number.NaN);

  let parts: DateParts;
  switch (format) {
    case 'YYYY-MM-DD':
    case 'YYYY/MM/DD':
      parts = { year: numeric(a), month: numeric(b), day: numeric(c) };
      break;
    case 'DD/MM/YYYY':
    case 'DD.MM.YYYY':
    case 'DD-MM-YYYY':
    case 'DD/MM/YY':
      parts = { year: expandYear(numeric(c)), month: numeric(b), day: numeric(a) };
      break;
    case 'MM/DD/YYYY':
    case 'MM/DD/YY':
      parts = { year: expandYear(numeric(c)), month: numeric(a), day: numeric(b) };
      break;
    case 'DD MMM YYYY': {
      const month = monthFromName(b);
      if (month === null) return null;
      parts = { year: expandYear(numeric(c)), month, day: numeric(a) };
      break;
    }
    case 'MMM DD YYYY': {
      const month = monthFromName(a);
      if (month === null) return null;
      parts = { year: expandYear(numeric(c)), month, day: numeric(b) };
      break;
    }
  }

  return valid(parts) ? iso(parts) : null;
}

export interface DateFormatGuess {
  format: DateFormat;
  /** Share of the samples this format parses, 0–1. */
  parsed: number;
  /**
   * True when at least one sample rules out the alternative day/month order —
   * a `13` in the day position, say. Without one, the choice is a convention,
   * not a deduction, and the UI says so.
   */
  unambiguous: boolean;
  /** Parsed samples, in the order supplied — what the picker previews. */
  samples: Array<{ raw: string; parsed: IsoDate | null }>;
}

/**
 * Rank the formats against real values from the file.
 *
 * A format only wins on the count of values it can parse; a value that parses
 * under both `DD/MM` and `MM/DD` votes for neither. The result is ordered best
 * first, and the caller should look at `unambiguous` before trusting it.
 */
export function rankDateFormats(samples: readonly string[]): DateFormatGuess[] {
  const values = samples.map((s) => String(s ?? '').trim()).filter((s) => s !== '');
  if (values.length === 0) return [];

  const guesses: DateFormatGuess[] = DATE_FORMATS.map((format) => {
    const parsedSamples = values.map((raw) => ({ raw, parsed: parseImportDate(raw, format) }));
    const ok = parsedSamples.filter((s) => s.parsed !== null).length;
    return {
      format,
      parsed: ok / values.length,
      unambiguous: false,
      samples: parsedSamples.slice(0, 8),
    };
  });

  // Day/month order is only settled by a value whose first (or second) field is
  // over 12. Record that per pair rather than per format, so both members of
  // the pair learn it.
  const dayFirstProven = values.some((v) => {
    const t = tokenize(v);
    const first = Number(t[0]);
    return t.length >= 3 && Number.isInteger(first) && first > 12 && first <= 31;
  });
  const monthFirstProven = values.some((v) => {
    const t = tokenize(v);
    const second = Number(t[1]);
    return t.length >= 3 && Number.isInteger(second) && second > 12 && second <= 31;
  });

  for (const guess of guesses) {
    if (guess.format.startsWith('YYYY') || guess.format.includes('MMM')) {
      guess.unambiguous = guess.parsed === 1;
    } else if (guess.format.startsWith('DD')) {
      guess.unambiguous = dayFirstProven;
    } else {
      guess.unambiguous = monthFirstProven;
    }
  }

  return guesses
    .filter((g) => g.parsed > 0)
    .sort(
      (a, b) =>
        b.parsed - a.parsed ||
        Number(b.unambiguous) - Number(a.unambiguous) ||
        DATE_FORMATS.indexOf(a.format) - DATE_FORMATS.indexOf(b.format),
    );
}

/** The best guess, or `null` when nothing in the column looks like a date. */
export function detectDateFormat(samples: readonly string[]): DateFormat | null {
  return rankDateFormats(samples)[0]?.format ?? null;
}

/**
 * OFX and QIF-style compact timestamps: `20260804`, `20260804120000.000[-5:EST]`.
 * Returns `null` rather than guessing when the leading eight digits are not a
 * date.
 */
export function parseCompactDate(raw: string): IsoDate | null {
  return parseImportDate(raw, 'YYYYMMDD');
}

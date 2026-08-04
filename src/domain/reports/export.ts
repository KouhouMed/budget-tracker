/**
 * Turning a report into a file.
 *
 * Pure string production — no `Blob`, no `document`, no download. The UI wraps
 * these; the tests can assert the exact bytes.
 */

import { toDecimalString } from '../money';
import type { CommodityUnit, Minor } from '../types';

/** A table ready to serialize: header row plus body rows, all strings. */
export interface ExportTable {
  /** Used as the file name stem. */
  name: string;
  columns: string[];
  rows: Array<Array<string | number | null>>;
}

/**
 * RFC 4180 CSV.
 *
 * Quotes any field containing a comma, a quote or a newline, and doubles inner
 * quotes. A leading `=`, `+`, `-` or `@` is prefixed with a tab, because a
 * spreadsheet reads those as a formula and a ledger export must not be able to
 * execute anything when opened.
 */
export function toCsv(table: ExportTable): string {
  const lines = [table.columns.map(csvField).join(',')];
  for (const row of table.rows) {
    lines.push(row.map((cell) => csvField(cell === null ? '' : String(cell))).join(','));
  }
  // Trailing newline: POSIX text files end with one, and some tools drop the
  // last row without it.
  return `${lines.join('\r\n')}\r\n`;
}

function csvField(value: string): string {
  const guarded = /^[=+\-@]/.test(value) ? `\t${value}` : value;
  if (/[",\r\n\t]/.test(guarded)) return `"${guarded.replace(/"/g, '""')}"`;
  return guarded;
}

/** Pretty JSON, so a hand-inspected export is readable. */
export function toJson(value: unknown): string {
  return `${JSON.stringify(value, jsonReplacer, 2)}\n`;
}

/** Maps serialize as objects rather than `{}`. */
function jsonReplacer(_key: string, value: unknown): unknown {
  if (value instanceof Map) return Object.fromEntries(value);
  if (value instanceof Set) return [...value];
  return value;
}

/**
 * A minor amount as a plain decimal for export: no symbol, no grouping, `.` as
 * the separator. A spreadsheet has to be able to sum the column.
 */
export function exportAmount(minor: Minor, unit: CommodityUnit): string {
  return toDecimalString(minor, unit.fraction);
}

/** A file name that is safe on every platform. */
export function exportFileName(stem: string, extension: string, date: string): string {
  const safe = stem
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  return `${safe || 'report'}-${date}.${extension}`;
}

/**
 * The one shape every importer produces.
 *
 * CSV, QIF, OFX and GnuCash disagree about almost everything, but they all
 * describe the same thing: a dated movement of money with a description and,
 * sometimes, a category. Normalising to one record here is what lets the
 * preview table, the duplicate detector, the rule application and the writer be
 * written once instead of four times.
 *
 * The record is deliberately **not** a `Transaction`: it has no ids, no sync
 * envelope, and its category is a name rather than an account id. Turning it
 * into a double-entry transaction is the last step, after the user has
 * confirmed, and it needs the account tree to do it.
 */

import type { IsoDate, Minor } from '../types';

export const IMPORT_FORMATS = ['csv', 'qif', 'ofx', 'json', 'gnucash'] as const;
export type ImportFormat = (typeof IMPORT_FORMATS)[number];

export const IMPORT_FORMAT_LABELS: Record<ImportFormat, string> = {
  csv: 'CSV',
  qif: 'QIF',
  ofx: 'OFX / QFX',
  json: 'Backup JSON',
  gnucash: 'GnuCash XML',
};

/** One leg of a multi-way record. QIF is the only format that emits these. */
export interface ImportedSplit {
  /** Category as the file names it, e.g. "Expenses:Food". Null when unstated. */
  category: string | null;
  /** Signed, in the record's currency. */
  amount_minor: Minor;
  memo: string | null;
  /** True when the file wrote this leg as a transfer to another account. */
  transfer: boolean;
}

export interface ImportedTransaction {
  /** Position in the source file — the preview's row number, 1-based. */
  index: number;
  date: IsoDate;
  description: string;
  /**
   * Signed, in `currency`, from the **imported account's** point of view:
   * negative is money leaving it. This is the figure the statement shows.
   */
  amount_minor: Minor;
  currency: string;
  payee: string | null;
  memo: string | null;
  /** Category as the file names it. Null when the file does not say. */
  category: string | null;
  /**
   * The bank's own stable identifier — OFX `FITID`. The only identifier in any
   * of these formats that is guaranteed unique and stable across downloads,
   * which is why duplicate detection prefers it over everything else.
   */
  external_id: string | null;
  /** Cheque or reference number. */
  num: string | null;
  /** `n` unless the file marks the entry cleared or reconciled. */
  cleared: boolean;
  /** Empty for a simple two-sided record. */
  splits: ImportedSplit[];
  /** Non-fatal problems: shown against the row, never silently swallowed. */
  warnings: string[];
}

/** The account a statement is *about*, when the file says. */
export interface ImportedAccountHint {
  /** Bank's account number, e.g. OFX `ACCTID`. */
  id: string | null;
  name: string | null;
  /** The file's own type word, unmapped. */
  type: string | null;
  currency: string | null;
}

/** A row the parser could not turn into a transaction. Never dropped silently. */
export interface ImportRowError {
  index: number;
  /** The raw source, so the user can see what confused it. */
  raw: string;
  message: string;
}

export interface ParsedImport {
  format: ImportFormat;
  transactions: ImportedTransaction[];
  /** Rows that failed. The preview lists them; the import writes none of them. */
  errors: ImportRowError[];
  account: ImportedAccountHint | null;
  /** File-level currency, when stated. */
  currency: string | null;
  warnings: string[];
}

/** An empty result, so a parser can build one up without optional-chaining. */
export function emptyParsedImport(format: ImportFormat): ParsedImport {
  return {
    format,
    transactions: [],
    errors: [],
    account: null,
    currency: null,
    warnings: [],
  };
}

/**
 * Sniff the format from a file name and its first bytes.
 *
 * Extension first, because it is what the user chose; content second, because
 * a bank that names a QIF file `.txt` is not unusual. Returns `null` rather
 * than guessing when neither is conclusive — an importer run against the wrong
 * parser produces confident nonsense.
 */
export function detectFormat(fileName: string, head: string): ImportFormat | null {
  const name = fileName.toLowerCase();
  if (/\.(gnucash|xac|gnc)$/.test(name)) return 'gnucash';
  if (/\.qif$/.test(name)) return 'qif';
  if (/\.(ofx|qfx)$/.test(name)) return 'ofx';
  if (/\.json$/.test(name)) return 'json';
  if (/\.(csv|tsv)$/.test(name)) return 'csv';

  // `.txt` and no extension at all say nothing, so they fall through to the
  // content — a bank that names its OFX download `statement.txt` is ordinary.
  const sample = head.slice(0, 4096);
  if (/^\s*\{/.test(sample) && sample.includes('budget-tracker.backup')) return 'json';
  if (/OFXHEADER|<OFX>|<\?OFX/i.test(sample)) return 'ofx';
  if (/^\s*!(Type|Account|Option)/im.test(sample)) return 'qif';
  if (/<gnc-v2|<gnc:book/i.test(sample)) return 'gnucash';
  if (/^\s*\{/.test(sample)) return 'json';
  if (sample.includes(',') || sample.includes(';') || sample.includes('\t')) return 'csv';
  return null;
}

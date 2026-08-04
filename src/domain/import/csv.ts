/**
 * CSV import: tokenising, column mapping, and the mapping's memory.
 *
 * Every bank exports a different CSV and none of them is going to change, so
 * the mapping is the feature. Three things make it bearable to use twice:
 *
 * 1. The mapping is **suggested** from the header row, in several languages,
 *    so the common case needs no work at all.
 * 2. It is **keyed by a fingerprint of the header row**, so the same bank's
 *    next export selects its own mapping without being asked.
 * 3. It is **previewed** — parsed dates and parsed amounts, from the real file,
 *    before anything is written. A mapping that is wrong is visibly wrong.
 *
 * Amounts go through `numbers.ts` and therefore through the money layer; no
 * value in this file is ever a float.
 */

import type { Minor } from '../types';
import {
  DATE_FORMATS,
  detectDateFormat,
  parseImportDate,
  type DateFormat,
} from './dates';
import {
  AmountParseError,
  combineDebitCredit,
  parseAmount,
  parseAmountOrNull,
  type DecimalStyle,
} from './numbers';
import {
  emptyParsedImport,
  type ImportedTransaction,
  type ParsedImport,
} from './types';

// ---------------------------------------------------------------------------
// Tokenising
// ---------------------------------------------------------------------------

export const DELIMITERS = [',', ';', '\t', '|'] as const;
export type Delimiter = (typeof DELIMITERS)[number];

export const DELIMITER_LABELS: Record<Delimiter, string> = {
  ',': 'Comma',
  ';': 'Semicolon',
  '\t': 'Tab',
  '|': 'Pipe',
};

/**
 * Which delimiter is this file using?
 *
 * Counted **outside quotes** on the first few lines, and the winner is the one
 * that gives the same field count on every line. A description containing a
 * comma is exactly why counting raw occurrences is not good enough: a
 * semicolon-delimited French export is full of commas.
 */
export function detectDelimiter(text: string): Delimiter {
  const sample = text.split(/\r?\n/).slice(0, 20).join('\n');
  let best: { delimiter: Delimiter; score: number } = { delimiter: ',', score: -1 };

  for (const delimiter of DELIMITERS) {
    const rows = parseDelimited(sample, delimiter).filter((r) => r.length > 0);
    if (rows.length === 0) continue;
    const width = rows[0]?.length ?? 0;
    if (width < 2) continue;
    const consistent = rows.filter((r) => r.length === width).length / rows.length;
    // Wider is better, but only among delimiters that split consistently —
    // an inconsistent split means the character occurs inside the data.
    const score = consistent * 100 + width;
    if (score > best.score) best = { delimiter, score };
  }

  return best.score < 0 ? ',' : best.delimiter;
}

/**
 * RFC 4180 tokeniser.
 *
 * Handles quoted fields, doubled quotes inside them, and newlines inside
 * quotes. Bare `\r\n`, `\n` and `\r` all end a record. A trailing newline does
 * not produce a phantom empty row.
 */
export function parseDelimited(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  let sawAnything = false;

  // A UTF-8 BOM would otherwise become part of the first header's name, and
  // then no mapping would ever match it.
  const source = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;

  const endField = (): void => {
    row.push(field);
    field = '';
  };
  const endRow = (): void => {
    endField();
    // A line that is entirely empty is a blank line, not a record.
    if (!(row.length === 1 && row[0] === '')) rows.push(row);
    row = [];
  };

  for (let i = 0; i < source.length; i++) {
    const ch = source[i] as string;

    if (quoted) {
      if (ch === '"') {
        if (source[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          quoted = false;
        }
      } else {
        field += ch;
      }
      sawAnything = true;
      continue;
    }

    if (ch === '"' && field === '') {
      quoted = true;
      sawAnything = true;
      continue;
    }
    if (ch === delimiter) {
      endField();
      sawAnything = true;
      continue;
    }
    if (ch === '\n') {
      endRow();
      continue;
    }
    if (ch === '\r') {
      if (source[i + 1] === '\n') i++;
      endRow();
      continue;
    }
    field += ch;
    sawAnything = true;
  }

  if (field !== '' || row.length > 0) endRow();
  return sawAnything ? rows : [];
}

// ---------------------------------------------------------------------------
// The mapping
// ---------------------------------------------------------------------------

export const MAPPABLE_FIELDS = [
  'date',
  'description',
  'amount',
  'debit',
  'credit',
  'payee',
  'memo',
  'category',
  'currency',
  'num',
  'external_id',
] as const;
export type MappableField = (typeof MAPPABLE_FIELDS)[number];

export const FIELD_LABELS: Record<MappableField, string> = {
  date: 'Date',
  description: 'Description',
  amount: 'Amount (signed)',
  debit: 'Debit / money out',
  credit: 'Credit / money in',
  payee: 'Payee',
  memo: 'Memo',
  category: 'Category',
  currency: 'Currency',
  num: 'Reference / cheque no.',
  external_id: 'Bank id',
};

/** Column index per field. `null` means "this file has no such column". */
export type ColumnAssignment = Record<MappableField, number | null>;

export interface CsvMapping {
  /** Identifies the shape of file this mapping is for. */
  fingerprint: string;
  /** What the user called it, e.g. "Crédit Agricole". */
  name: string;
  delimiter: string;
  hasHeader: boolean;
  dateFormat: DateFormat;
  decimal: DecimalStyle;
  columns: ColumnAssignment;
  /**
   * Flip every amount's sign.
   *
   * Some banks write a payment as a positive number in an "amount" column and
   * expect the reader to know the column means "money out". There is nothing in
   * the file that says so, so it is a switch, not a guess.
   */
  invertSign: boolean;
  /** Used when the file has no currency column. */
  defaultCurrency: string;
  /** ISO timestamp, so the UI can show and sort saved mappings. */
  saved_at?: string;
}

export function emptyColumns(): ColumnAssignment {
  return {
    date: null,
    description: null,
    amount: null,
    debit: null,
    credit: null,
    payee: null,
    memo: null,
    category: null,
    currency: null,
    num: null,
    external_id: null,
  };
}

/**
 * A stable identifier for "a file shaped like this one".
 *
 * Built from the header names, normalised and **sorted**, so a bank that
 * reorders its columns between exports still matches — the mapping stores
 * indices, and it is rebuilt from names on load. Case, accents, punctuation and
 * spacing are all noise here.
 */
export function headerFingerprint(headers: readonly string[]): string {
  const normalised = headers
    .map(normaliseHeader)
    .filter((h) => h !== '')
    .sort();
  return normalised.join('|');
}

function normaliseHeader(header: string): string {
  return String(header ?? '')
    .toLowerCase()
    .normalize('NFD')
    // Drop the combining marks NFD just separated out, so "Débit" becomes
    // "debit" and not "de bit" — which would match no pattern at all.
    .replace(/\p{M}/gu, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * Header words that identify each field, best match first.
 *
 * English, French, German, Spanish and Dutch, because those are the banks a
 * EUR/MAD ledger actually meets. Matching is on the normalised header, longest
 * pattern first, so "date of transaction" beats "date" and "amount in EUR"
 * does not win the currency column.
 */
const FIELD_PATTERNS: Record<MappableField, readonly string[]> = {
  date: [
    'transaction date', 'date operation', 'value date', 'booking date', 'posted date',
    'date valeur', 'buchungstag', 'valutadatum', 'fecha operacion', 'boekingsdatum',
    'date', 'datum', 'fecha', 'datat',
  ],
  description: [
    'description', 'libelle', 'libell', 'verwendungszweck', 'buchungstext', 'concepto',
    'omschrijving', 'details', 'narrative', 'transaction', 'text', 'label', 'subject',
  ],
  amount: [
    'amount', 'montant', 'betrag', 'importe', 'bedrag', 'value', 'sum', 'total',
  ],
  debit: ['debit', 'withdrawal', 'money out', 'paid out', 'soll', 'cargo', 'af', 'sortie'],
  credit: ['credit', 'deposit', 'money in', 'paid in', 'haben', 'abono', 'bij', 'entree'],
  payee: ['payee', 'beneficiary', 'counterparty', 'merchant', 'name', 'tiers', 'empfanger', 'beneficiario'],
  memo: ['memo', 'note', 'notes', 'comment', 'commentaire', 'remarks', 'reference text'],
  category: ['category', 'categorie', 'kategorie', 'categoria', 'classification', 'type de depense'],
  currency: ['currency', 'devise', 'wahrung', 'waehrung', 'moneda', 'valuta', 'ccy'],
  num: ['cheque', 'check number', 'reference', 'ref', 'numero', 'nummer', 'transaction id'],
  external_id: ['fitid', 'bank id', 'unique id', 'transaction reference', 'id'],
};

/**
 * Guess which column is which from the header row.
 *
 * A column is claimed by at most one field, best score first, so a file with
 * both "Date" and "Value date" does not assign the same column twice. A guess
 * is a starting point for the picker, never a decision — nothing is imported
 * until the preview has been seen.
 */
export function suggestColumns(headers: readonly string[]): ColumnAssignment {
  const columns = emptyColumns();
  const normalised = headers.map(normaliseHeader);
  const taken = new Set<number>();

  interface Candidate {
    field: MappableField;
    index: number;
    score: number;
  }
  const candidates: Candidate[] = [];

  for (const field of MAPPABLE_FIELDS) {
    const patterns = FIELD_PATTERNS[field];
    for (let index = 0; index < normalised.length; index++) {
      const header = normalised[index] as string;
      if (header === '') continue;
      for (let rank = 0; rank < patterns.length; rank++) {
        const pattern = patterns[rank] as string;
        if (header === pattern) {
          candidates.push({ field, index, score: 1000 - rank });
          break;
        }
        if (header.includes(pattern)) {
          candidates.push({ field, index, score: 500 - rank + pattern.length });
          break;
        }
      }
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  for (const candidate of candidates) {
    if (taken.has(candidate.index)) continue;
    if (columns[candidate.field] !== null) continue;
    columns[candidate.field] = candidate.index;
    taken.add(candidate.index);
  }

  // A file with debit/credit columns has no signed amount column, and one that
  // matched both has matched something wrong.
  if (columns.amount !== null && columns.debit !== null && columns.credit !== null) {
    columns.amount = null;
  }

  return columns;
}

/**
 * Build a first-guess mapping for a file.
 *
 * `hasHeader` is inferred from whether the first row parses as a date anywhere:
 * a header row does not.
 */
export function suggestMapping(
  rows: readonly (readonly string[])[],
  options: { delimiter: string; defaultCurrency: string; name?: string },
): CsvMapping {
  const first = rows[0] ?? [];
  const looksLikeData = first.some((cell) =>
    DATE_FORMATS.some((f) => parseImportDate(cell, f) !== null),
  );
  const hasHeader = !looksLikeData && rows.length > 1;

  const headers = hasHeader ? [...first] : first.map((_, i) => `Column ${i + 1}`);
  const columns = hasHeader ? suggestColumns(headers) : emptyColumns();
  const body = hasHeader ? rows.slice(1) : rows;

  // Fall back to the shape of the data when the headers said nothing.
  if (columns.date === null) columns.date = firstColumnMatching(body, (cell) =>
    DATE_FORMATS.some((f) => parseImportDate(cell, f) !== null),
  );
  if (columns.amount === null && columns.debit === null && columns.credit === null) {
    columns.amount = firstColumnMatching(
      body,
      (cell) => /\d/.test(cell) && isParsableAmount(cell),
      new Set([columns.date].filter((i): i is number => i !== null)),
    );
  }

  const dateSamples =
    columns.date === null ? [] : body.map((r) => r[columns.date as number] ?? '');

  return {
    fingerprint: headerFingerprint(headers),
    name: options.name ?? '',
    delimiter: options.delimiter,
    hasHeader,
    dateFormat: detectDateFormat(dateSamples) ?? 'YYYY-MM-DD',
    decimal: 'auto',
    columns,
    invertSign: false,
    defaultCurrency: options.defaultCurrency,
  };
}

function isParsableAmount(cell: string): boolean {
  try {
    parseAmount(cell, 100);
    return true;
  } catch {
    return false;
  }
}

function firstColumnMatching(
  rows: readonly (readonly string[])[],
  predicate: (cell: string) => boolean,
  exclude: ReadonlySet<number> = new Set(),
): number | null {
  const width = rows.reduce((n, r) => Math.max(n, r.length), 0);
  for (let index = 0; index < width; index++) {
    if (exclude.has(index)) continue;
    const sample = rows.slice(0, 20).map((r) => r[index] ?? '').filter((c) => c.trim() !== '');
    if (sample.length === 0) continue;
    if (sample.every(predicate)) return index;
  }
  return null;
}

/** Is a mapping usable? Returns the reasons it is not. */
export function validateMapping(mapping: CsvMapping): string[] {
  const problems: string[] = [];
  if (mapping.columns.date === null) problems.push('no date column is mapped');
  if (
    mapping.columns.amount === null &&
    mapping.columns.debit === null &&
    mapping.columns.credit === null
  ) {
    problems.push('no amount column is mapped (either a signed amount, or debit and credit)');
  }
  if (mapping.columns.description === null && mapping.columns.payee === null) {
    problems.push('no description or payee column is mapped');
  }
  return problems;
}

// ---------------------------------------------------------------------------
// Applying the mapping
// ---------------------------------------------------------------------------

export interface ApplyMappingOptions {
  /** Fraction of the currency amounts are stated in. */
  fraction: number;
  /** Cap on how many rows to convert. Everything by default. */
  limit?: number;
}

/**
 * Turn tokenised rows into transactions.
 *
 * A row that cannot be read does not stop the import and does not disappear: it
 * lands in `errors` with its raw text and the reason, and the preview shows it.
 * A file where twelve rows failed is a file the user needs to know about before
 * writing the other nine hundred.
 */
export function applyMapping(
  rows: readonly (readonly string[])[],
  mapping: CsvMapping,
  options: ApplyMappingOptions,
): ParsedImport {
  const out = emptyParsedImport('csv');
  out.currency = mapping.defaultCurrency;

  const body = mapping.hasHeader ? rows.slice(1) : rows;
  const limit = options.limit ?? body.length;
  const { columns } = mapping;

  const cell = (row: readonly string[], index: number | null): string =>
    index === null ? '' : (row[index] ?? '').trim();

  for (let i = 0; i < body.length && i < limit; i++) {
    const row = body[i] as readonly string[];
    const index = i + 1;
    // Fully blank lines are separators in some exports, not failed rows.
    if (row.every((c) => c.trim() === '')) continue;

    const raw = row.join(mapping.delimiter === '\t' ? ' | ' : mapping.delimiter);

    try {
      const dateText = cell(row, columns.date);
      const date = parseImportDate(dateText, mapping.dateFormat);
      if (date === null) {
        throw new Error(
          dateText === ''
            ? 'the date column is empty'
            : `"${dateText}" is not a date in ${mapping.dateFormat}`,
        );
      }

      let amount: Minor;
      if (columns.amount !== null) {
        const text = cell(row, columns.amount);
        const parsed = parseAmountOrNull(text, options.fraction, mapping.decimal);
        if (parsed === null) throw new Error('the amount column is empty');
        amount = parsed;
      } else {
        amount = combineDebitCredit(
          cell(row, columns.debit),
          cell(row, columns.credit),
          options.fraction,
          mapping.decimal,
        );
      }
      if (mapping.invertSign) amount = amount === 0 ? 0 : -amount;

      const payee = cell(row, columns.payee);
      const description = cell(row, columns.description) || payee;
      const warnings: string[] = [];
      if (description === '') warnings.push('no description in this row');

      const transaction: ImportedTransaction = {
        index,
        date,
        description: description || '(no description)',
        amount_minor: amount,
        currency: cell(row, columns.currency).toUpperCase() || mapping.defaultCurrency,
        payee: payee || null,
        memo: cell(row, columns.memo) || null,
        category: cell(row, columns.category) || null,
        external_id: cell(row, columns.external_id) || null,
        num: cell(row, columns.num) || null,
        cleared: false,
        splits: [],
        warnings,
      };
      out.transactions.push(transaction);
    } catch (err) {
      out.errors.push({
        index,
        raw,
        message:
          err instanceof AmountParseError || err instanceof Error ? err.message : String(err),
      });
    }
  }

  if (out.transactions.length === 0 && out.errors.length > 0) {
    out.warnings.push(
      'No row in this file could be read with the current mapping. Check the date format and which columns are mapped.',
    );
  }

  return out;
}

/** Parse a CSV file end to end with a known mapping. */
export function parseCsv(
  text: string,
  mapping: CsvMapping,
  options: ApplyMappingOptions,
): ParsedImport {
  return applyMapping(parseDelimited(text, mapping.delimiter), mapping, options);
}

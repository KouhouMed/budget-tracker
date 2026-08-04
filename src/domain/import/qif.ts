/**
 * QIF import.
 *
 * QIF is a line format from 1987: one field per line, the first character is
 * the field code, and `^` ends a record. It has no schema, no currency, no
 * stable identifier and an ambiguous date — which is exactly why the duplicate
 * detector cannot lean on an id here and falls back to date + amount +
 * description.
 *
 * Supported sections: `!Type:Bank|Cash|CCard|Oth A|Oth L|Invst` (transactions),
 * `!Account` (which account the following records belong to), and `!Type:Cat` /
 * `!Type:Class` / `!Type:Memorized`, which are skipped rather than misread as
 * transactions.
 *
 * Field codes: `D` date, `T`/`U` amount, `P` payee, `M` memo, `N` number,
 * `C` cleared, `L` category (`[Name]` means a transfer to that account), and
 * the split triplet `S` category, `E` memo, `$` amount.
 */

import { detectDateFormat, parseImportDate, type DateFormat } from './dates';
import { AmountParseError, parseAmount, type DecimalStyle } from './numbers';
import {
  emptyParsedImport,
  type ImportedSplit,
  type ImportedTransaction,
  type ParsedImport,
} from './types';

export interface QifOptions {
  fraction: number;
  /** QIF states no currency; this is what the ledger will file it under. */
  defaultCurrency: string;
  /** Override the detected date format. */
  dateFormat?: DateFormat;
  decimal?: DecimalStyle;
}

interface QifRecord {
  /** 1-based position among the transaction records. */
  index: number;
  fields: Array<{ code: string; value: string }>;
  raw: string;
}

/** Split the file into records, remembering which section each came from. */
function readRecords(text: string): {
  records: QifRecord[];
  account: { name: string | null; type: string | null };
  warnings: string[];
} {
  const warnings: string[] = [];
  const records: QifRecord[] = [];
  const account: { name: string | null; type: string | null } = { name: null, type: null };

  let inTransactions = false;
  /** `!Account` blocks describe an account, not a transaction. */
  let inAccountBlock = false;
  let current: Array<{ code: string; value: string }> = [];
  let currentRaw: string[] = [];
  let index = 0;

  const flush = (): void => {
    if (current.length === 0) {
      currentRaw = [];
      return;
    }
    if (inAccountBlock) {
      for (const field of current) {
        if (field.code === 'N') account.name = field.value;
        if (field.code === 'T') account.type = field.value;
      }
    } else if (inTransactions) {
      index += 1;
      records.push({ index, fields: current, raw: currentRaw.join('\n') });
    }
    current = [];
    currentRaw = [];
  };

  // A UTF-8 BOM would make the first `!Type:Bank` unrecognisable. Stripped by
  // code point rather than by a literal, which is invisible in a source file.
  const source = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;

  for (const rawLine of source.split(/\r?\n/)) {
    const line = rawLine.trimEnd();
    if (line.trim() === '') continue;

    if (line.startsWith('!')) {
      flush();
      const header = line.slice(1).trim().toLowerCase();
      if (header.startsWith('account')) {
        inAccountBlock = true;
        inTransactions = false;
      } else if (header.startsWith('type:')) {
        const type = header.slice(5);
        inAccountBlock = false;
        inTransactions = /^(bank|cash|ccard|oth a|oth l|invst|port)/.test(type);
        if (!inTransactions) {
          warnings.push(`skipped the "!Type:${type}" section — it holds no transactions`);
        }
      }
      // `!Option:…` and `!Clear:…` are directives, not sections: they change
      // nothing about which block the following records belong to.
      continue;
    }

    if (line.startsWith('^')) {
      flush();
      // A `^` inside an `!Account` block ends that block, and the records after
      // it belong to the account just named.
      if (inAccountBlock) inAccountBlock = false;
      continue;
    }

    const code = line[0] as string;
    currentRaw.push(line);
    current.push({ code, value: line.slice(1).trim() });
  }

  flush();
  return { records, account, warnings };
}

/**
 * Parse a QIF file.
 *
 * The date format is detected across **all** records before any is converted,
 * because a single `03/04/2026` says nothing and thirty of them, one of which
 * is `17/04/2026`, say everything.
 */
export function parseQif(text: string, options: QifOptions): ParsedImport {
  const out = emptyParsedImport('qif');
  const { records, account, warnings } = readRecords(text);
  out.warnings.push(...warnings);
  out.currency = options.defaultCurrency;

  if (account.name || account.type) {
    out.account = {
      id: null,
      name: account.name,
      type: account.type,
      currency: null,
    };
  }

  const dateSamples = records
    .map((r) => r.fields.find((f) => f.code === 'D')?.value ?? '')
    .filter((v) => v !== '');

  // QIF's own two-digit-year quirk: Quicken writes `12/31'26` for 2026.
  const cleaned = dateSamples.map(cleanQifDate);
  const dateFormat = options.dateFormat ?? detectDateFormat(cleaned) ?? 'MM/DD/YYYY';
  if (!options.dateFormat && cleaned.length > 0) {
    out.warnings.push(
      `QIF states no date format; read as ${dateFormat}. Check the preview before importing.`,
    );
  }

  for (const record of records) {
    try {
      out.transactions.push(convert(record, dateFormat, options));
    } catch (err) {
      out.errors.push({
        index: record.index,
        raw: record.raw,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return out;
}

/** `12/31'26` and `12/31/ 5` are Quicken's two-digit years. */
function cleanQifDate(raw: string): string {
  return raw.replace(/'/g, '/').replace(/\s+/g, '');
}

function convert(
  record: QifRecord,
  dateFormat: DateFormat,
  options: QifOptions,
): ImportedTransaction {
  const get = (code: string): string | null =>
    record.fields.find((f) => f.code === code)?.value ?? null;

  const dateText = get('D');
  if (dateText === null) throw new Error('the record has no D (date) field');
  const date = parseImportDate(cleanQifDate(dateText), dateFormat);
  if (date === null) throw new Error(`"${dateText}" is not a date in ${dateFormat}`);

  const amountText = get('T') ?? get('U');
  if (amountText === null) throw new Error('the record has no T (amount) field');

  let amount: number;
  try {
    amount = parseAmount(amountText, options.fraction, options.decimal ?? 'auto');
  } catch (err) {
    throw new AmountParseError(amountText, err instanceof Error ? err.message : String(err));
  }

  const payee = get('P');
  const memo = get('M');
  const category = get('L');
  const cleared = /^[*cxXR]/.test(get('C') ?? '');

  const splits = readSplits(record, options);
  const warnings: string[] = [];

  if (splits.length > 0) {
    const total = splits.reduce((sum, s) => sum + s.amount_minor, 0);
    if (total !== amount) {
      // Reported, not corrected: a split set that does not add up to the
      // record's own total is a file problem, and silently forcing it to
      // balance would hide it forever.
      warnings.push(
        `the ${splits.length} splits add up to ${total} but the record states ${amount}; the difference will land in Imbalance`,
      );
    }
  }

  return {
    index: record.index,
    date,
    description: payee || memo || '(no description)',
    amount_minor: amount,
    currency: options.defaultCurrency,
    payee: payee || null,
    memo: memo || null,
    category: category ? stripTransferBrackets(category) : null,
    external_id: null,
    num: get('N'),
    cleared,
    splits,
    warnings,
  };
}

/** `[Assets:Bank]` is a transfer; the brackets are syntax, not the name. */
function stripTransferBrackets(category: string): string {
  const m = /^\[(.*)\]$/.exec(category.trim());
  return m ? (m[1] ?? category) : category;
}

function isTransfer(category: string): boolean {
  return /^\[.*\]$/.test(category.trim());
}

/**
 * The `S`/`E`/`$` triplets.
 *
 * They interleave, and a triplet may be missing its memo, so they are collected
 * positionally: every `S` opens a split, `E` and `$` fill the one that is open.
 */
function readSplits(record: QifRecord, options: QifOptions): ImportedSplit[] {
  const splits: ImportedSplit[] = [];
  let open: ImportedSplit | null = null;

  for (const field of record.fields) {
    if (field.code === 'S') {
      open = {
        category: stripTransferBrackets(field.value) || null,
        amount_minor: 0,
        memo: null,
        transfer: isTransfer(field.value),
      };
      splits.push(open);
      continue;
    }
    if (!open) continue;
    if (field.code === 'E') open.memo = field.value || null;
    if (field.code === '$') {
      try {
        open.amount_minor = parseAmount(field.value, options.fraction, options.decimal ?? 'auto');
      } catch {
        // A split whose amount will not parse is reported through the record's
        // own total check rather than failing the whole record.
        open.amount_minor = 0;
      }
    }
  }

  return splits;
}

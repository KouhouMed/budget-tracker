/**
 * The filtered ledger, as a file.
 *
 * Two rules the whole module exists to keep:
 *
 * 1. **An export states which filter produced it.** A CSV of "the transactions"
 *    that is silently three months of one account is how a spreadsheet ends up
 *    disagreeing with the app, and the person reading it a year later has no
 *    way to tell. Every export here carries the filter description in a header
 *    comment (CSV) or its own sheet (XLSX).
 * 2. **Amounts are exact.** Figures come from `exportAmount`, which renders
 *    minor units through the money layer. Nothing divides by 100.
 *
 * The XLSX writer is behind a dynamic `import()` so it never enters the initial
 * bundle — it is a few hundred lines that matter only when a button is pressed.
 */

import { fullNameIndex } from '@/domain/accounts';
import { exportAmount, type ExportTable } from '@/domain/reports';
import type { FilterChip } from '@/domain/filter';
import type { ReportRow } from '@/domain/reports';
import type { Account, CommodityUnit } from '@/domain/types';

/** One line describing the filter, for the top of any export. */
export function describeExport(options: {
  title: string;
  asOf: string;
  fxMode: string;
  chips: readonly FilterChip[];
  matched: number;
  total: number;
}): string[] {
  const filter =
    options.chips.length === 0
      ? 'no filter — every transaction in the ledger'
      : options.chips.map((c) => `${c.label}: ${c.value}`).join('; ');
  return [
    `${options.title} — exported ${options.asOf}`,
    `Filter: ${filter}`,
    `Rows: ${options.matched.toLocaleString()} of ${options.total.toLocaleString()}`,
    `Currency: ${options.fxMode}`,
  ];
}

/**
 * Prepend the filter description as CSV comment lines.
 *
 * `#` rather than a data row: a spreadsheet shows it, and a parser that skips
 * comments still reads a clean table. Putting it in a header *row* would break
 * the column alignment of the thing it is describing.
 */
export function withProvenance(csv: string, lines: readonly string[]): string {
  return `${lines.map((l) => `# ${l}`).join('\r\n')}\r\n${csv}`;
}

export interface LedgerExportInput {
  rows: readonly ReportRow[];
  accounts: readonly Account[];
  unit: CommodityUnit;
  /** Which figure the active currency mode selects. */
  amountOf: (row: ReportRow) => number;
}

/**
 * One row per transaction — the shape a person expects from "export my
 * transactions".
 *
 * Built by folding the split rows back up, because `ReportRow` is one row per
 * split and a transaction with three splits would otherwise appear three times
 * with three different amounts.
 */
export function transactionsTable(input: LedgerExportInput): ExportTable {
  interface Folded {
    date: string;
    description: string;
    payee: string;
    currency: string;
    tags: string[];
    accounts: Set<string>;
    categories: Set<string>;
    /** Magnitude of the largest leg — what a person means by "the amount". */
    amount: number;
    splits: number;
  }

  const byTransaction = new Map<string, Folded>();

  for (const row of input.rows) {
    let entry = byTransaction.get(row.transaction_id);
    if (!entry) {
      entry = {
        date: row.date,
        description: row.description,
        payee: row.payee,
        currency: row.currency,
        tags: row.tags,
        accounts: new Set(),
        categories: new Set(),
        amount: 0,
        splits: row.split_count,
      };
      byTransaction.set(row.transaction_id, entry);
    }
    const amount = input.amountOf(row);
    if (row.account_type === 'INCOME' || row.account_type === 'EXPENSE') {
      entry.categories.add(row.account_name);
    } else {
      entry.accounts.add(row.account_name);
    }
    if (Math.abs(amount) > Math.abs(entry.amount)) entry.amount = amount;
  }

  const rows = [...byTransaction.values()]
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
    .map((t) => [
      t.date,
      t.description,
      t.payee,
      [...t.accounts].join(' | '),
      [...t.categories].join(' | '),
      exportAmount(t.amount, input.unit),
      t.currency,
      t.tags.join(' '),
      t.splits,
    ]);

  return {
    name: 'Transactions',
    columns: [
      'Date',
      'Description',
      'Payee',
      'Account',
      'Category',
      'Amount',
      'Currency',
      'Tags',
      'Splits',
    ],
    rows,
  };
}

/** One row per split — the double-entry view, which always sums to zero. */
export function splitsTable(input: LedgerExportInput): ExportTable {
  const rows = [...input.rows]
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
    .map((row) => [
      row.date,
      row.description,
      row.account_name,
      exportAmount(row.value_minor, input.unit),
      exportAmount(row.quantity_minor, input.unit),
      row.commodity,
      exportAmount(input.amountOf(row), input.unit),
      row.memo ?? '',
      row.reconcile_state,
      row.transaction_id,
      row.split_id,
    ]);

  return {
    name: 'Splits',
    columns: [
      'Date',
      'Description',
      'Account',
      'Value',
      'Quantity',
      'Commodity',
      'Reported amount',
      'Memo',
      'Reconciled',
      'Transaction id',
      'Split id',
    ],
    rows,
  };
}

/** The account tree, with the balance each account carries in the filtered set. */
export function accountsTable(input: LedgerExportInput): ExportTable {
  const fullNames = fullNameIndex(input.accounts);
  const totals = new Map<string, number>();
  const counts = new Map<string, number>();

  for (const row of input.rows) {
    totals.set(row.account_id, (totals.get(row.account_id) ?? 0) + input.amountOf(row));
    counts.set(row.account_id, (counts.get(row.account_id) ?? 0) + 1);
  }

  const rows = input.accounts
    .filter((a) => a.type !== 'ROOT')
    .map((a) => ({ account: a, path: fullNames.get(a.id) ?? a.name }))
    .sort((a, b) => a.path.localeCompare(b.path))
    .map(({ account, path }) => [
      path,
      account.name,
      account.type,
      account.commodity,
      account.code ?? '',
      account.placeholder ? 'yes' : 'no',
      account.closed ? 'yes' : 'no',
      exportAmount(totals.get(account.id) ?? 0, input.unit),
      counts.get(account.id) ?? 0,
    ]);

  return {
    name: 'Accounts',
    columns: [
      'Full name',
      'Name',
      'Type',
      'Commodity',
      'Code',
      'Placeholder',
      'Closed',
      'Filtered total',
      'Entries',
    ],
    rows,
  };
}

/**
 * Build and download a multi-sheet workbook.
 *
 * The XLSX module is imported dynamically here and nowhere else, which is what
 * keeps it out of the initial bundle — see the note at the top of
 * `domain/reports/xlsx.ts` for why it is hand-written rather than a dependency.
 */
export async function downloadWorkbook(
  fileName: string,
  provenance: readonly string[],
  tables: readonly ExportTable[],
): Promise<void> {
  const xlsx = await import('@/domain/reports/xlsx');

  const numericColumns = new Set([
    'amount',
    'value',
    'quantity',
    'reported amount',
    'filtered total',
    'total',
    'balance',
    'net',
    'income',
    'expense',
    'budget',
    'actual',
    'variance',
    'average',
    'annual cost',
  ]);

  const sheets = [
    {
      name: 'About this export',
      columns: ['Field', 'Value'],
      rows: provenance.map((line) => {
        const at = line.indexOf(':');
        return at === -1
          ? [xlsx.text('Report'), xlsx.text(line)]
          : [xlsx.text(line.slice(0, at)), xlsx.text(line.slice(at + 1).trim())];
      }),
    },
    ...tables.map((table) => ({
      name: table.name,
      columns: table.columns,
      rows: table.rows.map((row) =>
        row.map((cell, i) => {
          const header = (table.columns[i] ?? '').toLowerCase();
          if (cell === null || cell === '') return xlsx.text('');
          if (header === 'date' && typeof cell === 'string') return xlsx.date(cell);
          if (typeof cell === 'number') return xlsx.integer(cell);
          if (numericColumns.has(header)) {
            // Written as a real number so the column sums. The string came from
            // `exportAmount`, which is exact.
            const value = String(cell);
            return /^-?\d+(\.\d+)?$/.test(value)
              ? { kind: 'number' as const, value, format: 'money' as const }
              : xlsx.text(value);
          }
          return xlsx.text(String(cell));
        }),
      ),
    })),
  ];

  const bytes = xlsx.buildXlsx(sheets);
  // `Uint8Array` → `Blob` needs a fresh ArrayBuffer slice, or a view into a
  // larger buffer would carry the whole buffer along.
  const blob = new Blob([bytes.slice().buffer as ArrayBuffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });

  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.append(link);
  link.click();
  link.remove();
  requestAnimationFrame(() => URL.revokeObjectURL(url));
}

/**
 * Print the current report.
 *
 * The browser's own print pipeline, driven by a print stylesheet in
 * `styles.css`, rather than a PDF library. A PDF renderer is 300 kB+, would
 * need its own layout engine for the tables and charts already laid out on
 * screen, and would still not match what the user is looking at. The print
 * stylesheet hides the chrome, forces the light palette (a black page wastes
 * toner and reads badly), and lets tables break across pages properly.
 *
 * `beforeprint`/`afterprint` set a marker class so the report can widen to the
 * page, and the print title becomes the PDF's default file name.
 */
export function printReport(title: string, subtitle: string): void {
  const previousTitle = document.title;
  document.documentElement.dataset['printTitle'] = title;
  document.documentElement.dataset['printSubtitle'] = subtitle;
  // The browser names "Save as PDF" after the document title.
  document.title = title;

  const restore = (): void => {
    document.title = previousTitle;
    delete document.documentElement.dataset['printTitle'];
    delete document.documentElement.dataset['printSubtitle'];
    window.removeEventListener('afterprint', restore);
  };
  window.addEventListener('afterprint', restore);

  window.print();
  // Safari fires `afterprint` unreliably; a timeout guarantees the title comes
  // back rather than leaving the tab named after a report forever.
  setTimeout(restore, 2000);
}

/** A stable file stem for the current view. */
export function exportStem(title: string, filtered: boolean): string {
  return filtered ? `${title} (filtered)` : title;
}

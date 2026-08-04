/**
 * The GnuCash import: decode → parse → merge → write, with a structured report.
 *
 * `analyzeGnuCashFiles` does everything except touch the database, so a preview
 * (and the test suite) can run the exact same pipeline the real import uses.
 */

import { uuidv7 } from '@/domain/id';
import type {
  Account,
  Commodity,
  Price,
  Split,
  SyncMeta,
  Transaction,
} from '@/domain/types';
import { db as defaultDb, type BudgetDb } from '@/db/db';
import { withEnvelope, writeRows, type RowWrite } from '@/db/repository';
import { createAccountsRepository } from '@/db/repositories/accounts';
import { createCommoditiesRepository } from '@/db/repositories/commodities';
import { createPricesRepository } from '@/db/repositories/prices';
import { createTransactionsRepository } from '@/db/repositories/ledger';
import { readGnuCashFile, type GnuCashSource } from './decode';
import { parseGnuCashXml, type GncBook } from './parse';
import {
  mergeBooks,
  type ImplausiblePriceRecord,
  type MergedLedger,
  type MissingPriceRecord,
  type UnbalancedRecord,
} from './map';

export interface GnuCashInput {
  name: string;
  data: GnuCashSource;
}

export interface FileSummary {
  name: string;
  bytes: number;
  gzipped: boolean;
  accounts: number;
  transactions: number;
  prices: number;
  commodities: number;
}

export interface ImportReport {
  files: FileSummary[];
  commodities: { created: number; matched: number; codes: string[] };
  accounts: { created: number; matched: number; total: number };
  prices: { created: number; skipped: number };
  transactions: {
    imported: number;
    duplicatesSkipped: number;
    splitsImported: number;
  };
  /** Transactions whose splits do not sum to zero. Reported, never written. */
  unbalanced: UnbalancedRecord[];
  /** Cross-currency pairs the FX fallback chain could not price. */
  missingPrices: MissingPriceRecord[];
  /** Quotes flagged by the plausibility guard. Imported, excluded from lookup. */
  implausiblePrices: ImplausiblePriceRecord[];
  warnings: string[];
  durationMs: number;
  /** False for a dry run — nothing was written. */
  written: boolean;
}

export interface AnalyzeResult {
  ledger: MergedLedger;
  books: GncBook[];
  files: FileSummary[];
}

/**
 * Read and merge the files without writing anything.
 */
export async function analyzeGnuCashFiles(
  inputs: readonly GnuCashInput[],
): Promise<AnalyzeResult> {
  if (inputs.length === 0) {
    throw new Error('no GnuCash files supplied');
  }

  const books: GncBook[] = [];
  const files: FileSummary[] = [];

  for (const input of inputs) {
    const { xml, gzipped, bytes } = await readGnuCashFile(input.data);
    const book = parseGnuCashXml(xml);
    books.push(book);
    files.push({
      name: input.name,
      bytes,
      gzipped,
      accounts: book.accounts.length,
      transactions: book.transactions.length,
      prices: book.prices.length,
      commodities: book.commodities.length,
    });
  }

  return { ledger: mergeBooks(books), books, files };
}

export interface ImportOptions {
  database?: BudgetDb;
  /** Analyse and report without writing. */
  dryRun?: boolean;
  /** Called with 0..1 progress so the UI can show a bar on a large file. */
  onProgress?: (fraction: number, stage: string) => void;
  /** Transactions written per Dexie transaction. */
  batchSize?: number;
}

/**
 * Import one or more GnuCash files into the ledger.
 *
 * Idempotent: GnuCash GUIDs are matched against `legacy_id`, so re-running
 * updates the accounts it already created and skips the transactions it already
 * imported rather than duplicating either.
 */
export async function importGnuCashFiles(
  inputs: readonly GnuCashInput[],
  options: ImportOptions = {},
): Promise<ImportReport> {
  const { database = defaultDb, dryRun = false, onProgress, batchSize = 200 } = options;
  const started = Date.now();

  const report = (extra: Partial<ImportReport>): ImportReport => ({
    files: [],
    commodities: { created: 0, matched: 0, codes: [] },
    accounts: { created: 0, matched: 0, total: 0 },
    prices: { created: 0, skipped: 0 },
    transactions: { imported: 0, duplicatesSkipped: 0, splitsImported: 0 },
    unbalanced: [],
    missingPrices: [],
    implausiblePrices: [],
    warnings: [],
    durationMs: 0,
    written: !dryRun,
    ...extra,
  });

  onProgress?.(0, 'reading');
  const { ledger, files } = await analyzeGnuCashFiles(inputs);
  onProgress?.(0.2, 'merging');

  if (dryRun) {
    return report({
      files,
      commodities: {
        created: ledger.commodities.length,
        matched: 0,
        codes: ledger.commodities.map((c) => c.code),
      },
      accounts: { created: ledger.accounts.length, matched: 0, total: ledger.accounts.length },
      prices: { created: ledger.prices.length, skipped: 0 },
      transactions: {
        imported: ledger.transactions.length,
        duplicatesSkipped: ledger.duplicateTransactionIds.length,
        splitsImported: ledger.transactions.reduce((n, t) => n + t.splits.length, 0),
      },
      unbalanced: ledger.unbalanced,
      missingPrices: ledger.missingPrices,
      implausiblePrices: ledger.implausiblePrices,
      warnings: ledger.warnings,
      durationMs: Date.now() - started,
    });
  }

  const commoditiesRepo = createCommoditiesRepository(database);
  const pricesRepo = createPricesRepository(database);
  const accountsRepo = createAccountsRepository(database);
  const transactionsRepo = createTransactionsRepository(database);

  // --- commodities --------------------------------------------------------
  let commoditiesCreated = 0;
  let commoditiesMatched = 0;
  for (const c of ledger.commodities) {
    const existing = await commoditiesRepo.byCode(c.code);
    if (existing) {
      commoditiesMatched++;
      // A fraction mismatch would silently corrupt every amount in that
      // commodity, so adopt the imported one rather than assume.
      if (existing.fraction !== c.fraction) {
        await commoditiesRepo.update(existing.id, { fraction: c.fraction });
      }
      continue;
    }
    await commoditiesRepo.put(c);
    commoditiesCreated++;
  }
  onProgress?.(0.3, 'accounts');

  // --- accounts -----------------------------------------------------------
  const legacyIds = ledger.accounts.map((a) => a.legacy_id);
  const existingAccounts = await accountsRepo.byLegacyIds(legacyIds);

  // Assign ids first so parent links can be resolved in the same pass.
  const idByLegacy = new Map<string, string>();
  for (const a of ledger.accounts) {
    idByLegacy.set(a.legacy_id, existingAccounts.get(a.legacy_id)?.id ?? uuidv7());
  }

  const accountRows: RowWrite[] = [];
  let accountsCreated = 0;
  let accountsMatched = 0;

  for (const a of ledger.accounts) {
    const existing = existingAccounts.get(a.legacy_id);
    if (existing) accountsMatched++;
    else accountsCreated++;

    const parentId = a.parent_legacy_id ? (idByLegacy.get(a.parent_legacy_id) ?? null) : null;
    if (a.parent_legacy_id && parentId === null) {
      ledger.warnings.push(
        `account "${a.name}" references parent ${a.parent_legacy_id}, which is not in the import; promoted to a root`,
      );
    }

    const row = withEnvelope<Account>(
      {
        id: idByLegacy.get(a.legacy_id) as string,
        parent_id: parentId,
        name: a.name,
        type: a.type,
        commodity: a.commodity,
        code: a.code,
        description: a.description,
        notes: a.notes,
        placeholder: a.placeholder,
        hidden: a.hidden,
        color: a.color,
        icon: null,
        sort_order: a.sort_order,
        closed: a.closed,
        legacy_id: a.legacy_id,
      },
      existing,
    );
    accountRows.push({ table: 'accounts', row: row as SyncMeta });
  }

  await writeRows(accountRows, {}, database);
  onProgress?.(0.45, 'prices');

  // --- prices -------------------------------------------------------------
  let pricesCreated = 0;
  let pricesSkipped = 0;
  const priceRows: RowWrite[] = [];

  for (const p of ledger.prices) {
    const existing = await pricesRepo.findExact(p.commodity, p.currency, p.date);
    if (existing) {
      pricesSkipped++;
      continue;
    }
    const row = withEnvelope<Price>({ ...p });
    priceRows.push({ table: 'prices', row: row as SyncMeta });
    pricesCreated++;
  }
  await writeRows(priceRows, {}, database);
  onProgress?.(0.5, 'transactions');

  // --- transactions -------------------------------------------------------
  const existingTransactions = await transactionsRepo.byLegacyIds(
    ledger.transactions.map((t) => t.legacy_id),
  );

  let imported = 0;
  let splitsImported = 0;
  let duplicatesSkipped = ledger.duplicateTransactionIds.length;

  const pending = ledger.transactions.filter((t) => {
    if (existingTransactions.has(t.legacy_id)) {
      duplicatesSkipped++;
      return false;
    }
    return true;
  });

  for (let offset = 0; offset < pending.length; offset += batchSize) {
    const batch = pending.slice(offset, offset + batchSize);
    const rows: RowWrite[] = [];

    for (const t of batch) {
      const transactionId = uuidv7();
      const transaction = withEnvelope<Transaction>({
        id: transactionId,
        date_posted: t.date_posted,
        date_entered: t.date_entered,
        description: t.description,
        num: t.num,
        currency: t.currency,
        notes: t.notes,
        payee_id: null,
        tags: [],
        legacy_id: t.legacy_id,
      });
      // The transaction and all of its splits share one outbox group id, so a
      // push can never deliver a transaction without its splits.
      rows.push({ table: 'transactions', row: transaction as SyncMeta, groupId: transactionId });

      for (const s of t.splits) {
        const accountId = idByLegacy.get(s.account_legacy_id);
        if (!accountId) {
          throw new Error(
            `transaction ${t.legacy_id} references account ${s.account_legacy_id}, which is not in the import`,
          );
        }
        const split = withEnvelope<Split>({
          id: uuidv7(),
          transaction_id: transactionId,
          account_id: accountId,
          value_minor: s.value_minor,
          quantity_minor: s.quantity_minor,
          memo: s.memo,
          action: s.action,
          reconcile_state: s.reconcile_state,
          reconcile_date: s.reconcile_date,
        });
        rows.push({ table: 'splits', row: split as SyncMeta, groupId: transactionId });
        splitsImported++;
      }
      imported++;
    }

    await writeRows(rows, {}, database);
    onProgress?.(0.5 + (0.5 * (offset + batch.length)) / Math.max(pending.length, 1), 'transactions');
  }

  onProgress?.(1, 'done');

  return report({
    files,
    commodities: {
      created: commoditiesCreated,
      matched: commoditiesMatched,
      codes: ledger.commodities.map((c) => c.code),
    },
    accounts: {
      created: accountsCreated,
      matched: accountsMatched,
      total: ledger.accounts.length,
    },
    prices: { created: pricesCreated, skipped: pricesSkipped },
    transactions: { imported, duplicatesSkipped, splitsImported },
    unbalanced: ledger.unbalanced,
    missingPrices: ledger.missingPrices,
    implausiblePrices: ledger.implausiblePrices,
    warnings: ledger.warnings,
    durationMs: Date.now() - started,
  });
}

/** Convenience for the Settings screen: import from `<input type="file">`. */
export async function importGnuCashFileList(
  fileList: readonly File[],
  options: ImportOptions = {},
): Promise<ImportReport> {
  return importGnuCashFiles(
    fileList.map((f) => ({ name: f.name, data: f })),
    options,
  );
}

export type { Commodity };

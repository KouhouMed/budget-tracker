/**
 * Transactions and splits.
 *
 * These two tables are one aggregate. A transaction is only ever written
 * together with the complete set of its splits, in a single Dexie transaction,
 * under a single outbox group id. That is what makes it impossible for a write
 * — local or merged — to leave a transaction unbalanced.
 */

import { validateSplits, type SplitLike } from '@/domain/balance';
import { uuidv7 } from '@/domain/id';
import type { IsoDate, Split, SyncMeta, Transaction } from '@/domain/types';
import {
  createRepository,
  withEnvelope,
  writeRows,
  type Draft,
  type Repository,
  type WriteOptions,
} from '../repository';
import { stamp } from '../context';
import { db as defaultDb, type BudgetDb } from '../db';

export class UnbalancedTransactionError extends Error {
  readonly problems: string[];
  constructor(problems: string[]) {
    super(`refusing to save an unbalanced transaction: ${problems.join('; ')}`);
    this.name = 'UnbalancedTransactionError';
    this.problems = problems;
  }
}

/** A transaction together with every split that belongs to it. */
export interface TransactionWithSplits {
  transaction: Transaction;
  splits: Split[];
}

export interface TransactionsRepository extends Repository<Transaction> {
  byLegacyId(legacyId: string): Promise<Transaction | undefined>;
  byLegacyIds(legacyIds: string[]): Promise<Map<string, Transaction>>;
  inDateRange(from: IsoDate, to: IsoDate): Promise<Transaction[]>;
  withSplits(id: string): Promise<TransactionWithSplits | undefined>;

  /**
   * Write a transaction and its complete split set atomically.
   *
   * Splits absent from `splits` but present in the store are tombstoned in the
   * same write, so the stored set is always exactly what was passed in.
   *
   * @throws {UnbalancedTransactionError} when `sum(value_minor) !== 0`.
   */
  save(
    transaction: Draft<Transaction>,
    splits: Array<Draft<Split>>,
    options?: WriteOptions,
  ): Promise<TransactionWithSplits>;

  /** Soft-delete a transaction and all of its splits in one unit. */
  removeWithSplits(id: string, options?: WriteOptions): Promise<void>;
}

export interface SplitsRepository extends Repository<Split> {
  forTransaction(transactionId: string): Promise<Split[]>;
  forTransactions(transactionIds: string[]): Promise<Map<string, Split[]>>;
  forAccount(accountId: string): Promise<Split[]>;
}

export function createSplitsRepository(database: BudgetDb = defaultDb): SplitsRepository {
  const base = createRepository<Split>('splits', database);

  return {
    ...base,
    get dexie() {
      return base.dexie;
    },

    async forTransaction(transactionId) {
      const rows = await base.dexie.where('transaction_id').equals(transactionId).toArray();
      return rows.filter((r) => r.deleted_at === null);
    },

    async forTransactions(transactionIds) {
      const out = new Map<string, Split[]>();
      if (transactionIds.length === 0) return out;
      const rows = await base.dexie
        .where('transaction_id')
        .anyOf(transactionIds)
        .filter((r) => r.deleted_at === null)
        .toArray();
      for (const r of rows) {
        const list = out.get(r.transaction_id);
        if (list) list.push(r);
        else out.set(r.transaction_id, [r]);
      }
      return out;
    },

    async forAccount(accountId) {
      const rows = await base.dexie.where('account_id').equals(accountId).toArray();
      return rows.filter((r) => r.deleted_at === null);
    },
  };
}

export function createTransactionsRepository(
  database: BudgetDb = defaultDb,
): TransactionsRepository {
  const base = createRepository<Transaction>('transactions', database);
  const splits = createSplitsRepository(database);

  return {
    ...base,
    get dexie() {
      return base.dexie;
    },

    async byLegacyId(legacyId) {
      const rows = await base.dexie.where('legacy_id').equals(legacyId).toArray();
      return rows.find((r) => r.deleted_at === null);
    },

    async byLegacyIds(legacyIds) {
      const out = new Map<string, Transaction>();
      if (legacyIds.length === 0) return out;
      const rows = await base.dexie
        .where('legacy_id')
        .anyOf(legacyIds)
        .filter((r) => r.deleted_at === null)
        .toArray();
      for (const r of rows) if (r.legacy_id) out.set(r.legacy_id, r);
      return out;
    },

    async inDateRange(from, to) {
      const rows = await base.dexie.where('date_posted').between(from, to, true, true).toArray();
      return rows.filter((r) => r.deleted_at === null);
    },

    async withSplits(id) {
      const transaction = await base.dexie.get(id);
      if (!transaction || transaction.deleted_at !== null) return undefined;
      return { transaction, splits: await splits.forTransaction(id) };
    },

    async save(draftTransaction, draftSplits, options = {}) {
      const problems = validateSplits(draftSplits as unknown as SplitLike[]);
      if (problems.length > 0) throw new UnbalancedTransactionError(problems);

      const transactionId = draftTransaction.id ?? uuidv7();
      const existingTransaction = await base.dexie.get(transactionId);
      const transaction = withEnvelope<Transaction>(
        { ...draftTransaction, id: transactionId },
        existingTransaction,
        options,
      );

      const existingSplits = await splits.forTransaction(transactionId);
      const existingById = new Map(existingSplits.map((s) => [s.id, s]));

      const nextSplits = draftSplits.map((s) =>
        withEnvelope<Split>(
          { ...s, transaction_id: transactionId },
          s.id ? existingById.get(s.id) : undefined,
          options,
        ),
      );

      const keptIds = new Set(nextSplits.map((s) => s.id));
      const deletedAt = new Date().toISOString();
      const removedSplits = existingSplits
        .filter((s) => !keptIds.has(s.id))
        .map((s) => ({ ...s, updated_at: stamp(), deleted_at: deletedAt }));

      // One write, one group: the transaction, its splits, and any split it
      // dropped all land together or not at all.
      await writeRows(
        [
          { table: 'transactions' as const, row: transaction as SyncMeta },
          ...nextSplits.map((row) => ({ table: 'splits' as const, row: row as SyncMeta })),
          ...removedSplits.map((row) => ({ table: 'splits' as const, row: row as SyncMeta })),
        ],
        { ...options, groupId: options.groupId ?? transactionId },
        database,
      );

      return { transaction, splits: nextSplits };
    },

    async removeWithSplits(id, options = {}) {
      const transaction = await base.dexie.get(id);
      if (!transaction) return;
      const existingSplits = await splits.forTransaction(id);
      const deletedAt = new Date().toISOString();

      await writeRows(
        [
          {
            table: 'transactions' as const,
            row: { ...transaction, updated_at: stamp(), deleted_at: deletedAt } as SyncMeta,
          },
          ...existingSplits.map((s) => ({
            table: 'splits' as const,
            row: { ...s, updated_at: stamp(), deleted_at: deletedAt } as SyncMeta,
          })),
        ],
        { ...options, groupId: options.groupId ?? id },
        database,
      );
    },
  };
}

export const transactionsRepo = createTransactionsRepository();
export const splitsRepo = createSplitsRepository();

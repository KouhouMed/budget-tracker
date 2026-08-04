/**
 * Pull: fetch rows newer than the cursor, merge last-write-wins on the HLC.
 *
 * Two rules carry the correctness here:
 *
 * - **Transactions and splits merge as one unit.** When either side of the
 *   aggregate changes, the *complete* remote split set is fetched and replaces
 *   the local one wholesale. A merge therefore cannot leave a transaction
 *   half-updated — and an incoming set that does not sum to zero is rejected
 *   outright rather than written.
 * - **The loser is recorded.** Anything overwritten goes to `conflict_log`, so
 *   a lost update is inspectable rather than silent.
 */

import { compare } from '@/domain/hlc';
import { sumValues } from '@/domain/balance';
import type {
  ConflictLogEntry,
  HlcString,
  Split,
  SyncMeta,
  SyncedTable,
} from '@/domain/types';
import { SYNCED_TABLES } from '@/domain/types';
import { db as defaultDb, type BudgetDb } from '@/db/db';
import { writeRows, type RowWrite } from '@/db/repository';
import { mergeRemoteStamp } from '@/db/context';
import { createConflictLogRepository, createSyncStateRepository } from '@/db/repositories/local';
import type { Row, SyncTransport } from './transport';

export const DEFAULT_PULL_LIMIT = 500;

export interface PullOptions {
  database?: BudgetDb;
  limit?: number;
}

export interface PullResult {
  applied: number;
  skipped: number;
  conflicts: number;
  /** Transactions rejected because the incoming split set did not balance. */
  rejectedUnbalanced: number;
  cursor: HlcString | null;
}

/** Tables merged row-by-row. Transactions and splits are handled together. */
const SIMPLE_TABLES: SyncedTable[] = SYNCED_TABLES.filter(
  (t) => t !== 'transactions' && t !== 'splits',
);

function isSyncRow(row: Row): row is Row & SyncMeta {
  return typeof row['id'] === 'string' && typeof row['updated_at'] === 'string';
}

function advance(cursor: HlcString | null, candidate: string): HlcString {
  if (cursor === null) return candidate;
  return compare(candidate, cursor) > 0 ? candidate : cursor;
}

export async function pull(
  transport: SyncTransport,
  options: PullOptions = {},
): Promise<PullResult> {
  const { database = defaultDb, limit = DEFAULT_PULL_LIMIT } = options;
  const syncState = createSyncStateRepository(database);
  const conflictLog = createConflictLogRepository(database);

  const state = await syncState.get();
  const startCursor = state?.last_pull_cursor ?? null;

  const result: PullResult = {
    applied: 0,
    skipped: 0,
    conflicts: 0,
    rejectedUnbalanced: 0,
    cursor: startCursor,
  };

  if (!transport.enabled) return result;

  let cursor = startCursor;
  const conflicts: Array<Omit<ConflictLogEntry, 'id' | 'resolved_at'>> = [];
  const writes: RowWrite[] = [];

  // Rows with an unpushed local edit. Overwriting one of these is a genuine
  // lost update and belongs in the conflict log; overwriting anything else is
  // just this device catching up, which would be pure noise to log.
  const pending = new Set<string>();
  for (const entry of await database.outbox.toArray()) {
    pending.add(`${entry.table}|${entry.row_id}`);
  }
  const pendingLocally = (table: SyncedTable, id: string): boolean =>
    pending.has(`${table}|${id}`);

  // A remote clock outside the drift limit must not abort the whole pull; the
  // row still merges, this device's clock just does not adopt the stamp.
  const absorbStamp = (stamp: string): void => {
    try {
      mergeRemoteStamp(stamp);
    } catch {
      /* drift guard tripped — keep syncing */
    }
  };

  // --- simple tables ------------------------------------------------------
  for (const table of SIMPLE_TABLES) {
    const rows = await transport.fetchSince(table, startCursor, limit);

    for (const raw of rows) {
      if (!isSyncRow(raw)) {
        result.skipped++;
        continue;
      }
      cursor = advance(cursor, raw.updated_at);
      absorbStamp(raw.updated_at);

      const local = (await database.table(table).get(raw.id)) as (Row & SyncMeta) | undefined;

      if (local && compare(local.updated_at, raw.updated_at) > 0) {
        // Local is newer: the remote row loses and will be re-pushed.
        conflicts.push({ table, row_id: raw.id, local, remote: raw, winner: 'local' });
        result.conflicts++;
        result.skipped++;
        continue;
      }

      if (local && (pendingLocally(table, raw.id))) {
        // A local edit that never reached the server is about to be overwritten.
        conflicts.push({ table, row_id: raw.id, local, remote: raw, winner: 'remote' });
        result.conflicts++;
      }

      writes.push({ table, row: raw });
      result.applied++;
    }
  }

  // --- transactions + splits, as one unit ---------------------------------
  const changedTransactions = await transport.fetchSince('transactions', startCursor, limit);
  const changedSplits = await transport.fetchSince('splits', startCursor, limit);

  const affected = new Set<string>();
  for (const row of changedTransactions) {
    if (isSyncRow(row)) affected.add(row.id);
  }
  for (const row of changedSplits) {
    const transactionId = row['transaction_id'];
    if (typeof transactionId === 'string') affected.add(transactionId);
  }

  const transactionById = new Map<string, Row & SyncMeta>();
  for (const row of changedTransactions) {
    if (isSyncRow(row)) transactionById.set(row.id, row);
  }

  const affectedIds = [...affected];
  const remoteSplits = await transport.fetchSplitsForTransactions(affectedIds);

  const splitsByTransaction = new Map<string, Array<Row & SyncMeta>>();
  for (const row of remoteSplits) {
    if (!isSyncRow(row)) continue;
    const transactionId = row['transaction_id'];
    if (typeof transactionId !== 'string') continue;
    const list = splitsByTransaction.get(transactionId);
    if (list) list.push(row);
    else splitsByTransaction.set(transactionId, [row]);
  }

  for (const transactionId of affectedIds) {
    const remoteTransaction = transactionById.get(transactionId);
    const incomingSplits = splitsByTransaction.get(transactionId) ?? [];

    for (const s of incomingSplits) {
      cursor = advance(cursor, s.updated_at);
      absorbStamp(s.updated_at);
    }
    if (remoteTransaction) {
      cursor = advance(cursor, remoteTransaction.updated_at);
      absorbStamp(remoteTransaction.updated_at);
    }

    const localTransaction = (await database.transactions.get(transactionId)) as
      | (Row & SyncMeta)
      | undefined;

    if (remoteTransaction && localTransaction) {
      if (compare(localTransaction.updated_at, remoteTransaction.updated_at) > 0) {
        conflicts.push({
          table: 'transactions',
          row_id: transactionId,
          local: localTransaction,
          remote: remoteTransaction,
          winner: 'local',
        });
        result.conflicts++;
        result.skipped++;
        continue;
      }
      if (pendingLocally('transactions', transactionId)) {
        conflicts.push({
          table: 'transactions',
          row_id: transactionId,
          local: localTransaction,
          remote: remoteTransaction,
          winner: 'remote',
        });
        result.conflicts++;
      }
    }

    // The incoming set must balance, or the merge would break the ledger's
    // central invariant. Reject it and leave the local state alone.
    const live = incomingSplits.filter((s) => s.deleted_at === null) as unknown as Split[];
    const transactionIsLive = remoteTransaction
      ? remoteTransaction.deleted_at === null
      : localTransaction?.deleted_at === null;

    if (transactionIsLive && live.length > 0 && sumValues(live) !== 0) {
      result.rejectedUnbalanced++;
      result.skipped++;
      continue;
    }

    if (remoteTransaction) {
      writes.push({ table: 'transactions', row: remoteTransaction, groupId: transactionId });
      result.applied++;
    }

    // Splits are replaced wholesale: anything local that the server no longer
    // lists is tombstoned in the same write.
    const incomingIds = new Set(incomingSplits.map((s) => s.id));
    const localSplits = await database.splits.where('transaction_id').equals(transactionId).toArray();

    for (const s of incomingSplits) {
      writes.push({ table: 'splits', row: s, groupId: transactionId });
      result.applied++;
    }
    for (const s of localSplits) {
      if (incomingIds.has(s.id) || s.deleted_at !== null) continue;
      writes.push({
        table: 'splits',
        row: { ...s, deleted_at: new Date().toISOString() },
        groupId: transactionId,
      });
    }
  }

  // Merged rows keep the remote timestamp and never re-enter the outbox —
  // stamping them locally would bounce them back and forth forever.
  await writeRows(writes, { skipOutbox: true }, database);
  await conflictLog.recordMany(conflicts);

  if (cursor !== null && cursor !== startCursor) {
    await syncState.patch({ last_pull_cursor: cursor, last_synced_at: new Date().toISOString() });
  }
  result.cursor = cursor;

  return result;
}

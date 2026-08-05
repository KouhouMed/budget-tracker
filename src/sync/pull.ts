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
 *
 * A third rule repairs devices that have already diverged: a local row that
 * collides with a just-arrived server row on a *natural* key — the same
 * commodity code, or the same price pair, under a different id — is discarded,
 * along with its outbox entries. See `reconcileNaturalKeys` below.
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

/**
 * Page cap per table per pull. At the default limit that is a 50k-row ceiling —
 * enough to onboard a device in a single run, low enough that a server which
 * keeps handing back full pages cannot spin here for ever.
 */
export const MAX_PULL_PAGES = 100;

export interface PullOptions {
  database?: BudgetDb;
  limit?: number;
  maxPages?: number;
}

export interface PullResult {
  applied: number;
  skipped: number;
  conflicts: number;
  /** Transactions rejected because the incoming split set did not balance. */
  rejectedUnbalanced: number;
  /** Local rows discarded because a server row claimed their natural key. */
  deduped: number;
  cursor: HlcString | null;
}

/** Tables merged row-by-row. Transactions and splits are handled together. */
const SIMPLE_TABLES: SyncedTable[] = SYNCED_TABLES.filter(
  (t) => t !== 'transactions' && t !== 'splits',
);

function isSyncRow(row: Row): row is Row & SyncMeta {
  return typeof row['id'] === 'string' && typeof row['updated_at'] === 'string';
}

/**
 * Columns that mirror the server's partial unique indexes (see
 * `supabase/migrations/0004_indexes.sql`). Two live rows in one of these tables
 * cannot share these values, whatever their ids say.
 *
 * **A table belongs here only if nothing references its rows by id.** The
 * reconciliation below discards a duplicate outright, so any id pointing at it
 * would be left dangling. Commodities qualify: they are referenced by *code*
 * (`Account.commodity`, annotated `FK commodities.code` in `domain/types.ts`).
 * Prices qualify too — `price_id` exists only as a transient field in
 * `domain/health.ts` and is never persisted as a reference.
 *
 * `payees` is deliberately absent even though `payees_user_name_uniq` can
 * deadlock a push exactly like the commodities index. Payees *are* referenced
 * by id — `Transaction.payee_id` (an FK in `0002_core_ledger.sql` and an
 * indexed Dexie column), `TransactionTemplate.payee_id` inside
 * `scheduled_transactions`, and `RuleActions.payee_id` inside `rules`. Dropping
 * a duplicate payee would first have to remap every one of those to the
 * surviving id, each remap needing a fresh HLC stamp and its own outbox entry;
 * that is a separate and much larger piece of work. Without it, discarding the
 * row would strand local transactions on a payee that no longer exists and get
 * them rejected by the server's FK — manufacturing a fresh instance of the very
 * deadlock this code exists to cure.
 *
 * The consequence, stated plainly: a payee name collision still leaves a stuck
 * outbox entry and a standing error badge. It no longer starves the pull,
 * though — see `SyncEngine.runOnce` — so data keeps flowing inward.
 */
const NATURAL_KEYS: Partial<Record<SyncedTable, string[]>> = {
  commodities: ['code'],
  prices: ['commodity', 'currency', 'date'],
};

function naturalKeyOf(row: Row, columns: string[]): string | null {
  const parts: string[] = [];
  for (const column of columns) {
    const value = row[column];
    if (typeof value !== 'string') return null;
    parts.push(value);
  }
  return JSON.stringify(parts);
}

/**
 * Drop device-local rows that a just-arrived server row has out-competed on a
 * natural key.
 *
 * This is the repair path for installs that already diverged — two devices that
 * seeded independently and ended up holding the same commodity code under
 * different ids. The local row is **hard**-deleted rather than
 * tombstoned: the server has never seen it, so there is nothing to tombstone,
 * and a tombstone would only push junk. Its outbox entries go with it — that
 * poisoned entry is exactly what was failing the upsert and starving the pull.
 *
 * Not a lost update, so nothing goes to `conflict_log`.
 */
async function reconcileNaturalKeys(
  database: BudgetDb,
  remote: Array<{ table: SyncedTable; row: Row & SyncMeta }>,
): Promise<number> {
  const candidates = remote.filter(
    (r) => NATURAL_KEYS[r.table] !== undefined && r.row.deleted_at === null,
  );
  if (candidates.length === 0) return 0;

  const tables = [...new Set(candidates.map((c) => c.table))];
  let deduped = 0;

  await database.transaction(
    'rw',
    [...tables.map((t) => database.table(t)), database.outbox],
    async () => {
      for (const table of tables) {
        const columns = NATURAL_KEYS[table] as string[];
        const wanted = new Map<string, string>();
        for (const c of candidates) {
          if (c.table !== table) continue;
          const key = naturalKeyOf(c.row, columns);
          if (key !== null) wanted.set(key, c.row.id);
        }
        if (wanted.size === 0) continue;

        const locals = (await database.table(table).toArray()) as Array<Row & SyncMeta>;
        const doomed = locals.filter((local) => {
          if (local.deleted_at !== null) return false;
          const key = naturalKeyOf(local, columns);
          if (key === null) return false;
          const winner = wanted.get(key);
          return winner !== undefined && winner !== local.id;
        });
        if (doomed.length === 0) continue;

        const doomedIds = new Set(doomed.map((d) => d.id));
        await database.table(table).bulkDelete([...doomedIds]);

        const entries = await database.outbox.where('table').equals(table).toArray();
        const seqs = entries
          .filter((e) => doomedIds.has(e.row_id))
          .map((e) => e.seq)
          .filter((seq): seq is number => typeof seq === 'number');
        if (seqs.length > 0) await database.outbox.bulkDelete(seqs);

        deduped += doomed.length;
      }
    },
  );

  return deduped;
}

function advance(cursor: HlcString | null, candidate: string): HlcString {
  if (cursor === null) return candidate;
  return compare(candidate, cursor) > 0 ? candidate : cursor;
}

/** The lower of two cursors. `null` — no cursor at all — is the lowest value. */
function lower(a: HlcString | null, b: HlcString | null): HlcString | null {
  if (a === null || b === null) return null;
  return compare(a, b) < 0 ? a : b;
}

/** What one table's paging run consumed, and whether it reached the end. */
interface Drained {
  rows: Row[];
  /** Highest `updated_at` among the rows fetched, or `null` if there were none. */
  watermark: HlcString | null;
  /** False when paging stopped early — the table still holds rows past `watermark`. */
  complete: boolean;
}

/**
 * Page through one table until the server runs out of rows.
 *
 * `fetchSince` returns at most `limit` rows, so a single call is only ever a
 * prefix of what a table holds. Stopping there is what used to strand rows:
 * the cursor is shared across tables, so it would jump to some other table's
 * later stamp and this table's remainder became unreachable for good.
 *
 * Known limitation, pre-existing and out of scope here: `fetchSince` filters
 * strictly `updated_at > cursor`, so two rows sharing an identical stamp across
 * a page boundary would skip the second. HLC stamps carry a node id and a
 * counter, so every app-issued write is unique; only the server-side
 * `set_updated_at` fallback in `supabase/migrations/0001_helpers.sql` could in
 * principle collide, for rows inserted by a single statement. Recorded so
 * nobody assumes it was considered and dismissed.
 */
async function drainTable(
  transport: SyncTransport,
  table: SyncedTable,
  startCursor: HlcString | null,
  limit: number,
  maxPages: number,
): Promise<Drained> {
  const rows: Row[] = [];
  let watermark: HlcString | null = null;
  let c = startCursor;

  for (let page = 0; page < maxPages; page++) {
    const batch = await transport.fetchSince(table, c, limit);

    for (const row of batch) {
      rows.push(row);
      const stamp = row['updated_at'];
      if (typeof stamp === 'string') watermark = advance(watermark, stamp);
    }

    // A short page means the server had nothing more past `c`.
    if (batch.length < limit) return { rows, watermark, complete: true };

    // Move to the last row of the page. If that stamp is unusable, or does not
    // strictly move forward, the next fetch would return this same page for
    // ever — stop, and let the caller treat the table as unfinished.
    const stamp = (batch[batch.length - 1] as Row)['updated_at'];
    if (typeof stamp !== 'string') return { rows, watermark, complete: false };
    if (c !== null && compare(stamp, c) <= 0) return { rows, watermark, complete: false };
    c = stamp;
  }

  // Page cap hit: there may well be more, so this table is unfinished.
  return { rows, watermark, complete: false };
}

export async function pull(
  transport: SyncTransport,
  options: PullOptions = {},
): Promise<PullResult> {
  const {
    database = defaultDb,
    limit = DEFAULT_PULL_LIMIT,
    maxPages = MAX_PULL_PAGES,
  } = options;
  const syncState = createSyncStateRepository(database);
  const conflictLog = createConflictLogRepository(database);

  const state = await syncState.get();
  const startCursor = state?.last_pull_cursor ?? null;

  const result: PullResult = {
    applied: 0,
    skipped: 0,
    conflicts: 0,
    rejectedUnbalanced: 0,
    deduped: 0,
    cursor: startCursor,
  };

  if (!transport.enabled) return result;

  let cursor = startCursor;

  /**
   * Ceilings the saved cursor may not pass. A table that stopped short of the
   * end contributes its own watermark here — the point up to which it really
   * was consumed.
   *
   * The asymmetry is deliberate: a table that drained completely contributes
   * nothing. Re-fetching a few of its rows on the next pull is harmless, since
   * the merge is idempotent and last-write-wins; skipping a row is not, since
   * nothing will ever offer it again.
   */
  const ceilings: Array<HlcString | null> = [];
  const noteDrain = (drained: Drained): void => {
    if (!drained.complete) ceilings.push(drained.watermark ?? startCursor);
  };

  const conflicts: Array<Omit<ConflictLogEntry, 'id' | 'resolved_at'>> = [];
  const writes: RowWrite[] = [];
  /** Merged remote rows, kept for the natural-key reconciliation below. */
  const merged: Array<{ table: SyncedTable; row: Row & SyncMeta }> = [];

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
    const drained = await drainTable(transport, table, startCursor, limit, maxPages);
    noteDrain(drained);

    for (const raw of drained.rows) {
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
      merged.push({ table, row: raw });
      result.applied++;
    }
  }

  // --- transactions + splits, as one unit ---------------------------------
  const drainedTransactions = await drainTable(
    transport,
    'transactions',
    startCursor,
    limit,
    maxPages,
  );
  const drainedSplits = await drainTable(transport, 'splits', startCursor, limit, maxPages);
  noteDrain(drainedTransactions);
  noteDrain(drainedSplits);

  const changedTransactions = drainedTransactions.rows;
  const changedSplits = drainedSplits.rows;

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
  result.deduped = await reconcileNaturalKeys(database, merged);

  // The invariant, stated plainly: one shared `last_pull_cursor` across tables
  // that paginate independently is only sound while *every* table has been
  // consumed at least as far as that cursor. Advancing it to the global max
  // while any table still lags strands that table's remainder for ever —
  // `fetchSince` filters strictly `updated_at > cursor`, so rows left behind
  // below the saved cursor are never offered again, and no resync, reinstall
  // or sign-out brings them back.
  //
  // Hence: the global max, pulled down to the lowest ceiling any unfinished
  // table imposed.
  const saved = ceilings.reduce(lower, cursor);

  // And never backwards: a lower cursor would re-merge harmlessly, but the
  // saved value is a floor this device has already reported reaching.
  if (saved !== null && (startCursor === null || compare(saved, startCursor) > 0)) {
    await syncState.patch({ last_pull_cursor: saved, last_synced_at: new Date().toISOString() });
    result.cursor = saved;
  } else {
    result.cursor = startCursor;
  }

  return result;
}

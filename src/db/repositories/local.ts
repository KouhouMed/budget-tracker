/**
 * Local-only tables: outbox, sync_state, conflict_log, ui_prefs.
 *
 * These never sync, so they bypass the outbox invariant by design.
 */

import { uuidv7 } from '@/domain/id';
import type {
  ConflictLogEntry,
  HlcString,
  OutboxEntry,
  SyncStateRow,
  SyncedTable,
} from '@/domain/types';
import { db as defaultDb, SYNC_STATE_KEY, type BudgetDb } from '../db';

// ---------------------------------------------------------------------------
// outbox
// ---------------------------------------------------------------------------

export function createOutboxRepository(database: BudgetDb = defaultDb) {
  return {
    /** Oldest entries first — the outbox must drain in insertion order. */
    async peek(limit: number): Promise<OutboxEntry[]> {
      return database.outbox.orderBy('seq').limit(limit).toArray();
    },

    async all(): Promise<OutboxEntry[]> {
      return database.outbox.orderBy('seq').toArray();
    },

    async count(): Promise<number> {
      return database.outbox.count();
    },

    /**
     * Drop acknowledged entries. Called only after the server confirmed the
     * upsert, so an interrupted push leaves the entries in place and the next
     * push re-sends them — upserts are idempotent, so that is safe.
     */
    async ack(seqs: number[]): Promise<void> {
      if (seqs.length === 0) return;
      await database.outbox.bulkDelete(seqs);
    },

    async clear(): Promise<void> {
      await database.outbox.clear();
    },

    async forTable(table: SyncedTable): Promise<OutboxEntry[]> {
      return database.outbox.where('table').equals(table).toArray();
    },
  };
}

// ---------------------------------------------------------------------------
// sync_state
// ---------------------------------------------------------------------------

export function createSyncStateRepository(database: BudgetDb = defaultDb) {
  return {
    async get(): Promise<SyncStateRow | undefined> {
      return database.sync_state.get(SYNC_STATE_KEY);
    },

    async patch(patch: Partial<Omit<SyncStateRow, 'key'>>): Promise<SyncStateRow> {
      const current = await database.sync_state.get(SYNC_STATE_KEY);
      if (!current) throw new Error('sync_state has not been initialised');
      const next = { ...current, ...patch };
      await database.sync_state.put(next);
      return next;
    },

    async setCursor(cursor: HlcString): Promise<void> {
      await this.patch({ last_pull_cursor: cursor });
    },
  };
}

// ---------------------------------------------------------------------------
// conflict_log
// ---------------------------------------------------------------------------

export function createConflictLogRepository(database: BudgetDb = defaultDb) {
  return {
    async record(
      entry: Omit<ConflictLogEntry, 'id' | 'resolved_at'> & { resolved_at?: string },
    ): Promise<ConflictLogEntry> {
      const row: ConflictLogEntry = {
        ...entry,
        id: uuidv7(),
        resolved_at: entry.resolved_at ?? new Date().toISOString(),
      };
      await database.conflict_log.put(row);
      return row;
    },

    async recordMany(
      entries: Array<Omit<ConflictLogEntry, 'id' | 'resolved_at'>>,
    ): Promise<void> {
      if (entries.length === 0) return;
      const resolved_at = new Date().toISOString();
      await database.conflict_log.bulkPut(
        entries.map((e) => ({ ...e, id: uuidv7(), resolved_at })),
      );
    },

    /** Newest first, for the data-health panel. */
    async recent(limit = 100): Promise<ConflictLogEntry[]> {
      return database.conflict_log.orderBy('resolved_at').reverse().limit(limit).toArray();
    },

    async count(): Promise<number> {
      return database.conflict_log.count();
    },

    async clear(): Promise<void> {
      await database.conflict_log.clear();
    },
  };
}

// ---------------------------------------------------------------------------
// ui_prefs
// ---------------------------------------------------------------------------

export function createUiPrefsRepository(database: BudgetDb = defaultDb) {
  return {
    async get<T>(key: string, fallback: T): Promise<T> {
      const row = await database.ui_prefs.get(key);
      return row === undefined ? fallback : (row.value as T);
    },

    async set(key: string, value: unknown): Promise<void> {
      await database.ui_prefs.put({ key, value });
    },

    async remove(key: string): Promise<void> {
      await database.ui_prefs.delete(key);
    },

    async all(): Promise<Record<string, unknown>> {
      const rows = await database.ui_prefs.toArray();
      return Object.fromEntries(rows.map((r) => [r.key, r.value]));
    },
  };
}

export const outboxRepo = createOutboxRepository();
export const syncStateRepo = createSyncStateRepository();
export const conflictLogRepo = createConflictLogRepository();
export const uiPrefsRepo = createUiPrefsRepository();

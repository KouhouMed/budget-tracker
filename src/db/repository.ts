/**
 * Generic repository factory.
 *
 * **The invariant this file exists to enforce:** every mutating call writes the
 * entity row *and* appends to `outbox` inside a single Dexie transaction.
 * Never one without the other — a row that reaches Dexie without an outbox
 * entry would silently never sync, and an outbox entry without a row would push
 * a ghost.
 *
 * Nothing below writes to a synced table outside `writeRows`.
 */

import type { Table } from 'dexie';
import { uuidv7 } from '@/domain/id';
import type { OutboxEntry, SyncMeta, SyncedTable } from '@/domain/types';
import { db as defaultDb, type BudgetDb } from './db';
import { getUserId, stamp } from './context';

/** An entity as callers supply it: sync envelope optional, `id` optional. */
export type Draft<T extends SyncMeta> = Omit<T, keyof SyncMeta> & Partial<SyncMeta>;

/** A partial update; the sync envelope is managed for you. */
export type Patch<T extends SyncMeta> = Partial<Omit<T, keyof SyncMeta>>;

export interface WriteOptions {
  /**
   * Groups rows that must be pushed and merged as one unit (a transaction and
   * its splits). Entries sharing a group id are never partially applied.
   */
  groupId?: string;
  /**
   * Preserve the `updated_at` already on the row instead of stamping a new one.
   * Only the sync engine's pull path should use this — a merged remote row must
   * keep the remote timestamp or LWW would ping-pong forever.
   */
  preserveStamp?: boolean;
  /** Skip the outbox. Only for rows that arrived *from* the server. */
  skipOutbox?: boolean;
}

function outboxEntry(
  table: SyncedTable,
  row: SyncMeta,
  groupId: string | null,
): OutboxEntry {
  return {
    table,
    op: row.deleted_at === null ? 'put' : 'delete',
    row_id: row.id,
    payload: { ...row } as unknown as Record<string, unknown>,
    created_at: new Date().toISOString(),
    group_id: groupId,
  };
}

/** Fill in the sync envelope for a row about to be written locally. */
export function withEnvelope<T extends SyncMeta>(
  draft: Draft<T>,
  existing?: T,
  options: WriteOptions = {},
): T {
  const id = draft.id ?? existing?.id ?? uuidv7();
  const updated_at =
    options.preserveStamp && draft.updated_at ? draft.updated_at : stamp();
  return {
    ...(existing ?? {}),
    ...draft,
    id,
    user_id: draft.user_id ?? existing?.user_id ?? getUserId(),
    updated_at,
    deleted_at: draft.deleted_at ?? null,
  } as T;
}

export interface RowWrite {
  table: SyncedTable;
  row: SyncMeta;
  /** Overrides `WriteOptions.groupId` for this row. */
  groupId?: string | null;
}

/**
 * Write rows to one or more synced tables and append the matching outbox
 * entries — atomically.
 *
 * This is the only place in the app that touches a synced Dexie table for a
 * write. Callers pass already-enveloped rows.
 */
export async function writeRows(
  rows: RowWrite[],
  options: WriteOptions = {},
  database: BudgetDb = defaultDb,
): Promise<void> {
  if (rows.length === 0) return;

  const tables = [...new Set(rows.map((r) => r.table))];
  const dexieTables = tables.map((t) => database.table(t));
  const defaultGroupId = options.groupId ?? null;

  await database.transaction('rw', [...dexieTables, database.outbox], async () => {
    for (const table of tables) {
      const batch = rows.filter((r) => r.table === table).map((r) => r.row);
      await (database.table(table) as Table<SyncMeta, string>).bulkPut(batch);
    }
    if (!options.skipOutbox) {
      await database.outbox.bulkAdd(
        rows.map((r) => outboxEntry(r.table, r.row, r.groupId ?? defaultGroupId)),
      );
    }
  });
}

export interface Repository<T extends SyncMeta> {
  readonly table: SyncedTable;
  /** The live Dexie table, for building custom queries. */
  readonly dexie: Table<T, string>;

  get(id: string): Promise<T | undefined>;
  /** Live rows only — tombstones excluded. */
  getAll(): Promise<T[]>;
  /** Including tombstones. */
  getAllRaw(): Promise<T[]>;
  count(): Promise<number>;

  put(draft: Draft<T>, options?: WriteOptions): Promise<T>;
  bulkPut(drafts: Array<Draft<T>>, options?: WriteOptions): Promise<T[]>;
  update(id: string, patch: Patch<T>, options?: WriteOptions): Promise<T>;
  /** Soft delete — writes a tombstone and an outbox entry. */
  remove(id: string, options?: WriteOptions): Promise<void>;
  bulkRemove(ids: string[], options?: WriteOptions): Promise<void>;
}

export function createRepository<T extends SyncMeta>(
  table: SyncedTable,
  database: BudgetDb = defaultDb,
): Repository<T> {
  const dexie = () => database.table(table) as Table<T, string>;

  const repo: Repository<T> = {
    table,
    get dexie() {
      return dexie();
    },

    async get(id) {
      return dexie().get(id);
    },

    async getAll() {
      return dexie()
        .filter((r) => r.deleted_at === null)
        .toArray();
    },

    async getAllRaw() {
      return dexie().toArray();
    },

    async count() {
      return dexie()
        .filter((r) => r.deleted_at === null)
        .count();
    },

    async put(draft, options = {}) {
      const existing = draft.id ? await dexie().get(draft.id) : undefined;
      const row = withEnvelope<T>(draft, existing, options);
      await writeRows([{ table, row }], options, database);
      return row;
    },

    async bulkPut(drafts, options = {}) {
      const ids = drafts.map((d) => d.id).filter((v): v is string => typeof v === 'string');
      const existingRows = ids.length > 0 ? await dexie().bulkGet(ids) : [];
      const existingById = new Map<string, T>();
      for (const r of existingRows) if (r) existingById.set(r.id, r);

      const rows = drafts.map((d) =>
        withEnvelope<T>(d, d.id ? existingById.get(d.id) : undefined, options),
      );
      await writeRows(
        rows.map((row) => ({ table, row })),
        options,
        database,
      );
      return rows;
    },

    async update(id, patch, options = {}) {
      const existing = await dexie().get(id);
      if (!existing) throw new Error(`${table}: no row with id ${id}`);
      const row = withEnvelope<T>({ ...existing, ...patch, id } as Draft<T>, existing, options);
      await writeRows([{ table, row }], options, database);
      return row;
    },

    async remove(id, options = {}) {
      await repo.bulkRemove([id], options);
    },

    async bulkRemove(ids, options = {}) {
      const existing = (await dexie().bulkGet(ids)).filter((r): r is T => Boolean(r));
      if (existing.length === 0) return;
      const deleted_at = new Date().toISOString();
      const rows = existing.map((r) => ({
        ...r,
        updated_at: stamp(),
        deleted_at,
      }));
      await writeRows(
        rows.map((row) => ({ table, row })),
        options,
        database,
      );
    },
  };

  return repo;
}

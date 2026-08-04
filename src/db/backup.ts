/**
 * Reading a full backup out of Dexie, and restoring one back in.
 *
 * The pure envelope/validation logic lives in `@/domain/backup`; this module
 * only moves rows.
 */

import type { Table } from 'dexie';
import {
  buildBackup,
  ledgerFingerprint,
  type Backup,
} from '@/domain/backup';
import { SYNCED_TABLES, type SyncedTable, type SyncMeta } from '@/domain/types';
import { db as defaultDb, type BudgetDb } from './db';
import { writeRows, type RowWrite } from './repository';

/** Read every synced table, tombstones included. */
export async function readAllTables(
  database: BudgetDb = defaultDb,
): Promise<Record<SyncedTable, unknown[]>> {
  const entries = await Promise.all(
    SYNCED_TABLES.map(async (name) => {
      const rows = await database.syncedTable(name).toArray();
      return [name, rows] as const;
    }),
  );
  return Object.fromEntries(entries) as Record<SyncedTable, unknown[]>;
}

/**
 * Tombstones are included deliberately. A deleted row that came back after a
 * restore would resurrect on the next sync, because the peer still holds the
 * tombstone's `updated_at` and would see the restored row as older.
 */
export async function exportBackup(database: BudgetDb = defaultDb): Promise<Backup> {
  const tables = await readAllTables(database);
  return buildBackup(tables, {
    exported_at: new Date().toISOString(),
    schema_version: database.verno,
  });
}

/** Fingerprint of the live database, for round-trip verification. */
export async function fingerprintDb(database: BudgetDb = defaultDb): Promise<string> {
  return ledgerFingerprint(await readAllTables(database));
}

export type RestoreMode =
  /** Wipe every synced table, then write the backup's rows. */
  | 'replace'
  /** Keep existing rows; a backup row wins only if its `updated_at` is newer. */
  | 'merge';

export interface RestoreReport {
  mode: RestoreMode;
  written: number;
  skipped: number;
  cleared: number;
  perTable: { table: SyncedTable; written: number; skipped: number }[];
}

/**
 * Restore a validated backup.
 *
 * Rows are written through the outbox so a restored ledger pushes to Supabase
 * on the next sync. Their `updated_at` stamps are preserved rather than
 * refreshed: a restore is republishing history, not authoring it, and
 * re-stamping would let a stale backup silently overwrite newer rows on
 * another device.
 */
export async function restoreBackup(
  backup: Backup,
  mode: RestoreMode = 'replace',
  database: BudgetDb = defaultDb,
): Promise<RestoreReport> {
  const perTable: RestoreReport['perTable'] = [];
  const writes: RowWrite[] = [];
  let cleared = 0;

  for (const name of SYNCED_TABLES) {
    const rows = (backup.tables[name] ?? []) as SyncMeta[];
    let written = 0;
    let skipped = 0;

    if (mode === 'replace') {
      const table = database.syncedTable(name) as unknown as Table<SyncMeta, string>;
      cleared += await table.count();
      await table.clear();
      for (const row of rows) {
        writes.push({ table: name, row });
        written++;
      }
    } else {
      const existing = new Map(
        (await database.syncedTable(name).toArray()).map((r) => [
          r.id,
          r as unknown as SyncMeta,
        ]),
      );
      for (const row of rows) {
        const current = existing.get(row.id);
        // String compare is correct here: HLC stamps are
        // "<iso8601>|<counter>|<nodeId>" and sort lexicographically in time
        // order, which is why the format is fixed-width on the first two parts.
        if (current && current.updated_at >= row.updated_at) {
          skipped++;
          continue;
        }
        writes.push({ table: name, row });
        written++;
      }
    }

    perTable.push({ table: name, written, skipped });
  }

  // One outbox group: a restore is a single user action, so an interrupted
  // push resumes rather than half-applying.
  await writeRows(writes, { preserveStamp: true, groupId: `restore:${backup.exported_at}` }, database);

  return {
    mode,
    written: perTable.reduce((n, t) => n + t.written, 0),
    skipped: perTable.reduce((n, t) => n + t.skipped, 0),
    cleared,
    perTable,
  };
}

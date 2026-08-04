/**
 * Full-ledger backup: serialise every synced table to one self-describing
 * document, and validate one on the way back in.
 *
 * This is the escape hatch. A local-first app keeps the ledger in IndexedDB,
 * which the browser is entitled to evict and the user is entitled to clear.
 * Without a backup that round-trips exactly, "clear site data" is
 * indistinguishable from "delete my accounts".
 *
 * Report exports (CSV of a filtered view) are not backups: they are lossy by
 * design and cannot reconstruct the double-entry structure. This can.
 *
 * Pure — no Dexie, no React. `src/db/backup.ts` supplies the rows.
 */

import { SYNCED_TABLES, type SyncedTable } from './types';

/** Discriminator so a stray JSON file is rejected before it is interpreted. */
export const BACKUP_FORMAT = 'budget-tracker.backup';

/**
 * Version of the *backup envelope*, not of the app or the database. Bump only
 * when the envelope's shape changes in a way older readers cannot handle.
 */
export const BACKUP_VERSION = 1;

export interface BackupMeta {
  /** ISO timestamp the backup was taken. */
  exported_at: string;
  /**
   * Dexie schema version the rows came from. A restore into an older schema is
   * refused: the rows may carry columns that version does not know about.
   */
  schema_version: number;
  /** Rows per table at export time, so a truncated file is detectable. */
  counts: Record<string, number>;
}

export interface Backup extends BackupMeta {
  format: typeof BACKUP_FORMAT;
  version: number;
  tables: Record<string, readonly unknown[]>;
}

export class BackupError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BackupError';
  }
}

/** Assemble a backup document from already-read table contents. */
export function buildBackup(
  tables: Readonly<Record<SyncedTable, readonly unknown[]>>,
  options: { exported_at: string; schema_version: number },
): Backup {
  const counts: Record<string, number> = {};
  const out: Record<string, readonly unknown[]> = {};

  for (const name of SYNCED_TABLES) {
    const rows = tables[name] ?? [];
    out[name] = rows;
    counts[name] = rows.length;
  }

  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    exported_at: options.exported_at,
    schema_version: options.schema_version,
    counts,
    tables: out,
  };
}

/**
 * Serialise for download. Pretty-printed: a backup is something a human may
 * need to open and inspect years later, and the size difference is noise next
 * to the value of being readable.
 */
export function serializeBackup(backup: Backup): string {
  return JSON.stringify(backup, null, 2);
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * Parse and validate. Rejects loudly rather than restoring something partially
 * understood — a half-applied restore over a live ledger is worse than none.
 *
 * Validates the envelope and per-table shape. It does not deep-validate every
 * row's columns; the Dexie layer and the balance invariant catch those, and
 * pretending otherwise here would be false assurance.
 */
export function parseBackup(text: string, currentSchemaVersion: number): Backup {
  let raw: unknown;
  try {
    raw = JSON.parse(text) as unknown;
  } catch (e) {
    throw new BackupError(`Not valid JSON: ${(e as Error).message}`);
  }

  if (!isRecord(raw)) {
    throw new BackupError('Backup must be a JSON object.');
  }
  if (raw['format'] !== BACKUP_FORMAT) {
    throw new BackupError(
      `Not a budget-tracker backup (expected format "${BACKUP_FORMAT}", got ${JSON.stringify(raw['format'])}). ` +
        'A per-report JSON export is not a backup — use Settings → Backup to make one.',
    );
  }

  const version = raw['version'];
  if (typeof version !== 'number' || !Number.isInteger(version)) {
    throw new BackupError('Backup version is missing or not an integer.');
  }
  if (version > BACKUP_VERSION) {
    throw new BackupError(
      `Backup was written by a newer version of the app (backup format ${version}, this app reads ${BACKUP_VERSION}). Update the app first.`,
    );
  }

  const schema = raw['schema_version'];
  if (typeof schema !== 'number' || !Number.isInteger(schema)) {
    throw new BackupError('Backup schema_version is missing or not an integer.');
  }
  if (schema > currentSchemaVersion) {
    throw new BackupError(
      `Backup came from database schema v${schema}, but this app is on v${currentSchemaVersion}. ` +
        'Update the app before restoring, otherwise columns it does not know about would be dropped.',
    );
  }

  const tables = raw['tables'];
  if (!isRecord(tables)) {
    throw new BackupError('Backup has no `tables` object.');
  }

  const counts = isRecord(raw['counts']) ? raw['counts'] : {};
  const out: Record<string, readonly unknown[]> = {};
  const problems: string[] = [];

  for (const name of SYNCED_TABLES) {
    const rows = tables[name];
    if (rows === undefined) {
      // A table added in a later schema is legitimately absent from an older
      // backup. Treat as empty rather than failing the whole restore.
      out[name] = [];
      continue;
    }
    if (!Array.isArray(rows)) {
      problems.push(`table "${name}" is not an array`);
      continue;
    }
    const bad = rows.findIndex((r) => !isRecord(r) || typeof r['id'] !== 'string');
    if (bad !== -1) {
      problems.push(`table "${name}" row ${bad} has no string \`id\``);
      continue;
    }
    const declared = counts[name];
    if (typeof declared === 'number' && declared !== rows.length) {
      problems.push(
        `table "${name}" declares ${declared} rows but contains ${rows.length} — the file looks truncated`,
      );
      continue;
    }
    out[name] = rows;
  }

  const unknown = Object.keys(tables).filter(
    (k) => !(SYNCED_TABLES as readonly string[]).includes(k),
  );
  if (unknown.length > 0) {
    problems.push(`unrecognised table(s): ${unknown.join(', ')}`);
  }

  if (problems.length > 0) {
    throw new BackupError(`Backup is not usable:\n- ${problems.join('\n- ')}`);
  }

  return {
    format: BACKUP_FORMAT,
    version,
    exported_at: typeof raw['exported_at'] === 'string' ? raw['exported_at'] : '',
    schema_version: schema,
    counts: Object.fromEntries(SYNCED_TABLES.map((n) => [n, out[n]?.length ?? 0])),
    tables: out,
  };
}

export interface BackupSummary {
  exported_at: string;
  schema_version: number;
  total: number;
  perTable: { table: SyncedTable; rows: number }[];
}

/** What to show the user before they commit to a restore. */
export function summarizeBackup(backup: Backup): BackupSummary {
  const perTable = SYNCED_TABLES.map((table) => ({
    table,
    rows: backup.tables[table]?.length ?? 0,
  }));
  return {
    exported_at: backup.exported_at,
    schema_version: backup.schema_version,
    total: perTable.reduce((sum, t) => sum + t.rows, 0),
    perTable,
  };
}

/**
 * A stable, order-independent fingerprint of a ledger's contents.
 *
 * Used to assert that an export → restore round-trip preserved everything.
 * Row order is not meaningful (IndexedDB returns by key, sync writes in
 * arbitrary order), so rows are sorted by id and their keys sorted before
 * comparison — otherwise a round-trip would "fail" purely on ordering.
 */
export function ledgerFingerprint(
  tables: Readonly<Record<SyncedTable, readonly unknown[]>>,
): string {
  const parts: string[] = [];
  for (const name of SYNCED_TABLES) {
    const rows = [...(tables[name] ?? [])] as Record<string, unknown>[];
    rows.sort((a, b) => String(a['id']).localeCompare(String(b['id'])));
    parts.push(`${name}:${rows.length}`);
    for (const row of rows) {
      parts.push(stableStringify(row));
    }
  }
  return parts.join('\n');
}

/** JSON with object keys in sorted order, so key order cannot affect equality. */
export function stableStringify(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(',')}]`;
  }
  if (isRecord(value)) {
    const keys = Object.keys(value).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/** Filename for a downloaded backup: sorts chronologically, no spaces. */
export function backupFileName(exportedAt: string): string {
  const stamp = exportedAt.replace(/[:.]/g, '-').replace(/Z$/, '');
  return `budget-tracker-backup-${stamp}.json`;
}

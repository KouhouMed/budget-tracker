/**
 * @vitest-environment jsdom
 *
 * Backup round-trip, against the real ledger.
 *
 * jsdom because the round trip starts from a real GnuCash import, which goes
 * through the browser's `DOMParser` — the same path the app ships.
 *
 * That ledger is the maintainer's own private GnuCash files. They are not in
 * the repository, so the suites that import them skip themselves when the files
 * are absent; the pure-validation suites below always run.
 *
 * The claim this file exists to prove: a backup taken from a populated
 * database, restored into an empty one, reproduces the ledger exactly — every
 * row, every column, tombstones included. Anything less and "export a backup"
 * is advice that quietly loses data.
 */

import 'fake-indexeddb/auto';
import { describe, it, expect, beforeAll, beforeEach, afterEach } from 'vitest';

import { createDb, type BudgetDb } from './db';
import { initContext, resetContext } from './context';
import { exportBackup, restoreBackup, fingerprintDb, readAllTables } from './backup';
import {
  BACKUP_FORMAT,
  BACKUP_VERSION,
  BackupError,
  backupFileName,
  ledgerFingerprint,
  parseBackup,
  serializeBackup,
  stableStringify,
  summarizeBackup,
} from '@/domain/backup';
import { importGnuCashFiles, type GnuCashInput } from '@/features/import/gnucash/import';
import { SYNCED_TABLES } from '@/domain/types';
import { gnuCashInputs, hasGnuCashFixtures } from '@/test/fixtures';

/**
 * Filled by a `beforeAll` inside each suite that needs it — a top-level load
 * would throw on a clone without the files, even with every such suite skipped.
 */
let INPUTS: GnuCashInput[];

let db: BudgetDb;
let counter = 0;

beforeEach(async () => {
  db = createDb(`backup-test-${Date.now()}-${counter++}`);
  await db.open();
  await initContext(db);
});

afterEach(async () => {
  await db.delete();
  resetContext();
});

describe.skipIf(!hasGnuCashFixtures)('round trip on the real ledger', () => {
  beforeAll(() => {
    INPUTS = gnuCashInputs();
  });

  it('restores an identical ledger into a fresh database', async () => {
    const report = await importGnuCashFiles(INPUTS, { database: db });
    expect(report.transactions.imported).toBe(1875);

    const source = await fingerprintDb(db);
    const backup = await exportBackup(db);

    // Through the wire format, not the in-memory object — a round trip that
    // skips serialisation would not test what the user actually downloads.
    const restored = parseBackup(serializeBackup(backup), db.verno);

    const target = createDb(`backup-target-${Date.now()}-${counter++}`);
    await target.open();
    try {
      await initContext(target);
      const result = await restoreBackup(restored, 'replace', target);

      expect(result.written).toBe(
        SYNCED_TABLES.reduce((n, t) => n + (backup.tables[t]?.length ?? 0), 0),
      );
      expect(await fingerprintDb(target)).toBe(source);
    } finally {
      await target.delete();
      await initContext(db);
    }
  });

  it('counts every table it exported', async () => {
    await importGnuCashFiles(INPUTS, { database: db });
    const backup = await exportBackup(db);
    const summary = summarizeBackup(backup);

    expect(summary.perTable.find((t) => t.table === 'accounts')?.rows).toBe(116);
    expect(summary.perTable.find((t) => t.table === 'transactions')?.rows).toBe(1875);
    expect(summary.perTable.find((t) => t.table === 'splits')?.rows).toBe(3750);
    expect(summary.total).toBeGreaterThan(5700);

    for (const name of SYNCED_TABLES) {
      expect(backup.counts[name]).toBe(backup.tables[name]?.length);
    }
  });

  it('queues the restored rows for sync', async () => {
    await importGnuCashFiles(INPUTS, { database: db });
    const backup = await exportBackup(db);

    const target = createDb(`backup-outbox-${Date.now()}-${counter++}`);
    await target.open();
    try {
      await initContext(target);
      await restoreBackup(backup, 'replace', target);
      // A restored ledger that never pushes is a ledger that exists on one
      // device only — the thing the backup was meant to protect against.
      expect(await target.outbox.count()).toBe(summarizeBackup(backup).total);
    } finally {
      await target.delete();
      await initContext(db);
    }
  });
});

describe.skipIf(!hasGnuCashFixtures)('merge mode', () => {
  beforeAll(() => {
    INPUTS = gnuCashInputs();
  });

  it('keeps the newer row on both sides', async () => {
    await importGnuCashFiles(INPUTS, { database: db });
    const backup = await exportBackup(db);

    const accounts = await db.accounts.toArray();
    const first = accounts[0];
    if (!first) throw new Error('no accounts imported');

    // Make the live row strictly newer than the backup's copy.
    await db.accounts.put({ ...first, name: 'Renamed later', updated_at: '9999-01-01T00:00:00.000Z|0|z' });

    const result = await restoreBackup(backup, 'merge', db);
    expect(result.skipped).toBeGreaterThan(0);

    const after = await db.accounts.get(first.id);
    expect(after?.name).toBe('Renamed later');
  });

  it('writes a backup row that is newer than the live one', async () => {
    await importGnuCashFiles(INPUTS, { database: db });
    const backup = await exportBackup(db);

    const accounts = await db.accounts.toArray();
    const first = accounts[0];
    if (!first) throw new Error('no accounts imported');

    await db.accounts.put({ ...first, name: 'Stale', updated_at: '1970-01-01T00:00:00.000Z|0|a' });

    await restoreBackup(backup, 'merge', db);
    expect((await db.accounts.get(first.id))?.name).toBe(first.name);
  });
});

describe('validation', () => {
  const empty = () =>
    serializeBackup({
      format: BACKUP_FORMAT,
      version: BACKUP_VERSION,
      exported_at: '2026-08-04T12:00:00.000Z',
      schema_version: 3,
      counts: Object.fromEntries(SYNCED_TABLES.map((n) => [n, 0])),
      tables: Object.fromEntries(SYNCED_TABLES.map((n) => [n, []])),
    });

  it('accepts a well-formed empty backup', () => {
    expect(() => parseBackup(empty(), 3)).not.toThrow();
  });

  it('rejects a report export rather than treating it as a backup', () => {
    expect(() => parseBackup('{"rows":[]}', 3)).toThrow(BackupError);
    expect(() => parseBackup('{"rows":[]}', 3)).toThrow(/not a budget-tracker backup/i);
  });

  it('rejects malformed JSON with the parser message', () => {
    expect(() => parseBackup('{oops', 3)).toThrow(/not valid json/i);
  });

  it('refuses a backup from a newer schema', () => {
    const doc = JSON.parse(empty()) as Record<string, unknown>;
    doc['schema_version'] = 99;
    expect(() => parseBackup(JSON.stringify(doc), 3)).toThrow(/newer|update the app/i);
  });

  it('refuses a backup from a newer envelope version', () => {
    const doc = JSON.parse(empty()) as Record<string, unknown>;
    doc['version'] = BACKUP_VERSION + 1;
    expect(() => parseBackup(JSON.stringify(doc), 3)).toThrow(/newer version/i);
  });

  it('detects truncation via the declared counts', () => {
    const doc = JSON.parse(empty()) as { counts: Record<string, number> };
    doc.counts['accounts'] = 5;
    expect(() => parseBackup(JSON.stringify(doc), 3)).toThrow(/truncated/i);
  });

  it('rejects rows without an id', () => {
    const doc = JSON.parse(empty()) as {
      tables: Record<string, unknown[]>;
      counts: Record<string, number>;
    };
    doc.tables['accounts'] = [{ name: 'no id' }];
    doc.counts['accounts'] = 1;
    expect(() => parseBackup(JSON.stringify(doc), 3)).toThrow(/no string `id`/i);
  });

  it('flags tables it does not recognise instead of ignoring them', () => {
    const doc = JSON.parse(empty()) as { tables: Record<string, unknown[]> };
    doc.tables['secrets'] = [];
    expect(() => parseBackup(JSON.stringify(doc), 3)).toThrow(/unrecognised table/i);
  });

  it('treats a table missing from an older backup as empty', () => {
    const doc = JSON.parse(empty()) as {
      tables: Record<string, unknown[]>;
      counts: Record<string, number>;
    };
    delete doc.tables['planning_transfers'];
    delete doc.counts['planning_transfers'];
    const parsed = parseBackup(JSON.stringify(doc), 3);
    expect(parsed.tables['planning_transfers']).toEqual([]);
  });
});

describe('fingerprint', () => {
  it('ignores row order and key order', () => {
    const a = ledgerFingerprint({
      ...Object.fromEntries(SYNCED_TABLES.map((n) => [n, []])),
      accounts: [
        { id: 'b', name: 'B' },
        { id: 'a', name: 'A' },
      ],
    } as never);
    const b = ledgerFingerprint({
      ...Object.fromEntries(SYNCED_TABLES.map((n) => [n, []])),
      accounts: [
        { name: 'A', id: 'a' },
        { name: 'B', id: 'b' },
      ],
    } as never);
    expect(a).toBe(b);
  });

  it('notices a changed value', () => {
    const base = Object.fromEntries(SYNCED_TABLES.map((n) => [n, []]));
    const a = ledgerFingerprint({ ...base, accounts: [{ id: 'a', name: 'A' }] } as never);
    const b = ledgerFingerprint({ ...base, accounts: [{ id: 'a', name: 'B' }] } as never);
    expect(a).not.toBe(b);
  });

  it('sorts nested object keys too', () => {
    expect(stableStringify({ b: 1, a: { d: 2, c: 3 } })).toBe('{"a":{"c":3,"d":2},"b":1}');
  });

  // The only case here that needs the real ledger; the three above are pure.
  it.skipIf(!hasGnuCashFixtures)('matches a database read against itself', async () => {
    INPUTS = gnuCashInputs();
    await importGnuCashFiles(INPUTS, { database: db });
    expect(ledgerFingerprint(await readAllTables(db))).toBe(await fingerprintDb(db));
  });
});

describe('file name', () => {
  it('is filesystem-safe and sorts chronologically', () => {
    expect(backupFileName('2026-08-04T17:05:09.123Z')).toBe(
      'budget-tracker-backup-2026-08-04T17-05-09-123.json',
    );
  });
});

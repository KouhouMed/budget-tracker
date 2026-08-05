import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';

import { compare } from '@/domain/hlc';
import { SYNCED_TABLES, type SyncedTable } from '@/domain/types';
import { createDb, type BudgetDb } from '@/db/db';
import { initContext, resetContext } from '@/db/context';
import { seedIfEmpty } from '@/db/seed';
import { createAccountsRepository } from '@/db/repositories/accounts';
import { createCommoditiesRepository } from '@/db/repositories/commodities';
import { SyncEngine } from './engine';
import { useSyncStore } from './store';
import type { Row, SyncTransport } from './transport';

/**
 * A transport that actually enforces `commodities_user_code_uniq` the way
 * Postgres does — upsert is keyed on id, so a row whose code already belongs to
 * a different id is an INSERT that violates the index.
 */
class ConstrainedTransport implements SyncTransport {
  readonly enabled = true;
  readonly tables = new Map<SyncedTable, Map<string, Row>>();

  constructor() {
    for (const t of SYNCED_TABLES) this.tables.set(t, new Map());
  }
  async getUserId(): Promise<string | null> {
    return 'user-1';
  }
  async upsert(table: SyncedTable, rows: Row[]): Promise<void> {
    const store = this.tables.get(table) as Map<string, Row>;
    if (table === 'commodities') {
      for (const row of rows) {
        for (const existing of store.values()) {
          if (
            existing['code'] === row['code'] &&
            existing['id'] !== row['id'] &&
            existing['deleted_at'] === null
          ) {
            throw new Error(
              'upsert into commodities failed: duplicate key value violates unique constraint "commodities_user_code_uniq"',
            );
          }
        }
      }
    }
    for (const row of rows) store.set(row['id'] as string, { ...row });
  }
  async fetchSince(table: SyncedTable, cursor: string | null, limit: number): Promise<Row[]> {
    const store = this.tables.get(table) as Map<string, Row>;
    return [...store.values()]
      .filter((r) => cursor === null || compare(r['updated_at'] as string, cursor) > 0)
      .sort((a, b) => compare(a['updated_at'] as string, b['updated_at'] as string))
      .slice(0, limit)
      .map((r) => ({ ...r }));
  }
  async fetchSplitsForTransactions(): Promise<Row[]> {
    return [];
  }
  subscribe(): () => void {
    return () => {};
  }
  seed(table: SyncedTable, row: Row): void {
    (this.tables.get(table) as Map<string, Row>).set(row['id'] as string, { ...row });
  }
}

let db: BudgetDb;
let transport: ConstrainedTransport;
let n = 0;

const stamp = (i: number) => `2026-01-01T00:00:00.000Z|${String(i).padStart(5, '0')}|other`;

const remoteCommodity = (id: string, code: string): Row => ({
  id,
  user_id: 'user-1',
  updated_at: stamp(1),
  deleted_at: null,
  code,
  name: code,
  kind: 'currency',
  fraction: 100,
  symbol: code,
  quote_source: null,
});

const remoteAccount = (id: string): Row => ({
  id,
  user_id: 'user-1',
  updated_at: stamp(2),
  deleted_at: null,
  parent_id: null,
  name: id,
  type: 'EXPENSE',
  commodity: 'EUR',
  code: null,
  description: null,
  notes: null,
  placeholder: false,
  hidden: false,
  color: null,
  icon: null,
  sort_order: 0,
  closed: false,
  legacy_id: null,
});

beforeEach(async () => {
  db = createDb(`onboarding-${Date.now()}-${n++}`);
  await db.open();
  await initContext(db);
  transport = new ConstrainedTransport();
  useSyncStore.getState().reset();
});

afterEach(async () => {
  await db.delete();
  resetContext();
});

describe('a real fresh device joining an account that already has data', () => {
  it('converges within two sync cycles', async () => {
    // The server already holds commodities under the *other* device's random
    // ids — exactly the user's situation.
    transport.seed('commodities', remoteCommodity('server-eur-random', 'EUR'));
    transport.seed('commodities', remoteCommodity('server-mad-random', 'MAD'));
    transport.seed('accounts', remoteAccount('acct-1'));
    transport.seed('accounts', remoteAccount('acct-2'));

    // This device boots and seeds locally, as it does on every startup.
    await seedIfEmpty(db);

    const engine = new SyncEngine({ database: db, transport });

    // --- cycle 1: push is rejected, pull must still run --------------------
    await expect(engine.syncNow()).rejects.toThrow('commodities_user_code_uniq');

    const accounts = createAccountsRepository(db);
    expect((await accounts.getAll()).map((a) => a.id).sort()).toEqual(['acct-1', 'acct-2']);

    // The poisoned entries are gone, so the next push is clean.
    expect(await db.outbox.where('table').equals('commodities').count()).toBe(0);

    // --- cycle 2: clean --------------------------------------------------
    await engine.syncNow();
    expect(useSyncStore.getState().status).toBe('idle');

    const commodities = await createCommoditiesRepository(db).getAll();
    expect(commodities.map((c) => c.code).sort()).toEqual(['EUR', 'MAD']);
    expect(commodities.map((c) => c.id).sort()).toEqual([
      'server-eur-random',
      'server-mad-random',
    ]);
  });
});

import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

import { compare } from '@/domain/hlc';
import { SYNCED_TABLES, type SyncedTable } from '@/domain/types';
import { createDb, type BudgetDb } from '@/db/db';
import { initContext, resetContext } from '@/db/context';
import { createAccountsRepository } from '@/db/repositories/accounts';
import { createCommoditiesRepository } from '@/db/repositories/commodities';
import { createTransactionsRepository, createSplitsRepository } from '@/db/repositories/ledger';
import { createConflictLogRepository, createOutboxRepository, createSyncStateRepository } from '@/db/repositories/local';
import { createPayeesRepository } from '@/db/repositories/payees';
import {
  createRulesRepository,
  createScheduledTransactionsRepository,
} from '@/db/repositories/planning';
import { seedIfEmpty } from '@/db/seed';

import { push } from './push';
import { pull } from './pull';
import { SyncEngine } from './engine';
import { NullTransport, type Row, type SyncTransport } from './transport';
import { useSyncStore } from './store';

// ---------------------------------------------------------------------------
// A mock Supabase: an in-memory table store with the same contract.
// ---------------------------------------------------------------------------

class MockTransport implements SyncTransport {
  readonly enabled = true;
  readonly tables = new Map<SyncedTable, Map<string, Row>>();
  userId: string | null = 'user-1';

  upsertCalls: Array<{ table: SyncedTable; rows: Row[] }> = [];
  /** Set to make the next upsert throw, simulating a dropped connection. */
  failNextUpsert: string | null = null;

  private listeners = new Set<() => void>();

  constructor() {
    for (const t of SYNCED_TABLES) this.tables.set(t, new Map());
  }

  async getUserId(): Promise<string | null> {
    return this.userId;
  }

  async upsert(table: SyncedTable, rows: Row[]): Promise<void> {
    if (this.failNextUpsert) {
      const message = this.failNextUpsert;
      this.failNextUpsert = null;
      throw new Error(message);
    }
    this.upsertCalls.push({ table, rows: rows.map((r) => ({ ...r })) });
    const store = this.tables.get(table) as Map<string, Row>;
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

  async fetchSplitsForTransactions(transactionIds: string[]): Promise<Row[]> {
    const wanted = new Set(transactionIds);
    const store = this.tables.get('splits') as Map<string, Row>;
    return [...store.values()]
      .filter((r) => wanted.has(r['transaction_id'] as string))
      .map((r) => ({ ...r }));
  }

  subscribe(onChange: () => void): () => void {
    this.listeners.add(onChange);
    return () => this.listeners.delete(onChange);
  }

  emitChange(): void {
    for (const l of this.listeners) l();
  }

  /** Seed a row as if another device had written it. */
  seed(table: SyncedTable, row: Row): void {
    (this.tables.get(table) as Map<string, Row>).set(row['id'] as string, { ...row });
  }

  rows(table: SyncedTable): Row[] {
    return [...(this.tables.get(table) as Map<string, Row>).values()];
  }
}

// ---------------------------------------------------------------------------

let db: BudgetDb;
let transport: MockTransport;
let counter = 0;

const account = (name: string) => ({
  parent_id: null,
  name,
  type: 'EXPENSE' as const,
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

const draftTx = (description = 'Groceries') => ({
  date_posted: '2026-01-15',
  date_entered: '2026-01-15T10:00:00.000Z',
  description,
  num: null,
  currency: 'EUR',
  notes: null,
  payee_id: null,
  tags: [] as string[],
  legacy_id: null,
});

const draftSplit = (account_id: string, value_minor: number) => ({
  transaction_id: '',
  account_id,
  value_minor,
  quantity_minor: value_minor,
  memo: null,
  action: null,
  reconcile_state: 'n' as const,
  reconcile_date: null,
});

beforeEach(async () => {
  db = createDb(`sync-test-${Date.now()}-${counter++}`);
  await db.open();
  await initContext(db);
  transport = new MockTransport();
  useSyncStore.getState().reset();
});

afterEach(async () => {
  await db.delete();
  resetContext();
});

describe('push', () => {
  it('drains the outbox and upserts every row', async () => {
    const accounts = createAccountsRepository(db);
    await accounts.put(account('Food'));
    await accounts.put(account('Rent'));

    const result = await push(transport, { database: db, userId: 'user-1' });

    expect(result.pushed).toBe(2);
    expect(result.remaining).toBe(0);
    expect(transport.rows('accounts')).toHaveLength(2);
    expect(await createOutboxRepository(db).count()).toBe(0);
  });

  it('stamps user_id from the session so RLS accepts the row', async () => {
    await createAccountsRepository(db).put(account('Food'));
    await push(transport, { database: db, userId: 'user-42' });
    expect(transport.rows('accounts')[0]?.['user_id']).toBe('user-42');
  });

  it('is idempotent — pushing twice changes nothing', async () => {
    await createAccountsRepository(db).put(account('Food'));

    const first = await push(transport, { database: db, userId: 'user-1' });
    const second = await push(transport, { database: db, userId: 'user-1' });

    expect(first.pushed).toBe(1);
    expect(second.pushed).toBe(0);
    expect(transport.rows('accounts')).toHaveLength(1);
  });

  it('is safe to interrupt — an interrupted push leaves the outbox intact', async () => {
    const accounts = createAccountsRepository(db);
    await accounts.put(account('Food'));
    await accounts.put(account('Rent'));

    transport.failNextUpsert = 'network went away';
    await expect(push(transport, { database: db, userId: 'user-1' })).rejects.toThrow(
      'network went away',
    );

    // Nothing acked, so nothing was lost.
    expect(await createOutboxRepository(db).count()).toBe(2);

    // The retry delivers everything, exactly once.
    const retry = await push(transport, { database: db, userId: 'user-1' });
    expect(retry.pushed).toBe(2);
    expect(retry.remaining).toBe(0);
    expect(transport.rows('accounts')).toHaveLength(2);
  });

  it('re-sending an already-delivered batch is harmless', async () => {
    await createAccountsRepository(db).put(account('Food'));

    // Deliver the rows, then put the outbox entries back as if the ack was lost.
    const outbox = createOutboxRepository(db);
    const entries = await outbox.all();
    await push(transport, { database: db, userId: 'user-1' });
    await db.outbox.bulkAdd(entries.map((e) => ({ ...e, seq: undefined })));

    await push(transport, { database: db, userId: 'user-1' });

    expect(transport.rows('accounts')).toHaveLength(1);
  });

  it('collapses a put and a later delete of the same row into one upsert', async () => {
    const accounts = createAccountsRepository(db);
    const a = await accounts.put(account('Food'));
    await accounts.remove(a.id);

    await push(transport, { database: db, userId: 'user-1' });

    const accountUpserts = transport.upsertCalls.filter((c) => c.table === 'accounts');
    expect(accountUpserts).toHaveLength(1);
    expect(accountUpserts[0]?.rows).toHaveLength(1);
    expect(transport.rows('accounts')[0]?.['deleted_at']).toEqual(expect.any(String));
  });

  it('never splits a transaction from its splits across batches', async () => {
    const transactions = createTransactionsRepository(db);
    for (let i = 0; i < 5; i++) {
      await transactions.save(draftTx(`tx ${i}`), [
        draftSplit('bank', -100),
        draftSplit('food', 100),
      ]);
    }

    // A batch size that would otherwise cut a group in half.
    await push(transport, { database: db, userId: 'user-1', batchSize: 2 });

    expect(transport.rows('transactions')).toHaveLength(5);
    expect(transport.rows('splits')).toHaveLength(10);

    // Every delivered transaction arrived with both of its splits.
    for (const t of transport.rows('transactions')) {
      const splits = transport.rows('splits').filter((s) => s['transaction_id'] === t['id']);
      expect(splits).toHaveLength(2);
    }
  });

  it('upserts parents before children', async () => {
    await createTransactionsRepository(db).save(draftTx(), [
      draftSplit('bank', -100),
      draftSplit('food', 100),
    ]);
    await push(transport, { database: db, userId: 'user-1' });

    const order = transport.upsertCalls.map((c) => c.table);
    expect(order.indexOf('transactions')).toBeLessThan(order.indexOf('splits'));
  });

  it('does nothing with a disabled transport', async () => {
    await createAccountsRepository(db).put(account('Food'));
    const result = await push(new NullTransport(), { database: db });
    expect(result.pushed).toBe(0);
    expect(result.remaining).toBe(1);
  });
});

describe('pull', () => {
  const remoteAccount = (id: string, name: string, updated_at: string): Row => ({
    id,
    user_id: 'user-1',
    updated_at,
    deleted_at: null,
    parent_id: null,
    name,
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

  it('applies remote rows and advances the cursor', async () => {
    transport.seed('accounts', remoteAccount('a1', 'Remote Food', '2026-01-01T00:00:00.000Z|00001|other'));

    const result = await pull(transport, { database: db });

    expect(result.applied).toBe(1);
    expect(result.cursor).toBe('2026-01-01T00:00:00.000Z|00001|other');

    const stored = await createAccountsRepository(db).get('a1');
    expect(stored?.name).toBe('Remote Food');
  });

  it('does not re-queue merged rows for push', async () => {
    transport.seed('accounts', remoteAccount('a1', 'Remote', '2026-01-01T00:00:00.000Z|00001|other'));
    await pull(transport, { database: db });
    expect(await createOutboxRepository(db).count()).toBe(0);
  });

  it('only fetches rows past the cursor on the next run', async () => {
    transport.seed('accounts', remoteAccount('a1', 'One', '2026-01-01T00:00:00.000Z|00001|other'));
    await pull(transport, { database: db });

    transport.seed('accounts', remoteAccount('a2', 'Two', '2026-02-01T00:00:00.000Z|00001|other'));
    const second = await pull(transport, { database: db });

    expect(second.applied).toBe(1);
    expect(await createAccountsRepository(db).count()).toBe(2);
  });

  it('resolves last-write-wins in favour of the newer HLC', async () => {
    const accounts = createAccountsRepository(db);
    const local = await accounts.put({ ...account('Local wins'), id: 'a1' });

    // Remote is older than the local write.
    transport.seed('accounts', remoteAccount('a1', 'Remote loses', '2020-01-01T00:00:00.000Z|00001|other'));

    const result = await pull(transport, { database: db });

    expect(result.applied).toBe(0);
    expect(result.conflicts).toBe(1);
    expect((await accounts.get('a1'))?.name).toBe('Local wins');
    expect(local.updated_at > '2020-01-01T00:00:00.000Z|00001|other').toBe(true);
  });

  it('lets a newer remote row win and records the overwrite', async () => {
    const accounts = createAccountsRepository(db);
    await accounts.put({ ...account('Local loses'), id: 'a1' });

    transport.seed('accounts', remoteAccount('a1', 'Remote wins', '2099-01-01T00:00:00.000Z|00001|other'));

    const result = await pull(transport, { database: db });

    expect(result.applied).toBe(1);
    expect(result.conflicts).toBe(1);
    expect((await accounts.get('a1'))?.name).toBe('Remote wins');

    // The losing local row is inspectable, not silently gone.
    const log = await createConflictLogRepository(db).recent();
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ table: 'accounts', row_id: 'a1', winner: 'remote' });
    expect((log[0]?.local as Row)['name']).toBe('Local loses');
  });

  it('does not log a conflict when the local row has nothing pending', async () => {
    const accounts = createAccountsRepository(db);
    await accounts.put({ ...account('Local'), id: 'a1' });
    await push(transport, { database: db, userId: 'user-1' });

    transport.seed('accounts', remoteAccount('a1', 'Newer', '2099-01-01T00:00:00.000Z|00001|other'));
    const result = await pull(transport, { database: db });

    expect(result.applied).toBe(1);
    expect(result.conflicts).toBe(0);
    expect(await createConflictLogRepository(db).count()).toBe(0);
  });

  it('merges a transaction and its splits as one unit', async () => {
    const tx: Row = {
      id: 't1',
      user_id: 'user-1',
      updated_at: '2026-01-01T00:00:00.000Z|00001|other',
      deleted_at: null,
      ...draftTx('Remote transaction'),
    };
    const mkSplit = (id: string, value: number): Row => ({
      id,
      user_id: 'user-1',
      updated_at: '2026-01-01T00:00:00.000Z|00001|other',
      deleted_at: null,
      transaction_id: 't1',
      account_id: 'acct',
      value_minor: value,
      quantity_minor: value,
      memo: null,
      action: null,
      reconcile_state: 'n',
      reconcile_date: null,
    });

    transport.seed('transactions', tx);
    transport.seed('splits', mkSplit('s1', -4000));
    transport.seed('splits', mkSplit('s2', 4000));

    const result = await pull(transport, { database: db });

    expect(result.rejectedUnbalanced).toBe(0);
    const stored = await createTransactionsRepository(db).withSplits('t1');
    expect(stored?.transaction.description).toBe('Remote transaction');
    expect(stored?.splits).toHaveLength(2);
    expect(stored?.splits.reduce((n, s) => n + s.value_minor, 0)).toBe(0);
  });

  it('replaces the split set wholesale, tombstoning splits the server dropped', async () => {
    const transactions = createTransactionsRepository(db);
    const splits = createSplitsRepository(db);

    const saved = await transactions.save(draftTx(), [
      draftSplit('bank', -4000),
      draftSplit('food', 2500),
      draftSplit('household', 1500),
    ]);
    const transactionId = saved.transaction.id;

    const stamp = '2099-01-01T00:00:00.000Z|00001|other';
    transport.seed('transactions', {
      ...(saved.transaction as unknown as Row),
      updated_at: stamp,
      description: 'Server version',
    });
    // The server has only two splits now.
    transport.seed('splits', {
      ...(saved.splits[0] as unknown as Row),
      updated_at: stamp,
      value_minor: -4000,
    });
    transport.seed('splits', {
      ...(saved.splits[1] as unknown as Row),
      updated_at: stamp,
      value_minor: 4000,
    });

    await pull(transport, { database: db });

    const live = await splits.forTransaction(transactionId);
    expect(live).toHaveLength(2);
    expect(live.reduce((n, s) => n + s.value_minor, 0)).toBe(0);

    const dropped = (await splits.getAllRaw()).find((s) => s.id === saved.splits[2]?.id);
    expect(dropped?.deleted_at).toEqual(expect.any(String));
  });

  it('refuses a merge that would leave a transaction unbalanced', async () => {
    const stamp = '2026-01-01T00:00:00.000Z|00001|other';
    transport.seed('transactions', {
      id: 't1',
      user_id: 'user-1',
      updated_at: stamp,
      deleted_at: null,
      ...draftTx(),
    });
    transport.seed('splits', {
      id: 's1',
      user_id: 'user-1',
      updated_at: stamp,
      deleted_at: null,
      transaction_id: 't1',
      account_id: 'acct',
      value_minor: -4000,
      quantity_minor: -4000,
      memo: null,
      action: null,
      reconcile_state: 'n',
      reconcile_date: null,
    });

    const result = await pull(transport, { database: db });

    expect(result.rejectedUnbalanced).toBe(1);
    expect(await createTransactionsRepository(db).count()).toBe(0);
    expect(await createSplitsRepository(db).count()).toBe(0);
  });

  it('does nothing with a disabled transport', async () => {
    const result = await pull(new NullTransport(), { database: db });
    expect(result.applied).toBe(0);
    expect(result.cursor).toBeNull();
  });

  // -------------------------------------------------------------------------
  // Paging. One cursor is shared by tables that page independently, so a table
  // truncated at the limit must not be left behind the saved cursor.
  // -------------------------------------------------------------------------

  /** Increasing HLC stamps within one millisecond, ordered by the counter. */
  const stamp = (n: number) => `2026-01-01T00:00:00.000Z|${String(n).padStart(5, '0')}|other`;
  const laterStamp = '2026-06-01T00:00:00.000Z|00001|other';

  const remotePayee = (id: string, name: string, updated_at: string): Row => ({
    id,
    user_id: 'user-1',
    updated_at,
    deleted_at: null,
    name,
    default_account_id: null,
    notes: null,
  });

  it('drains a table past the page limit instead of stranding its tail', async () => {
    transport.seed('accounts', remoteAccount('a1', 'One', stamp(1)));
    transport.seed('accounts', remoteAccount('a2', 'Two', stamp(2)));
    transport.seed('accounts', remoteAccount('a3', 'Three', stamp(3)));
    // A later stamp in another table: the global max the cursor used to jump to.
    transport.seed('payees', remotePayee('p1', 'Carrefour', laterStamp));

    const result = await pull(transport, { database: db, limit: 2 });

    const ids = (await createAccountsRepository(db).getAll()).map((a) => a.id).sort();
    expect(ids).toEqual(['a1', 'a2', 'a3']);
    expect(result.cursor).toBe(laterStamp);
  });

  it('holds the cursor at the watermark of a table stopped by the page cap', async () => {
    transport.seed('accounts', remoteAccount('a1', 'One', stamp(1)));
    transport.seed('accounts', remoteAccount('a2', 'Two', stamp(2)));
    transport.seed('accounts', remoteAccount('a3', 'Three', stamp(3)));
    transport.seed('payees', remotePayee('p1', 'Carrefour', laterStamp));

    const first = await pull(transport, { database: db, limit: 2, maxPages: 1 });

    // Accounts stopped after one page, so the cursor may not pass a2 — even
    // though the payee carried a much later stamp.
    expect(first.cursor).toBe(stamp(2));
    expect((await createSyncStateRepository(db).get())?.last_pull_cursor).toBe(stamp(2));

    const afterFirst = (await createAccountsRepository(db).getAll()).map((a) => a.id).sort();
    expect(afterFirst).toEqual(['a1', 'a2']);

    // The tail is still reachable: repeated pulls catch up.
    let cursor = first.cursor;
    for (let i = 0; i < 5; i++) {
      const next = await pull(transport, { database: db, limit: 2, maxPages: 1 });
      if (next.cursor === cursor) break;
      cursor = next.cursor;
    }

    const ids = (await createAccountsRepository(db).getAll()).map((a) => a.id).sort();
    expect(ids).toEqual(['a1', 'a2', 'a3']);
    expect(await createPayeesRepository(db).count()).toBe(1);
  });

  it('drains transactions and splits past the page limit, balanced', async () => {
    let n = 0;
    for (let i = 0; i < 5; i++) {
      transport.seed('transactions', {
        id: `t${i}`,
        user_id: 'user-1',
        updated_at: stamp(++n),
        deleted_at: null,
        ...draftTx(`tx ${i}`),
      });
      for (const [suffix, value] of [
        ['a', -4000],
        ['b', 4000],
      ] as const) {
        transport.seed('splits', {
          id: `s${i}${suffix}`,
          user_id: 'user-1',
          updated_at: stamp(++n),
          deleted_at: null,
          transaction_id: `t${i}`,
          account_id: 'acct',
          value_minor: value,
          quantity_minor: value,
          memo: null,
          action: null,
          reconcile_state: 'n',
          reconcile_date: null,
        });
      }
    }

    const result = await pull(transport, { database: db, limit: 2 });

    expect(result.rejectedUnbalanced).toBe(0);

    const transactions = createTransactionsRepository(db);
    expect(await transactions.count()).toBe(5);

    for (let i = 0; i < 5; i++) {
      const stored = await transactions.withSplits(`t${i}`);
      expect(stored?.splits).toHaveLength(2);
      expect(stored?.splits.reduce((sum, s) => sum + s.value_minor, 0)).toBe(0);
    }
  });
});

describe('push/pull round trip', () => {
  it('carries a ledger from one device to another', async () => {
    // Device A writes.
    const transactions = createTransactionsRepository(db);
    const accounts = createAccountsRepository(db);
    const bank = await accounts.put(account('Bank'));
    const food = await accounts.put(account('Food'));
    await transactions.save(draftTx('Dinner'), [
      draftSplit(bank.id, -4500),
      draftSplit(food.id, 4500),
    ]);

    await push(transport, { database: db, userId: 'user-1' });

    // Device B starts empty and pulls.
    const dbB = createDb(`sync-device-b-${Date.now()}`);
    await dbB.open();
    resetContext();
    await initContext(dbB);

    const result = await pull(transport, { database: dbB });

    expect(result.applied).toBeGreaterThan(0);
    expect(await createAccountsRepository(dbB).count()).toBe(2);

    const mirrored = await createTransactionsRepository(dbB).getAll();
    expect(mirrored).toHaveLength(1);
    expect(mirrored[0]?.description).toBe('Dinner');

    const mirroredSplits = await createSplitsRepository(dbB).forTransaction(
      mirrored[0]?.id as string,
    );
    expect(mirroredSplits).toHaveLength(2);
    expect(mirroredSplits.reduce((n, s) => n + s.value_minor, 0)).toBe(0);

    // Device B has nothing to push back — merged rows never enter the outbox.
    expect(await createOutboxRepository(dbB).count()).toBe(0);

    await dbB.delete();
  });

  it('leaves the cursor where a second pull is a no-op', async () => {
    await createAccountsRepository(db).put(account('Food'));
    await push(transport, { database: db, userId: 'user-1' });

    const dbB = createDb(`sync-device-c-${Date.now()}`);
    await dbB.open();
    resetContext();
    await initContext(dbB);

    await pull(transport, { database: dbB });
    const second = await pull(transport, { database: dbB });

    expect(second.applied).toBe(0);
    const state = await createSyncStateRepository(dbB).get();
    expect(state?.last_pull_cursor).not.toBeNull();

    await dbB.delete();
  });
});

describe('SyncEngine', () => {
  it('reports disabled when sync is not configured', async () => {
    const engine = new SyncEngine({ database: db, transport: new NullTransport() });
    await engine.syncNow();
    expect(useSyncStore.getState().status).toBe('disabled');
  });

  it('reports signed-out when nobody is signed in', async () => {
    transport.userId = null;
    const engine = new SyncEngine({ database: db, transport });
    await engine.syncNow();
    expect(useSyncStore.getState().status).toBe('signed-out');
  });

  it('pushes then pulls and lands on idle', async () => {
    await createAccountsRepository(db).put(account('Food'));

    const engine = new SyncEngine({ database: db, transport });
    const result = await engine.syncNow();

    expect(result.push.pushed).toBe(1);
    const state = useSyncStore.getState();
    expect(state.status).toBe('idle');
    expect(state.pendingCount).toBe(0);
    expect(state.lastSyncedAt).toEqual(expect.any(String));
    expect(state.error).toBeNull();
  });

  it('surfaces an error and keeps the pending count', async () => {
    await createAccountsRepository(db).put(account('Food'));
    transport.failNextUpsert = 'boom';

    const engine = new SyncEngine({ database: db, transport });
    await expect(engine.syncNow()).rejects.toThrow('boom');

    const state = useSyncStore.getState();
    expect(state.status).toBe('error');
    expect(state.error).toBe('boom');
    expect(state.pendingCount).toBe(1);
  });

  it('collapses concurrent triggers onto one run', async () => {
    const engine = new SyncEngine({ database: db, transport });
    const spy = vi.spyOn(transport, 'getUserId');

    await Promise.all([engine.syncNow(), engine.syncNow(), engine.syncNow()]);

    // One run for the first call, plus at most one queued follow-up.
    expect(spy.mock.calls.length).toBeLessThanOrEqual(2);
  });

  it('syncs on a realtime change from another device', async () => {
    const engine = new SyncEngine({ database: db, transport, intervalMs: 10_000 });
    const stop = engine.start();

    await vi.waitFor(() => expect(useSyncStore.getState().lastSyncedAt).not.toBeNull());

    const before = useSyncStore.getState().lastSyncedAt;
    transport.seed('accounts', {
      id: 'remote-1',
      user_id: 'user-1',
      updated_at: '2099-01-01T00:00:00.000Z|00001|other',
      deleted_at: null,
      parent_id: null,
      name: 'From another device',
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
    transport.emitChange();

    await vi.waitFor(async () => {
      expect(await createAccountsRepository(db).get('remote-1')).toBeDefined();
    });
    expect(before).not.toBeNull();

    stop();
  });

  it('stops cleanly', () => {
    const engine = new SyncEngine({ database: db, transport, intervalMs: 10_000 });
    const stop = engine.start();
    expect(() => stop()).not.toThrow();
    expect(() => engine.stop()).not.toThrow();
  });
});

// ---------------------------------------------------------------------------
// A second device joining an account that already has data.
// ---------------------------------------------------------------------------

describe('multi-device onboarding', () => {
  const remoteCommodity = (id: string, code: string, name: string): Row => ({
    id,
    user_id: 'user-1',
    updated_at: '2026-01-01T00:00:00.000Z|00001|other',
    deleted_at: null,
    code,
    name,
    kind: 'currency',
    fraction: 100,
    symbol: code === 'EUR' ? '€' : 'DH',
    quote_source: null,
  });

  const localCommodity = (id: string, code: string, name: string) => ({
    id,
    code,
    name,
    kind: 'currency' as const,
    fraction: 100,
    symbol: code === 'EUR' ? '€' : 'DH',
    quote_source: null,
  });

  it('pulls even when the push fails, so a poisoned outbox cannot starve the device', async () => {
    // Something local the server will reject, forever.
    await createAccountsRepository(db).put(account('Food'));
    transport.failNextUpsert = 'duplicate key value violates unique constraint';

    transport.seed('accounts', {
      id: 'remote-a',
      user_id: 'user-1',
      updated_at: '2026-01-01T00:00:00.000Z|00001|other',
      deleted_at: null,
      parent_id: null,
      name: 'From the other device',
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

    const engine = new SyncEngine({ database: db, transport });
    await expect(engine.syncNow()).rejects.toThrow('duplicate key value');

    // The failure is reported...
    const state = useSyncStore.getState();
    expect(state.status).toBe('error');
    expect(state.pendingCount).toBe(1);

    // ...but the remote row still landed.
    const pulled = await createAccountsRepository(db).get('remote-a');
    expect(pulled?.name).toBe('From the other device');
  });

  it('discards local rows that collide with a server row on a natural key', async () => {
    const commodities = createCommoditiesRepository(db);
    await commodities.put(localCommodity('local-eur', 'EUR', 'Euro'));
    await commodities.put(localCommodity('local-mad', 'MAD', 'Moroccan Dirham'));

    // The account already has EUR and MAD, under the other device's ids.
    transport.seed('commodities', remoteCommodity('remote-eur', 'EUR', 'Euro'));
    transport.seed('commodities', remoteCommodity('remote-mad', 'MAD', 'Moroccan Dirham'));

    const result = await pull(transport, { database: db });

    expect(result.deduped).toBe(2);

    const rows = await commodities.getAll();
    expect(rows.map((r) => r.code).sort()).toEqual(['EUR', 'MAD']);
    expect(rows.map((r) => r.id).sort()).toEqual(['remote-eur', 'remote-mad']);

    // The discarded rows are gone outright — not tombstoned, not queued.
    expect(await commodities.getAllRaw()).toHaveLength(2);
    const queued = await db.outbox.where('table').equals('commodities').toArray();
    expect(queued.map((e) => e.row_id).sort()).toEqual([]);
  });

  // A duplicate payee is dropped like any other natural-key collision, but only
  // after everything holding its id has been repointed at the winner — remap
  // first, discard second. See `reconcileNaturalKeys` in pull.ts.

  const seedLocalPayee = async (id: string) => {
    await createPayeesRepository(db).put({
      id,
      name: 'Carrefour',
      default_account_id: null,
      notes: null,
    });
  };

  const seedRemotePayee = (id: string) => {
    transport.seed('payees', {
      id,
      user_id: 'user-1',
      updated_at: '2026-01-01T00:00:00.000Z|00001|other',
      deleted_at: null,
      name: 'Carrefour',
      default_account_id: null,
      notes: null,
    });
  };

  /** Outbox entries for one table, oldest first. */
  const queuedFor = async (table: SyncedTable) =>
    (await db.outbox.where('table').equals(table).toArray()).sort(
      (a, b) => (a.seq ?? 0) - (b.seq ?? 0),
    );

  it('remaps a transaction onto the surviving payee before discarding the duplicate', async () => {
    await seedLocalPayee('local-payee');
    const saved = await createTransactionsRepository(db).save(
      { ...draftTx(), payee_id: 'local-payee' },
      [draftSplit('bank', -4000), draftSplit('food', 4000)],
    );
    seedRemotePayee('remote-payee');

    const result = await pull(transport, { database: db });

    expect(result.deduped).toBe(1);

    // The reference moved before the row it pointed at went away.
    const moved = await createTransactionsRepository(db).get(saved.transaction.id);
    expect(moved?.payee_id).toBe('remote-payee');

    // The winner survives; the loser is gone outright, outbox entry included.
    const payees = createPayeesRepository(db);
    expect((await payees.getAllRaw()).map((r) => r.id)).toEqual(['remote-payee']);
    expect(await queuedFor('payees')).toEqual([]);

    // ...and the remap is queued for the server, or it would only ever be local.
    const queued = await queuedFor('transactions');
    expect(queued.at(-1)?.row_id).toBe(saved.transaction.id);
    expect(queued.at(-1)?.payload['payee_id']).toBe('remote-payee');
  });

  it('remaps a scheduled transaction template, leaving the rest of it intact', async () => {
    await seedLocalPayee('local-payee');
    const template = {
      description: 'Weekly shop',
      currency: 'EUR',
      num: null,
      notes: 'every Saturday',
      payee_id: 'local-payee',
      tags: ['groceries'],
      splits: [
        { account_id: 'bank', value_minor: -4000, quantity_minor: -4000, memo: null },
        { account_id: 'food', value_minor: 4000, quantity_minor: 4000, memo: null },
      ],
    };
    const scheduled = createScheduledTransactionsRepository(db);
    await scheduled.put({
      id: 'sched-1',
      name: 'Weekly shop',
      template,
      rrule: 'FREQ=WEEKLY',
      start_date: '2026-01-03',
      end_date: null,
      last_created: null,
      auto_create: true,
      advance_days: 0,
      estimate_from_history: false,
    });
    seedRemotePayee('remote-payee');

    const result = await pull(transport, { database: db });

    expect(result.deduped).toBe(1);

    const moved = await scheduled.get('sched-1');
    expect(moved?.template).toEqual({ ...template, payee_id: 'remote-payee' });
    expect(moved?.rrule).toBe('FREQ=WEEKLY');

    const queued = await queuedFor('scheduled_transactions');
    expect(queued.at(-1)?.row_id).toBe('sched-1');
  });

  it('remaps a rule action, leaving the rest of it intact', async () => {
    await seedLocalPayee('local-payee');
    const actions = {
      account_id: 'food',
      payee_id: 'local-payee',
      tags: ['groceries'],
      memo: 'weekly shop',
    };
    const rules = createRulesRepository(db);
    await rules.put({
      id: 'rule-1',
      name: 'Carrefour',
      priority: 10,
      conditions: [{ field: 'description' as const, op: 'contains' as const, value: 'CARREFOUR' }],
      actions,
      enabled: true,
    });
    seedRemotePayee('remote-payee');

    const result = await pull(transport, { database: db });

    expect(result.deduped).toBe(1);

    const moved = await rules.get('rule-1');
    expect(moved?.actions).toEqual({ ...actions, payee_id: 'remote-payee' });
    expect(moved?.conditions).toHaveLength(1);

    const queued = await queuedFor('rules');
    expect(queued.at(-1)?.row_id).toBe('rule-1');
  });

  it('records the discarded payee — it may carry fields the winner does not', async () => {
    await createPayeesRepository(db).put({
      id: 'local-payee',
      name: 'Carrefour',
      default_account_id: 'food',
      notes: 'the one on the corner',
    });
    seedRemotePayee('remote-payee');

    await pull(transport, { database: db });

    const logged = (await createConflictLogRepository(db).recent()).filter(
      (e) => e.table === 'payees',
    );
    expect(logged).toHaveLength(1);
    expect(logged[0]?.row_id).toBe('local-payee');
    expect(logged[0]?.winner).toBe('remote');
    expect(logged[0]?.local['notes']).toBe('the one on the corner');
    expect(logged[0]?.remote['id']).toBe('remote-payee');
  });

  it('leaves a matching payee id alone — only a different id is a duplicate', async () => {
    await seedLocalPayee('shared-payee');
    const saved = await createTransactionsRepository(db).save(
      { ...draftTx(), payee_id: 'shared-payee' },
      [draftSplit('bank', -4000), draftSplit('food', 4000)],
    );
    seedRemotePayee('shared-payee');

    const before = await queuedFor('transactions');
    const result = await pull(transport, { database: db });

    expect(result.deduped).toBe(0);
    expect(await createPayeesRepository(db).count()).toBe(1);

    // No remap: the reference still points where it did, and nothing new queued.
    const untouched = await createTransactionsRepository(db).get(saved.transaction.id);
    expect(untouched?.payee_id).toBe('shared-payee');
    expect(await queuedFor('transactions')).toHaveLength(before.length);

    // Nothing was discarded: the only logged conflict is the ordinary merge of
    // the same row arriving from the server, where local and remote share an id.
    const logged = await createConflictLogRepository(db).recent();
    expect(logged.every((e) => e.local['id'] === e.remote['id'])).toBe(true);
  });

  it('leaves a matching id alone — only a different id is a duplicate', async () => {
    const commodities = createCommoditiesRepository(db);
    await commodities.put(localCommodity('shared-eur', 'EUR', 'Euro'));

    transport.seed('commodities', remoteCommodity('shared-eur', 'EUR', 'Euro'));

    const result = await pull(transport, { database: db });

    expect(result.deduped).toBe(0);
    expect(await commodities.count()).toBe(1);
  });

  it('seeds identical commodity ids on every device', async () => {
    const first = await seedIfEmpty(db);
    expect(first.commoditiesCreated).toEqual(['EUR', 'MAD']);

    const dbB = createDb(`sync-seed-b-${Date.now()}`);
    await dbB.open();
    resetContext();
    await initContext(dbB);
    await seedIfEmpty(dbB);

    const idsA = (await createCommoditiesRepository(db).getAll())
      .map((r) => `${r.code}:${r.id}`)
      .sort();
    const idsB = (await createCommoditiesRepository(dbB).getAll())
      .map((r) => `${r.code}:${r.id}`)
      .sort();

    expect(idsA).toEqual(idsB);

    await dbB.delete();
  });
});

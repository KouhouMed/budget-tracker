import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createDb, type BudgetDb } from './db';
import { initContext, resetContext } from './context';
import { createRepository } from './repository';
import { createAccountsRepository } from './repositories/accounts';
import { createTransactionsRepository, createSplitsRepository, UnbalancedTransactionError } from './repositories/ledger';
import { createOutboxRepository } from './repositories/local';
import { seedIfEmpty } from './seed';
import type { Account, Commodity, Split, Transaction } from '@/domain/types';

let db: BudgetDb;
let counter = 0;

beforeEach(async () => {
  db = createDb(`test-${Date.now()}-${counter++}`);
  await db.open();
  await initContext(db);
});

afterEach(async () => {
  await db.delete();
  resetContext();
});

const account = (name: string, parent_id: string | null = null) => ({
  parent_id,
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

describe('the outbox invariant', () => {
  it('appends exactly one outbox entry per written row', async () => {
    const accounts = createAccountsRepository(db);
    const outbox = createOutboxRepository(db);

    const a = await accounts.put(account('Food'));

    expect(await accounts.count()).toBe(1);
    const entries = await outbox.all();
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ table: 'accounts', op: 'put', row_id: a.id });
    expect(entries[0]?.payload['name']).toBe('Food');
  });

  it('records an outbox entry for updates and soft deletes', async () => {
    const accounts = createAccountsRepository(db);
    const outbox = createOutboxRepository(db);

    const a = await accounts.put(account('Food'));
    await accounts.update(a.id, { name: 'Groceries' });
    await accounts.remove(a.id);

    const entries = await outbox.all();
    expect(entries.map((e) => e.op)).toEqual(['put', 'put', 'delete']);
    expect(entries[2]?.payload['deleted_at']).toEqual(expect.any(String));
  });

  it('drains in insertion order', async () => {
    const accounts = createAccountsRepository(db);
    const outbox = createOutboxRepository(db);

    for (const name of ['A', 'B', 'C', 'D']) await accounts.put(account(name));

    const entries = await outbox.all();
    expect(entries.map((e) => e.payload['name'])).toEqual(['A', 'B', 'C', 'D']);
    const seqs = entries.map((e) => e.seq as number);
    expect([...seqs].sort((x, y) => x - y)).toEqual(seqs);
  });

  it('leaves no row without an outbox entry after a bulk write', async () => {
    const accounts = createAccountsRepository(db);
    const outbox = createOutboxRepository(db);

    await accounts.bulkPut([account('A'), account('B'), account('C')]);

    expect(await accounts.count()).toBe(3);
    expect(await outbox.count()).toBe(3);
  });

  it('can skip the outbox for rows that arrived from the server', async () => {
    const accounts = createAccountsRepository(db);
    const outbox = createOutboxRepository(db);

    await accounts.put(account('Remote'), { skipOutbox: true });

    expect(await accounts.count()).toBe(1);
    expect(await outbox.count()).toBe(0);
  });
});

describe('the sync envelope', () => {
  it('stamps id, updated_at and deleted_at', async () => {
    const accounts = createAccountsRepository(db);
    const a = await accounts.put(account('Food'));

    expect(a.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(a.updated_at).toMatch(/^\d{4}-\d{2}-\d{2}T.*\|\d{5}\|/);
    expect(a.deleted_at).toBeNull();
  });

  it('advances updated_at on every write', async () => {
    const accounts = createAccountsRepository(db);
    const a = await accounts.put(account('Food'));
    const b = await accounts.update(a.id, { name: 'Food & Drink' });
    expect(b.updated_at > a.updated_at).toBe(true);
  });

  it('preserves a remote stamp when asked', async () => {
    const accounts = createAccountsRepository(db);
    const remoteStamp = '2030-01-01T00:00:00.000Z|00001|remote';
    const a = await accounts.put(
      { ...account('Remote'), id: 'aaaaaaaa-0000-7000-8000-000000000001', updated_at: remoteStamp },
      { preserveStamp: true, skipOutbox: true },
    );
    expect(a.updated_at).toBe(remoteStamp);
  });

  it('excludes tombstones from getAll but keeps them in getAllRaw', async () => {
    const accounts = createAccountsRepository(db);
    const a = await accounts.put(account('Food'));
    await accounts.remove(a.id);

    expect(await accounts.getAll()).toHaveLength(0);
    expect(await accounts.getAllRaw()).toHaveLength(1);
    expect((await accounts.get(a.id))?.deleted_at).toEqual(expect.any(String));
  });
});

describe('accounts repository', () => {
  it('matches by legacy id so a re-import updates instead of duplicating', async () => {
    const accounts = createAccountsRepository(db);
    await accounts.put({ ...account('Food'), legacy_id: 'gnc-123' });

    const found = await accounts.byLegacyId('gnc-123');
    expect(found?.name).toBe('Food');
    expect(await accounts.byLegacyId('missing')).toBeUndefined();

    const map = await accounts.byLegacyIds(['gnc-123', 'missing']);
    expect(map.size).toBe(1);
  });

  it('builds the tree and derives full names', async () => {
    const accounts = createAccountsRepository(db);
    const root = await accounts.put(account('Expenses'));
    const food = await accounts.put(account('Food', root.id));
    await accounts.put(account('Groceries', food.id));

    const names = await accounts.fullNames();
    const tree = await accounts.tree();

    expect(tree).toHaveLength(1);
    expect([...names.values()].sort()).toEqual([
      'Expenses',
      'Expenses:Food',
      'Expenses:Food:Groceries',
    ]);
  });
});

describe('ledger repository', () => {
  const draftTx = (): Omit<Transaction, keyof import('@/domain/types').SyncMeta> => ({
    date_posted: '2026-01-15',
    date_entered: '2026-01-15T10:00:00.000Z',
    description: 'Groceries',
    num: null,
    currency: 'EUR',
    notes: null,
    payee_id: null,
    tags: [],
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

  it('writes a transaction and its splits as one unit', async () => {
    const transactions = createTransactionsRepository(db);
    const splits = createSplitsRepository(db);
    const outbox = createOutboxRepository(db);

    const saved = await transactions.save(draftTx(), [
      draftSplit('bank', -4000),
      draftSplit('food', 4000),
    ]);

    expect(saved.splits).toHaveLength(2);
    expect(await splits.forTransaction(saved.transaction.id)).toHaveLength(2);

    const entries = await outbox.all();
    expect(entries).toHaveLength(3);
    // All three share one group id so they can never be partially applied.
    expect(new Set(entries.map((e) => e.group_id)).size).toBe(1);
    expect(entries[0]?.group_id).toBe(saved.transaction.id);
  });

  it('refuses to save an unbalanced transaction', async () => {
    const transactions = createTransactionsRepository(db);
    const outbox = createOutboxRepository(db);

    await expect(
      transactions.save(draftTx(), [draftSplit('bank', -4000), draftSplit('food', 3999)]),
    ).rejects.toBeInstanceOf(UnbalancedTransactionError);

    // Nothing was written, and nothing queued.
    expect(await transactions.count()).toBe(0);
    expect(await outbox.count()).toBe(0);
  });

  it('replaces the split set wholesale on edit', async () => {
    const transactions = createTransactionsRepository(db);
    const splits = createSplitsRepository(db);

    const first = await transactions.save(draftTx(), [
      draftSplit('bank', -4000),
      draftSplit('food', 4000),
    ]);

    await transactions.save({ ...draftTx(), id: first.transaction.id }, [
      { ...draftSplit('bank', -4000), id: first.splits[0]?.id },
      draftSplit('food', 2500),
      draftSplit('household', 1500),
    ]);

    const live = await splits.forTransaction(first.transaction.id);
    expect(live).toHaveLength(3);
    expect(live.reduce((acc, s) => acc + s.value_minor, 0)).toBe(0);

    // The split that was dropped is a tombstone, not a hole.
    const raw = await splits.getAllRaw();
    expect(raw.filter((s) => s.deleted_at !== null)).toHaveLength(1);
  });

  it('reads a transaction back with its splits', async () => {
    const transactions = createTransactionsRepository(db);
    const saved = await transactions.save(draftTx(), [
      draftSplit('bank', -4000),
      draftSplit('food', 4000),
    ]);

    const loaded = await transactions.withSplits(saved.transaction.id);
    expect(loaded?.transaction.description).toBe('Groceries');
    expect(loaded?.splits).toHaveLength(2);
  });

  it('soft-deletes a transaction with all of its splits in one group', async () => {
    const transactions = createTransactionsRepository(db);
    const splits = createSplitsRepository(db);
    const outbox = createOutboxRepository(db);

    const saved = await transactions.save(draftTx(), [
      draftSplit('bank', -4000),
      draftSplit('food', 4000),
    ]);
    await outbox.clear();

    await transactions.removeWithSplits(saved.transaction.id);

    expect(await transactions.withSplits(saved.transaction.id)).toBeUndefined();
    expect(await splits.forTransaction(saved.transaction.id)).toHaveLength(0);

    const entries = await outbox.all();
    expect(entries).toHaveLength(3);
    expect(entries.every((e) => e.op === 'delete')).toBe(true);
    expect(new Set(entries.map((e) => e.group_id)).size).toBe(1);
  });

  it('finds transactions in a date range', async () => {
    const transactions = createTransactionsRepository(db);
    for (const date of ['2025-12-31', '2026-01-15', '2026-02-01']) {
      await transactions.save({ ...draftTx(), date_posted: date }, [
        draftSplit('bank', -100),
        draftSplit('food', 100),
      ]);
    }
    const found = await transactions.inDateRange('2026-01-01', '2026-01-31');
    expect(found).toHaveLength(1);
    expect(found[0]?.date_posted).toBe('2026-01-15');
  });
});

describe('seed', () => {
  it('creates EUR and MAD on first run', async () => {
    const result = await seedIfEmpty(db);
    expect(result.commoditiesCreated).toEqual(['EUR', 'MAD']);

    const commodities = createRepository<Commodity>('commodities', db);
    const rows = await commodities.getAll();
    expect(rows.map((r) => r.code).sort()).toEqual(['EUR', 'MAD']);
    expect(rows.find((r) => r.code === 'EUR')?.fraction).toBe(100);
  });

  it('is idempotent', async () => {
    await seedIfEmpty(db);
    const second = await seedIfEmpty(db);
    expect(second.commoditiesCreated).toEqual([]);

    const commodities = createRepository<Commodity>('commodities', db);
    expect(await commodities.count()).toBe(2);
  });

  it('queues the seed rows for sync', async () => {
    const outbox = createOutboxRepository(db);
    await seedIfEmpty(db);
    expect(await outbox.count()).toBe(2);
  });
});

describe('generic repository', () => {
  it('rejects an update to a missing row', async () => {
    const accounts = createRepository<Account>('accounts', db);
    await expect(accounts.update('nope', { name: 'x' })).rejects.toThrow(/no row with id/);
  });

  it('ignores a delete of a missing row', async () => {
    const accounts = createRepository<Account>('accounts', db);
    await expect(accounts.remove('nope')).resolves.toBeUndefined();
  });

  it('exposes the raw Dexie table for custom queries', async () => {
    const splits = createRepository<Split>('splits', db);
    expect(splits.dexie.name).toBe('splits');
  });
});

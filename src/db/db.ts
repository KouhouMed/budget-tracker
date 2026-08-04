/**
 * Dexie schema and migrations.
 *
 * One schema, mirrored in Postgres (see supabase/migrations). Dexie is the
 * source of truth for the UI; Postgres is the source of truth for conflict
 * resolution.
 */

import Dexie, { type Table } from 'dexie';
import type {
  Account,
  Budget,
  BudgetAmount,
  Commodity,
  ConflictLogEntry,
  Envelope,
  EnvelopeAllocation,
  Goal,
  OutboxEntry,
  Payee,
  PlanningTransfer,
  Price,
  Rule,
  ScheduledTransaction,
  Split,
  SyncStateRow,
  SyncedTable,
  Transaction,
  UiPrefRow,
} from '@/domain/types';

export const DB_NAME = 'budget-tracker';

/** The singleton key used by the `sync_state` table. */
export const SYNC_STATE_KEY = 'default';

export class BudgetDb extends Dexie {
  // Core ledger
  commodities!: Table<Commodity, string>;
  prices!: Table<Price, string>;
  accounts!: Table<Account, string>;
  transactions!: Table<Transaction, string>;
  splits!: Table<Split, string>;
  payees!: Table<Payee, string>;

  // Planning
  budgets!: Table<Budget, string>;
  budget_amounts!: Table<BudgetAmount, string>;
  envelopes!: Table<Envelope, string>;
  envelope_allocations!: Table<EnvelopeAllocation, string>;
  goals!: Table<Goal, string>;
  scheduled_transactions!: Table<ScheduledTransaction, string>;
  rules!: Table<Rule, string>;
  planning_transfers!: Table<PlanningTransfer, string>;

  // Local-only — never synced
  outbox!: Table<OutboxEntry, number>;
  sync_state!: Table<SyncStateRow, string>;
  conflict_log!: Table<ConflictLogEntry, string>;
  ui_prefs!: Table<UiPrefRow, string>;

  constructor(name: string = DB_NAME, indexedDB?: IDBFactory, IDBKeyRange?: typeof globalThis.IDBKeyRange) {
    super(name, indexedDB && IDBKeyRange ? { indexedDB, IDBKeyRange } : undefined);

    // v1 — initial schema (Phase 1).
    //
    // `updated_at` is indexed on every synced table: it drives the pull cursor
    // and the "highest HLC I have seen" lookup on startup.
    this.version(1).stores({
      commodities: 'id, code, updated_at',
      prices: 'id, [commodity+currency+date], commodity, currency, date, updated_at',
      accounts: 'id, parent_id, legacy_id, type, commodity, updated_at',
      transactions: 'id, date_posted, legacy_id, currency, payee_id, updated_at, *tags',
      splits: 'id, transaction_id, account_id, [account_id+transaction_id], updated_at',
      payees: 'id, name, updated_at',

      budgets: 'id, start_date, updated_at',
      budget_amounts:
        'id, budget_id, account_id, [budget_id+account_id+period_index], updated_at',
      envelopes: 'id, sort_order, updated_at',
      envelope_allocations: 'id, envelope_id, period, [envelope_id+period], updated_at',
      goals: 'id, account_id, priority, updated_at',
      scheduled_transactions: 'id, start_date, last_created, updated_at',
      rules: 'id, priority, enabled, updated_at',

      outbox: '++seq, table, row_id, group_id, created_at',
      sync_state: 'key',
      conflict_log: 'id, table, row_id, resolved_at',
      ui_prefs: 'key',
    });

    // v2 — `prices.implausible` (Phase 3).
    //
    // The column is not indexed: IndexedDB cannot use a boolean as a key, and
    // the whole price table is held in memory anyway. Existing rows are
    // backfilled to `false` rather than left `undefined`, so "not flagged" and
    // "predates the guard" never have to be told apart at read time.
    this.version(2)
      .stores({
        prices: 'id, [commodity+currency+date], commodity, currency, date, updated_at',
      })
      .upgrade(async (tx) => {
        await tx
          .table('prices')
          .toCollection()
          .modify((row: { implausible?: boolean }) => {
            if (row.implausible === undefined) row.implausible = false;
          });
      });

    // v3 — `planning_transfers` (Phase 4).
    //
    // Budget amounts and envelope allocations record what the plan *is*; this
    // records what was done to it. Without it, "move €50 from Gifts to Food" is
    // indistinguishable from two unrelated edits a month later, and there is
    // nothing to undo.
    this.version(3).stores({
      planning_transfers: 'id, kind, budget_id, period, from_id, to_id, updated_at',
    });
  }

  /** Typed accessor for a synced table by name. */
  syncedTable(name: SyncedTable): Table<{ id: string }, string> {
    return this.table(name) as unknown as Table<{ id: string }, string>;
  }
}

export const db = new BudgetDb();

/**
 * Create an isolated database instance. Used by tests so each case starts from
 * a clean store without touching the app singleton.
 */
export function createDb(name: string): BudgetDb {
  return new BudgetDb(name);
}

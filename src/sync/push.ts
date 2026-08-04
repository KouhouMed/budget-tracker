/**
 * Push: drain the outbox in order, upsert in batches, ack.
 *
 * Two properties this has to hold:
 *
 * - **Idempotent.** Everything is an upsert keyed on `id`, and outbox entries
 *   are only deleted after the server acknowledged them. Re-sending a batch is
 *   harmless.
 * - **Safe to interrupt.** A crash between upsert and ack leaves the entries in
 *   place, so the next push re-sends them. A crash before the upsert leaves
 *   them untouched. Either way nothing is lost.
 */

import type { OutboxEntry, SyncedTable } from '@/domain/types';
import { db as defaultDb, type BudgetDb } from '@/db/db';
import { createOutboxRepository } from '@/db/repositories/local';
import type { Row, SyncTransport } from './transport';

export const DEFAULT_PUSH_BATCH = 200;

export interface PushOptions {
  database?: BudgetDb;
  batchSize?: number;
  /** Stamped onto every row so RLS accepts it. */
  userId?: string | null;
}

export interface PushResult {
  pushed: number;
  batches: number;
  /** Entries left behind, e.g. because the push was cut short. */
  remaining: number;
}

/**
 * Extend a batch so it never ends mid-group.
 *
 * A transaction and its splits share a `group_id`. Splitting them across two
 * pushes could leave the server holding a transaction without its splits, so
 * the batch grows until the trailing group is complete.
 */
async function completeGroups(
  entries: OutboxEntry[],
  database: BudgetDb,
  batchSize: number,
): Promise<OutboxEntry[]> {
  const last = entries.at(-1);
  if (!last?.group_id) return entries;

  const trailingGroup = last.group_id;
  const seen = new Set(entries.map((e) => e.seq));
  let extra = await database.outbox
    .where('group_id')
    .equals(trailingGroup)
    .toArray();
  extra = extra.filter((e) => !seen.has(e.seq));

  if (extra.length === 0) return entries;
  // Guard against a pathological group larger than the whole batch budget.
  if (entries.length + extra.length > batchSize * 10) return entries;

  return [...entries, ...extra].sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
}

/**
 * Collapse a batch to one row per (table, id), keeping the newest.
 *
 * The outbox is ordered, so the last entry for a row is the current state.
 * Sending both a `put` and a later `delete` for the same id in one upsert would
 * be ambiguous; sending only the delete is exactly right.
 */
function collapse(entries: OutboxEntry[], userId: string | null): Map<SyncedTable, Row[]> {
  const latest = new Map<string, { table: SyncedTable; row: Row }>();

  for (const entry of entries) {
    const row: Row = { ...entry.payload };
    if (userId) row['user_id'] = userId;
    latest.set(`${entry.table}|${entry.row_id}`, { table: entry.table, row });
  }

  const byTable = new Map<SyncedTable, Row[]>();
  for (const { table, row } of latest.values()) {
    const list = byTable.get(table);
    if (list) list.push(row);
    else byTable.set(table, [row]);
  }
  return byTable;
}

/**
 * Tables must be upserted parents-before-children so a foreign key never
 * dangles mid-batch.
 */
const TABLE_ORDER: SyncedTable[] = [
  'commodities',
  'prices',
  'accounts',
  'payees',
  'transactions',
  'splits',
  'budgets',
  'budget_amounts',
  'envelopes',
  'envelope_allocations',
  'goals',
  'scheduled_transactions',
  'rules',
  'planning_transfers',
];

export async function push(
  transport: SyncTransport,
  options: PushOptions = {},
): Promise<PushResult> {
  const { database = defaultDb, batchSize = DEFAULT_PUSH_BATCH, userId = null } = options;
  const outbox = createOutboxRepository(database);

  if (!transport.enabled) {
    return { pushed: 0, batches: 0, remaining: await outbox.count() };
  }

  let pushed = 0;
  let batches = 0;

  for (;;) {
    const peeked = await outbox.peek(batchSize);
    if (peeked.length === 0) break;

    const entries = await completeGroups(peeked, database, batchSize);
    const byTable = collapse(entries, userId);

    for (const table of TABLE_ORDER) {
      const rows = byTable.get(table);
      if (rows && rows.length > 0) await transport.upsert(table, rows);
    }

    // Only now that the server has the rows do the entries go away. An
    // interruption before this line simply means the next push re-sends them.
    await outbox.ack(entries.map((e) => e.seq as number));

    pushed += entries.length;
    batches += 1;
  }

  return { pushed, batches, remaining: await outbox.count() };
}

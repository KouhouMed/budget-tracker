/**
 * Per-device write context: the node id, the HLC clock that stamps every write,
 * and the signed-in user id.
 *
 * All three are process-wide because a single browser tab is a single device.
 * `initContext` must run before any repository write; `stamp()` throws rather
 * than silently issuing an un-ordered timestamp.
 */

import { HlcClock, serialize, type Hlc } from '@/domain/hlc';
import { newNodeId } from '@/domain/id';
import type { HlcString, SyncStateRow } from '@/domain/types';
import { SYNC_STATE_KEY, type BudgetDb } from './db';

let clock: HlcClock | null = null;
let userId = '';

export class ContextError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ContextError';
  }
}

/**
 * Load (or create) this device's `sync_state` row and start the HLC clock,
 * seeded past the highest timestamp the device has already issued so ids stay
 * monotonic across reloads.
 */
export async function initContext(db: BudgetDb): Promise<SyncStateRow> {
  let row = await db.sync_state.get(SYNC_STATE_KEY);

  if (!row) {
    row = {
      key: SYNC_STATE_KEY,
      last_pull_cursor: null,
      node_id: newNodeId(),
      last_push_at: null,
      last_synced_at: null,
    };
    await db.sync_state.put(row);
  }

  const c = new HlcClock(row.node_id);

  // Seed from the highest local stamp so a reload cannot re-issue a timestamp.
  const highest = await highestLocalStamp(db);
  if (highest) c.seed(highest);

  clock = c;
  return row;
}

async function highestLocalStamp(db: BudgetDb): Promise<HlcString | null> {
  let highest: HlcString | null = null;
  const last = await db.outbox.orderBy('seq').last();
  if (last) {
    const candidate = last.payload['updated_at'];
    if (typeof candidate === 'string') highest = candidate;
  }
  // The outbox may be empty after a successful push; fall back to the ledger.
  for (const name of ['transactions', 'accounts', 'splits'] as const) {
    const row = await db.table(name).orderBy('updated_at').last();
    const candidate = (row as { updated_at?: string } | undefined)?.updated_at;
    if (typeof candidate === 'string' && (highest === null || candidate > highest)) {
      highest = candidate;
    }
  }
  return highest;
}

/** The HLC clock for this device. Throws if `initContext` has not run. */
export function getClock(): HlcClock {
  if (!clock) {
    throw new ContextError('write context not initialised — call initContext(db) first');
  }
  return clock;
}

export function getNodeId(): string {
  return getClock().nodeId;
}

/** Issue the next `updated_at` for a local write. */
export function stamp(): HlcString {
  return serialize(getClock().now());
}

/** Merge a remote timestamp into this device's clock. */
export function mergeRemoteStamp(remote: HlcString | Hlc): void {
  getClock().receive(remote);
}

/**
 * The signed-in user id, or `''` when offline-only.
 *
 * Rows are written locally with whatever this holds; push() rewrites `user_id`
 * from the live session before upserting, so a ledger built while signed out
 * still adopts the correct owner the first time it syncs.
 */
export function getUserId(): string {
  return userId;
}

export function setUserId(id: string): void {
  userId = id;
}

/** Test hook — clears the process-wide context. */
export function resetContext(): void {
  clock = null;
  userId = '';
}

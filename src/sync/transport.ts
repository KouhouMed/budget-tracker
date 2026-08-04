/**
 * The narrow interface the sync engine needs from a server.
 *
 * Keeping the engine behind this seam means the push/pull logic is testable
 * against a mock, and that a missing Supabase configuration degrades to a
 * no-op transport instead of a crash — the app is local-first, sync is opt-in.
 */

import type { SyncedTable } from '@/domain/types';

export type Row = Record<string, unknown>;

export interface SyncTransport {
  /** True when this transport can actually reach a server. */
  readonly enabled: boolean;

  /** The signed-in user's id, or `null` when signed out. */
  getUserId(): Promise<string | null>;

  /**
   * Insert-or-update by primary key. Must be idempotent: an interrupted push
   * re-sends the same rows on the next run.
   */
  upsert(table: SyncedTable, rows: Row[]): Promise<void>;

  /**
   * Rows with `updated_at > cursor`, ordered by `updated_at` ascending.
   * A `null` cursor means "everything".
   */
  fetchSince(table: SyncedTable, cursor: string | null, limit: number): Promise<Row[]>;

  /**
   * Every split belonging to the given transactions, regardless of timestamp.
   *
   * A transaction and its splits merge as one unit, so the merge needs the
   * *complete* remote split set — fetching only the changed splits could leave
   * a transaction unbalanced.
   */
  fetchSplitsForTransactions(transactionIds: string[]): Promise<Row[]>;

  /** Subscribe to server-side changes. Returns an unsubscribe function. */
  subscribe(onChange: () => void): () => void;
}

/** The transport used when Supabase is not configured. Everything is a no-op. */
export class NullTransport implements SyncTransport {
  readonly enabled = false;

  async getUserId(): Promise<string | null> {
    return null;
  }

  async upsert(): Promise<void> {
    /* nothing to talk to */
  }

  async fetchSince(): Promise<Row[]> {
    return [];
  }

  async fetchSplitsForTransactions(): Promise<Row[]> {
    return [];
  }

  subscribe(): () => void {
    return () => {};
  }
}

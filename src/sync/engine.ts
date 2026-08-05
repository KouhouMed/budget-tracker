/**
 * The sync engine: orchestration and triggers.
 *
 * Sync never blocks the UI. Every write has already landed in Dexie by the time
 * the engine looks at it; a failure here degrades to "pending" and retries.
 *
 * Triggers: app focus, reconnect, a 60s timer, and a Supabase Realtime change
 * event from another device.
 */

import { db as defaultDb, type BudgetDb } from '@/db/db';
import { setUserId } from '@/db/context';
import { createConflictLogRepository, createOutboxRepository } from '@/db/repositories/local';
import { getSupabase } from './supabase';
import { SupabaseTransport } from './supabase';
import { NullTransport, type SyncTransport } from './transport';
import { push, type PushResult } from './push';
import { pull, type PullResult } from './pull';
import { useSyncStore } from './store';

export const SYNC_INTERVAL_MS = 60_000;

export interface SyncResult {
  push: PushResult;
  pull: PullResult;
}

export interface EngineOptions {
  database?: BudgetDb;
  transport?: SyncTransport;
  intervalMs?: number;
}

function buildTransport(): SyncTransport {
  const client = getSupabase();
  return client ? new SupabaseTransport(client) : new NullTransport();
}

export class SyncEngine {
  private readonly database: BudgetDb;
  private readonly transport: SyncTransport;
  private readonly intervalMs: number;

  private running: Promise<SyncResult> | null = null;
  /** A trigger that fired mid-run means one more run is owed. */
  private queued = false;
  private stopped = false;
  private disposers: Array<() => void> = [];
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(options: EngineOptions = {}) {
    this.database = options.database ?? defaultDb;
    this.transport = options.transport ?? buildTransport();
    this.intervalMs = options.intervalMs ?? SYNC_INTERVAL_MS;
  }

  get enabled(): boolean {
    return this.transport.enabled;
  }

  /** Refresh `pendingCount` and `conflictCount` from the database. */
  async refreshCounts(): Promise<void> {
    const outbox = createOutboxRepository(this.database);
    const conflicts = createConflictLogRepository(this.database);
    useSyncStore.getState().patch({
      pendingCount: await outbox.count(),
      conflictCount: await conflicts.count(),
    });
  }

  /**
   * Push then pull, once. Concurrent calls collapse onto the in-flight run and
   * schedule exactly one follow-up, so a burst of triggers cannot stampede.
   */
  async syncNow(): Promise<SyncResult> {
    if (this.running) {
      this.queued = true;
      return this.running;
    }

    const run = this.runOnce();
    this.running = run;

    try {
      return await run;
    } finally {
      this.running = null;
      if (this.queued) {
        this.queued = false;
        // A follow-up run is fire-and-forget, so its failure must be absorbed
        // here — an unhandled rejection would surface as a crash. The status
        // and error are already recorded in the store. `stopped` keeps a
        // disposed engine from touching a database that is being torn down.
        if (!this.stopped) {
          void this.syncNow().catch(() => {});
        }
      }
    }
  }

  private async runOnce(): Promise<SyncResult> {
    const store = useSyncStore.getState();

    if (!this.transport.enabled) {
      store.patch({ status: 'disabled' });
      return { push: emptyPush(), pull: emptyPull() };
    }

    const userId = await this.transport.getUserId();
    if (!userId) {
      store.patch({ status: 'signed-out' });
      await this.refreshCounts();
      return { push: emptyPush(), pull: emptyPull() };
    }
    setUserId(userId);

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      store.patch({ status: 'offline' });
      await this.refreshCounts();
      return { push: emptyPush(), pull: emptyPull() };
    }

    store.setStatus('syncing');

    // Push first: local work reaches the server before remote work can
    // overwrite it, which keeps last-write-wins from discarding fresh edits.
    //
    // **The pull runs even when the push threw.** One poisoned outbox entry —
    // a row the server keeps rejecting — must never leave this device unable to
    // *receive* data. Push and pull fail independently; only the reporting is
    // shared.
    let pushResult = emptyPush();
    let pushError: unknown = null;
    try {
      pushResult = await push(this.transport, { database: this.database, userId });
    } catch (err) {
      pushError = err;
    }

    let pullResult = emptyPull();
    let pullError: unknown = null;
    try {
      pullResult = await pull(this.transport, { database: this.database });
    } catch (err) {
      pullError = err;
    }

    await this.refreshCounts();

    if (pushError !== null || pullError !== null) {
      // Prefer the push error: when both halves failed it is the upstream cause.
      const failure = pushError !== null ? pushError : pullError;
      const message = failure instanceof Error ? failure.message : String(failure);
      useSyncStore.getState().patch({ status: 'error', error: message });
      throw failure;
    }

    const now = new Date().toISOString();
    useSyncStore.getState().patch({
      status: 'idle',
      error: null,
      lastSyncedAt: now,
    });

    return { push: pushResult, pull: pullResult };
  }

  /** Wire up the triggers. Returns a disposer. */
  start(): () => void {
    this.stop();
    this.stopped = false;

    if (!this.transport.enabled) {
      useSyncStore.getState().patch({ status: 'disabled' });
      return () => {};
    }

    const trigger = (): void => {
      void this.syncNow().catch(() => {
        /* status/error already recorded in the store */
      });
    };

    if (typeof window !== 'undefined') {
      const onFocus = (): void => trigger();
      const onOnline = (): void => trigger();
      const onOffline = (): void => useSyncStore.getState().patch({ status: 'offline' });
      const onVisible = (): void => {
        if (document.visibilityState === 'visible') trigger();
      };

      window.addEventListener('focus', onFocus);
      window.addEventListener('online', onOnline);
      window.addEventListener('offline', onOffline);
      document.addEventListener('visibilitychange', onVisible);

      this.disposers.push(() => {
        window.removeEventListener('focus', onFocus);
        window.removeEventListener('online', onOnline);
        window.removeEventListener('offline', onOffline);
        document.removeEventListener('visibilitychange', onVisible);
      });
    }

    this.timer = setInterval(trigger, this.intervalMs);
    this.disposers.push(this.transport.subscribe(trigger));

    trigger();
    return () => this.stop();
  }

  stop(): void {
    this.stopped = true;
    this.queued = false;
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
    for (const dispose of this.disposers) dispose();
    this.disposers = [];
  }
}

function emptyPush(): PushResult {
  return { pushed: 0, batches: 0, remaining: 0 };
}

function emptyPull(): PullResult {
  return { applied: 0, skipped: 0, conflicts: 0, rejectedUnbalanced: 0, deduped: 0, cursor: null };
}

let engine: SyncEngine | null = null;

/** The process-wide engine. */
export function getSyncEngine(): SyncEngine {
  if (!engine) engine = new SyncEngine();
  return engine;
}

export function startSync(): () => void {
  return getSyncEngine().start();
}

export function syncNow(): Promise<SyncResult> {
  return getSyncEngine().syncNow();
}

/** Test hook — drops the process-wide engine. */
export function resetSyncEngine(): void {
  engine?.stop();
  engine = null;
}

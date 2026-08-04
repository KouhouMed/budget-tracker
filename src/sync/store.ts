/**
 * Sync status, exposed to the UI.
 *
 * Deliberately a small, flat store: the offline indicator and the Settings
 * screen both read it, and neither should have to reason about the engine.
 */

import { create } from 'zustand';

export type SyncStatus =
  /** No Supabase configuration — the app is local-only. */
  | 'disabled'
  /** Configured but nobody is signed in. */
  | 'signed-out'
  | 'idle'
  | 'syncing'
  | 'offline'
  | 'error';

export interface SyncState {
  status: SyncStatus;
  lastSyncedAt: string | null;
  /** Outbox depth — writes waiting to reach the server. */
  pendingCount: number;
  error: string | null;
  userEmail: string | null;
  conflictCount: number;
}

export interface SyncActions {
  setStatus(status: SyncStatus): void;
  setError(error: string | null): void;
  setPendingCount(count: number): void;
  setLastSyncedAt(at: string | null): void;
  setUser(email: string | null): void;
  setConflictCount(count: number): void;
  patch(state: Partial<SyncState>): void;
  reset(): void;
}

const INITIAL: SyncState = {
  status: 'disabled',
  lastSyncedAt: null,
  pendingCount: 0,
  error: null,
  userEmail: null,
  conflictCount: 0,
};

export const useSyncStore = create<SyncState & SyncActions>((set) => ({
  ...INITIAL,

  setStatus: (status) => set({ status, ...(status === 'syncing' ? { error: null } : {}) }),
  setError: (error) => set({ error, status: error ? 'error' : 'idle' }),
  setPendingCount: (pendingCount) => set({ pendingCount }),
  setLastSyncedAt: (lastSyncedAt) => set({ lastSyncedAt }),
  setUser: (userEmail) => set({ userEmail }),
  setConflictCount: (conflictCount) => set({ conflictCount }),
  patch: (state) => set(state),
  reset: () => set(INITIAL),
}));

/** Read the current snapshot outside React. */
export function syncSnapshot(): SyncState {
  return useSyncStore.getState();
}

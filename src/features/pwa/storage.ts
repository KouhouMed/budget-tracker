/**
 * Storage persistence, and saying out loud whether the browser has granted it.
 *
 * IndexedDB is evictable by default. A browser under storage pressure may throw
 * away a "best effort" origin's data without asking, and for a local-first
 * ledger that is not a cache miss — it is the ledger. `navigator.storage
 * .persist()` asks for the "persistent" bucket, which a browser only clears on
 * an explicit user action.
 *
 * Chrome grants it silently to an installed PWA or a site with enough
 * engagement; Firefox prompts; Safari does neither and expires unused origins
 * after seven days. **None of that is under our control**, which is exactly why
 * the outcome is surfaced in Settings rather than requested and forgotten: the
 * user needs to know whether their ledger can vanish, and the honest answer is
 * sometimes "the browser will not promise".
 */

export type PersistenceState =
  /** The browser guarantees the data until the user clears it. */
  | 'persisted'
  /** Evictable under storage pressure. */
  | 'best-effort'
  /** No Storage API — assume evictable. */
  | 'unsupported'
  /** Not asked yet. */
  | 'unknown';

export interface StorageStatus {
  state: PersistenceState;
  /** Bytes in use, when the browser will say. */
  usage: number | null;
  /** Bytes available, when the browser will say. */
  quota: number | null;
}

export const PERSISTENCE_LABELS: Record<PersistenceState, string> = {
  persisted: 'Protected',
  'best-effort': 'Evictable',
  unsupported: 'Unknown to this browser',
  unknown: 'Not checked',
};

export const PERSISTENCE_HINTS: Record<PersistenceState, string> = {
  persisted:
    'The browser has promised not to evict this ledger under storage pressure. Clearing site data still removes it.',
  'best-effort':
    'The browser may delete this ledger if the device runs low on space. Keep a backup, or install the app — an installed PWA is usually granted persistence automatically.',
  unsupported:
    'This browser does not expose the Storage API, so there is no way to know whether the ledger is protected. Keep a backup.',
  unknown: 'Not checked yet.',
};

/** Read the current state without asking for anything. */
export async function readStorageStatus(): Promise<StorageStatus> {
  const storage = typeof navigator === 'undefined' ? undefined : navigator.storage;
  if (!storage?.estimate) {
    return { state: 'unsupported', usage: null, quota: null };
  }

  let state: PersistenceState = 'unknown';
  if (storage.persisted) {
    try {
      state = (await storage.persisted()) ? 'persisted' : 'best-effort';
    } catch {
      state = 'unsupported';
    }
  } else {
    state = 'unsupported';
  }

  try {
    const estimate = await storage.estimate();
    return { state, usage: estimate.usage ?? null, quota: estimate.quota ?? null };
  } catch {
    return { state, usage: null, quota: null };
  }
}

/**
 * Ask for persistence.
 *
 * Safe to call repeatedly: a browser that has already granted it returns true
 * without prompting, and one that will not grant it returns false without
 * prompting either.
 */
export async function requestPersistence(): Promise<StorageStatus> {
  const storage = typeof navigator === 'undefined' ? undefined : navigator.storage;
  if (!storage?.persist) return readStorageStatus();
  try {
    await storage.persist();
  } catch {
    // A rejection is a refusal, and `readStorageStatus` reports it as one.
  }
  return readStorageStatus();
}

/** "12.4 MB of 2.1 GB" — the figure Settings shows. */
export function formatBytes(bytes: number | null): string {
  if (bytes === null) return '—';
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value.toFixed(value < 10 ? 1 : 0)} ${units[unit]}`;
}

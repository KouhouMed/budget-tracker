/**
 * Persisted UI preferences.
 *
 * `ui_prefs` is a local-only Dexie table (never synced), so a laptop's column
 * widths do not travel to the phone where they would be wrong. Reads go through
 * `useLiveQuery`, so two components sharing a key stay in step without a store.
 */

import { useCallback, useMemo } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '@/db/db';

export const PREF_KEYS = {
  accountTreeFilters: 'accounts.filters',
  accountTreeExpanded: 'accounts.expanded',
  registerColumns: 'register.columns',
  registerSort: 'register.sort',
  registerDensity: 'register.density',
  recentAccounts: 'entry.recentAccounts',
  dashboardRange: 'dashboard.range',
  reportFxMode: 'reports.fxMode',
  savedViews: 'filters.savedViews',
  /** ISO timestamp of the last full-ledger backup, or null if never. */
  lastBackupAt: 'backup.lastExportedAt',
  /** Recurring-spend candidates the user has said they know about. */
  dismissedRecurring: 'reports.dismissedRecurring',
  /** When the install prompt was last dismissed, so it does not nag. */
  installPromptDismissedAt: 'pwa.installDismissedAt',
} as const;

/**
 * Read and write one preference key.
 *
 * The value is `undefined` until the first read resolves — callers get
 * `fallback` in the meantime, so nothing has to render a spinner for a column
 * width.
 */
export function useUiPref<T>(key: string, fallback: T): [T, (value: T) => void] {
  const stored = useLiveQuery(() => db.ui_prefs.get(key), [key]);

  const value = useMemo<T>(
    () => (stored === undefined ? fallback : (stored.value as T)),
    // `fallback` is usually an inline literal; depending on it would rewrite the
    // value on every render. The key is what identifies the preference.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [stored, key],
  );

  const set = useCallback(
    (next: T) => {
      void db.ui_prefs.put({ key, value: next });
    },
    [key],
  );

  return [value, set];
}

/** Push `value` to the front of a bounded most-recently-used list. */
export function touchRecent(list: readonly string[], value: string, limit = 12): string[] {
  return [value, ...list.filter((v) => v !== value)].slice(0, limit);
}

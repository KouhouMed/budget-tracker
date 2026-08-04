/**
 * Saved views: a named filter set, persisted in `ui_prefs`.
 *
 * Local-only, like every other UI preference — a laptop's saved views do not
 * travel to the phone, where the account ids they name would still resolve but
 * the reason for saving them usually would not.
 */

import { useCallback, useMemo } from 'react';
import { uuidv7 } from '@/domain/id';
import { cloneFilter, normalizeSavedView, type Filter, type SavedView } from '@/domain/filter';
import { useUiPref, PREF_KEYS } from '@/ui';

export interface SavedViewsApi {
  views: SavedView[];
  pinned: SavedView[];
  save(name: string, filter: Filter): SavedView;
  rename(id: string, name: string): void;
  remove(id: string): void;
  togglePin(id: string): void;
}

export function useSavedViews(): SavedViewsApi {
  const [stored, setStored] = useUiPref<unknown[]>(PREF_KEYS.savedViews, []);

  // Stored rows may predate a filter field; normalising on read is what keeps an
  // old view from producing a half-built filter that then throws downstream.
  const views = useMemo(
    () =>
      (Array.isArray(stored) ? stored : [])
        .map(normalizeSavedView)
        .filter((v): v is SavedView => v !== null),
    [stored],
  );

  const write = useCallback((next: SavedView[]) => setStored(next), [setStored]);

  const save = useCallback(
    (name: string, filter: Filter): SavedView => {
      const view: SavedView = {
        id: uuidv7(),
        name: name.trim() || 'Untitled view',
        filter: cloneFilter(filter),
        pinned: true,
        created_at: new Date().toISOString(),
      };
      write([...views, view]);
      return view;
    },
    [views, write],
  );

  const rename = useCallback(
    (id: string, name: string) => {
      write(views.map((v) => (v.id === id ? { ...v, name: name.trim() || v.name } : v)));
    },
    [views, write],
  );

  const remove = useCallback(
    (id: string) => {
      write(views.filter((v) => v.id !== id));
    },
    [views, write],
  );

  const togglePin = useCallback(
    (id: string) => {
      write(views.map((v) => (v.id === id ? { ...v, pinned: !v.pinned } : v)));
    },
    [views, write],
  );

  return {
    views,
    pinned: views.filter((v) => v.pinned),
    save,
    rename,
    remove,
    togglePin,
  };
}

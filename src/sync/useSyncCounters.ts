/**
 * Keep the sync store's counters in step with the database.
 *
 * The engine refreshes these after each run, but writes happen constantly
 * without a sync — an import queues thousands of rows in one go. Watching the
 * tables with a live query means "pending" is never stale, whatever wrote last.
 */

import { useEffect } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '@/db/db';
import { useSyncStore } from './store';

export function useSyncCounters(): void {
  const pendingCount = useLiveQuery(() => db.outbox.count(), [], 0);
  const conflictCount = useLiveQuery(() => db.conflict_log.count(), [], 0);

  useEffect(() => {
    useSyncStore.getState().patch({ pendingCount, conflictCount });
  }, [pendingCount, conflictCount]);
}

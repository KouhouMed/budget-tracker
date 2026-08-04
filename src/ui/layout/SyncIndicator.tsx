import { useCallback, useEffect, useState } from 'react';
import { Check, CloudOff, LogIn, RefreshCw, TriangleAlert, WifiOff } from 'lucide-react';
import { useSyncStore, type SyncStatus } from '@/sync/store';
import { cn } from '../cn';

const LABELS: Record<SyncStatus, string> = {
  disabled: 'Local only',
  'signed-out': 'Signed out',
  idle: 'Synced',
  syncing: 'Syncing…',
  offline: 'Offline',
  error: 'Sync error',
};

const ICONS: Record<SyncStatus, typeof Check> = {
  disabled: CloudOff,
  'signed-out': LogIn,
  idle: Check,
  syncing: RefreshCw,
  offline: WifiOff,
  error: TriangleAlert,
};

const TONES: Record<SyncStatus, string> = {
  disabled: 'text-faint',
  'signed-out': 'text-muted',
  idle: 'text-positive',
  syncing: 'text-accent',
  offline: 'text-warning',
  error: 'text-negative',
};

function relativeTime(iso: string | null): string | null {
  if (!iso) return null;
  const seconds = Math.round((Date.now() - Date.parse(iso)) / 1000);
  if (!Number.isFinite(seconds)) return null;
  if (seconds < 60) return 'just now';
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)}h ago`;
  return `${Math.floor(seconds / 86_400)}d ago`;
}

/**
 * Is the browser online?
 *
 * Tracked separately from the sync status because they are different facts.
 * With sync unconfigured the engine sits in `disabled` forever and would never
 * report `offline` — but "you are offline" is still true, still worth showing,
 * and still the reassurance a local-first app owes: what you type is landing on
 * disk either way.
 */
function useOnline(): boolean {
  const [online, setOnline] = useState(() =>
    typeof navigator === 'undefined' ? true : navigator.onLine,
  );
  useEffect(() => {
    const update = (): void => setOnline(navigator.onLine);
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
    };
  }, []);
  return online;
}

/**
 * Offline indicator + sync status. Always visible, because "did my money data
 * actually save" should never be a question the user has to go looking for.
 *
 * It becomes a button when there is something it can do: the status and the way
 * to act on it are the same thing, and burying "sync now" two screens away
 * makes a stuck pending count feel like a fault rather than something the user
 * can push.
 */
export function SyncIndicator({ className }: { className?: string }) {
  const status = useSyncStore((s) => s.status);
  const pendingCount = useSyncStore((s) => s.pendingCount);
  const lastSyncedAt = useSyncStore((s) => s.lastSyncedAt);
  const online = useOnline();
  const [busy, setBusy] = useState(false);

  const effective: SyncStatus = !online && status !== 'syncing' ? 'offline' : status;
  const Icon = ICONS[effective];
  const synced = relativeTime(lastSyncedAt);

  const detail =
    pendingCount > 0 ? `${pendingCount} pending` : effective === 'idle' && synced ? synced : null;

  const actionable = status !== 'disabled' && status !== 'signed-out' && online;

  const syncNow = useCallback(async () => {
    setBusy(true);
    try {
      // Imported on demand: the engine drags in the Supabase client, and this
      // press is the first moment it is genuinely needed.
      const { getSyncEngine } = await import('@/sync/engine');
      await getSyncEngine().syncNow();
    } catch {
      // The store already carries the error, and the indicator shows it.
    } finally {
      setBusy(false);
    }
  }, []);

  const title =
    effective === 'offline'
      ? `Offline${pendingCount > 0 ? ` — ${pendingCount} writes waiting` : ''}. Everything you enter is saved on this device.`
      : status === 'disabled'
        ? 'Sync is not configured. Everything is saved on this device.'
        : detail
          ? `${LABELS[effective]} — ${detail}. Press to sync now.`
          : LABELS[effective];

  const body = (
    <>
      <Icon
        className={cn(
          'size-3.5 shrink-0',
          TONES[effective],
          (effective === 'syncing' || busy) && 'animate-spin',
        )}
        aria-hidden
      />
      <span className="truncate text-muted">{LABELS[effective]}</span>
      {detail ? <span className="tabular shrink-0 text-faint">· {detail}</span> : null}
    </>
  );

  if (!actionable) {
    return (
      <div
        className={cn('flex items-center gap-2 text-xs', className)}
        title={title}
        role="status"
        aria-live="polite"
      >
        {body}
      </div>
    );
  }

  return (
    <button
      type="button"
      onClick={() => void syncNow()}
      disabled={busy}
      title={title}
      aria-label={title}
      className={cn(
        'flex items-center gap-2 rounded-md px-1 py-0.5 text-xs transition-colors',
        'hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
        className,
      )}
    >
      {body}
    </button>
  );
}

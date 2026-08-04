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
 * Offline indicator + sync status. Always visible, because "did my money data
 * actually save" should never be a question the user has to go looking for.
 */
export function SyncIndicator({ className }: { className?: string }) {
  const status = useSyncStore((s) => s.status);
  const pendingCount = useSyncStore((s) => s.pendingCount);
  const lastSyncedAt = useSyncStore((s) => s.lastSyncedAt);

  const Icon = ICONS[status];
  const synced = relativeTime(lastSyncedAt);

  const detail =
    pendingCount > 0
      ? `${pendingCount} pending`
      : status === 'idle' && synced
        ? synced
        : null;

  return (
    <div
      className={cn('flex items-center gap-2 text-xs', className)}
      title={
        status === 'disabled'
          ? 'Sync is not configured. Everything is saved on this device.'
          : detail
            ? `${LABELS[status]} — ${detail}`
            : LABELS[status]
      }
    >
      <Icon className={cn('size-3.5 shrink-0', TONES[status], status === 'syncing' && 'animate-spin')} />
      <span className="truncate text-muted">{LABELS[status]}</span>
      {detail ? <span className="tabular shrink-0 text-faint">· {detail}</span> : null}
    </div>
  );
}

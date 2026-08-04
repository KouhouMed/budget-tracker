/**
 * Settings → Offline and storage.
 *
 * Three questions this panel exists to answer, because the honest answer to
 * each is "it depends on your browser" and the user is entitled to know which
 * way it went:
 *
 * - Can the browser delete my ledger?
 * - Is the app actually available offline?
 * - Can I install it?
 */

import { useCallback, useEffect, useState } from 'react';
import { Download, HardDrive, RefreshCw, ShieldCheck, WifiOff } from 'lucide-react';

import { PREF_KEYS, useUiPref } from '@/ui/prefs';
import { Badge, Button, Card, CardBody, CardHeader, useToast } from '@/ui';
import {
  PERSISTENCE_HINTS,
  PERSISTENCE_LABELS,
  formatBytes,
  readStorageStatus,
  requestPersistence,
  type StorageStatus,
} from './storage';
import { installAvailable, isSnoozed, isStandalone, onInstallAvailability, promptInstall } from './install';

const TONE = {
  persisted: 'positive',
  'best-effort': 'warning',
  unsupported: 'neutral',
  unknown: 'neutral',
} as const;

export function StoragePanel() {
  const toast = useToast();
  const [status, setStatus] = useState<StorageStatus>({
    state: 'unknown',
    usage: null,
    quota: null,
  });
  const [busy, setBusy] = useState(false);
  const [canInstall, setCanInstall] = useState(installAvailable());
  const [dismissedAt, setDismissedAt] = useUiPref<string | null>(
    PREF_KEYS.installPromptDismissedAt,
    null,
  );
  const [serviceWorker, setServiceWorker] = useState<'checking' | 'ready' | 'none'>('checking');

  useEffect(() => {
    void readStorageStatus().then(setStatus);
    return onInstallAvailability(setCanInstall);
  }, []);

  useEffect(() => {
    if (!('serviceWorker' in navigator)) {
      setServiceWorker('none');
      return;
    }
    // A registration with an active worker is the only state in which a cold
    // start with no network actually serves the app. "Registered" is not
    // enough — an installing worker has not taken control yet.
    void navigator.serviceWorker
      .getRegistration()
      .then((registration) => setServiceWorker(registration?.active ? 'ready' : 'none'))
      .catch(() => setServiceWorker('none'));
  }, []);

  const ask = useCallback(async () => {
    setBusy(true);
    const next = await requestPersistence();
    setStatus(next);
    setBusy(false);
    if (next.state === 'persisted') {
      toast.success('Storage protected', 'The browser will not evict this ledger.');
    } else {
      toast.toast({
        title: 'The browser did not grant it',
        description:
          'Chrome grants persistence to installed apps and to sites you use often; Safari does not grant it at all. Keep a backup.',
        tone: 'warning',
      });
    }
  }, [toast]);

  const install = useCallback(async () => {
    const outcome = await promptInstall();
    if (outcome === 'accepted') {
      toast.success('Installing', 'The app will open in its own window.');
    } else if (outcome === 'dismissed') {
      setDismissedAt(new Date().toISOString());
    }
  }, [setDismissedAt, toast]);

  const share = status.usage !== null && status.quota ? status.usage / status.quota : null;

  return (
    <Card>
      <CardHeader
        title="Offline and storage"
        description="This app runs entirely from your device. These are the two things that decide whether it keeps working when the network — or the browser — is not cooperating."
      />
      <CardBody className="space-y-5">
        <div className="grid gap-4 sm:grid-cols-2">
          <section className="rounded-[var(--radius-card)] border border-border p-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="flex items-center gap-1.5 text-sm font-medium">
                <ShieldCheck className="size-4 text-muted" aria-hidden />
                Eviction
              </h3>
              <Badge tone={TONE[status.state]} dot>
                {PERSISTENCE_LABELS[status.state]}
              </Badge>
            </div>
            <p className="mt-2 text-sm text-muted">{PERSISTENCE_HINTS[status.state]}</p>
            {status.state !== 'persisted' ? (
              <Button className="mt-3" size="sm" variant="secondary" loading={busy} onClick={() => void ask()}>
                <ShieldCheck aria-hidden />
                Ask the browser to protect it
              </Button>
            ) : null}
          </section>

          <section className="rounded-[var(--radius-card)] border border-border p-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="flex items-center gap-1.5 text-sm font-medium">
                <WifiOff className="size-4 text-muted" aria-hidden />
                Offline
              </h3>
              <Badge tone={serviceWorker === 'ready' ? 'positive' : 'warning'} dot>
                {serviceWorker === 'ready'
                  ? 'Ready'
                  : serviceWorker === 'checking'
                    ? 'Checking'
                    : 'Not active'}
              </Badge>
            </div>
            <p className="mt-2 text-sm text-muted">
              {serviceWorker === 'ready'
                ? 'The app shell is cached and a service worker is in control, so a cold start with no network loads from disk.'
                : 'No active service worker. The app still works while this tab is open, but a reload with no network will fail. In development this is expected — the worker only registers in a production build.'}
            </p>
          </section>
        </div>

        <section className="rounded-[var(--radius-card)] border border-border p-3">
          <h3 className="flex items-center gap-1.5 text-sm font-medium">
            <HardDrive className="size-4 text-muted" aria-hidden />
            Space used
          </h3>
          <p className="tabular mt-2 text-sm">
            {formatBytes(status.usage)} of {formatBytes(status.quota)}
            {share !== null ? (
              <span className="text-faint"> · {(share * 100).toFixed(share < 0.01 ? 2 : 1)}%</span>
            ) : null}
          </p>
          {share !== null ? (
            <div
              className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-surface-2"
              role="meter"
              aria-valuenow={Math.round(share * 100)}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-label="Share of the storage quota used"
            >
              <div className="h-full rounded-full bg-accent" style={{ width: `${Math.max(share * 100, 0.5)}%` }} />
            </div>
          ) : null}
          <Button
            className="mt-3"
            size="sm"
            variant="ghost"
            onClick={() => void readStorageStatus().then(setStatus)}
          >
            <RefreshCw aria-hidden />
            Refresh
          </Button>
        </section>

        {canInstall && !isStandalone() ? (
          <section className="flex flex-wrap items-center gap-3 rounded-[var(--radius-card)] border border-accent bg-accent-soft/40 p-3">
            <Download className="size-4 shrink-0 text-accent" aria-hidden />
            <p className="min-w-0 flex-1 text-sm">
              Install this as an app. It gets its own window, its own icon, and — on Chrome —
              storage persistence without asking.
            </p>
            <Button size="sm" onClick={() => void install()}>
              Install
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setDismissedAt(new Date().toISOString())}
            >
              Not now
            </Button>
          </section>
        ) : null}

        {isStandalone() ? (
          <p className="text-xs text-faint">Running as an installed app.</p>
        ) : dismissedAt && isSnoozed(dismissedAt) ? (
          <p className="text-xs text-faint">
            Install prompt hidden until {new Date(Date.parse(dismissedAt) + 30 * 86_400_000).toLocaleDateString()}.{' '}
            <button
              type="button"
              className="underline hover:text-muted"
              onClick={() => setDismissedAt(null)}
            >
              Show it again
            </button>
          </p>
        ) : null}
      </CardBody>
    </Card>
  );
}

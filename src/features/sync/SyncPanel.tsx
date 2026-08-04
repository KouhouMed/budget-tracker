/**
 * Settings → Sync. Status, sign in / out, pending count, manual sync.
 *
 * When Supabase is not configured this stays visible and explains what to do,
 * rather than hiding — a blank settings screen would read as a bug.
 */

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { RefreshCw } from 'lucide-react';
import { getConfigProblem, isSyncConfigured } from '@/sync/supabase';
import { getSyncEngine } from '@/sync/engine';
import { signInWithPassword, signOut, signUpWithPassword } from '@/sync/auth';
import { useSyncStore } from '@/sync/store';
import { Badge, Button, Card, CardBody, CardFooter, CardHeader, Input, useToast } from '@/ui';

const STATUS_TONE = {
  disabled: 'neutral',
  'signed-out': 'neutral',
  idle: 'positive',
  syncing: 'accent',
  offline: 'warning',
  error: 'negative',
} as const;

const STATUS_LABEL = {
  disabled: 'Not configured',
  'signed-out': 'Signed out',
  idle: 'Synced',
  syncing: 'Syncing',
  offline: 'Offline',
  error: 'Error',
} as const;

export function SyncPanel() {
  const configured = isSyncConfigured();
  const configProblem = getConfigProblem();
  const toast = useToast();

  const status = useSyncStore((s) => s.status);
  const pendingCount = useSyncStore((s) => s.pendingCount);
  const conflictCount = useSyncStore((s) => s.conflictCount);
  const lastSyncedAt = useSyncStore((s) => s.lastSyncedAt);
  const error = useSyncStore((s) => s.error);
  const userEmail = useSyncStore((s) => s.userEmail);

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);

  // Keep the pending count honest even when nothing triggers a sync.
  useEffect(() => {
    void getSyncEngine().refreshCounts();
  }, []);

  const handleSignIn = useCallback(
    async (event: FormEvent) => {
      event.preventDefault();
      setBusy(true);
      const result = await signInWithPassword(email, password);
      setBusy(false);

      if (!result.ok) {
        toast.error('Could not sign in', result.error ?? undefined);
        return;
      }
      setPassword('');
      toast.success('Signed in', 'Syncing your ledger now.');
      void getSyncEngine().syncNow().catch(() => {});
    },
    [email, password, toast],
  );

  const handleSignUp = useCallback(async () => {
    setBusy(true);
    const result = await signUpWithPassword(email, password);
    setBusy(false);
    if (!result.ok) toast.error('Could not create the account', result.error ?? undefined);
    else toast.success('Account created', 'Check your inbox if confirmation is enabled.');
  }, [email, password, toast]);

  const handleSignOut = useCallback(async () => {
    setBusy(true);
    const result = await signOut();
    setBusy(false);
    if (!result.ok) toast.error('Could not sign out', result.error ?? undefined);
    // Local data is untouched — signing out only stops syncing.
    else toast.success('Signed out', 'Your ledger stays on this device.');
  }, [toast]);

  const handleSyncNow = useCallback(async () => {
    setBusy(true);
    try {
      await getSyncEngine().syncNow();
      toast.success('Sync complete');
    } catch (err) {
      toast.error('Sync failed', err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }, [toast]);

  return (
    <Card>
      <CardHeader
        title="Sync"
        description="Optional. Everything works offline; sync mirrors the same ledger to your other devices."
        actions={<Badge tone={STATUS_TONE[status]} dot>{STATUS_LABEL[status]}</Badge>}
      />

      <CardBody className="space-y-5">
        <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          <div>
            <dt className="text-xs font-medium tracking-wide text-muted uppercase">Pending</dt>
            <dd className="tabular mt-1 text-lg font-semibold">{pendingCount}</dd>
          </div>
          <div>
            <dt className="text-xs font-medium tracking-wide text-muted uppercase">Conflicts</dt>
            <dd className="tabular mt-1 text-lg font-semibold">{conflictCount}</dd>
          </div>
          <div className="col-span-2">
            <dt className="text-xs font-medium tracking-wide text-muted uppercase">Last synced</dt>
            <dd className="mt-1 text-sm">
              {lastSyncedAt ? new Date(lastSyncedAt).toLocaleString() : 'Never'}
            </dd>
          </div>
        </dl>

        {error ? (
          <div className="rounded-[var(--radius-card)] border border-negative bg-negative-soft px-4 py-3">
            <p className="text-sm break-words text-negative">{error}</p>
          </div>
        ) : null}

        {configProblem ? (
          <div className="rounded-[var(--radius-card)] border border-negative bg-negative-soft px-4 py-3 text-sm">
            <p className="font-medium text-negative">
              {configProblem.code === 'secret-key' || configProblem.code === 'service-role-key'
                ? 'Wrong key — revoke it now'
                : 'Sync is misconfigured'}
            </p>
            <p className="mt-1 break-words text-negative">{configProblem.message}</p>
            {configProblem.code === 'secret-key' || configProblem.code === 'service-role-key' ? (
              <ol className="mt-2 list-decimal space-y-1 pl-5 text-negative">
                <li>
                  Supabase dashboard → <strong>Project Settings → API Keys</strong> → revoke the
                  secret key you pasted. Anyone holding it can read and write your whole database.
                </li>
                <li>
                  Copy the <strong>publishable</strong> key instead — it starts{' '}
                  <code className="rounded bg-surface px-1 py-0.5 text-xs">sb_publishable_</code>.
                </li>
                <li>
                  Put it in{' '}
                  <code className="rounded bg-surface px-1 py-0.5 text-xs">.env.local</code> and
                  restart the dev server.
                </li>
              </ol>
            ) : null}
          </div>
        ) : null}

        {!configured && !configProblem ? (
          <div className="rounded-[var(--radius-card)] border border-border bg-surface-2 px-4 py-3 text-sm">
            <p className="font-medium text-text">Sync is not configured</p>
            <p className="mt-1 text-muted">
              Add <code className="rounded bg-surface px-1 py-0.5 text-xs">VITE_SUPABASE_URL</code> and{' '}
              <code className="rounded bg-surface px-1 py-0.5 text-xs">VITE_SUPABASE_ANON_KEY</code> to{' '}
              <code className="rounded bg-surface px-1 py-0.5 text-xs">.env.local</code>, then restart the
              dev server. Step-by-step instructions are in{' '}
              <code className="rounded bg-surface px-1 py-0.5 text-xs">supabase/README.md</code>.
            </p>
            <p className="mt-2 text-muted">
              Until then everything is saved locally and nothing is lost — your writes queue in the
              outbox and go up the first time you connect.
            </p>
          </div>
        ) : userEmail ? (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-card)] border border-border bg-surface-2 px-4 py-3">
            <div>
              <p className="text-sm font-medium text-text">{userEmail}</p>
              <p className="text-xs text-muted">Signed in</p>
            </div>
            <Button variant="outline" size="sm" onClick={() => void handleSignOut()} disabled={busy}>
              Sign out
            </Button>
          </div>
        ) : (
          <form className="space-y-3" onSubmit={(e) => void handleSignIn(e)}>
            <Input
              type="email"
              label="Email"
              autoComplete="username"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
            <Input
              type="password"
              label="Password"
              autoComplete="current-password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
            <div className="flex flex-wrap gap-2 pt-1">
              <Button type="submit" loading={busy}>
                Sign in
              </Button>
              <Button type="button" variant="ghost" onClick={() => void handleSignUp()} disabled={busy}>
                Create account
              </Button>
            </div>
          </form>
        )}
      </CardBody>

      {configured ? (
        <CardFooter>
          <Button variant="outline" size="sm" onClick={() => void handleSyncNow()} disabled={busy}>
            <RefreshCw />
            Sync now
          </Button>
        </CardFooter>
      ) : null}
    </Card>
  );
}

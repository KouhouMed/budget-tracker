import { lazy, useEffect, useState } from 'react';
import { BrowserRouter, Route, Routes } from 'react-router';
import { Loader2, TriangleAlert } from 'lucide-react';

import { initDb } from '@/db';
import { AppLayout, ThemeProvider, ToastProvider } from '@/ui';
import { LedgerProvider } from '@/features/ledger/LedgerContext';
import { NotFound } from '@/routes/NotFound';

/**
 * Routes are code-split.
 *
 * The dashboard is the landing route, so it is the one that decides the app's
 * first-paint cost — it stays deliberately thin, with Recharts split out again
 * behind its own `Suspense` boundary inside it. Everything else (the register,
 * the account tree, the importer, Supabase) only downloads when the user
 * actually goes there.
 */
const Dashboard = lazy(() => import('@/routes/Dashboard'));
const Accounts = lazy(() => import('@/routes/Accounts'));
const Transactions = lazy(() =>
  import('@/routes/Transactions').then((m) => ({ default: m.Transactions })),
);
const AccountRegister = lazy(() =>
  import('@/routes/Transactions').then((m) => ({ default: m.AccountRegister })),
);
const Reports = lazy(() => import('@/routes/Reports'));
const Budgets = lazy(() => import('@/routes/Planning').then((m) => ({ default: m.BudgetsRoute })));
const Envelopes = lazy(() => import('@/routes/Planning').then((m) => ({ default: m.EnvelopesRoute })));
const Goals = lazy(() => import('@/routes/Planning').then((m) => ({ default: m.GoalsRoute })));
const Scheduled = lazy(() =>
  import('@/routes/Planning').then((m) => ({ default: m.ScheduledRoute })),
);
const Settings = lazy(() => import('@/routes/Settings').then((m) => ({ default: m.Settings })));

type BootState = { phase: 'loading' } | { phase: 'ready' } | { phase: 'failed'; error: string };

/**
 * Are the Supabase env vars present?
 *
 * Read here rather than through `sync/supabase.ts` so the check itself does not
 * drag in the client it is deciding whether to load.
 */
function syncConfigured(): boolean {
  const env = import.meta.env as Record<string, string | undefined>;
  return Boolean(env['VITE_SUPABASE_URL']?.trim() && env['VITE_SUPABASE_ANON_KEY']?.trim());
}

/**
 * Resolve once the browser is idle, or after 2s, whichever comes first.
 *
 * The timeout matters: a tab that never goes idle must still sync, and Safari
 * has no `requestIdleCallback` at all.
 */
function whenIdle(timeout = 2000): Promise<void> {
  return new Promise((resolve) => {
    const idle = (globalThis as { requestIdleCallback?: typeof requestIdleCallback })
      .requestIdleCallback;
    if (typeof idle === 'function') idle(() => resolve(), { timeout });
    else setTimeout(resolve, 200);
  });
}

export function App() {
  const [boot, setBoot] = useState<BootState>({ phase: 'loading' });

  useEffect(() => {
    let disposeSync: (() => void) | undefined;
    let disposeAuth: (() => void) | undefined;
    let cancelled = false;

    const start = async (): Promise<void> => {
      try {
        // Nothing may read or write before the HLC write context exists.
        await initDb();
        if (cancelled) return;
        setBoot({ phase: 'ready' });

        // Ask the browser not to evict the ledger under storage pressure.
        if (navigator.storage?.persist) {
          void navigator.storage.persist().catch(() => {});
        }

        // An unconfigured build is local-only, and a local-only app has no
        // reason to download a Supabase client at all — the engine would
        // construct a NullTransport and do nothing with it. The store already
        // starts in the `disabled` state that describes exactly this.
        if (!syncConfigured()) return;

        // Sync is a background concern, and the Supabase client is the single
        // heaviest dependency in the app. Importing it dynamically keeps it out
        // of the first-paint bundle; waiting for idle keeps its download and
        // parse from competing with the route the user is actually looking at.
        await whenIdle();
        if (cancelled) return;

        const [{ startSync }, { watchAuth }] = await Promise.all([
          import('@/sync/engine'),
          import('@/sync/auth'),
        ]);
        if (cancelled) return;
        disposeAuth = watchAuth();
        disposeSync = startSync();
      } catch (err) {
        if (cancelled) return;
        setBoot({ phase: 'failed', error: err instanceof Error ? err.message : String(err) });
      }
    };

    void start();

    return () => {
      cancelled = true;
      disposeSync?.();
      disposeAuth?.();
    };
  }, []);

  if (boot.phase === 'loading') {
    return (
      <ThemeProvider>
        <div className="flex min-h-dvh items-center justify-center">
          <Loader2 className="size-5 animate-spin text-muted" aria-label="Loading" />
        </div>
      </ThemeProvider>
    );
  }

  if (boot.phase === 'failed') {
    return (
      <ThemeProvider>
        <div className="flex min-h-dvh items-center justify-center p-6">
          <div className="max-w-md rounded-[var(--radius-card)] border border-negative bg-negative-soft p-5">
            <div className="flex items-center gap-2 text-negative">
              <TriangleAlert className="size-4" />
              <p className="text-sm font-semibold">The local database would not open</p>
            </div>
            <p className="mt-2 text-sm break-words text-text">{boot.error}</p>
            <p className="mt-3 text-sm text-muted">
              This usually means private browsing, or another tab holding an older version of the
              database. Close other tabs and reload.
            </p>
          </div>
        </div>
      </ThemeProvider>
    );
  }

  return (
    <ThemeProvider>
      <ToastProvider>
        <LedgerProvider>
          <BrowserRouter>
            <Routes>
              <Route element={<AppLayout />}>
                <Route index element={<Dashboard />} />
                <Route path="accounts" element={<Accounts />} />
                <Route path="accounts/:accountId" element={<AccountRegister />} />
                <Route path="transactions" element={<Transactions />} />
                <Route path="reports" element={<Reports />} />
                <Route path="reports/:slug" element={<Reports />} />
                <Route path="budgets" element={<Budgets />} />
                <Route path="envelopes" element={<Envelopes />} />
                <Route path="goals" element={<Goals />} />
                <Route path="scheduled" element={<Scheduled />} />
                <Route path="settings" element={<Settings />} />
                <Route path="*" element={<NotFound />} />
              </Route>
            </Routes>
          </BrowserRouter>
        </LedgerProvider>
      </ToastProvider>
    </ThemeProvider>
  );
}

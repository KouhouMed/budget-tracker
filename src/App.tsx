import { useEffect, useState } from 'react';
import { BrowserRouter, Route, Routes } from 'react-router';
import { Loader2, TriangleAlert } from 'lucide-react';

import { initDb } from '@/db';
import { startSync } from '@/sync/engine';
import { watchAuth } from '@/sync/auth';
import { AppLayout, ThemeProvider, ToastProvider } from '@/ui';
import { Dashboard } from '@/routes/Dashboard';
import { Accounts, Budgets, Reports, Transactions } from '@/routes/Placeholders';
import { Settings } from '@/routes/Settings';
import { NotFound } from '@/routes/NotFound';

type BootState = { phase: 'loading' } | { phase: 'ready' } | { phase: 'failed'; error: string };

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

        // Both are no-ops when Supabase is not configured.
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
        <BrowserRouter>
          <Routes>
            <Route element={<AppLayout />}>
              <Route index element={<Dashboard />} />
              <Route path="accounts" element={<Accounts />} />
              <Route path="transactions" element={<Transactions />} />
              <Route path="reports" element={<Reports />} />
              <Route path="budgets" element={<Budgets />} />
              <Route path="settings" element={<Settings />} />
              <Route path="*" element={<NotFound />} />
            </Route>
          </Routes>
        </BrowserRouter>
      </ToastProvider>
    </ThemeProvider>
  );
}

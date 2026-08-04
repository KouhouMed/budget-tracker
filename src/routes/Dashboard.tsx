import { useLiveQuery } from 'dexie-react-hooks';
import { LayoutDashboard } from 'lucide-react';
import { Link } from 'react-router';
import { db } from '@/db/db';
import { Button, EmptyState, PageHeader, Stat } from '@/ui';

/**
 * Placeholder for Phase 2. It shows real counts rather than mock data, so it is
 * honest about whether the ledger is actually populated.
 */
export function Dashboard() {
  const counts = useLiveQuery(async () => {
    const [accounts, transactions, splits, commodities] = await Promise.all([
      db.accounts.filter((a) => a.deleted_at === null).count(),
      db.transactions.filter((t) => t.deleted_at === null).count(),
      db.splits.filter((s) => s.deleted_at === null).count(),
      db.commodities.filter((c) => c.deleted_at === null).count(),
    ]);
    return { accounts, transactions, splits, commodities };
  }, []);

  const isEmpty = counts !== undefined && counts.transactions === 0;

  return (
    <>
      <PageHeader
        title="Dashboard"
        description="Net worth, cash flow and budget status land here in Phase 2."
      />

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Accounts" value={counts?.accounts ?? '—'} />
        <Stat label="Transactions" value={counts?.transactions ?? '—'} />
        <Stat label="Splits" value={counts?.splits ?? '—'} />
        <Stat label="Commodities" value={counts?.commodities ?? '—'} />
      </div>

      {isEmpty ? (
        <EmptyState
          className="mt-6"
          icon={<LayoutDashboard />}
          title="No transactions yet"
          description="Import your GnuCash files to populate the ledger. Everything stays on this device unless you turn on sync."
          action={
            <Button asChild>
              <Link to="/settings">Go to import</Link>
            </Button>
          }
        />
      ) : null}
    </>
  );
}

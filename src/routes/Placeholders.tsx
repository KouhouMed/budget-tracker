/**
 * Phase 1 route stubs.
 *
 * Each one names the phase that fills it in, so an empty screen reads as
 * "not built yet" rather than "broken".
 */

import { ArrowLeftRight, BarChart3, PiggyBank, Wallet } from 'lucide-react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '@/db/db';
import { EmptyState, PageHeader } from '@/ui';

export function Accounts() {
  const count = useLiveQuery(() => db.accounts.filter((a) => a.deleted_at === null).count(), []);

  return (
    <>
      <PageHeader
        title="Accounts"
        description="The account tree, balances and register live here."
      />
      <EmptyState
        icon={<Wallet />}
        title="Coming in Phase 2"
        description={
          count
            ? `${count} accounts are already in the local database, waiting for the tree view.`
            : 'Import a GnuCash file first, then this becomes the account tree.'
        }
      />
    </>
  );
}

export function Transactions() {
  const count = useLiveQuery(() => db.transactions.filter((t) => t.deleted_at === null).count(), []);

  return (
    <>
      <PageHeader
        title="Transactions"
        description="A virtualised register with inline editing and bulk actions."
      />
      <EmptyState
        icon={<ArrowLeftRight />}
        title="Coming in Phase 2"
        description={
          count
            ? `${count} transactions are stored locally and balanced. The register renders them next.`
            : 'Nothing imported yet.'
        }
      />
    </>
  );
}

export function Reports() {
  return (
    <>
      <PageHeader
        title="Reports"
        description="Net worth, cash flow, category breakdowns and the accounting reports."
      />
      <EmptyState
        icon={<BarChart3 />}
        title="Coming in Phase 3"
        description="The filter engine and report suite are built on the domain layer that ships in this phase."
      />
    </>
  );
}

export function Budgets() {
  return (
    <>
      <PageHeader
        title="Budgets"
        description="Budgets, envelopes and goals."
      />
      <EmptyState
        icon={<PiggyBank />}
        title="Coming in Phase 4"
        description="The tables already exist and sync; only the planning logic and UI are outstanding."
      />
    </>
  );
}

/**
 * Route stubs for the phases still to come.
 *
 * Each one names the phase that fills it in, so an empty screen reads as
 * "not built yet" rather than "broken".
 */

import { PiggyBank } from 'lucide-react';
import { EmptyState, PageHeader } from '@/ui';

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

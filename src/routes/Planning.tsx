/**
 * The planning routes.
 *
 * All four share one `PlanningProvider`, mounted per route rather than around
 * the whole app: the ledger is loaded everywhere, but nothing outside these
 * screens needs budgets, envelopes, goals and schedules in memory.
 */

import { BudgetsPage } from '@/features/budgets/BudgetsPage';
import { EnvelopesPage } from '@/features/envelopes/EnvelopesPage';
import { GoalsPage } from '@/features/goals/GoalsPage';
import { ScheduledPage } from '@/features/scheduled/ScheduledPage';
import { PlanningProvider } from '@/features/planning/PlanningContext';

export function BudgetsRoute() {
  return (
    <PlanningProvider>
      <BudgetsPage />
    </PlanningProvider>
  );
}

export function EnvelopesRoute() {
  return (
    <PlanningProvider>
      <EnvelopesPage />
    </PlanningProvider>
  );
}

export function GoalsRoute() {
  return (
    <PlanningProvider>
      <GoalsPage />
    </PlanningProvider>
  );
}

export function ScheduledRoute() {
  return (
    <PlanningProvider>
      <ScheduledPage />
    </PlanningProvider>
  );
}

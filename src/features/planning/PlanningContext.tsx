/**
 * The planning screens' shared data.
 *
 * Budgets, envelopes, goals and schedules all read the same ledger and the same
 * planning tables, so they load them once here rather than four times. The
 * expensive part — turning 3,700 splits into report rows — is memoised on the
 * ledger, exactly as `ReportContext` does for the reports.
 *
 * **Figures are stated at today's rate.** Planning is a comparison exercise
 * ("is Food costing more than I said?"), and a comparison across two currencies
 * has to pick one. Historical rates would make last March's dirham spending and
 * this March's incomparable for reasons that have nothing to do with spending.
 */

import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';

import { db } from '@/db/db';
import { addMonths, monthOf, trailingMonths, type MonthKey } from '@/domain/dates';
import { amountSelector, buildReportRows, type AmountSelector, type ReportRow } from '@/domain/reports';
import type {
  Budget,
  BudgetAmount,
  Envelope,
  EnvelopeAllocation,
  Goal,
  PlanningTransfer,
  Rule,
  ScheduledTransaction,
} from '@/domain/types';
import { useLedger, type LedgerSnapshot } from '@/features/ledger/LedgerContext';

export interface PlanningSnapshot {
  ready: boolean;
  ledger: LedgerSnapshot;

  budgets: Budget[];
  budgetAmounts: BudgetAmount[];
  envelopes: Envelope[];
  allocations: EnvelopeAllocation[];
  goals: Goal[];
  schedules: ScheduledTransaction[];
  rules: Rule[];
  transfers: PlanningTransfer[];

  /** Every split as a report row, converted at today's rate. */
  rows: ReportRow[];
  amountOf: AmountSelector;
  /** `YYYY-MM` of the ledger's clock. */
  month: MonthKey;
  /** The last 12 months, oldest first, including the one in progress. */
  months: MonthKey[];
  /**
   * The last 12 **complete** months.
   *
   * What an average is taken over. A month that is four days old is not a
   * month, and averaging it in as if it were understates every figure by
   * roughly a twelfth — which for a budget seeded from actuals means budgeting
   * less than the year actually cost, every time.
   */
  completeMonths: MonthKey[];
}

const PlanningContext = createContext<PlanningSnapshot | null>(null);

const live = <T extends { deleted_at: string | null }>(row: T): boolean => row.deleted_at === null;

export function PlanningProvider({ children }: { children: ReactNode }) {
  const ledger = useLedger();

  const budgetRows = useLiveQuery(() => db.budgets.filter(live).toArray(), []);
  const amountRows = useLiveQuery(() => db.budget_amounts.filter(live).toArray(), []);
  const envelopeRows = useLiveQuery(() => db.envelopes.filter(live).toArray(), []);
  const allocationRows = useLiveQuery(() => db.envelope_allocations.filter(live).toArray(), []);
  const goalRows = useLiveQuery(() => db.goals.filter(live).toArray(), []);
  const scheduleRows = useLiveQuery(() => db.scheduled_transactions.filter(live).toArray(), []);
  const ruleRows = useLiveQuery(() => db.rules.filter(live).toArray(), []);
  const transferRows = useLiveQuery(() => db.planning_transfers.filter(live).toArray(), []);

  const payeeNames = useMemo(
    () => new Map(ledger.payees.map((p) => [p.id, p.name])),
    [ledger.payees],
  );

  const rows = useMemo(
    () =>
      buildReportRows({
        transactions: ledger.transactions,
        splits: ledger.splits,
        accounts: ledger.accounts,
        payeeNames,
        currency: {
          base: ledger.base,
          units: ledger.units,
          prices: ledger.prices,
          asOf: ledger.asOf,
        },
      }),
    [
      ledger.transactions,
      ledger.splits,
      ledger.accounts,
      ledger.base,
      ledger.units,
      ledger.prices,
      ledger.asOf,
      payeeNames,
    ],
  );

  const month = monthOf(ledger.asOf);

  const value = useMemo<PlanningSnapshot>(() => {
    const budgets = [...(budgetRows ?? [])].sort((a, b) => a.name.localeCompare(b.name));
    return {
      ready:
        ledger.ready &&
        budgetRows !== undefined &&
        amountRows !== undefined &&
        envelopeRows !== undefined &&
        allocationRows !== undefined &&
        goalRows !== undefined &&
        scheduleRows !== undefined &&
        ruleRows !== undefined &&
        transferRows !== undefined,
      ledger,
      budgets,
      budgetAmounts: amountRows ?? [],
      envelopes: [...(envelopeRows ?? [])].sort(
        (a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name),
      ),
      allocations: allocationRows ?? [],
      goals: [...(goalRows ?? [])].sort(
        (a, b) => a.priority - b.priority || a.name.localeCompare(b.name),
      ),
      schedules: [...(scheduleRows ?? [])].sort((a, b) => a.name.localeCompare(b.name)),
      rules: [...(ruleRows ?? [])].sort(
        (a, b) => a.priority - b.priority || a.name.localeCompare(b.name),
      ),
      transfers: transferRows ?? [],
      rows,
      amountOf: amountSelector('current'),
      month,
      months: trailingMonths(month, 12),
      completeMonths: trailingMonths(addMonths(month, -1), 12),
    };
  }, [
    ledger,
    budgetRows,
    amountRows,
    envelopeRows,
    allocationRows,
    goalRows,
    scheduleRows,
    ruleRows,
    transferRows,
    rows,
    month,
  ]);

  return <PlanningContext.Provider value={value}>{children}</PlanningContext.Provider>;
}

export function usePlanning(): PlanningSnapshot {
  const value = useContext(PlanningContext);
  if (!value) throw new Error('usePlanning must be used inside a <PlanningProvider>');
  return value;
}

/**
 * Every write the planning screens make.
 *
 * Kept out of the components for one reason: a move between two categories has
 * to write the two amounts **and** the audit row, and a component that does that
 * inline eventually forgets the audit row. Here it cannot — recording the move
 * is part of making it.
 */

import {
  budgetAmountsRepo,
  budgetsRepo,
  envelopeAllocationsRepo,
  planningTransfersRepo,
} from '@/db/repositories/planning';
import type { BudgetAmounts, Reallocation } from '@/domain/budget';
import type { AllocationChange } from '@/domain/envelope';
import type {
  BudgetAmount,
  EnvelopeAllocation,
  IsoDate,
  Minor,
  PlanningTransfer,
  PlanningTransferKind,
} from '@/domain/types';

/**
 * Write the whole grid back.
 *
 * Only cells that actually changed are written: a budget with twelve periods and
 * forty categories is 480 rows, and re-stamping every one of them on every edit
 * would fill the outbox with rows that say nothing happened.
 */
export async function saveBudgetAmounts(
  budgetId: string,
  next: BudgetAmounts,
  existing: readonly BudgetAmount[],
  rollover: ReadonlySet<string>,
): Promise<number> {
  const byKey = new Map<string, BudgetAmount>();
  for (const row of existing) {
    if (row.budget_id !== budgetId) continue;
    byKey.set(`${row.account_id}|${row.period_index}`, row);
  }

  const writes: Array<Promise<unknown>> = [];
  let changed = 0;

  for (const [accountId, series] of next) {
    const carries = rollover.has(accountId);
    for (let index = 0; index < series.length; index++) {
      const amount = series[index] ?? 0;
      const row = byKey.get(`${accountId}|${index}`);
      if (row) {
        byKey.delete(`${accountId}|${index}`);
        if (row.amount_minor === amount && row.rollover === carries) continue;
        writes.push(budgetAmountsRepo.update(row.id, { amount_minor: amount, rollover: carries }));
      } else {
        // A zero that was never stored stays unstored — an empty cell is not a
        // decision to budget nothing, and writing 480 zeros would say it was.
        if (amount === 0 && !carries) continue;
        writes.push(
          budgetAmountsRepo.put({
            budget_id: budgetId,
            account_id: accountId,
            period_index: index,
            amount_minor: amount,
            rollover: carries,
          }),
        );
      }
      changed += 1;
    }
  }

  // Rows the grid no longer has a value for: the category was cleared.
  for (const row of byKey.values()) {
    if (row.amount_minor === 0 && !row.rollover) continue;
    writes.push(budgetAmountsRepo.update(row.id, { amount_minor: 0, rollover: false }));
    changed += 1;
  }

  await Promise.all(writes);
  return changed;
}

/** Turn on or off rollover for one category, across every period. */
export async function setBudgetRollover(
  budgetId: string,
  accountId: string,
  rollover: boolean,
  existing: readonly BudgetAmount[],
  periodCount: number,
): Promise<void> {
  const rows = existing.filter((r) => r.budget_id === budgetId && r.account_id === accountId);
  if (rows.length === 0) {
    // Nothing budgeted yet, but the flag is still a decision worth keeping.
    await budgetAmountsRepo.put({
      budget_id: budgetId,
      account_id: accountId,
      period_index: 0,
      amount_minor: 0,
      rollover,
    });
    return;
  }
  await Promise.all(
    rows
      .filter((r) => r.period_index < periodCount && r.rollover !== rollover)
      .map((r) => budgetAmountsRepo.update(r.id, { rollover })),
  );
}

export interface AuditedMove {
  kind: PlanningTransferKind;
  budget_id?: string | null;
  period: string;
  from_id: string | null;
  to_id: string | null;
  amount_minor: Minor;
  note?: string | null;
}

/** Record a move. Always called by the function that performs it. */
export async function recordTransfer(move: AuditedMove): Promise<PlanningTransfer> {
  return planningTransfersRepo.put({
    kind: move.kind,
    budget_id: move.budget_id ?? null,
    period: move.period,
    from_id: move.from_id,
    to_id: move.to_id,
    amount_minor: Math.abs(move.amount_minor),
    note: move.note ?? null,
    reverted_at: null,
  });
}

/** Move budget between two categories in one period, and record that it happened. */
export async function reallocateBudget(
  budgetId: string,
  move: Reallocation,
  next: BudgetAmounts,
  existing: readonly BudgetAmount[],
  rollover: ReadonlySet<string>,
  note?: string,
): Promise<void> {
  await saveBudgetAmounts(budgetId, next, existing, rollover);
  await recordTransfer({
    kind: 'budget_reallocation',
    budget_id: budgetId,
    period: String(move.period_index),
    from_id: move.from_account_id,
    to_id: move.to_account_id,
    amount_minor: move.amount_minor,
    note: note ?? null,
  });
}

/**
 * Apply envelope allocation changes.
 *
 * One row per (envelope, period): the changes carry absolute amounts, so a
 * repeated apply is idempotent rather than doubling the allocation.
 */
export async function saveAllocations(
  changes: readonly AllocationChange[],
  existing: readonly EnvelopeAllocation[],
): Promise<void> {
  const byKey = new Map(existing.map((a) => [`${a.envelope_id}|${a.period}`, a]));
  await Promise.all(
    changes.map((change) => {
      const row = byKey.get(`${change.envelope_id}|${change.period}`);
      if (row) {
        if (row.allocated_minor === change.allocated_minor) return Promise.resolve();
        return envelopeAllocationsRepo.update(row.id, {
          allocated_minor: change.allocated_minor,
        });
      }
      return envelopeAllocationsRepo.put({
        envelope_id: change.envelope_id,
        period: change.period,
        allocated_minor: change.allocated_minor,
      });
    }),
  );
}

/** Fund or move, and record it — the two are never separable. */
export async function applyEnvelopeMove(
  changes: readonly AllocationChange[],
  existing: readonly EnvelopeAllocation[],
  move: AuditedMove,
): Promise<PlanningTransfer | null> {
  if (changes.length === 0) return null;
  await saveAllocations(changes, existing);
  return recordTransfer(move);
}

/**
 * Undo a recorded move by applying its inverse.
 *
 * The original row is stamped `reverted_at`, never deleted: an audit trail that
 * can erase its own entries records nothing.
 */
export async function revertTransfer(
  transfer: PlanningTransfer,
  allocations: readonly EnvelopeAllocation[],
  budgetAmounts: readonly BudgetAmount[],
): Promise<void> {
  const amount = transfer.amount_minor;

  if (transfer.kind === 'budget_reallocation' && transfer.budget_id) {
    const index = Number(transfer.period);
    const find = (accountId: string | null): BudgetAmount | undefined =>
      accountId === null
        ? undefined
        : budgetAmounts.find(
            (r) =>
              r.budget_id === transfer.budget_id &&
              r.account_id === accountId &&
              r.period_index === index,
          );
    const from = find(transfer.from_id);
    const to = find(transfer.to_id);
    await Promise.all([
      from ? budgetAmountsRepo.update(from.id, { amount_minor: from.amount_minor + amount }) : null,
      to ? budgetAmountsRepo.update(to.id, { amount_minor: to.amount_minor - amount }) : null,
    ]);
  } else {
    const period: IsoDate = transfer.period;
    const find = (envelopeId: string | null): EnvelopeAllocation | undefined =>
      envelopeId === null
        ? undefined
        : allocations.find((a) => a.envelope_id === envelopeId && a.period === period);
    const from = find(transfer.from_id);
    const to = find(transfer.to_id);
    await Promise.all([
      from
        ? envelopeAllocationsRepo.update(from.id, { allocated_minor: from.allocated_minor + amount })
        : null,
      to
        ? envelopeAllocationsRepo.update(to.id, { allocated_minor: to.allocated_minor - amount })
        : null,
    ]);
  }

  await planningTransfersRepo.update(transfer.id, { reverted_at: new Date().toISOString() });
}

/** Create a budget and, optionally, seed it from a starter proposal. */
export async function createBudget(
  draft: { name: string; period: 'monthly' | 'quarterly' | 'yearly' | 'custom'; start_date: IsoDate; num_periods: number; currency: string },
  seed: ReadonlyMap<string, Minor> = new Map(),
): Promise<string> {
  const budget = await budgetsRepo.put(draft);
  const writes: Array<Promise<unknown>> = [];
  for (const [accountId, monthly] of seed) {
    if (monthly === 0) continue;
    for (let index = 0; index < draft.num_periods; index++) {
      writes.push(
        budgetAmountsRepo.put({
          budget_id: budget.id,
          account_id: accountId,
          period_index: index,
          amount_minor: monthly,
          rollover: false,
        }),
      );
    }
  }
  await Promise.all(writes);
  return budget.id;
}

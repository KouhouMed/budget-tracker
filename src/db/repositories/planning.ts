/**
 * Planning repositories: budgets, budget amounts, envelopes, envelope
 * allocations, goals, scheduled transactions and rules.
 *
 * The planning *logic* lives in `domain/budget.ts`, `domain/envelope.ts`,
 * `domain/goal.ts`, `domain/recurrence.ts` and `domain/rules.ts`; these are the
 * typed CRUD it reads and writes through. Every mutating call goes through
 * `createRepository`, so every planning table syncs like any other.
 */

import type {
  Budget,
  BudgetAmount,
  Envelope,
  EnvelopeAllocation,
  Goal,
  IsoDate,
  PlanningTransfer,
  Rule,
  ScheduledTransaction,
} from '@/domain/types';
import { createRepository, type Repository } from '../repository';
import { db as defaultDb, type BudgetDb } from '../db';

export interface BudgetsRepository extends Repository<Budget> {
  byName(name: string): Promise<Budget | undefined>;
}

export function createBudgetsRepository(database: BudgetDb = defaultDb): BudgetsRepository {
  const base = createRepository<Budget>('budgets', database);
  return {
    ...base,
    get dexie() {
      return base.dexie;
    },
    async byName(name) {
      return (await base.getAll()).find((b) => b.name === name);
    },
  };
}

export interface BudgetAmountsRepository extends Repository<BudgetAmount> {
  forBudget(budgetId: string): Promise<BudgetAmount[]>;
  forPeriod(budgetId: string, periodIndex: number): Promise<BudgetAmount[]>;
}

export function createBudgetAmountsRepository(
  database: BudgetDb = defaultDb,
): BudgetAmountsRepository {
  const base = createRepository<BudgetAmount>('budget_amounts', database);
  return {
    ...base,
    get dexie() {
      return base.dexie;
    },
    async forBudget(budgetId) {
      const rows = await base.dexie.where('budget_id').equals(budgetId).toArray();
      return rows.filter((r) => r.deleted_at === null);
    },
    async forPeriod(budgetId, periodIndex) {
      const rows = await base.dexie.where('budget_id').equals(budgetId).toArray();
      return rows.filter((r) => r.deleted_at === null && r.period_index === periodIndex);
    },
  };
}

export interface EnvelopesRepository extends Repository<Envelope> {
  ordered(): Promise<Envelope[]>;
  /** Envelopes that fund a given expense account. */
  fundingAccount(accountId: string): Promise<Envelope[]>;
}

export function createEnvelopesRepository(database: BudgetDb = defaultDb): EnvelopesRepository {
  const base = createRepository<Envelope>('envelopes', database);
  return {
    ...base,
    get dexie() {
      return base.dexie;
    },
    async ordered() {
      return (await base.getAll()).sort(
        (a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name),
      );
    },
    async fundingAccount(accountId) {
      return (await base.getAll()).filter((e) => e.account_ids.includes(accountId));
    },
  };
}

export interface EnvelopeAllocationsRepository extends Repository<EnvelopeAllocation> {
  forEnvelope(envelopeId: string): Promise<EnvelopeAllocation[]>;
  forPeriod(period: IsoDate): Promise<EnvelopeAllocation[]>;
}

export function createEnvelopeAllocationsRepository(
  database: BudgetDb = defaultDb,
): EnvelopeAllocationsRepository {
  const base = createRepository<EnvelopeAllocation>('envelope_allocations', database);
  return {
    ...base,
    get dexie() {
      return base.dexie;
    },
    async forEnvelope(envelopeId) {
      const rows = await base.dexie.where('envelope_id').equals(envelopeId).toArray();
      return rows.filter((r) => r.deleted_at === null);
    },
    async forPeriod(period) {
      const rows = await base.dexie.where('period').equals(period).toArray();
      return rows.filter((r) => r.deleted_at === null);
    },
  };
}

export interface GoalsRepository extends Repository<Goal> {
  byPriority(): Promise<Goal[]>;
  forAccount(accountId: string): Promise<Goal[]>;
}

export function createGoalsRepository(database: BudgetDb = defaultDb): GoalsRepository {
  const base = createRepository<Goal>('goals', database);
  return {
    ...base,
    get dexie() {
      return base.dexie;
    },
    async byPriority() {
      return (await base.getAll()).sort(
        (a, b) => a.priority - b.priority || a.name.localeCompare(b.name),
      );
    },
    async forAccount(accountId) {
      const rows = await base.dexie.where('account_id').equals(accountId).toArray();
      return rows.filter((r) => r.deleted_at === null);
    },
  };
}

export interface ScheduledTransactionsRepository extends Repository<ScheduledTransaction> {
  /** Schedules whose window is open on `date`. */
  active(date: IsoDate): Promise<ScheduledTransaction[]>;
}

export function createScheduledTransactionsRepository(
  database: BudgetDb = defaultDb,
): ScheduledTransactionsRepository {
  const base = createRepository<ScheduledTransaction>('scheduled_transactions', database);
  return {
    ...base,
    get dexie() {
      return base.dexie;
    },
    async active(date) {
      return (await base.getAll()).filter(
        (s) => s.start_date <= date && (s.end_date === null || s.end_date >= date),
      );
    },
  };
}

export interface RulesRepository extends Repository<Rule> {
  /** Enabled rules, lowest priority number first. */
  enabled(): Promise<Rule[]>;
}

export function createRulesRepository(database: BudgetDb = defaultDb): RulesRepository {
  const base = createRepository<Rule>('rules', database);
  return {
    ...base,
    get dexie() {
      return base.dexie;
    },
    async enabled() {
      return (await base.getAll())
        .filter((r) => r.enabled)
        .sort((a, b) => a.priority - b.priority || a.name.localeCompare(b.name));
    },
  };
}

export interface PlanningTransfersRepository extends Repository<PlanningTransfer> {
  /** Newest first — the order an audit trail is read in. */
  recent(limit?: number): Promise<PlanningTransfer[]>;
  forBudget(budgetId: string): Promise<PlanningTransfer[]>;
  forPeriod(period: string): Promise<PlanningTransfer[]>;
}

export function createPlanningTransfersRepository(
  database: BudgetDb = defaultDb,
): PlanningTransfersRepository {
  const base = createRepository<PlanningTransfer>('planning_transfers', database);
  // UUID v7 is time-sortable, so id order is creation order — no clock needed.
  const newestFirst = (rows: PlanningTransfer[]): PlanningTransfer[] =>
    [...rows].sort((a, b) => (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));

  return {
    ...base,
    get dexie() {
      return base.dexie;
    },
    async recent(limit = 50) {
      return newestFirst(await base.getAll()).slice(0, limit);
    },
    async forBudget(budgetId) {
      const rows = await base.dexie.where('budget_id').equals(budgetId).toArray();
      return newestFirst(rows.filter((r) => r.deleted_at === null));
    },
    async forPeriod(period) {
      const rows = await base.dexie.where('period').equals(period).toArray();
      return newestFirst(rows.filter((r) => r.deleted_at === null));
    },
  };
}

export const budgetsRepo = createBudgetsRepository();
export const budgetAmountsRepo = createBudgetAmountsRepository();
export const envelopesRepo = createEnvelopesRepository();
export const envelopeAllocationsRepo = createEnvelopeAllocationsRepository();
export const goalsRepo = createGoalsRepository();
export const scheduledTransactionsRepo = createScheduledTransactionsRepository();
export const rulesRepo = createRulesRepository();
export const planningTransfersRepo = createPlanningTransfersRepository();

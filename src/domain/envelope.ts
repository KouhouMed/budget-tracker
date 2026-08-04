/**
 * Envelopes: allocations of money that already exists.
 *
 * The distinction from budgets is the whole design. A budget says "Food should
 * cost €375 next month" — a forecast, which can be wrong without anything being
 * wrong. An envelope says "€375 of the money in my current account is spoken
 * for by Food" — a claim on cash on hand, which cannot exceed the cash on hand
 * without something being wrong.
 *
 * An envelope balance is therefore **never stored**. It is
 * `carried-in + allocated − spent`, recomputed from the ledger every time, so it
 * cannot drift from the account it is a claim on. Only the allocations are
 * stored, because only they are a decision rather than a consequence.
 */

import { signFactor } from './accounts';
import { monthStart, type MonthKey } from './dates';
import type { AmountSelector, ReportRow } from './reports/types';
import type { IsoDate, Minor, RolloverPolicy } from './types';

export interface EnvelopeShape {
  id: string;
  name: string;
  /** Expense accounts whose spend draws on this envelope. */
  account_ids: string[];
  funding_account_id: string | null;
  /** What a full envelope holds for one period. */
  target_minor: Minor;
  rollover_policy: RolloverPolicy;
  cap_minor: Minor | null;
  sort_order: number;
  /**
   * The first month this envelope existed, `YYYY-MM`.
   *
   * Spend before it is ignored. An envelope created today has not been
   * overspent for the past year: it was not there to overspend. Without this,
   * every new envelope opens showing a year of accumulated "debt" that nobody
   * ever decided not to fund, which is both wrong and the first thing the user
   * would see. Omit it to walk the whole window.
   */
  since?: MonthKey;
}

export interface AllocationShape {
  envelope_id: string;
  /** First day of the period, `YYYY-MM-01`. */
  period: IsoDate;
  allocated_minor: Minor;
}

export interface EnvelopePeriod {
  month: MonthKey;
  /** Left over (or owed) from the period before, after the rollover policy. */
  carriedIn: Minor;
  allocated: Minor;
  /** Actual spend on the envelope's accounts in this month. */
  spent: Minor;
  /** `carriedIn + allocated − spent`. Negative means overspent. */
  available: Minor;
  /** Positive amount by which this month went over. 0 when it did not. */
  overspent: Minor;
  /** Share of the target that was allocated, 0–1. `null` when there is no target. */
  funded: number | null;
}

export interface EnvelopeState extends EnvelopePeriod {
  envelope: EnvelopeShape;
  /** Every month up to and including `month`, oldest first. */
  history: EnvelopePeriod[];
}

export interface EnvelopeBoardInput {
  envelopes: readonly EnvelopeShape[];
  allocations: readonly AllocationShape[];
  rows: readonly ReportRow[];
  amountOf: AmountSelector;
  /** Months to walk, oldest first. The last one is the board's period. */
  months: readonly MonthKey[];
}

/**
 * Apply a rollover policy at a period boundary.
 *
 * **A negative balance always carries.** `reset` returns an *unspent* remainder
 * to unallocated cash, and `cap` limits how much of it stays — but neither
 * forgives an overspend, because the money really was spent and the shortfall
 * has to sit somewhere. Forgiving it would let an envelope be overspent every
 * month and always look full on the first.
 */
export function carryForward(available: Minor, policy: RolloverPolicy, cap: Minor | null): Minor {
  if (available <= 0) return available;
  switch (policy) {
    case 'accumulate':
      return available;
    case 'reset':
      return 0;
    case 'cap':
      return cap === null ? available : Math.min(available, cap);
  }
}

/** Spend per (account, month), as a positive magnitude. */
function spendByAccountMonth(
  rows: readonly ReportRow[],
  amountOf: AmountSelector,
): Map<string, Map<MonthKey, number>> {
  const out = new Map<string, Map<MonthKey, number>>();
  for (const row of rows) {
    if (row.account_type !== 'EXPENSE') continue;
    const value = amountOf(row) * signFactor(row.account_type);
    if (value === 0) continue;
    let byMonth = out.get(row.account_id);
    if (!byMonth) {
      byMonth = new Map<MonthKey, number>();
      out.set(row.account_id, byMonth);
    }
    byMonth.set(row.month, (byMonth.get(row.month) ?? 0) + value);
  }
  return out;
}

export interface EnvelopeBoard {
  month: MonthKey;
  envelopes: EnvelopeState[];
  /** Accounts claimed by more than one envelope — their spend is double-counted. */
  sharedAccounts: Array<{ account_id: string; envelope_ids: string[] }>;
}

/**
 * Every envelope's state, walked forward month by month from the first month
 * given so the carried balance is a consequence of the whole history rather
 * than a number somebody typed.
 */
export function envelopeBoard(input: EnvelopeBoardInput): EnvelopeBoard {
  const months = [...input.months];
  const last = months[months.length - 1] ?? monthStart('1970-01');
  const spend = spendByAccountMonth(input.rows, input.amountOf);

  const allocated = new Map<string, Map<MonthKey, number>>();
  for (const a of input.allocations) {
    const month = a.period.slice(0, 7);
    let byMonth = allocated.get(a.envelope_id);
    if (!byMonth) {
      byMonth = new Map<MonthKey, number>();
      allocated.set(a.envelope_id, byMonth);
    }
    byMonth.set(month, (byMonth.get(month) ?? 0) + a.allocated_minor);
  }

  const claims = new Map<string, string[]>();
  for (const envelope of input.envelopes) {
    for (const accountId of envelope.account_ids) {
      const list = claims.get(accountId);
      if (list) list.push(envelope.id);
      else claims.set(accountId, [envelope.id]);
    }
  }
  const sharedAccounts = [...claims.entries()]
    .filter(([, ids]) => ids.length > 1)
    .map(([account_id, envelope_ids]) => ({ account_id, envelope_ids }));

  const states: EnvelopeState[] = input.envelopes.map((envelope) => {
    const history: EnvelopePeriod[] = [];
    let carriedIn = 0;

    for (const month of months) {
      if (envelope.since !== undefined && month < envelope.since) continue;
      const alloc = allocated.get(envelope.id)?.get(month) ?? 0;
      let spent = 0;
      for (const accountId of envelope.account_ids) {
        spent += spend.get(accountId)?.get(month) ?? 0;
      }
      const available = carriedIn + alloc - spent;
      history.push({
        month,
        carriedIn,
        allocated: alloc,
        spent,
        available,
        overspent: available < 0 ? -available : 0,
        funded: envelope.target_minor === 0 ? null : alloc / envelope.target_minor,
      });
      carriedIn = carryForward(available, envelope.rollover_policy, envelope.cap_minor);
    }

    const current =
      history[history.length - 1] ??
      ({
        month: last,
        carriedIn: 0,
        allocated: 0,
        spent: 0,
        available: 0,
        overspent: 0,
        funded: null,
      } satisfies EnvelopePeriod);

    return { envelope, ...current, history };
  });

  return { month: last, envelopes: states, sharedAccounts };
}

// ---------------------------------------------------------------------------
// To be budgeted
// ---------------------------------------------------------------------------

export interface ToBeBudgeted {
  /** Liquid asset balances, in the base currency. */
  liquid: Minor;
  /** Sum of the **positive** envelope balances — money already claimed. */
  claimed: Minor;
  /** `liquid − claimed`. */
  unallocated: Minor;
  /**
   * True when envelopes claim more money than exists. Surfaced rather than
   * clamped: a negative "to be budgeted" is the single most important number
   * on the screen, and hiding it behind a zero would be a lie about solvency.
   */
  overcommitted: boolean;
  /** Envelopes currently overspent, worst first. */
  overspent: EnvelopeState[];
}

/**
 * How much of the money on hand nothing has claimed yet.
 *
 * Only **positive** envelope balances count as claimed: an overspent envelope
 * has already taken its money out of the accounts, so counting its negative
 * balance would credit the overspend back and say there is more to budget than
 * there is.
 */
export function toBeBudgeted(liquid: Minor, board: EnvelopeBoard): ToBeBudgeted {
  let claimed = 0;
  for (const state of board.envelopes) {
    if (state.available > 0) claimed += state.available;
  }
  const overspent = board.envelopes
    .filter((s) => s.available < 0)
    .sort((a, b) => a.available - b.available);

  return {
    liquid,
    claimed,
    unallocated: liquid - claimed,
    overcommitted: liquid - claimed < 0,
    overspent,
  };
}

// ---------------------------------------------------------------------------
// Moves
// ---------------------------------------------------------------------------

/** A change to one envelope's allocation for one period. */
export interface AllocationChange {
  envelope_id: string;
  period: IsoDate;
  /** The new absolute allocation, not a delta — this is what gets stored. */
  allocated_minor: Minor;
}

function allocationOf(
  allocations: readonly AllocationShape[],
  envelopeId: string,
  period: IsoDate,
): Minor {
  let total = 0;
  for (const a of allocations) {
    if (a.envelope_id === envelopeId && a.period === period) total += a.allocated_minor;
  }
  return total;
}

/**
 * Fund an envelope from unallocated cash.
 *
 * Returns the single allocation row to write. The money is not moved in the
 * ledger — no transaction is created, and none should be: the cash has not gone
 * anywhere, it has only been spoken for.
 */
export function fundEnvelope(
  allocations: readonly AllocationShape[],
  envelopeId: string,
  period: IsoDate,
  amount: Minor,
): AllocationChange[] {
  if (amount === 0) return [];
  return [
    {
      envelope_id: envelopeId,
      period,
      allocated_minor: allocationOf(allocations, envelopeId, period) + amount,
    },
  ];
}

/**
 * Move an allocation from one envelope to another in the same period.
 *
 * The two changes always net to zero, which is what makes this a move rather
 * than two edits — the total claimed on the account cannot change by doing it.
 */
export function moveBetweenEnvelopes(
  allocations: readonly AllocationShape[],
  fromId: string,
  toId: string,
  period: IsoDate,
  amount: Minor,
): AllocationChange[] {
  if (amount === 0 || fromId === toId) return [];
  return [
    {
      envelope_id: fromId,
      period,
      allocated_minor: allocationOf(allocations, fromId, period) - amount,
    },
    {
      envelope_id: toId,
      period,
      allocated_minor: allocationOf(allocations, toId, period) + amount,
    },
  ];
}

/** The exact move that clears an overspend, if one envelope can cover it. */
export function coverOverspend(
  allocations: readonly AllocationShape[],
  source: EnvelopeState,
  target: EnvelopeState,
  period: IsoDate,
): AllocationChange[] {
  const needed = target.available < 0 ? -target.available : 0;
  const spare = source.available > 0 ? source.available : 0;
  const amount = Math.min(needed, spare);
  return moveBetweenEnvelopes(allocations, source.envelope.id, target.envelope.id, period, amount);
}

/**
 * Fill every envelope to its target from what is unallocated, richest priority
 * first (board order), stopping when the money runs out.
 *
 * Partial funding is deliberate: filling three of five envelopes and saying so
 * is honest, while filling all five from money that does not exist is not.
 */
export function fillToTarget(
  allocations: readonly AllocationShape[],
  board: EnvelopeBoard,
  period: IsoDate,
  budget: Minor,
): { changes: AllocationChange[]; spent: Minor; shortfall: Minor } {
  let remaining = Math.max(budget, 0);
  let shortfall = 0;
  const changes: AllocationChange[] = [];

  for (const state of board.envelopes) {
    const gap = state.envelope.target_minor - state.allocated;
    if (gap <= 0) continue;
    const give = Math.min(gap, remaining);
    if (give > 0) {
      changes.push(...fundEnvelope(allocations, state.envelope.id, period, give));
      remaining -= give;
    }
    shortfall += gap - give;
  }

  return { changes, spent: Math.max(budget, 0) - remaining, shortfall };
}

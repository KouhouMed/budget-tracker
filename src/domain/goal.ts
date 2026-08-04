/**
 * Savings goals.
 *
 * Progress is read from the linked account's balance, never stored, so a goal
 * cannot drift from the money it is about. Everything else — what is left, what
 * it takes per month, when it will land — is derived here.
 *
 * The projections are deliberately willing to say "unknown". A goal with no
 * target date has no required monthly contribution; a goal nothing has been
 * paid into for three months has no completion date. Printing `Infinity`, or a
 * date in the year 20,000, would be worse than admitting the question has no
 * answer yet.
 */

import { addMonthsToDate, monthOf, monthRange, monthsBetween, type MonthKey } from './dates';
import type { IsoDate, Minor } from './types';

export interface GoalShape {
  id: string;
  name: string;
  target_minor: Minor;
  target_date: IsoDate | null;
  account_id: string;
  /** The balance treated as the zero point — savings that predate the goal. */
  start_minor: Minor;
  priority: number;
  color: string | null;
}

/** Why a projection is missing, or what it says. */
export type GoalOutlook =
  /** The target is already met. */
  | 'met'
  /** On course to hit the target on or before the target date. */
  | 'on-track'
  /** Contributing, but not fast enough for the target date. */
  | 'behind'
  /** Nothing (or less than nothing) has gone in recently — no completion date exists. */
  | 'stalled'
  /** Contributing, but with no target date there is nothing to be on track for. */
  | 'no-deadline';

export interface GoalContribution {
  month: MonthKey;
  /** Net movement into the account that month. */
  minor: Minor;
  /** Balance above `start_minor` at the end of that month. */
  cumulative: Minor;
}

export interface GoalProgress {
  goal: GoalShape;
  /** Balance above the goal's zero point. May exceed the target, or be negative. */
  saved: Minor;
  target: Minor;
  /** `target − saved`, floored at zero. */
  remaining: Minor;
  /** `saved / target`, clamped to 0–1 for a progress ring. */
  progress: number;
  /** The unclamped ratio, for the label — 1.2 means 120% funded. */
  rawProgress: number;
  complete: boolean;

  /** Whole months from today to the target date. `null` without one. */
  monthsRemaining: number | null;
  /**
   * What must go in each month to land on the target date. `null` when there is
   * no target date, when the goal is met, or when the date has passed — none of
   * those have a monthly figure, and zero is not the same as "not applicable".
   */
  requiredMonthly: Minor | null;
  /** Mean monthly contribution over the trailing window. */
  recentRate: Minor;
  /**
   * When the goal lands at the recent rate. `null` when the rate is zero or
   * negative — a goal being drained has no completion date.
   */
  projectedDate: IsoDate | null;
  outlook: GoalOutlook;
  contributions: GoalContribution[];
}

export interface GoalProgressInput {
  goal: GoalShape;
  /** The linked account's balance today, in the account's own commodity. */
  balance: Minor;
  /** Net movement per month on the linked account, for the history chart. */
  monthly: ReadonlyMap<MonthKey, Minor>;
  today: IsoDate;
  /** Months averaged for the contribution rate. Defaults to 3. */
  trailing?: number;
  /** Months shown on the history chart. Defaults to 12. */
  window?: number;
}

/** Everything derived about one goal. */
export function goalProgress(input: GoalProgressInput): GoalProgress {
  const { goal, balance, today } = input;
  const trailing = Math.max(1, input.trailing ?? 3);
  const window = Math.max(1, input.window ?? 12);
  const thisMonth = monthOf(today);

  const saved = balance - goal.start_minor;
  const target = goal.target_minor;
  const complete = target > 0 ? saved >= target : saved > 0;
  const remaining = target > saved ? target - saved : 0;
  const rawProgress = target === 0 ? (complete ? 1 : 0) : saved / target;
  const progress = Math.min(Math.max(rawProgress, 0), 1);

  // ------------------------------------------------------------- history
  const months = monthRange(addMonthsToDate(`${thisMonth}-01`, -(window - 1)).slice(0, 7), thisMonth);
  const contributions: GoalContribution[] = [];
  {
    // Walk back from today's balance so the newest point is the real one.
    const after = new Map<MonthKey, Minor>();
    let running = saved;
    for (let i = months.length - 1; i >= 0; i--) {
      const month = months[i] as MonthKey;
      after.set(month, running);
      running -= input.monthly.get(month) ?? 0;
    }
    for (const month of months) {
      contributions.push({
        month,
        minor: input.monthly.get(month) ?? 0,
        cumulative: after.get(month) ?? 0,
      });
    }
  }

  // -------------------------------------------------------- recent rate
  //
  // The trailing window excludes the current month: a goal looked at on the 2nd
  // would otherwise average in a month that has barely started and read as
  // stalled.
  const rateMonths = monthRange(
    addMonthsToDate(`${thisMonth}-01`, -trailing).slice(0, 7),
    addMonthsToDate(`${thisMonth}-01`, -1).slice(0, 7),
  );
  let rateTotal = 0;
  for (const month of rateMonths) rateTotal += input.monthly.get(month) ?? 0;
  const recentRate = Math.round(rateTotal / Math.max(1, rateMonths.length));

  // ------------------------------------------------------- the deadline
  const monthsRemaining = goal.target_date ? monthsBetween(today, goal.target_date) : null;
  const requiredMonthly =
    complete || goal.target_date === null || monthsRemaining === null || monthsRemaining <= 0
      ? null
      : Math.ceil(remaining / monthsRemaining);

  // ------------------------------------------------------ the projection
  let projectedDate: IsoDate | null = null;
  if (complete) {
    projectedDate = today;
  } else if (recentRate > 0) {
    const monthsNeeded = Math.ceil(remaining / recentRate);
    // A projection a century out is arithmetic, not information.
    projectedDate = monthsNeeded <= 1200 ? addMonthsToDate(today, monthsNeeded) : null;
  }

  let outlook: GoalOutlook;
  if (complete) outlook = 'met';
  else if (recentRate <= 0) outlook = 'stalled';
  else if (goal.target_date === null) outlook = 'no-deadline';
  else if (projectedDate !== null && projectedDate <= goal.target_date) outlook = 'on-track';
  else outlook = 'behind';

  return {
    goal,
    saved,
    target,
    remaining,
    progress,
    rawProgress,
    complete,
    monthsRemaining,
    requiredMonthly,
    recentRate,
    projectedDate,
    outlook,
    contributions,
  };
}

export const GOAL_OUTLOOK_LABELS: Record<GoalOutlook, string> = {
  met: 'Target met',
  'on-track': 'On track',
  behind: 'Behind',
  stalled: 'No recent contributions',
  'no-deadline': 'No target date',
};

/**
 * A one-line explanation of the projection, including when there is none.
 *
 * Every branch says something a person can act on; none of them prints a
 * number that does not exist.
 */
export function describeProjection(progress: GoalProgress): string {
  switch (progress.outlook) {
    case 'met':
      return 'Target reached.';
    case 'stalled':
      return progress.recentRate < 0
        ? 'The balance has fallen recently, so there is no completion date.'
        : 'Nothing has gone in recently, so there is no completion date yet.';
    case 'no-deadline':
      return progress.projectedDate
        ? `At the recent rate this lands around ${progress.projectedDate}. No target date is set.`
        : 'No target date is set.';
    case 'on-track':
      return `At the recent rate this lands around ${progress.projectedDate}, before the ${progress.goal.target_date} target.`;
    case 'behind':
      return progress.projectedDate
        ? `At the recent rate this lands around ${progress.projectedDate}, after the ${progress.goal.target_date} target.`
        : `The target date ${progress.goal.target_date} has passed.`;
  }
}

/** Goals in the order the board shows them: priority first, then name. */
export function sortGoals<T extends { priority: number; name: string }>(goals: readonly T[]): T[] {
  return [...goals].sort((a, b) => a.priority - b.priority || a.name.localeCompare(b.name));
}

import { describe, it, expect } from 'vitest';
import { describeProjection, goalProgress, sortGoals, type GoalShape } from './goal';

const goal = (over: Partial<GoalShape> = {}): GoalShape => ({
  id: 'g1',
  name: 'Emergency fund',
  target_minor: 1_000_000,
  target_date: '2027-08-01',
  account_id: 'savings',
  start_minor: 0,
  priority: 1,
  color: null,
  ...over,
});

const TODAY = '2026-08-04';

/** €500 a month into the account for the last six months. */
const steady = new Map([
  ['2026-03', 50_000],
  ['2026-04', 50_000],
  ['2026-05', 50_000],
  ['2026-06', 50_000],
  ['2026-07', 50_000],
  ['2026-08', 50_000],
]);

describe('goalProgress', () => {
  it('reads progress from the account, above the goal’s zero point', () => {
    const p = goalProgress({
      goal: goal({ start_minor: 200_000 }),
      balance: 500_000,
      monthly: steady,
      today: TODAY,
    });
    expect(p.saved).toBe(300_000);
    expect(p.remaining).toBe(700_000);
    expect(p.progress).toBeCloseTo(0.3);
    expect(p.complete).toBe(false);
  });

  it('clamps the ring but not the label when a goal is overfunded', () => {
    const p = goalProgress({ goal: goal(), balance: 1_200_000, monthly: steady, today: TODAY });
    expect(p.progress).toBe(1);
    expect(p.rawProgress).toBeCloseTo(1.2);
    expect(p.complete).toBe(true);
    expect(p.outlook).toBe('met');
    expect(p.remaining).toBe(0);
  });

  it('states what is required per month to hit the target date', () => {
    // 12 whole months from 2026-08-04 to 2027-08-01 is 11; €7,000 over 11 months.
    const p = goalProgress({ goal: goal(), balance: 300_000, monthly: steady, today: TODAY });
    expect(p.monthsRemaining).toBe(11);
    expect(p.requiredMonthly).toBe(Math.ceil(700_000 / 11));
  });

  it('has no required monthly figure without a target date', () => {
    const p = goalProgress({
      goal: goal({ target_date: null }),
      balance: 300_000,
      monthly: steady,
      today: TODAY,
    });
    expect(p.requiredMonthly).toBeNull();
    expect(p.monthsRemaining).toBeNull();
    expect(p.outlook).toBe('no-deadline');
  });

  it('has no required monthly figure once the target is met', () => {
    const p = goalProgress({ goal: goal(), balance: 1_000_000, monthly: steady, today: TODAY });
    expect(p.requiredMonthly).toBeNull();
  });

  it('has none once the target date has passed', () => {
    const p = goalProgress({
      goal: goal({ target_date: '2026-01-01' }),
      balance: 300_000,
      monthly: steady,
      today: TODAY,
    });
    expect(p.requiredMonthly).toBeNull();
    expect(p.monthsRemaining).toBeLessThan(0);
  });

  it('averages the trailing months, excluding the one in progress', () => {
    const monthly = new Map([
      ['2026-05', 30_000],
      ['2026-06', 30_000],
      ['2026-07', 30_000],
      // A part-month must not drag the rate down.
      ['2026-08', 1_000],
    ]);
    const p = goalProgress({ goal: goal(), balance: 300_000, monthly, today: TODAY });
    expect(p.recentRate).toBe(30_000);
  });

  it('projects a completion date from the recent rate', () => {
    // €7,000 left at €500 a month is 14 months.
    const p = goalProgress({ goal: goal(), balance: 300_000, monthly: steady, today: TODAY });
    expect(p.recentRate).toBe(50_000);
    expect(p.projectedDate).toBe('2027-10-04');
    expect(p.outlook).toBe('behind');
  });

  it('is on track when the projection lands before the target date', () => {
    const fast = new Map([
      ['2026-05', 200_000],
      ['2026-06', 200_000],
      ['2026-07', 200_000],
    ]);
    const p = goalProgress({ goal: goal(), balance: 300_000, monthly: fast, today: TODAY });
    expect(p.outlook).toBe('on-track');
    expect(p.projectedDate).toBe('2026-12-04');
  });

  it('refuses to project when nothing has gone in', () => {
    const p = goalProgress({ goal: goal(), balance: 300_000, monthly: new Map(), today: TODAY });
    expect(p.recentRate).toBe(0);
    expect(p.projectedDate).toBeNull();
    expect(p.outlook).toBe('stalled');
    expect(Number.isFinite(p.recentRate)).toBe(true);
  });

  it('refuses to project when the balance is falling', () => {
    const draining = new Map([
      ['2026-05', -10_000],
      ['2026-06', -10_000],
      ['2026-07', -10_000],
    ]);
    const p = goalProgress({ goal: goal(), balance: 300_000, monthly: draining, today: TODAY });
    expect(p.recentRate).toBe(-10_000);
    expect(p.projectedDate).toBeNull();
    expect(p.outlook).toBe('stalled');
  });

  it('refuses a projection that would be centuries away', () => {
    const trickle = new Map([['2026-07', 3]]);
    const p = goalProgress({ goal: goal(), balance: 0, monthly: trickle, today: TODAY });
    expect(p.projectedDate).toBeNull();
  });

  it('treats a goal with no target as met only once something is saved', () => {
    const none = goal({ target_minor: 0 });
    expect(goalProgress({ goal: none, balance: 0, monthly: steady, today: TODAY }).complete).toBe(false);
    expect(goalProgress({ goal: none, balance: 100, monthly: steady, today: TODAY }).complete).toBe(true);
  });

  it('builds a contribution history whose newest point is the real balance', () => {
    const p = goalProgress({ goal: goal(), balance: 300_000, monthly: steady, today: TODAY });
    expect(p.contributions).toHaveLength(12);
    expect(p.contributions.at(-1)).toMatchObject({ month: '2026-08', cumulative: 300_000 });
    expect(p.contributions.at(-2)?.cumulative).toBe(250_000);
  });
});

describe('describeProjection', () => {
  it('says something usable in every branch, and never prints Infinity', () => {
    const cases = [
      goalProgress({ goal: goal(), balance: 1_000_000, monthly: steady, today: TODAY }),
      goalProgress({ goal: goal(), balance: 0, monthly: new Map(), today: TODAY }),
      goalProgress({ goal: goal({ target_date: null }), balance: 0, monthly: steady, today: TODAY }),
      goalProgress({ goal: goal(), balance: 300_000, monthly: steady, today: TODAY }),
      goalProgress({ goal: goal({ target_date: '2026-01-01' }), balance: 0, monthly: steady, today: TODAY }),
    ];
    for (const c of cases) {
      const text = describeProjection(c);
      expect(text.length).toBeGreaterThan(0);
      expect(text).not.toContain('Infinity');
      expect(text).not.toContain('NaN');
      expect(text).not.toContain('null');
    }
  });
});

describe('sortGoals', () => {
  it('orders by priority, then name', () => {
    const goals = [
      { priority: 2, name: 'B' },
      { priority: 1, name: 'Z' },
      { priority: 1, name: 'A' },
    ];
    expect(sortGoals(goals).map((g) => g.name)).toEqual(['A', 'Z', 'B']);
  });
});

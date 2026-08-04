import { describe, it, expect } from 'vitest';
import {
  carryForward,
  coverOverspend,
  envelopeBoard,
  fillToTarget,
  fundEnvelope,
  moveBetweenEnvelopes,
  toBeBudgeted,
  type AllocationShape,
  type EnvelopeShape,
} from './envelope';
import type { ReportRow } from './reports/types';

const envelope = (id: string, over: Partial<EnvelopeShape> = {}): EnvelopeShape => ({
  id,
  name: id,
  account_ids: [id],
  funding_account_id: 'bank',
  target_minor: 30_000,
  rollover_policy: 'accumulate',
  cap_minor: null,
  sort_order: 0,
  ...over,
});

const spend = (accountId: string, month: string, minor: number): ReportRow => ({
  transaction_id: `t-${accountId}-${month}-${minor}`,
  split_id: `s-${accountId}-${month}-${minor}`,
  date: `${month}-10`,
  month,
  description: '',
  memo: null,
  payee_id: null,
  payee: '',
  currency: 'EUR',
  tags: [],
  reconcile_state: 'n',
  reconcile_date: null,
  split_count: 2,
  account_id: accountId,
  account_name: accountId,
  account_type: 'EXPENSE',
  commodity: 'EUR',
  quantity_minor: minor,
  value_minor: minor,
  base_historical: minor,
  base_current: minor,
  account_ids: [accountId],
});

const native = (r: ReportRow): number => r.quantity_minor;
const MONTHS = ['2026-01', '2026-02', '2026-03'];

const allocation = (envelope_id: string, month: string, minor: number): AllocationShape => ({
  envelope_id,
  period: `${month}-01`,
  allocated_minor: minor,
});

describe('carryForward', () => {
  it('accumulates the whole remainder', () => {
    expect(carryForward(5_000, 'accumulate', null)).toBe(5_000);
  });

  it('returns an unspent remainder to unallocated cash on reset', () => {
    expect(carryForward(5_000, 'reset', null)).toBe(0);
  });

  it('keeps only up to the cap', () => {
    expect(carryForward(5_000, 'cap', 2_000)).toBe(2_000);
    expect(carryForward(1_000, 'cap', 2_000)).toBe(1_000);
    expect(carryForward(5_000, 'cap', null)).toBe(5_000);
  });

  it('never forgives an overspend, whatever the policy', () => {
    for (const policy of ['accumulate', 'reset', 'cap'] as const) {
      expect(carryForward(-4_000, policy, 1_000)).toBe(-4_000);
    }
  });
});

describe('envelopeBoard', () => {
  it('computes the balance from the ledger, month by month', () => {
    const board = envelopeBoard({
      envelopes: [envelope('food')],
      allocations: [allocation('food', '2026-01', 30_000), allocation('food', '2026-02', 30_000)],
      rows: [spend('food', '2026-01', 25_000), spend('food', '2026-02', 10_000)],
      amountOf: native,
      months: MONTHS,
    });

    const food = board.envelopes[0]!;
    expect(food.history.map((h) => h.spent)).toEqual([25_000, 10_000, 0]);
    expect(food.history.map((h) => h.carriedIn)).toEqual([0, 5_000, 25_000]);
    expect(food.history.map((h) => h.available)).toEqual([5_000, 25_000, 25_000]);
    // The board reports the last month walked.
    expect(food.month).toBe('2026-03');
    expect(food.available).toBe(25_000);
  });

  it('reports an overspend as a positive amount and a negative balance', () => {
    const board = envelopeBoard({
      envelopes: [envelope('food')],
      allocations: [allocation('food', '2026-01', 10_000)],
      rows: [spend('food', '2026-01', 14_000)],
      amountOf: native,
      months: ['2026-01'],
    });
    expect(board.envelopes[0]?.available).toBe(-4_000);
    expect(board.envelopes[0]?.overspent).toBe(4_000);
  });

  it('resets an unspent balance but carries the overspend', () => {
    const board = envelopeBoard({
      envelopes: [envelope('food', { rollover_policy: 'reset' })],
      allocations: [allocation('food', '2026-01', 30_000), allocation('food', '2026-02', 30_000)],
      rows: [spend('food', '2026-01', 10_000), spend('food', '2026-02', 40_000)],
      amountOf: native,
      months: MONTHS,
    });
    expect(board.envelopes[0]?.history.map((h) => h.carriedIn)).toEqual([0, 0, -10_000]);
  });

  it('sums spend across every account an envelope funds', () => {
    const board = envelopeBoard({
      envelopes: [envelope('food', { account_ids: ['groceries', 'dining'] })],
      allocations: [allocation('food', '2026-01', 50_000)],
      rows: [spend('groceries', '2026-01', 20_000), spend('dining', '2026-01', 12_000)],
      amountOf: native,
      months: ['2026-01'],
    });
    expect(board.envelopes[0]?.spent).toBe(32_000);
  });

  it('flags an account two envelopes both claim', () => {
    const board = envelopeBoard({
      envelopes: [envelope('a', { account_ids: ['groceries'] }), envelope('b', { account_ids: ['groceries'] })],
      allocations: [],
      rows: [],
      amountOf: native,
      months: ['2026-01'],
    });
    expect(board.sharedAccounts).toEqual([{ account_id: 'groceries', envelope_ids: ['a', 'b'] }]);
  });

  it('reports how fully an envelope was funded against its target', () => {
    const board = envelopeBoard({
      envelopes: [envelope('food', { target_minor: 40_000 }), envelope('gifts', { target_minor: 0 })],
      allocations: [allocation('food', '2026-01', 30_000)],
      rows: [],
      amountOf: native,
      months: ['2026-01'],
    });
    expect(board.envelopes[0]?.funded).toBe(0.75);
    expect(board.envelopes[1]?.funded).toBeNull();
  });
});

describe('toBeBudgeted', () => {
  const board = envelopeBoard({
    envelopes: [envelope('food'), envelope('gifts')],
    allocations: [allocation('food', '2026-01', 30_000), allocation('gifts', '2026-01', 10_000)],
    rows: [spend('food', '2026-01', 34_000)],
    amountOf: native,
    months: ['2026-01'],
  });

  it('counts only positive envelope balances as claimed', () => {
    // Food is €40 overspent; only Gifts' €100 is still claimed.
    const tbb = toBeBudgeted(200_000, board);
    expect(tbb.claimed).toBe(10_000);
    expect(tbb.unallocated).toBe(190_000);
    expect(tbb.overcommitted).toBe(false);
  });

  it('flags rather than clamps when envelopes claim more than exists', () => {
    const tbb = toBeBudgeted(5_000, board);
    expect(tbb.unallocated).toBe(-5_000);
    expect(tbb.overcommitted).toBe(true);
  });

  it('lists the overspent envelopes, worst first', () => {
    expect(toBeBudgeted(0, board).overspent.map((e) => e.envelope.id)).toEqual(['food']);
  });
});

describe('moves', () => {
  const allocations = [allocation('food', '2026-01', 30_000), allocation('gifts', '2026-01', 10_000)];

  it('funds an envelope by raising its allocation', () => {
    expect(fundEnvelope(allocations, 'food', '2026-01-01', 5_000)).toEqual([
      { envelope_id: 'food', period: '2026-01-01', allocated_minor: 35_000 },
    ]);
  });

  it('does nothing for a zero amount', () => {
    expect(fundEnvelope(allocations, 'food', '2026-01-01', 0)).toEqual([]);
    expect(moveBetweenEnvelopes(allocations, 'food', 'food', '2026-01-01', 100)).toEqual([]);
  });

  it('moves between envelopes without changing the total claimed', () => {
    const changes = moveBetweenEnvelopes(allocations, 'food', 'gifts', '2026-01-01', 4_000);
    expect(changes).toEqual([
      { envelope_id: 'food', period: '2026-01-01', allocated_minor: 26_000 },
      { envelope_id: 'gifts', period: '2026-01-01', allocated_minor: 14_000 },
    ]);
    expect(changes[0]!.allocated_minor + changes[1]!.allocated_minor).toBe(40_000);
  });

  it('covers an overspend with exactly what is needed and available', () => {
    const board = envelopeBoard({
      envelopes: [envelope('food'), envelope('gifts')],
      allocations,
      rows: [spend('food', '2026-01', 34_000)],
      amountOf: native,
      months: ['2026-01'],
    });
    const food = board.envelopes.find((e) => e.envelope.id === 'food')!;
    const gifts = board.envelopes.find((e) => e.envelope.id === 'gifts')!;

    // Food is €40 down; Gifts has €100 spare, so €40 moves.
    expect(coverOverspend(allocations, gifts, food, '2026-01-01')).toEqual([
      { envelope_id: 'gifts', period: '2026-01-01', allocated_minor: 6_000 },
      { envelope_id: 'food', period: '2026-01-01', allocated_minor: 34_000 },
    ]);
  });

  it('covers only as much as the source actually has', () => {
    const board = envelopeBoard({
      envelopes: [envelope('food'), envelope('gifts')],
      allocations: [allocation('food', '2026-01', 0), allocation('gifts', '2026-01', 1_000)],
      rows: [spend('food', '2026-01', 9_000)],
      amountOf: native,
      months: ['2026-01'],
    });
    const changes = coverOverspend(
      [allocation('food', '2026-01', 0), allocation('gifts', '2026-01', 1_000)],
      board.envelopes[1]!,
      board.envelopes[0]!,
      '2026-01-01',
    );
    expect(changes[0]?.allocated_minor).toBe(0);
    expect(changes[1]?.allocated_minor).toBe(1_000);
  });
});

describe('fillToTarget', () => {
  it('fills what it can and reports the shortfall instead of overdrawing', () => {
    const allocations: AllocationShape[] = [];
    const board = envelopeBoard({
      envelopes: [envelope('food', { target_minor: 30_000 }), envelope('gifts', { target_minor: 20_000 })],
      allocations,
      rows: [],
      amountOf: native,
      months: ['2026-01'],
    });

    const filled = fillToTarget(allocations, board, '2026-01-01', 35_000);
    expect(filled.spent).toBe(35_000);
    expect(filled.shortfall).toBe(15_000);
    expect(filled.changes).toEqual([
      { envelope_id: 'food', period: '2026-01-01', allocated_minor: 30_000 },
      { envelope_id: 'gifts', period: '2026-01-01', allocated_minor: 5_000 },
    ]);
  });

  it('does nothing with nothing to give', () => {
    const board = envelopeBoard({
      envelopes: [envelope('food')],
      allocations: [],
      rows: [],
      amountOf: native,
      months: ['2026-01'],
    });
    expect(fillToTarget([], board, '2026-01-01', -100).changes).toEqual([]);
  });
});

describe('an envelope that did not exist yet', () => {
  it('ignores spend from before it was created', () => {
    const board = envelopeBoard({
      envelopes: [envelope('food', { since: '2026-03' })],
      allocations: [allocation('food', '2026-03', 30_000)],
      rows: [spend('food', '2026-01', 90_000), spend('food', '2026-03', 10_000)],
      amountOf: native,
      months: ['2026-01', '2026-02', '2026-03'],
    });
    // January's 900 predates the envelope; only March counts.
    expect(board.envelopes[0]?.history.map((h) => h.month)).toEqual(['2026-03']);
    expect(board.envelopes[0]?.available).toBe(20_000);
  });

  it('walks the whole window when no creation month is given', () => {
    const board = envelopeBoard({
      envelopes: [envelope('food')],
      allocations: [],
      rows: [spend('food', '2026-01', 90_000)],
      amountOf: native,
      months: ['2026-01', '2026-02'],
    });
    expect(board.envelopes[0]?.available).toBe(-90_000);
  });
});

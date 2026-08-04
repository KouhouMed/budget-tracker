import { describe, it, expect } from 'vitest';
import {
  buildRegisterRows,
  filterRows,
  sortRows,
  canShowRunningBalance,
  withRunningBalance,
  DEFAULT_SORT,
  type RegisterSplit,
  type RegisterTransaction,
} from './register';

const tx = (
  id: string,
  date_posted: string,
  description: string,
  extra: Partial<RegisterTransaction> = {},
): RegisterTransaction => ({
  id,
  date_posted,
  description,
  currency: 'EUR',
  payee_id: null,
  num: null,
  notes: null,
  tags: [],
  ...extra,
});

const split = (
  id: string,
  transaction_id: string,
  account_id: string,
  value_minor: number,
  extra: Partial<RegisterSplit> = {},
): RegisterSplit => ({
  id,
  transaction_id,
  account_id,
  value_minor,
  quantity_minor: value_minor,
  memo: null,
  reconcile_state: 'n',
  ...extra,
});

const LEDGER = {
  transactions: [
    tx('t1', '2026-01-05', 'Groceries'),
    tx('t2', '2026-01-10', 'Salary'),
    tx('t3', '2026-02-01', 'Split shop'),
  ],
  splits: new Map<string, RegisterSplit[]>([
    ['t1', [split('s1', 't1', 'bank', -4000), split('s2', 't1', 'food', 4000)]],
    ['t2', [split('s3', 't2', 'bank', 200_000), split('s4', 't2', 'salary', -200_000)]],
    [
      't3',
      [
        split('s5', 't3', 'bank', -10_000, { memo: 'weekly run' }),
        split('s6', 't3', 'food', 6000),
        split('s7', 't3', 'home', 4000),
      ],
    ],
  ]),
};

describe('buildRegisterRows — all accounts', () => {
  it('emits one row per transaction, sized by the debit side', () => {
    const rows = buildRegisterRows(LEDGER.transactions, LEDGER.splits);
    expect(rows).toHaveLength(3);
    expect(rows[0]?.amount_minor).toBe(4000);
    expect(rows[1]?.amount_minor).toBe(200_000);
    expect(rows[2]?.amount_minor).toBe(10_000);
    expect(rows[0]?.running_minor).toBeNull();
  });

  it('records the split count so the UI can render "—Split—"', () => {
    const rows = buildRegisterRows(LEDGER.transactions, LEDGER.splits);
    expect(rows[2]?.split_count).toBe(3);
    expect(rows[2]?.other_account_ids.sort()).toEqual(['bank', 'food', 'home']);
  });

  it('orders the accounts credit-side first, so a pair reads from → to', () => {
    const rows = buildRegisterRows(LEDGER.transactions, LEDGER.splits);
    // t1: bank paid, food received.
    expect(rows[0]?.other_account_ids).toEqual(['bank', 'food']);
    // t2: salary paid, bank received.
    expect(rows[1]?.other_account_ids).toEqual(['salary', 'bank']);
  });

  it('skips a transaction with no splits rather than rendering an empty row', () => {
    const rows = buildRegisterRows([tx('t9', '2026-03-01', 'Ghost')], new Map());
    expect(rows).toEqual([]);
  });
});

describe('buildRegisterRows — scoped to one account', () => {
  it('emits one row per split in that account, with its own signed amount', () => {
    const rows = buildRegisterRows(LEDGER.transactions, LEDGER.splits, {
      accountId: 'bank',
      accountCommodity: 'EUR',
    });
    expect(rows.map((r) => r.amount_minor)).toEqual([-4000, 200_000, -10_000]);
    expect(rows.map((r) => r.key)).toEqual(['s1', 's3', 's5']);
  });

  it('lists only the counterpart accounts', () => {
    const rows = buildRegisterRows(LEDGER.transactions, LEDGER.splits, { accountId: 'bank' });
    expect(rows[0]?.other_account_ids).toEqual(['food']);
    expect(rows[2]?.other_account_ids.sort()).toEqual(['food', 'home']);
  });

  it('takes the memo from the scoped split, not from a sibling', () => {
    const rows = buildRegisterRows(LEDGER.transactions, LEDGER.splits, { accountId: 'food' });
    expect(rows[1]?.memo).toBeNull();
    const bank = buildRegisterRows(LEDGER.transactions, LEDGER.splits, { accountId: 'bank' });
    expect(bank[2]?.memo).toBe('weekly run');
  });
});

describe('filterRows', () => {
  const rows = buildRegisterRows(LEDGER.transactions, LEDGER.splits);

  it('filters by date range inclusively', () => {
    expect(filterRows(rows, { from: '2026-01-10', to: '2026-01-10' })).toHaveLength(1);
  });

  it('matches text against the default haystack case-insensitively', () => {
    expect(filterRows(rows, { text: 'SALARY' }).map((r) => r.transaction_id)).toEqual(['t2']);
  });

  it('uses a caller-supplied haystack when account names must be searchable', () => {
    const matched = filterRows(rows, { text: 'expenses:home' }, (row) =>
      row.other_account_ids.includes('home') ? 'expenses:home' : '',
    );
    expect(matched.map((r) => r.transaction_id)).toEqual(['t3']);
  });

  it('keeps only multi-split transactions when asked', () => {
    expect(filterRows(rows, { splitsOnly: true }).map((r) => r.transaction_id)).toEqual(['t3']);
  });

  it('keeps rows touching any of the selected accounts', () => {
    const matched = filterRows(rows, { accountIds: new Set(['salary']) });
    expect(matched.map((r) => r.transaction_id)).toEqual(['t2']);
  });

  it('requires every listed tag to be present', () => {
    const tagged = buildRegisterRows(
      [tx('t4', '2026-03-01', 'Trip', { tags: ['travel', 'maroc'] })],
      new Map([['t4', [split('s8', 't4', 'bank', -100), split('s9', 't4', 'food', 100)]]]),
    );
    expect(filterRows(tagged, { tags: ['travel'] })).toHaveLength(1);
    expect(filterRows(tagged, { tags: ['travel', 'work'] })).toHaveLength(0);
  });

  it('returns everything for an empty filter', () => {
    expect(filterRows(rows, {})).toHaveLength(3);
  });
});

describe('sortRows', () => {
  const rows = buildRegisterRows(LEDGER.transactions, LEDGER.splits);

  it('defaults to newest first', () => {
    expect(sortRows(rows, DEFAULT_SORT).map((r) => r.transaction_id)).toEqual(['t3', 't2', 't1']);
  });

  it('sorts ascending by date', () => {
    expect(
      sortRows(rows, { key: 'date', direction: 'asc' }).map((r) => r.transaction_id),
    ).toEqual(['t1', 't2', 't3']);
  });

  it('sorts by amount numerically, not lexically', () => {
    const scoped = buildRegisterRows(LEDGER.transactions, LEDGER.splits, { accountId: 'bank' });
    expect(
      sortRows(scoped, { key: 'amount', direction: 'asc' }).map((r) => r.amount_minor),
    ).toEqual([-10_000, -4000, 200_000]);
  });

  it('sorts by description', () => {
    expect(
      sortRows(rows, { key: 'description', direction: 'asc' }).map((r) => r.description),
    ).toEqual(['Groceries', 'Salary', 'Split shop']);
  });

  it('breaks ties on a total order so the list never jitters', () => {
    const same = buildRegisterRows(
      [tx('a', '2026-01-01', 'Same'), tx('b', '2026-01-01', 'Same')],
      new Map([
        ['a', [split('x1', 'a', 'bank', -100), split('x2', 'a', 'food', 100)]],
        ['b', [split('y1', 'b', 'bank', -100), split('y2', 'b', 'food', 100)]],
      ]),
    );
    const once = sortRows(same, { key: 'description', direction: 'asc' }).map((r) => r.key);
    const twice = sortRows([...same].reverse(), { key: 'description', direction: 'asc' }).map(
      (r) => r.key,
    );
    expect(once).toEqual(twice);
  });

  it('does not mutate its input', () => {
    const before = rows.map((r) => r.key);
    sortRows(rows, { key: 'amount', direction: 'asc' });
    expect(rows.map((r) => r.key)).toEqual(before);
  });
});

describe('canShowRunningBalance', () => {
  it('is true only for a single account sorted by date', () => {
    expect(canShowRunningBalance({ key: 'date', direction: 'desc' }, { accountId: 'bank' })).toBe(true);
    expect(canShowRunningBalance({ key: 'date', direction: 'asc' }, { accountId: 'bank' })).toBe(true);
  });

  it('is false without an account scope — the number would be meaningless', () => {
    expect(canShowRunningBalance({ key: 'date', direction: 'desc' }, {})).toBe(false);
  });

  it('is false when sorted by anything but date', () => {
    expect(canShowRunningBalance({ key: 'amount', direction: 'desc' }, { accountId: 'bank' })).toBe(
      false,
    );
  });
});

describe('withRunningBalance', () => {
  const scoped = buildRegisterRows(LEDGER.transactions, LEDGER.splits, { accountId: 'bank' });

  it('accumulates oldest-first for an ascending list', () => {
    const ascending = sortRows(scoped, { key: 'date', direction: 'asc' });
    expect(withRunningBalance(ascending, 'asc').map((r) => r.running_minor)).toEqual([
      -4000,
      196_000,
      186_000,
    ]);
  });

  it('shows the same balances on a descending list, in display order', () => {
    const descending = sortRows(scoped, { key: 'date', direction: 'desc' });
    expect(withRunningBalance(descending, 'desc').map((r) => r.running_minor)).toEqual([
      186_000,
      196_000,
      -4000,
    ]);
  });

  it('carries an opening balance in', () => {
    const ascending = sortRows(scoped, { key: 'date', direction: 'asc' });
    expect(withRunningBalance(ascending, 'asc', 100_000)[0]?.running_minor).toBe(96_000);
  });

  it('leaves the source rows untouched', () => {
    withRunningBalance(scoped, 'asc');
    expect(scoped.every((r) => r.running_minor === null)).toBe(true);
  });
});

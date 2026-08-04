import { describe, it, expect } from 'vitest';
import {
  analyseHealth,
  isImbalanceAccountName,
  ledgerMonths,
  type HealthAccount,
  type HealthSplit,
  type HealthTransaction,
} from './health';
import type { HealthPrice } from './health';

const ACCOUNTS: HealthAccount[] = [
  { id: 'bank', name: 'Current', type: 'BANK', commodity: 'EUR' },
  { id: 'food', name: 'Food', type: 'EXPENSE', commodity: 'EUR' },
  { id: 'salary', name: 'Salary', type: 'INCOME', commodity: 'EUR' },
  { id: 'imb', name: 'Imbalance-EUR', type: 'BANK', commodity: 'EUR' },
];

const PRICES: HealthPrice[] = [
  {
    id: 'p1',
    commodity: 'EUR',
    currency: 'MAD',
    date: '2026-01-01',
    value_num: '1075',
    value_denom: '100',
  },
];

const tx = (id: string, date_posted: string, currency = 'EUR'): HealthTransaction => ({
  id,
  date_posted,
  currency,
});

const split = (
  id: string,
  transaction_id: string,
  account_id: string,
  value_minor: number,
): HealthSplit => ({
  id,
  transaction_id,
  account_id,
  value_minor,
  quantity_minor: value_minor,
});

const base = {
  accounts: ACCOUNTS,
  prices: PRICES,
  baseCurrency: 'EUR',
};

/** A MAD→EUR quote — the pair the plausibility guard is exercised on. */
const rate = (id: string, date: string, num: string, denom: string): HealthPrice => ({
  id,
  commodity: 'MAD',
  currency: 'EUR',
  date,
  value_num: num,
  value_denom: denom,
});

/** No ledger at all, so only the price checks can report anything. */
const EMPTY_LEDGER = {
  transactions: [],
  splits: [],
  ownBalances: new Map<string, number>(),
  incomeMonths: [],
};

describe('isImbalanceAccountName', () => {
  it('recognises the accounts GnuCash creates for unplaceable money', () => {
    expect(isImbalanceAccountName('Imbalance-EUR')).toBe(true);
    expect(isImbalanceAccountName('Orphan-MAD')).toBe(true);
    expect(isImbalanceAccountName('Imbalanced Diet')).toBe(false);
    expect(isImbalanceAccountName('Food')).toBe(false);
  });
});

describe('analyseHealth', () => {
  it('finds nothing wrong with a clean ledger', () => {
    const report = analyseHealth({
      ...base,
      transactions: [tx('t1', '2026-01-05')],
      splits: [split('s1', 't1', 'bank', -4000), split('s2', 't1', 'food', 4000)],
      ownBalances: new Map([['imb', 0]]),
      incomeMonths: [],
    });
    expect(report.issueCount).toBe(0);
  });

  it('flags a non-zero Imbalance account', () => {
    const report = analyseHealth({
      ...base,
      transactions: [],
      splits: [],
      ownBalances: new Map([['imb', -1591]]),
      incomeMonths: [],
    });
    expect(report.imbalanceAccounts).toEqual([
      { account_id: 'imb', name: 'Imbalance-EUR', commodity: 'EUR', balance_minor: -1591 },
    ]);
  });

  it('ignores an Imbalance account that has been cleared to zero', () => {
    const report = analyseHealth({
      ...base,
      transactions: [],
      splits: [],
      ownBalances: new Map([['imb', 0]]),
      incomeMonths: [],
    });
    expect(report.imbalanceAccounts).toEqual([]);
  });

  it('flags a transaction whose splits do not sum to zero', () => {
    const report = analyseHealth({
      ...base,
      transactions: [tx('t1', '2026-01-05')],
      splits: [split('s1', 't1', 'bank', -4000), split('s2', 't1', 'food', 3999)],
      ownBalances: new Map(),
      incomeMonths: [],
    });
    expect(report.unbalancedTransactions).toEqual([
      { transaction_id: 't1', date: '2026-01-05', currency: 'EUR', imbalance_minor: -1 },
    ]);
  });

  it('flags splits pointing at a missing account or transaction', () => {
    const report = analyseHealth({
      ...base,
      transactions: [tx('t1', '2026-01-05')],
      splits: [
        split('s1', 't1', 'bank', -4000),
        split('s2', 't1', 'food', 4000),
        split('s3', 't1', 'vanished', 0),
        split('s4', 'gone', 'bank', 0),
      ],
      ownBalances: new Map(),
      incomeMonths: [],
    });
    expect(report.orphanSplits).toEqual([
      { split_id: 's3', transaction_id: 't1', account_id: 'vanished', reason: 'missing-account' },
      { split_id: 's4', transaction_id: 'gone', account_id: 'bank', reason: 'missing-transaction' },
    ]);
  });

  it('flags a currency pair with no usable rate', () => {
    const report = analyseHealth({
      ...base,
      accounts: [...ACCOUNTS, { id: 'btc', name: 'Wallet', type: 'ASSET', commodity: 'BTC' }],
      transactions: [tx('t1', '2026-01-05')],
      splits: [split('s1', 't1', 'btc', -4000), split('s2', 't1', 'food', 4000)],
      ownBalances: new Map(),
      incomeMonths: [],
    });
    expect(report.missingRates).toEqual([
      { from: 'BTC', to: 'EUR', date: '2026-01-05', count: 2 },
    ]);
  });

  it('does not flag a pair the fallback chain can resolve', () => {
    const report = analyseHealth({
      ...base,
      accounts: [...ACCOUNTS, { id: 'mad', name: 'Maroc', type: 'BANK', commodity: 'MAD' }],
      transactions: [tx('t1', '2026-01-05')],
      splits: [split('s1', 't1', 'mad', -4000), split('s2', 't1', 'food', 4000)],
      ownBalances: new Map(),
      incomeMonths: [],
    });
    expect(report.missingRates).toEqual([]);
  });

  it('surfaces months with no income at all', () => {
    const report = analyseHealth({
      ...base,
      transactions: [
        tx('t1', '2026-04-15'),
        tx('t2', '2026-05-15'),
        tx('t3', '2026-06-15'),
      ],
      splits: [
        split('s1', 't1', 'bank', 200_000),
        split('s2', 't1', 'salary', -200_000),
        split('s3', 't2', 'bank', -4000),
        split('s4', 't2', 'food', 4000),
        split('s5', 't3', 'bank', 200_000),
        split('s6', 't3', 'salary', -200_000),
      ],
      ownBalances: new Map(),
    });
    expect(report.zeroIncomeMonths).toEqual([
      { month: '2026-05', income_minor: 0, kind: 'none' },
    ]);
  });

  it('surfaces a month whose income is a rounding error against every other month', () => {
    // Three normal months at ~2000, then one at 33.98 — the shape of the real
    // ledger's May 2026, where an import stopped part-way.
    const report = analyseHealth({
      ...base,
      transactions: [
        tx('t1', '2026-02-15'),
        tx('t2', '2026-03-15'),
        tx('t3', '2026-04-15'),
        tx('t4', '2026-05-15'),
      ],
      splits: [
        split('s1', 't1', 'bank', 200_000),
        split('s2', 't1', 'salary', -200_000),
        split('s3', 't2', 'bank', 200_000),
        split('s4', 't2', 'salary', -200_000),
        split('s5', 't3', 'bank', 200_000),
        split('s6', 't3', 'salary', -200_000),
        split('s7', 't4', 'bank', 3398),
        split('s8', 't4', 'salary', -3398),
      ],
      ownBalances: new Map(),
    });
    expect(report.zeroIncomeMonths).toEqual([
      { month: '2026-05', income_minor: 3398, kind: 'negligible' },
    ]);
  });

  it('leaves a merely lean month alone', () => {
    const report = analyseHealth({
      ...base,
      transactions: [tx('t1', '2026-04-15'), tx('t2', '2026-05-15')],
      splits: [
        split('s1', 't1', 'bank', 200_000),
        split('s2', 't1', 'salary', -200_000),
        // Half a normal month is lean, not missing.
        split('s3', 't2', 'bank', 100_000),
        split('s4', 't2', 'salary', -100_000),
      ],
      ownBalances: new Map(),
    });
    expect(report.zeroIncomeMonths).toEqual([]);
  });

  it('does not count a zero-amount income split as income', () => {
    const report = analyseHealth({
      ...base,
      transactions: [tx('t1', '2026-05-15')],
      splits: [split('s1', 't1', 'salary', 0), split('s2', 't1', 'bank', 0)],
      ownBalances: new Map(),
    });
    expect(report.zeroIncomeMonths).toEqual([
      { month: '2026-05', income_minor: 0, kind: 'none' },
    ]);
  });

  it('totals every category into issueCount', () => {
    const report = analyseHealth({
      ...base,
      transactions: [tx('t1', '2026-05-15')],
      splits: [split('s1', 't1', 'bank', -4000), split('s2', 't1', 'food', 3999)],
      ownBalances: new Map([['imb', 100]]),
    });
    // 1 imbalance account + 1 unbalanced transaction + 1 zero-income month
    expect(report.issueCount).toBe(3);
  });

  it('lists a quote too far from its pair median, with the median it lost to', () => {
    const prices: HealthPrice[] = [
      rate('r1', '2026-05-27', '939', '10000'),
      rate('r2', '2026-05-29', '24', '241'),
      rate('r3', '2026-05-31', '227', '2300'),
      rate('r4', '2026-06-03', '1', '1'),
    ];
    const report = analyseHealth({ ...base, ...EMPTY_LEDGER, prices });

    expect(report.implausibleRates).toHaveLength(1);
    const issue = report.implausibleRates[0];
    expect(issue?.price_id).toBe('r4');
    expect(issue?.commodity).toBe('MAD');
    expect(issue?.currency).toBe('EUR');
    expect(issue?.date).toBe('2026-06-03');
    expect(issue?.value).toBe('1/1');
    expect(issue?.median_approx).toBeGreaterThan(0.09);
    expect(issue?.median_approx).toBeLessThan(0.1);
    expect(issue?.deviation).toBeGreaterThan(10);
    expect(issue?.flagged).toBe(false);
  });

  it('still lists a rate the user chose to keep, marked as kept', () => {
    const prices: HealthPrice[] = [
      rate('r1', '2026-05-27', '939', '10000'),
      rate('r2', '2026-05-29', '24', '241'),
      rate('r3', '2026-05-31', '227', '2300'),
      { ...rate('r4', '2026-06-03', '1', '1'), implausible: true },
    ];
    const report = analyseHealth({ ...base, ...EMPTY_LEDGER, prices });
    expect(report.implausibleRates.map((i) => i.flagged)).toEqual([true]);
  });

  it('finds nothing to flag in a set of sound quotes', () => {
    const prices: HealthPrice[] = [
      rate('r1', '2026-05-27', '939', '10000'),
      rate('r2', '2026-05-29', '24', '241'),
      rate('r3', '2026-05-31', '227', '2300'),
      rate('r4', '2026-06-03', '968', '10000'),
    ];
    const report = analyseHealth({ ...base, ...EMPTY_LEDGER, prices });
    expect(report.implausibleRates).toEqual([]);
  });
});

describe('ledgerMonths', () => {
  it('spans first to last transaction inclusively', () => {
    expect(
      ledgerMonths([tx('a', '2024-12-31'), tx('b', '2025-02-02'), tx('c', '2025-01-15')]),
    ).toEqual(['2024-12', '2025-01', '2025-02']);
  });

  it('is empty for an empty ledger', () => {
    expect(ledgerMonths([])).toEqual([]);
  });
});

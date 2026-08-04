import { describe, it, expect } from 'vitest';
import {
  baseBalances,
  ownBalances,
  rollUpBalances,
  convertTotals,
  totalInCurrency,
  runningBalance,
  runningBalanceDescending,
  monthlyTotals,
  subtreeSet,
  type BalanceAccount,
} from './ledger';
import type { PriceLike } from './fx';
import type { CommodityUnit } from './types';

const account = (
  id: string,
  parent_id: string | null,
  commodity = 'EUR',
): BalanceAccount => ({
  id,
  parent_id,
  name: id,
  type: 'ASSET',
  commodity,
});

const EUR: CommodityUnit = { code: 'EUR', fraction: 100 };
const MAD: CommodityUnit = { code: 'MAD', fraction: 100 };
const UNITS = new Map<string, CommodityUnit>([
  ['EUR', EUR],
  ['MAD', MAD],
]);

// 1 EUR = 10.75 MAD, close to the real rate in the user's file.
const PRICES: PriceLike[] = [
  { commodity: 'EUR', currency: 'MAD', date: '2026-01-01', value_num: '1075', value_denom: '100' },
];

describe('ownBalances', () => {
  it('sums quantity_minor per account', () => {
    const balances = ownBalances([
      { account_id: 'a', quantity_minor: 1000 },
      { account_id: 'a', quantity_minor: -250 },
      { account_id: 'b', quantity_minor: 7 },
    ]);
    expect(balances.get('a')).toBe(750);
    expect(balances.get('b')).toBe(7);
  });

  it('keeps splits on unknown accounts so the orphan detector can see them', () => {
    const balances = ownBalances([{ account_id: 'ghost', quantity_minor: 5 }]);
    expect(balances.get('ghost')).toBe(5);
  });
});

describe('rollUpBalances', () => {
  const accounts = [
    account('assets', null),
    account('bank', 'assets'),
    account('savings', 'assets'),
    account('pot', 'savings'),
  ];

  it('adds descendants into every ancestor exactly once', () => {
    const balances = rollUpBalances(
      accounts,
      new Map([
        ['bank', 10_000],
        ['savings', 500],
        ['pot', 2500],
      ]),
    );

    expect(balances.get('pot')?.subtreeOwn).toBe(2500);
    expect(balances.get('savings')?.subtreeOwn).toBe(3000);
    expect(balances.get('assets')?.subtreeOwn).toBe(13_000);
    // A parent with no splits of its own still reports zero for itself.
    expect(balances.get('assets')?.own).toBe(0);
  });

  it('keeps a separate total per commodity and flags the mix', () => {
    const mixed = [account('assets', null), account('eur', 'assets'), account('mad', 'assets', 'MAD')];
    const balances = rollUpBalances(
      mixed,
      new Map([
        ['eur', 10_000],
        ['mad', 50_000],
      ]),
    );

    const root = balances.get('assets');
    expect(root?.mixed).toBe(true);
    expect(root?.subtree.get('EUR')).toBe(10_000);
    expect(root?.subtree.get('MAD')).toBe(50_000);
    // The root is a EUR account, so its "own commodity" view is the EUR leg only.
    expect(root?.subtreeOwn).toBe(10_000);

    expect(balances.get('mad')?.mixed).toBe(false);
  });

  it('drops commodities whose subtree total is zero', () => {
    const balances = rollUpBalances(
      [account('assets', null), account('mad', 'assets', 'MAD')],
      new Map([['mad', 0]]),
    );
    expect(balances.get('assets')?.subtree.size).toBe(0);
  });

  it('does not recurse on a parent cycle', () => {
    const cyclic = [
      { ...account('a', 'b') },
      { ...account('b', 'a') },
    ];
    const balances = rollUpBalances(cyclic, new Map([['a', 100]]));
    expect(balances.get('a')?.own).toBe(100);
    expect(balances.get('b')?.own).toBe(0);
  });

  it('handles a deep chain without blowing the stack', () => {
    const deep: BalanceAccount[] = [];
    for (let i = 0; i < 5000; i++) {
      deep.push(account(`n${i}`, i === 0 ? null : `n${i - 1}`));
    }
    const balances = rollUpBalances(deep, new Map([['n4999', 1]]));
    expect(balances.get('n0')?.subtreeOwn).toBe(1);
  });
});

describe('convertTotals', () => {
  it('converts each commodity leg and sums them', () => {
    const totals = new Map([
      ['EUR', 10_000],
      ['MAD', 107_500],
    ]);
    const result = convertTotals(totals, EUR, UNITS, '2026-06-01', PRICES);
    // 1075.00 MAD / 10.75 = 100.00 EUR
    expect(result.minor).toBe(20_000);
    expect(result.missing).toEqual([]);
  });

  it('reports a missing rate instead of assuming 1.0', () => {
    const totals = new Map([['BTC', 100]]);
    const result = convertTotals(totals, EUR, UNITS, '2026-06-01', PRICES);
    expect(result.minor).toBe(0);
    expect(result.missing).toEqual(['BTC']);
  });
});

describe('totalInCurrency', () => {
  it('sums own balances only, so a parent never double-counts its children', () => {
    const accounts = new Map(
      [account('assets', null), account('bank', 'assets')].map((a) => [a.id, a]),
    );
    const own = new Map([
      ['assets', 0],
      ['bank', 10_000],
    ]);
    const total = totalInCurrency(
      ['assets', 'bank'],
      accounts,
      own,
      EUR,
      UNITS,
      '2026-06-01',
      PRICES,
    );
    expect(total.minor).toBe(10_000);
  });
});

describe('runningBalance', () => {
  it('accumulates oldest-first from an opening balance', () => {
    expect(runningBalance([100, -30, 5], 1000)).toEqual([1100, 1070, 1075]);
  });

  it('starts at zero by default', () => {
    expect(runningBalance([500, 500])).toEqual([500, 1000]);
  });

  it('returns nothing for no rows', () => {
    expect(runningBalance([])).toEqual([]);
  });

  it('reverses correctly for a newest-first list', () => {
    // Displayed newest-first: [5, -30, 100] over an opening of 1000.
    expect(runningBalanceDescending([5, -30, 100], 1000)).toEqual([1075, 1070, 1100]);
  });

  it('ends on the same total whichever direction it is computed in', () => {
    const amounts = [1234, -99, 4000, -4000, 1];
    const ascending = runningBalance(amounts, 0);
    const descending = runningBalanceDescending([...amounts].reverse(), 0);
    expect(descending[0]).toBe(ascending[ascending.length - 1]);
  });
});

describe('monthlyTotals', () => {
  it('buckets by YYYY-MM and honours the account filter', () => {
    const totals = monthlyTotals(
      [
        { account_id: 'salary', quantity_minor: -200_000, date: '2026-01-15' },
        { account_id: 'salary', quantity_minor: -200_000, date: '2026-02-15' },
        { account_id: 'food', quantity_minor: 4000, date: '2026-02-16' },
      ],
      (id) => id === 'salary',
    );
    expect(totals.get('2026-01')).toBe(-200_000);
    expect(totals.get('2026-02')).toBe(-200_000);
    expect(totals.has('2026-03')).toBe(false);
  });
});

describe('subtreeSet', () => {
  it('includes the roots and everything beneath them', () => {
    const accounts = [
      account('expenses', null),
      account('food', 'expenses'),
      account('groceries', 'food'),
      account('income', null),
    ];
    expect([...subtreeSet(['expenses'], accounts)].sort()).toEqual([
      'expenses',
      'food',
      'groceries',
    ]);
  });
});

describe('baseBalances', () => {
  const accounts = [
    account('assets', null),
    account('bank', 'assets'),
    account('cash-mad', 'assets', 'MAD'),
    account('wallet-mad', 'cash-mad', 'MAD'),
  ];

  it('converts each account once and adds the converted amounts up the tree', () => {
    const own = new Map([
      ['bank', 100_000],
      ['cash-mad', 506_350],
      ['wallet-mad', 1_000],
    ]);
    const base = baseBalances(accounts, own, EUR, UNITS, '2026-06-01', PRICES);

    // 5063.50 MAD ÷ 10.75 = 471.02 (rounded once), 10.00 MAD = 0.93.
    expect(base.own.get('cash-mad')).toBe(47_102);
    expect(base.own.get('wallet-mad')).toBe(93);
    expect(base.own.get('bank')).toBe(100_000);

    // A parent is the exact sum of its children — no second rounding.
    expect(base.subtree.get('cash-mad')).toBe(47_102 + 93);
    expect(base.subtree.get('assets')).toBe(100_000 + 47_102 + 93);
  });

  it('agrees with converting each account separately, which convertTotals does not', () => {
    const own = new Map([
      ['cash-mad', 5_000],
      ['wallet-mad', 5_000],
    ]);
    const base = baseBalances(accounts, own, EUR, UNITS, '2026-06-01', PRICES);
    // 50.00 MAD → 4.651…, so each account rounds to 465 and the subtree is 930.
    // Converting the 100.00 MAD total once would give 930 too here; what matters
    // is that the parent equals the sum of the rows shown beneath it.
    expect(base.own.get('cash-mad')).toBe(465);
    expect(base.subtree.get('cash-mad')).toBe(930);
  });

  it('reports a missing rate per subtree instead of assuming 1.0', () => {
    const own = new Map([['cash-mad', 506_350]]);
    const base = baseBalances(accounts, own, EUR, UNITS, '2026-06-01', []);
    expect(base.own.get('cash-mad')).toBe(0);
    expect(base.missing.get('cash-mad')).toEqual(['MAD']);
    // The gap propagates upward, so a parent total can say it is understated.
    expect(base.missing.get('assets')).toEqual(['MAD']);
  });

  it('still converts an account stranded by a broken parent link', () => {
    const orphan = [{ ...account('lost', 'nowhere', 'MAD') }];
    const base = baseBalances(orphan, new Map([['lost', 107_500]]), EUR, UNITS, '2026-06-01', PRICES);
    expect(base.subtree.get('lost')).toBe(10_000);
  });
});

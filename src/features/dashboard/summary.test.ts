import { describe, it, expect } from 'vitest';
import { buildTree, fullNameIndex, indexById } from '@/domain/accounts';
import { baseBalances, ownBalances, rollUpBalances } from '@/domain/ledger';
import type {
  Account,
  Commodity,
  CommodityUnit,
  Payee,
  Split,
  Transaction,
} from '@/domain/types';
import type { LedgerPrice } from '@/features/ledger/LedgerContext';
import type { LedgerSnapshot } from '@/features/ledger/LedgerContext';
import { buildSummary, percentChange } from './summary';

// ---------------------------------------------------------------------------
// A ledger snapshot built the same way LedgerProvider builds it, so the summary
// is tested against the exact shape it sees in the app.
// ---------------------------------------------------------------------------

const commodity = (code: string, symbol: string): Commodity => ({
  id: code,
  user_id: '',
  updated_at: '',
  deleted_at: null,
  code,
  name: code,
  kind: 'currency',
  fraction: 100,
  symbol,
  quote_source: null,
});

const EUR = commodity('EUR', '€');
const MAD = commodity('MAD', 'DH');

const account = (
  id: string,
  type: Account['type'],
  parent_id: string | null = null,
  extra: Partial<Account> = {},
): Account => ({
  id,
  user_id: '',
  updated_at: '',
  deleted_at: null,
  parent_id,
  name: id,
  type,
  commodity: 'EUR',
  code: null,
  description: null,
  notes: null,
  placeholder: false,
  hidden: false,
  color: null,
  icon: null,
  sort_order: 0,
  closed: false,
  legacy_id: null,
  ...extra,
});

const transaction = (id: string, date_posted: string, currency = 'EUR'): Transaction => ({
  id,
  user_id: '',
  updated_at: '',
  deleted_at: null,
  date_posted,
  date_entered: `${date_posted}T00:00:00.000Z`,
  description: id,
  num: null,
  currency,
  notes: null,
  payee_id: null,
  tags: [],
  legacy_id: null,
});

const split = (
  id: string,
  transaction_id: string,
  account_id: string,
  value_minor: number,
  quantity_minor = value_minor,
): Split => ({
  id,
  user_id: '',
  updated_at: '',
  deleted_at: null,
  transaction_id,
  account_id,
  value_minor,
  quantity_minor,
  memo: null,
  action: null,
  reconcile_state: 'n',
  reconcile_date: null,
});

function snapshot(input: {
  accounts: Account[];
  transactions: Transaction[];
  splits: Split[];
  commodities?: Commodity[];
  prices?: LedgerPrice[];
  asOf: string;
}): LedgerSnapshot {
  const commodities = input.commodities ?? [EUR];
  const accounts = input.accounts;
  const splits = input.splits;

  const transactions = [...input.transactions].sort((a, b) =>
    a.date_posted < b.date_posted ? 1 : a.date_posted > b.date_posted ? -1 : 0,
  );

  const splitsByTransaction = new Map<string, Split[]>();
  const splitsByAccount = new Map<string, Split[]>();
  for (const s of splits) {
    const byTx = splitsByTransaction.get(s.transaction_id) ?? [];
    byTx.push(s);
    splitsByTransaction.set(s.transaction_id, byTx);
    const byAccount = splitsByAccount.get(s.account_id) ?? [];
    byAccount.push(s);
    splitsByAccount.set(s.account_id, byAccount);
  }

  const own = ownBalances(splits);
  const payees: Payee[] = [];
  const units = new Map<string, CommodityUnit>(
    commodities.map((c) => [c.code, { code: c.code, fraction: c.fraction }]),
  );
  const base = commodities.find((c) => c.code === 'EUR') ?? EUR;
  const prices = input.prices ?? [];

  return {
    ready: true,
    accounts,
    accountById: indexById(accounts),
    tree: buildTree(accounts),
    fullNames: fullNameIndex(accounts),
    commodities,
    commodityByCode: new Map(commodities.map((c) => [c.code, c])),
    units,
    base,
    prices,
    transactions,
    transactionById: new Map(transactions.map((t) => [t.id, t])),
    splits,
    splitsByTransaction,
    splitsByAccount,
    payees,
    payeeById: new Map(),
    own,
    balances: rollUpBalances(accounts, own),
    base_balances: baseBalances(accounts, own, base, units, input.asOf, prices),
    asOf: input.asOf,
  };
}

// Shaped like the real GnuCash tree: one `Expenses` parent over the categories,
// so the top-level grouping has to report Food/Home rather than "Expenses".
const ACCOUNTS = [
  account('bank', 'BANK'),
  account('card', 'CREDIT'),
  account('salary', 'INCOME'),
  account('Expenses', 'EXPENSE'),
  account('food', 'EXPENSE', 'Expenses'),
  account('groceries', 'EXPENSE', 'food'),
  account('home', 'EXPENSE', 'Expenses'),
];

/** Two salaried months, one with no income at all. */
const LEDGER = snapshot({
  accounts: ACCOUNTS,
  asOf: '2026-08-04',
  transactions: [
    transaction('t1', '2026-07-01'),
    transaction('t2', '2026-07-05'),
    transaction('t3', '2026-08-02'),
    transaction('t4', '2026-08-03'),
  ],
  splits: [
    // July: 2000 in, 400 out (300 groceries + 100 home)
    split('s1', 't1', 'bank', 200_000),
    split('s2', 't1', 'salary', -200_000),
    split('s3', 't2', 'bank', -40_000),
    split('s4', 't2', 'groceries', 30_000),
    split('s5', 't2', 'home', 10_000),
    // August: no income, 250 out on groceries
    split('s6', 't3', 'bank', -25_000),
    split('s7', 't3', 'groceries', 25_000),
    // August: 500 on the credit card, spent on home
    split('s8', 't4', 'card', -50_000),
    split('s9', 't4', 'home', 50_000),
  ],
});

describe('buildSummary — net worth', () => {
  it('nets liabilities off assets', () => {
    const summary = buildSummary(LEDGER);
    // bank: +2000 −400 −250 = 1350.00; card: −500.00
    expect(summary.assets).toBe(135_000);
    expect(summary.liabilities).toBe(-50_000);
    expect(summary.netWorth).toBe(85_000);
  });

  it('reconstructs the previous month by unwinding this month movements', () => {
    const summary = buildSummary(LEDGER);
    // End of July: bank 1600.00, no card balance yet.
    expect(summary.netWorthPrevious).toBe(160_000);
  });

  it('returns a 12-point series ending at the current total', () => {
    const summary = buildSummary(LEDGER);
    expect(summary.netWorthSeries).toHaveLength(12);
    expect(summary.netWorthSeries[11]?.month).toBe('2026-08');
    expect(summary.netWorthSeries[11]?.minor).toBe(85_000);
  });
});

describe('buildSummary — monthly flows', () => {
  it('reads income as positive despite its stored credit sign', () => {
    const july = buildSummary(LEDGER).months.find((m) => m.month === '2026-07');
    expect(july?.income).toBe(200_000);
    expect(july?.expense).toBe(40_000);
    expect(july?.net).toBe(160_000);
  });

  it('reports the current month, which has no income at all', () => {
    const summary = buildSummary(LEDGER);
    expect(summary.thisMonth.month).toBe('2026-08');
    expect(summary.thisMonth.income).toBe(0);
    expect(summary.thisMonth.expense).toBe(75_000);
    expect(summary.thisMonth.net).toBe(-75_000);
  });

  it('averages the trailing twelve months, this month excluded', () => {
    const summary = buildSummary(LEDGER);
    // Only July has income across the trailing window: 2000 / 12 months.
    expect(summary.trailingAverage.income).toBe(Math.round(200_000 / 12));
  });
});

describe('buildSummary — categories', () => {
  it('rolls a sub-category up to its top-level expense parent', () => {
    const summary = buildSummary(LEDGER);
    const names = summary.topCategories.map((c) => c.name);
    expect(names).toContain('food');
    expect(names).not.toContain('groceries');
  });

  it('groups below the single Expenses root, not at it', () => {
    // Grouping at the highest expense ancestor would collapse the whole month
    // into one "Expenses" bar, which says nothing.
    const names = buildSummary(LEDGER).topCategories.map((c) => c.name);
    expect(names).not.toContain('Expenses');
    expect(names.sort()).toEqual(['food', 'home']);
  });

  it('reports a split posted directly on the expense root as its own category', () => {
    const direct = snapshot({
      accounts: [account('bank', 'BANK'), account('Expenses', 'EXPENSE')],
      asOf: '2026-08-04',
      transactions: [transaction('t1', '2026-08-01')],
      splits: [split('s1', 't1', 'bank', -1000), split('s2', 't1', 'Expenses', 1000)],
    });
    expect(buildSummary(direct).topCategories.map((c) => c.name)).toEqual(['Expenses']);
  });

  it('ranks by spend and reports each share of the month', () => {
    const summary = buildSummary(LEDGER);
    expect(summary.topCategories[0]?.name).toBe('home');
    expect(summary.topCategories[0]?.minor).toBe(50_000);
    expect(summary.topCategories[1]?.minor).toBe(25_000);
    expect(summary.topCategories[0]?.share).toBeCloseTo(2 / 3, 5);
  });
});

describe('buildSummary — multi-currency', () => {
  const MULTI = snapshot({
    accounts: [
      account('bank', 'BANK'),
      account('maroc', 'BANK', null, { commodity: 'MAD' }),
      account('salary', 'INCOME'),
    ],
    commodities: [EUR, MAD],
    prices: [
      {
        id: 'p1',
        commodity: 'EUR',
        currency: 'MAD',
        date: '2026-01-01',
        value_num: '1075',
        value_denom: '100',
        implausible: false,
        source: 'import',
      },
    ],
    asOf: '2026-08-04',
    transactions: [transaction('t1', '2026-08-01')],
    splits: [
      // 100.00 EUR out of the EUR account, 1075.00 MAD into the MAD account.
      split('s1', 't1', 'bank', -10_000),
      split('s2', 't1', 'maroc', 10_000, 107_500),
    ],
  });

  it('converts a MAD balance into the base currency at the current rate', () => {
    const summary = buildSummary(MULTI);
    // −100.00 EUR + (1075.00 MAD ÷ 10.75) = −100 + 100 = 0
    expect(summary.assets).toBe(0);
    expect(summary.missingRates).toEqual([]);
  });

  it('groups the account cards by their own commodity', () => {
    const summary = buildSummary(MULTI);
    expect([...summary.liquidAccounts.keys()].sort()).toEqual(['EUR', 'MAD']);
    expect(summary.liquidAccounts.get('MAD')?.[0]?.minor).toBe(107_500);
    expect(summary.liquidAccounts.get('MAD')?.[0]?.baseMinor).toBe(10_000);
  });

  it('names the commodities it could not convert rather than silently zeroing them', () => {
    const broken = snapshot({
      accounts: [account('crypto', 'ASSET', null, { commodity: 'BTC' })],
      commodities: [EUR, { ...commodity('BTC', '₿'), fraction: 100_000_000 }],
      asOf: '2026-08-04',
      transactions: [transaction('t1', '2026-08-01')],
      splits: [split('s1', 't1', 'crypto', 100_000_000)],
    });
    expect(buildSummary(broken).missingRates).toEqual(['BTC']);
  });
});

describe('percentChange', () => {
  it('computes a signed ratio', () => {
    expect(percentChange(150, 100)).toBeCloseTo(0.5, 6);
    expect(percentChange(50, 100)).toBeCloseTo(-0.5, 6);
  });

  it('uses the magnitude of the baseline, so a negative baseline still reads correctly', () => {
    expect(percentChange(-50, -100)).toBeCloseTo(0.5, 6);
  });

  it('is undefined against a zero baseline rather than infinite', () => {
    expect(percentChange(100, 0)).toBeNull();
  });
});

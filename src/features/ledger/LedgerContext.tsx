/**
 * The one place the whole ledger is loaded and indexed.
 *
 * Every screen reads from here instead of querying Dexie itself. That matters
 * for two reasons:
 *
 * 1. **Consistency** — the tree, the register and the dashboard all see the same
 *    snapshot, so a balance can never disagree with the rows that produced it.
 * 2. **Cost** — each table is watched by its own `useLiveQuery`, and each
 *    derived index is its own `useMemo`. Editing a split re-indexes splits; it
 *    does not rebuild the account tree, and typing in a filter box rebuilds
 *    nothing at all.
 *
 * The dataset is small enough to hold in memory by design (see
 * docs/ARCHITECTURE.md — under 50k splits), which is what makes exact,
 * whole-ledger balances affordable on every render.
 */

import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';

import { db } from '@/db/db';
import { buildTree, fullNameIndex, indexById, type AccountNode } from '@/domain/accounts';
import { today } from '@/domain/dates';
import { BASE_CURRENCY, type PriceLike } from '@/domain/fx';
import {
  baseBalances,
  ownBalances,
  rollUpBalances,
  type AccountBalance,
  type BaseBalances,
} from '@/domain/ledger';
import type {
  Account,
  Commodity,
  CommodityUnit,
  IsoDate,
  Minor,
  Payee,
  Price,
  PriceSource,
  Split,
  Transaction,
} from '@/domain/types';

/**
 * A price as the app reads it: the lookup shape plus the identity and flag the
 * data-health panel needs to act on the row.
 */
export interface LedgerPrice extends PriceLike {
  id: string;
  implausible: boolean;
  source: PriceSource;
}

export interface LedgerSnapshot {
  ready: boolean;

  accounts: Account[];
  accountById: Map<string, Account>;
  /** Roots of the account forest, `ROOT` placeholders included. */
  tree: Array<AccountNode<Account>>;
  /** id → "Expenses:Food:Groceries" */
  fullNames: Map<string, string>;

  commodities: Commodity[];
  commodityByCode: Map<string, Commodity>;
  units: Map<string, CommodityUnit>;
  /** The base currency's commodity row — EUR unless the seed changed. */
  base: Commodity;

  prices: LedgerPrice[];

  transactions: Transaction[];
  transactionById: Map<string, Transaction>;
  splits: Split[];
  splitsByTransaction: Map<string, Split[]>;
  splitsByAccount: Map<string, Split[]>;

  payees: Payee[];
  payeeById: Map<string, Payee>;

  /** Account id → sum of its own splits, in its own commodity. */
  own: Map<string, Minor>;
  /** Account id → own balance plus every descendant, per commodity. */
  balances: Map<string, AccountBalance>;
  /**
   * The same balances restated in the base currency at today's rate, converted
   * once per account. Every screen that shows a base-currency figure reads it
   * from here, which is what makes the account tree, the balance sheet and the
   * dashboard agree to the cent instead of to within a rounding error.
   */
  base_balances: BaseBalances;

  /** Date used for "current rate" conversions. */
  asOf: IsoDate;
}

const FALLBACK_BASE: Commodity = {
  id: 'base-fallback',
  user_id: '',
  updated_at: '',
  deleted_at: null,
  code: BASE_CURRENCY,
  name: 'Euro',
  kind: 'currency',
  fraction: 100,
  symbol: '€',
  quote_source: null,
};

const LedgerContext = createContext<LedgerSnapshot | null>(null);

const live = <T extends { deleted_at: string | null }>(row: T): boolean => row.deleted_at === null;

export function LedgerProvider({ children }: { children: ReactNode }) {
  const accountRows = useLiveQuery(() => db.accounts.filter(live).toArray(), []);
  const commodityRows = useLiveQuery(() => db.commodities.filter(live).toArray(), []);
  const priceRows = useLiveQuery(() => db.prices.filter(live).toArray(), []);
  const payeeRows = useLiveQuery(() => db.payees.filter(live).toArray(), []);
  const transactionRows = useLiveQuery(() => db.transactions.filter(live).toArray(), []);
  const splitRows = useLiveQuery(() => db.splits.filter(live).toArray(), []);

  const accounts = useMemo(() => accountRows ?? [], [accountRows]);
  const commodities = useMemo(() => commodityRows ?? [], [commodityRows]);
  const payees = useMemo(() => payeeRows ?? [], [payeeRows]);
  const splits = useMemo(() => splitRows ?? [], [splitRows]);

  // Newest first: the register's default order, and the order every "recent"
  // list wants. Sorting once here saves every consumer doing it.
  const transactions = useMemo(() => {
    const rows = [...(transactionRows ?? [])];
    rows.sort((a, b) =>
      a.date_posted < b.date_posted ? 1 : a.date_posted > b.date_posted ? -1 : a.id < b.id ? 1 : -1,
    );
    return rows;
  }, [transactionRows]);

  const accountById = useMemo(() => indexById(accounts), [accounts]);
  const tree = useMemo(() => buildTree(accounts), [accounts]);
  const fullNames = useMemo(() => fullNameIndex(accounts), [accounts]);

  const commodityByCode = useMemo(
    () => new Map(commodities.map((c) => [c.code, c])),
    [commodities],
  );
  const units = useMemo(
    () =>
      new Map<string, CommodityUnit>(
        commodities.map((c) => [c.code, { code: c.code, fraction: c.fraction }]),
      ),
    [commodities],
  );
  const base = commodityByCode.get(BASE_CURRENCY) ?? FALLBACK_BASE;

  const prices = useMemo<LedgerPrice[]>(
    () =>
      (priceRows ?? []).map((p: Price) => ({
        id: p.id,
        commodity: p.commodity,
        currency: p.currency,
        date: p.date,
        value_num: p.value_num,
        value_denom: p.value_denom,
        // Rows written before the plausibility guard (or by a peer running an
        // older build) have no flag; absent means not flagged.
        implausible: p.implausible === true,
        source: p.source,
      })),
    [priceRows],
  );

  const transactionById = useMemo(
    () => new Map(transactions.map((t) => [t.id, t])),
    [transactions],
  );

  const splitsByTransaction = useMemo(() => {
    const map = new Map<string, Split[]>();
    for (const s of splits) {
      const list = map.get(s.transaction_id);
      if (list) list.push(s);
      else map.set(s.transaction_id, [s]);
    }
    return map;
  }, [splits]);

  const splitsByAccount = useMemo(() => {
    const map = new Map<string, Split[]>();
    for (const s of splits) {
      const list = map.get(s.account_id);
      if (list) list.push(s);
      else map.set(s.account_id, [s]);
    }
    return map;
  }, [splits]);

  const payeeById = useMemo(() => new Map(payees.map((p) => [p.id, p])), [payees]);

  const own = useMemo(() => ownBalances(splits), [splits]);
  const balances = useMemo(() => rollUpBalances(accounts, own), [accounts, own]);

  const asOf = useMemo(() => today(), []);

  const base_balances = useMemo(
    () => baseBalances(accounts, own, base, units, asOf, prices),
    [accounts, own, base, units, asOf, prices],
  );

  const ready =
    accountRows !== undefined &&
    commodityRows !== undefined &&
    priceRows !== undefined &&
    payeeRows !== undefined &&
    transactionRows !== undefined &&
    splitRows !== undefined;

  const value = useMemo<LedgerSnapshot>(
    () => ({
      ready,
      accounts,
      accountById,
      tree,
      fullNames,
      commodities,
      commodityByCode,
      units,
      base,
      prices,
      transactions,
      transactionById,
      splits,
      splitsByTransaction,
      splitsByAccount,
      payees,
      payeeById,
      own,
      balances,
      base_balances,
      asOf,
    }),
    [
      ready,
      accounts,
      accountById,
      tree,
      fullNames,
      commodities,
      commodityByCode,
      units,
      base,
      prices,
      transactions,
      transactionById,
      splits,
      splitsByTransaction,
      splitsByAccount,
      payees,
      payeeById,
      own,
      balances,
      base_balances,
      asOf,
    ],
  );

  return <LedgerContext.Provider value={value}>{children}</LedgerContext.Provider>;
}

export function useLedger(): LedgerSnapshot {
  const value = useContext(LedgerContext);
  if (!value) throw new Error('useLedger must be used inside a <LedgerProvider>');
  return value;
}

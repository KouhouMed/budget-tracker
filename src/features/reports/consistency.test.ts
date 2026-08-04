/**
 * @vitest-environment jsdom
 *
 * **Three screens, one number.**
 *
 * The account tree, the balance sheet and the dashboard headline all answer
 * "what is this worth in euros today". They read the same ledger and they must
 * print the same figure — not a figure that agrees to within a rounding error,
 * the same figure. This test holds them to that against the user's real
 * GnuCash files, because the disagreement it was written for was invisible in
 * synthetic data: it needs a real MAD account with 233 splits behind it.
 *
 * The arithmetic that makes it pass is documented in `domain/fx.ts`
 * (`convertMany`): rounding does not distribute over addition, so conversion
 * happens on an aggregated balance and rounds once, never per split.
 *
 * The expected euro figures below were derived independently, from the raw XML
 * with exact rational arithmetic, rounding only at the last step — not from
 * this app's own output.
 */

import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { describe, it, expect, beforeAll } from 'vitest';

import { buildTree, fullNameIndex, indexById } from '@/domain/accounts';
import { baseBalances, ownBalances, rollUpBalances } from '@/domain/ledger';
import { amountSelector, balanceSheet, buildReportRows } from '@/domain/reports';
import type {
  Account,
  Commodity,
  CommodityUnit,
  IsoDate,
  Minor,
  Split,
  Transaction,
} from '@/domain/types';
import { readGnuCashFile } from '@/features/import/gnucash/decode';
import { parseGnuCashXml } from '@/features/import/gnucash/parse';
import { mergeBooks, type MergedLedger } from '@/features/import/gnucash/map';
import { ACCOUNT_GROUPS, groupTree } from '@/features/ledger/groups';
import { buildSummary } from '@/features/dashboard/summary';
import type { LedgerPrice, LedgerSnapshot } from '@/features/ledger/LedgerContext';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const FILES = ['Finance_2025.xac', 'Finance_2026.gnucash'];

/**
 * Fixed, so the test does not change its mind at midnight. Later than every
 * price in the files, which is what "the current rate" means.
 */
const AS_OF: IsoDate = '2026-08-04';

/** Independently derived: 5,063.50 MAD × 2937/31250, rounded once. */
const MAD_HOLDING_MINOR = 506_350;
const MAD_IN_EUR_MINOR = 47_589;
const NET_WORTH_MINOR = 960_601;

const meta = { user_id: '', updated_at: '', deleted_at: null } as const;

async function loadLedger(): Promise<MergedLedger> {
  const books = [];
  for (const name of FILES) {
    const buf = readFileSync(resolve(ROOT, name));
    const { xml } = await readGnuCashFile(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength));
    books.push(parseGnuCashXml(xml));
  }
  return mergeBooks(books);
}

/**
 * The merged import, shaped exactly as `LedgerProvider` shapes it.
 *
 * GnuCash GUIDs stand in for row ids — the identity does not matter here, only
 * that the three consumers see one ledger.
 */
function toSnapshot(merged: MergedLedger): LedgerSnapshot {
  const commodities: Commodity[] = merged.commodities.map((c) => ({
    id: c.code,
    ...meta,
    code: c.code,
    name: c.name,
    kind: c.kind,
    fraction: c.fraction,
    symbol: c.symbol,
    quote_source: c.quote_source,
  }));

  const accounts: Account[] = merged.accounts.map((a) => ({
    id: a.legacy_id,
    ...meta,
    parent_id: a.parent_legacy_id,
    name: a.name,
    type: a.type,
    commodity: a.commodity,
    code: a.code,
    description: a.description,
    notes: a.notes,
    placeholder: a.placeholder,
    hidden: a.hidden,
    color: a.color,
    icon: null,
    sort_order: a.sort_order,
    closed: a.closed,
    legacy_id: a.legacy_id,
  }));

  const transactions: Transaction[] = [];
  const splits: Split[] = [];
  for (const t of merged.transactions) {
    transactions.push({
      id: t.legacy_id,
      ...meta,
      date_posted: t.date_posted,
      date_entered: t.date_entered,
      description: t.description,
      num: t.num,
      currency: t.currency,
      notes: t.notes,
      payee_id: null,
      tags: [],
      legacy_id: t.legacy_id,
    });
    for (const s of t.splits) {
      splits.push({
        id: s.legacy_id,
        ...meta,
        transaction_id: t.legacy_id,
        account_id: s.account_legacy_id,
        value_minor: s.value_minor,
        quantity_minor: s.quantity_minor,
        memo: s.memo,
        action: s.action,
        reconcile_state: s.reconcile_state,
        reconcile_date: s.reconcile_date,
      });
    }
  }
  transactions.sort((a, b) => (a.date_posted < b.date_posted ? 1 : a.date_posted > b.date_posted ? -1 : 0));

  const prices: LedgerPrice[] = merged.prices.map((p, i) => ({
    id: `price-${i}`,
    commodity: p.commodity,
    currency: p.currency,
    date: p.date,
    value_num: p.value_num,
    value_denom: p.value_denom,
    implausible: p.implausible,
    source: p.source,
  }));

  const splitsByTransaction = new Map<string, Split[]>();
  const splitsByAccount = new Map<string, Split[]>();
  for (const s of splits) {
    const byTransaction = splitsByTransaction.get(s.transaction_id) ?? [];
    byTransaction.push(s);
    splitsByTransaction.set(s.transaction_id, byTransaction);
    const byAccount = splitsByAccount.get(s.account_id) ?? [];
    byAccount.push(s);
    splitsByAccount.set(s.account_id, byAccount);
  }

  const units = new Map<string, CommodityUnit>(
    commodities.map((c) => [c.code, { code: c.code, fraction: c.fraction }]),
  );
  const base = commodities.find((c) => c.code === 'EUR') as Commodity;
  const own = ownBalances(splits);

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
    payees: [],
    payeeById: new Map(),
    own,
    balances: rollUpBalances(accounts, own),
    base_balances: baseBalances(accounts, own, base, units, AS_OF, prices),
    asOf: AS_OF,
  };
}

/** What `AccountTree` puts in its "Net worth" panel. */
function accountTreeNetWorth(ledger: LedgerSnapshot): Minor {
  const grouped = groupTree(ledger.tree);
  let total = 0;
  for (const group of ACCOUNT_GROUPS) {
    if (group.key !== 'assets' && group.key !== 'liabilities') continue;
    for (const root of grouped.get(group.key) ?? []) {
      total += ledger.base_balances.subtree.get(root.account.id) ?? 0;
    }
  }
  return total;
}

/** What the balance-sheet report puts in its "Net worth" stat. */
function balanceSheetNetWorth(ledger: LedgerSnapshot): Minor {
  const rows = buildReportRows({
    transactions: ledger.transactions,
    splits: ledger.splits,
    accounts: ledger.accounts,
    currency: { base: ledger.base, units: ledger.units, prices: ledger.prices, asOf: AS_OF },
  });
  return balanceSheet(rows, ledger.accounts, amountSelector('current'), AS_OF).net;
}

describe('cross-screen consistency (real ledger, current rates)', () => {
  let ledger: LedgerSnapshot;

  beforeAll(async () => {
    ledger = toSnapshot(await loadLedger());
  }, 120_000);

  it('holds the MAD balance this test exists for', () => {
    const cash = ledger.accounts.find((a) => a.name === 'Cash (MAD)');
    expect(cash?.commodity).toBe('MAD');
    expect(ledger.own.get(cash?.id ?? '')).toBe(MAD_HOLDING_MINOR);
    // The split count is the whole point: 233 roundings is what went wrong.
    expect(ledger.splitsByAccount.get(cash?.id ?? '')).toHaveLength(233);
  });

  it('converts that balance once, not once per split', () => {
    const cash = ledger.accounts.find((a) => a.name === 'Cash (MAD)') as Account;
    // 475.83 is what 233 individual conversions add up to. It must not appear.
    expect(ledger.base_balances.own.get(cash.id)).toBe(MAD_IN_EUR_MINOR);
  });

  it('reports the same net worth on the account tree, the balance sheet and the dashboard', () => {
    const tree = accountTreeNetWorth(ledger);
    const sheet = balanceSheetNetWorth(ledger);
    const dashboard = buildSummary(ledger, AS_OF).netWorth;

    expect(sheet).toBe(tree);
    expect(dashboard).toBe(tree);
    expect(tree).toBe(NET_WORTH_MINOR);
  });

  it("agrees with the dashboard's own net-worth series at its newest point", () => {
    const summary = buildSummary(ledger, AS_OF);
    expect(summary.netWorthSeries.at(-1)?.minor).toBe(summary.netWorth);
  });

  it('leaves no commodity unconverted', () => {
    expect(buildSummary(ledger, AS_OF).missingRates).toEqual([]);
  });
});

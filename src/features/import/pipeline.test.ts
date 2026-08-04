/**
 * @vitest-environment jsdom
 *
 * The import pipeline, end to end: parse → preview → dedupe → rules → write.
 *
 * The claims this file exists to prove:
 *
 * 1. **The preview is the import.** `commitImport` writes exactly the rows the
 *    preview produced, and nothing else.
 * 2. **Rules run on import** — and can be turned off, with the preview changing
 *    to match.
 * 3. **Every written transaction balances.** A statement row becomes real
 *    double entry, not a single-sided note.
 * 4. **Re-importing the same file is caught.**
 */

import 'fake-indexeddb/auto';
import { beforeEach, afterEach, describe, expect, it } from 'vitest';

import { createDb, type BudgetDb } from '@/db/db';
import { initContext, resetContext } from '@/db/context';
import { withEnvelope, writeRows } from '@/db/repository';
import { uuidv7 } from '@/domain/id';
import { parseCsv, parseQif, headerFingerprint, parseDelimited, suggestMapping } from '@/domain/import';
import type { Account, Payee, Rule, Split, SyncMeta, Transaction } from '@/domain/types';
import { buildPreview, commitImport, existingEntries } from './pipeline';

const EUR = 100;

let db: BudgetDb;
let counter = 0;

const ACCOUNTS = {
  bank: uuidv7(),
  food: uuidv7(),
  fun: uuidv7(),
  salary: uuidv7(),
  imbalance: uuidv7(),
};

function account(id: string, name: string, type: Account['type']): Account {
  return withEnvelope<Account>({
    id,
    parent_id: null,
    name,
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
  });
}

// Built in `beforeEach`, not at module load: `withEnvelope` stamps an HLC, and
// the clock does not exist until `initContext` has run.
let ACCOUNT_ROWS: Account[] = [];
let GROCERY_RULE: Rule;

const CSV = [
  'Date;Libellé;Débit;Crédit',
  '04/08/2026;CARREFOUR MARKET 3345;1 234,56;',
  '17/08/2026;SALAIRE AOUT;;2.500,00',
  '23/09/2026;CINEMA PATHE;12,50;',
].join('\r\n');

beforeEach(async () => {
  db = createDb(`pipeline-test-${Date.now()}-${counter++}`);
  await db.open();
  await initContext(db);

  ACCOUNT_ROWS = [
    account(ACCOUNTS.bank, 'Current account', 'BANK'),
    account(ACCOUNTS.food, 'Food', 'EXPENSE'),
    account(ACCOUNTS.fun, 'Fun', 'EXPENSE'),
    account(ACCOUNTS.salary, 'Salary', 'INCOME'),
    account(ACCOUNTS.imbalance, 'Imbalance-EUR', 'EXPENSE'),
  ];
  GROCERY_RULE = withEnvelope<Rule>({
    id: uuidv7(),
    name: 'Carrefour is groceries',
    priority: 10,
    conditions: [{ field: 'description', op: 'contains', value: 'carrefour' }],
    actions: { account_id: ACCOUNTS.food, tags: ['imported'] },
    enabled: true,
  });

  await writeRows(
    ACCOUNT_ROWS.map((row) => ({ table: 'accounts' as const, row: row as SyncMeta })),
    {},
    db,
  );
});

afterEach(async () => {
  await db.delete();
  resetContext();
});

/** Parse the fixture with a mapping suggested from its own headers. */
function parseFixture(): ReturnType<typeof parseCsv> {
  const rows = parseDelimited(CSV, ';');
  const mapping = suggestMapping(rows, { delimiter: ';', defaultCurrency: 'EUR' });
  expect(mapping.fingerprint).toBe(headerFingerprint(rows[0] ?? []));
  return parseCsv(CSV, mapping, { fraction: EUR });
}

function preview(options: { rules?: Rule[]; withRules?: boolean; payees?: Payee[] } = {}) {
  return buildPreview(parseFixture(), {
    targetAccountId: ACCOUNTS.bank,
    fallbackAccountId: ACCOUNTS.imbalance,
    accounts: ACCOUNT_ROWS,
    payees: options.payees ?? [],
    rules: options.rules ?? [GROCERY_RULE],
    applyRulesToImport: options.withRules ?? true,
    existing: [],
  });
}

async function storedLedger(): Promise<{ transactions: Transaction[]; splits: Split[] }> {
  return {
    transactions: await db.transactions.toArray(),
    splits: await db.splits.toArray(),
  };
}

describe('preview', () => {
  it('shows which rule matched each row and what it sets', () => {
    const { rows } = preview();

    const carrefour = rows[0];
    expect(carrefour?.rules?.matched.map((r) => r.name)).toEqual(['Carrefour is groceries']);
    expect(carrefour?.categoryAccountId).toBe(ACCOUNTS.food);
    expect(carrefour?.categorySource).toBe('rule');
    expect(carrefour?.tags).toEqual(['imported']);

    // Nothing matched the cinema, so it is visibly heading for the catch-all.
    const cinema = rows[2];
    expect(cinema?.rules).toBeNull();
    expect(cinema?.categoryAccountId).toBe(ACCOUNTS.imbalance);
    expect(cinema?.categorySource).toBe('fallback');
  });

  it('applies no rules at all when the user turns them off', () => {
    const { rows } = preview({ withRules: false });
    expect(rows.every((r) => r.rules === null)).toBe(true);
    expect(rows.every((r) => r.categorySource === 'fallback')).toBe(true);
    expect(rows.flatMap((r) => r.tags)).toEqual([]);
  });

  it("uses a payee's default category when no rule matched", () => {
    const payee: Payee = withEnvelope<Payee>({
      id: uuidv7(),
      name: 'CINEMA PATHE',
      default_account_id: ACCOUNTS.fun,
      notes: null,
    });
    // The CSV has no payee column, so the description is what carries the name;
    // a file with one exercises the same path.
    const parsed = parseFixture();
    const cinema = parsed.transactions[2];
    if (!cinema) throw new Error('the fixture lost a row');
    parsed.transactions[2] = { ...cinema, payee: 'CINEMA PATHE' };

    const { rows } = buildPreview(parsed, {
      targetAccountId: ACCOUNTS.bank,
      fallbackAccountId: ACCOUNTS.imbalance,
      accounts: ACCOUNT_ROWS,
      payees: [payee],
      rules: [GROCERY_RULE],
      applyRulesToImport: true,
      existing: [],
    });

    expect(rows[2]?.categoryAccountId).toBe(ACCOUNTS.fun);
    expect(rows[2]?.categorySource).toBe('payee');
  });

  it('ticks every row when nothing looks like a duplicate', () => {
    expect(preview().rows.every((r) => r.selected)).toBe(true);
  });
});

describe('commit', () => {
  it('writes balanced double-entry transactions', async () => {
    const { rows } = preview();
    const report = await commitImport(rows, {
      targetAccountId: ACCOUNTS.bank,
      fallbackAccountId: ACCOUNTS.imbalance,
      defaultCurrency: 'EUR',
      database: db,
    });

    expect(report.written).toBe(3);
    expect(report.splitsWritten).toBe(6);
    expect(report.rulesApplied).toBe(1);
    expect(report.uncategorised).toBe(2);

    const { transactions, splits } = await storedLedger();
    expect(transactions).toHaveLength(3);

    // The invariant. Every transaction, exactly zero.
    const byTransaction = new Map<string, number>();
    for (const split of splits) {
      byTransaction.set(
        split.transaction_id,
        (byTransaction.get(split.transaction_id) ?? 0) + split.value_minor,
      );
    }
    expect([...byTransaction.values()]).toEqual([0, 0, 0]);

    // The statement side is the account chosen, at the amount the file stated.
    const bankSplits = splits.filter((s) => s.account_id === ACCOUNTS.bank);
    expect(bankSplits.map((s) => s.value_minor).sort((a, b) => a - b)).toEqual([
      -123_456,
      -1250,
      250_000,
    ]);

    // The rule's category actually landed.
    const foodSplit = splits.find((s) => s.account_id === ACCOUNTS.food);
    expect(foodSplit?.value_minor).toBe(123_456);
  });

  it('writes exactly the rows the preview had ticked, and no others', async () => {
    const { rows } = preview();
    const selection = rows.map((r) => ({ ...r, selected: r.source.index === 2 }));

    const report = await commitImport(selection, {
      targetAccountId: ACCOUNTS.bank,
      fallbackAccountId: ACCOUNTS.imbalance,
      defaultCurrency: 'EUR',
      database: db,
    });

    expect(report.written).toBe(1);
    expect(report.skipped).toBe(2);

    const { transactions } = await storedLedger();
    expect(transactions.map((t) => t.description)).toEqual(['SALAIRE AOUT']);
  });

  it('carries the rule tags onto the transaction', async () => {
    const { rows } = preview();
    await commitImport(rows, {
      targetAccountId: ACCOUNTS.bank,
      fallbackAccountId: ACCOUNTS.imbalance,
      defaultCurrency: 'EUR',
      database: db,
    });

    const { transactions } = await storedLedger();
    const carrefour = transactions.find((t) => t.description.includes('CARREFOUR'));
    expect(carrefour?.tags).toEqual(['imported']);
  });

  it('queues every write in the outbox, grouped per transaction', async () => {
    const { rows } = preview();
    await commitImport(rows, {
      targetAccountId: ACCOUNTS.bank,
      fallbackAccountId: ACCOUNTS.imbalance,
      defaultCurrency: 'EUR',
      database: db,
    });

    const entries = await db.outbox.toArray();
    const forLedger = entries.filter((e) => e.table === 'transactions' || e.table === 'splits');
    expect(forLedger).toHaveLength(9);
    // A transaction and its splits share a group, so a push cannot deliver one
    // without the other.
    for (const entry of forLedger) {
      expect(entry.group_id).not.toBeNull();
    }
    expect(new Set(forLedger.map((e) => e.group_id)).size).toBe(3);
  });

  it('creates the payees it needs, once each', async () => {
    const parsed = parseFixture();
    for (const row of parsed.transactions) row.payee = 'CARREFOUR';

    const { rows } = buildPreview(parsed, {
      targetAccountId: ACCOUNTS.bank,
      fallbackAccountId: ACCOUNTS.imbalance,
      accounts: ACCOUNT_ROWS,
      payees: [],
      rules: [],
      applyRulesToImport: false,
      existing: [],
    });

    const report = await commitImport(rows, {
      targetAccountId: ACCOUNTS.bank,
      fallbackAccountId: ACCOUNTS.imbalance,
      defaultCurrency: 'EUR',
      database: db,
    });

    expect(report.payeesCreated).toBe(1);
    const payees = await db.payees.toArray();
    expect(payees).toHaveLength(1);
    const { transactions } = await storedLedger();
    expect(new Set(transactions.map((t) => t.payee_id)).size).toBe(1);
  });

  it('splits a QIF record across the categories it names', async () => {
    const qif = [
      '!Type:Bank',
      'D23/09/2026',
      'T-100,00',
      'PMIXED BASKET',
      'SFood',
      'EGroceries',
      '$-60,00',
      'SFun',
      'ECinema',
      '$-40,00',
      '^',
    ].join('\n');

    const parsed = parseQif(qif, {
      fraction: EUR,
      defaultCurrency: 'EUR',
      dateFormat: 'DD/MM/YYYY',
      decimal: 'comma',
    });

    const { rows } = buildPreview(parsed, {
      targetAccountId: ACCOUNTS.bank,
      fallbackAccountId: ACCOUNTS.imbalance,
      accounts: ACCOUNT_ROWS,
      payees: [],
      rules: [],
      applyRulesToImport: false,
      existing: [],
    });

    expect(rows[0]?.splitLegs).toHaveLength(2);
    expect(rows[0]?.splitLegs.map((l) => l.account_id)).toEqual([ACCOUNTS.food, ACCOUNTS.fun]);

    await commitImport(rows, {
      targetAccountId: ACCOUNTS.bank,
      fallbackAccountId: ACCOUNTS.imbalance,
      defaultCurrency: 'EUR',
      database: db,
    });

    const { splits } = await storedLedger();
    expect(splits).toHaveLength(3);
    expect(splits.reduce((sum, s) => sum + s.value_minor, 0)).toBe(0);
    expect(splits.find((s) => s.account_id === ACCOUNTS.food)?.value_minor).toBe(6000);
    expect(splits.find((s) => s.account_id === ACCOUNTS.fun)?.value_minor).toBe(4000);
  });
});

describe('re-importing the same file', () => {
  it('flags every row as a duplicate the second time', async () => {
    const first = preview();
    await commitImport(first.rows, {
      targetAccountId: ACCOUNTS.bank,
      fallbackAccountId: ACCOUNTS.imbalance,
      defaultCurrency: 'EUR',
      database: db,
    });

    const { transactions, splits } = await storedLedger();
    const splitsByTransaction = new Map<string, Split[]>();
    for (const split of splits) {
      const list = splitsByTransaction.get(split.transaction_id);
      if (list) list.push(split);
      else splitsByTransaction.set(split.transaction_id, [split]);
    }

    const second = buildPreview(parseFixture(), {
      targetAccountId: ACCOUNTS.bank,
      fallbackAccountId: ACCOUNTS.imbalance,
      accounts: ACCOUNT_ROWS,
      payees: [],
      rules: [GROCERY_RULE],
      applyRulesToImport: true,
      existing: existingEntries(transactions, splitsByTransaction, ACCOUNTS.bank),
    });

    expect(second.rows.every((r) => r.duplicate !== null)).toBe(true);
    expect(second.rows.every((r) => r.duplicate?.kind === 'exact')).toBe(true);
    // Flagged and unticked — visible, not silently dropped.
    expect(second.rows.every((r) => !r.selected)).toBe(true);

    // And committing that preview writes nothing.
    const report = await commitImport(second.rows, {
      targetAccountId: ACCOUNTS.bank,
      fallbackAccountId: ACCOUNTS.imbalance,
      defaultCurrency: 'EUR',
      database: db,
    });
    expect(report.written).toBe(0);
    expect((await storedLedger()).transactions).toHaveLength(3);
  });
});

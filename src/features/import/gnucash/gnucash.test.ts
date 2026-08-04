/**
 * @vitest-environment jsdom
 *
 * Runs against two real GnuCash files. They are the maintainer's private
 * ledgers, are not in the repository, and every suite that needs them skips
 * itself when they are absent — drop your own `Finance_2025.xac` and
 * `Finance_2026.gnucash` in the project root to run them. The bytes are read
 * from disk with Node fs and then fed through exactly the same
 * `DecompressionStream` + `DOMParser` path the browser uses — no Node-only
 * shortcut, or the test would not be testing the shipped importer.
 */

import 'fake-indexeddb/auto';
import { describe, it, expect, beforeAll, beforeEach, afterEach } from 'vitest';

import { sumValues } from '@/domain/balance';
import { findRate } from '@/domain/fx';
import * as R from '@/domain/rational';
import { createDb, type BudgetDb } from '@/db/db';
import { initContext, resetContext } from '@/db/context';
import { createAccountsRepository } from '@/db/repositories/accounts';
import { createTransactionsRepository, createSplitsRepository } from '@/db/repositories/ledger';
import { createOutboxRepository } from '@/db/repositories/local';
import { createPricesRepository } from '@/db/repositories/prices';
import { createCommoditiesRepository } from '@/db/repositories/commodities';
import { gnuCashInputs, hasGnuCashFixtures, loadFixture } from '@/test/fixtures';

import { decodeXmlText, isGzip, readGnuCashFile, repairMojibake } from './decode';
import { parseGnuCashXml, parseGncTimestamp, type GncBook } from './parse';
import { amountToMinor, mapAccountType, mergeBooks, ImportMappingError } from './map';
import { analyzeGnuCashFiles, importGnuCashFiles, type GnuCashInput } from './import';

/**
 * Filled by a `beforeAll` inside each suite that needs it — never at module
 * scope, or collection would throw before `skipIf` could skip the suite.
 */
let INPUTS: GnuCashInput[];

describe.skipIf(!hasGnuCashFixtures)('decode', () => {
  it('detects the gzip header on both real files', () => {
    expect(isGzip(loadFixture('Finance_2025.xac'))).toBe(true);
    expect(isGzip(loadFixture('Finance_2026.gnucash'))).toBe(true);
    expect(isGzip(new Uint8Array([0x3c, 0x3f]))).toBe(false);
  });

  it('gunzips and decodes to XML', async () => {
    const { xml, gzipped, bytes } = await readGnuCashFile(loadFixture('Finance_2025.xac'));
    expect(gzipped).toBe(true);
    expect(bytes).toBeGreaterThan(0);
    expect(xml.startsWith('<?xml')).toBe(true);
    expect(xml).toContain('<gnc-v2');
  });

  it('reads a plain (non-gzipped) file too', async () => {
    const { xml } = await readGnuCashFile(loadFixture('Finance_2025.xac'));
    const plain = new TextEncoder().encode(xml);
    const result = await readGnuCashFile(plain);
    expect(result.gzipped).toBe(false);
    expect(result.xml).toBe(xml);
  });

  it('decodes accented account names correctly', async () => {
    const { xml } = await readGnuCashFile(loadFixture('Finance_2025.xac'));
    expect(xml).toContain('Dépenses Maroc');
    // The mangled forms must not survive into the parsed text.
    expect(xml).not.toContain('DÃ©penses');
  });
});

describe('repairMojibake', () => {
  it('repairs UTF-8 that was decoded as Latin-1', () => {
    // "Dépenses" as it looks after a Latin-1 round trip.
    expect(repairMojibake('DÃ©penses Maroc')).toBe('Dépenses Maroc');
    expect(repairMojibake('Ã  la carte')).toBe('à la carte');
  });

  it('repairs CP1252 mangling, where 0x80-0x9F became printable characters', () => {
    // "€" is E2 82 AC; under CP1252 that reads as "â", U+201A, U+00AC.
    expect(repairMojibake('â‚¬100')).toBe('€100');
  });

  it('leaves correctly encoded text untouched', () => {
    for (const s of ['Dépenses Maroc', 'Café', '€1 234,56', 'plain ascii', '']) {
      expect(repairMojibake(s)).toBe(s);
    }
  });

  it('never corrupts text that only looks suspicious', () => {
    // Valid French that happens to contain a lead-byte lookalike but is not
    // valid UTF-8 underneath.
    const s = 'ÃÃÃ';
    expect(repairMojibake(s)).toBe(s);
  });

  it('round-trips through decodeXmlText on real bytes', async () => {
    const xml = decodeXmlText(new TextEncoder().encode('<?xml version="1.0" encoding="utf-8" ?><a>Dépenses</a>'));
    expect(xml).toContain('Dépenses');
  });
});

describe.skipIf(!hasGnuCashFixtures)('parse', () => {
  let book2025: GncBook;
  let book2026: GncBook;

  beforeAll(async () => {
    book2025 = parseGnuCashXml((await readGnuCashFile(loadFixture('Finance_2025.xac'))).xml);
    book2026 = parseGnuCashXml((await readGnuCashFile(loadFixture('Finance_2026.gnucash'))).xml);
  });

  it('parses exactly the number of records the file declares', () => {
    expect(book2025.accounts).toHaveLength(book2025.declaredCounts['account'] as number);
    expect(book2025.transactions).toHaveLength(book2025.declaredCounts['transaction'] as number);
    expect(book2025.prices).toHaveLength(book2025.declaredCounts['price'] as number);

    expect(book2026.accounts).toHaveLength(book2026.declaredCounts['account'] as number);
    expect(book2026.transactions).toHaveLength(book2026.declaredCounts['transaction'] as number);
    expect(book2026.prices).toHaveLength(book2026.declaredCounts['price'] as number);
  });

  it('finds the expected shape of the 2025 book', () => {
    expect(book2025.accounts).toHaveLength(115);
    expect(book2025.transactions).toHaveLength(1168);
    expect(book2025.prices).toHaveLength(4);
    expect(book2025.bookId).toMatch(/^[0-9a-f]{32}$/);
  });

  it('finds the expected shape of the 2026 book', () => {
    expect(book2026.accounts).toHaveLength(116);
    expect(book2026.transactions).toHaveLength(707);
    expect(book2026.prices).toHaveLength(21);
  });

  it('reads the account tree, including slots', () => {
    const root = book2025.accounts.find((a) => a.type === 'ROOT');
    expect(root?.name).toBe('Root Account');
    expect(root?.parentId).toBeNull();

    const assets = book2025.accounts.find((a) => a.name === 'Assets');
    expect(assets?.type).toBe('ASSET');
    expect(assets?.parentId).toBe(root?.id);
    expect(assets?.placeholder).toBe(true);
    expect(assets?.commodityId).toBe('EUR');
    expect(assets?.commodityScu).toBe(100);
  });

  it('decodes accented account names', () => {
    const names = book2026.accounts.map((a) => a.name);
    expect(names).toContain('Dépenses Maroc');
  });

  it('keeps prices as exact rationals', () => {
    const p = book2026.prices.find((x) => x.value === '3125/294');
    expect(p).toBeDefined();
    expect(p?.commodityId).toBe('EUR');
    expect(p?.currencyId).toBe('MAD');
    expect(p?.date).toBe('2026-06-03');
  });

  it('reads every transaction with at least two splits and exact amounts', () => {
    for (const t of book2025.transactions) {
      expect(t.id).toMatch(/^[0-9a-f]{32}$/);
      expect(t.datePosted).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(t.currencyId).toMatch(/^(EUR|MAD)$/);
      expect(t.splits.length).toBeGreaterThanOrEqual(2);
      for (const s of t.splits) {
        expect(s.value).toMatch(/^-?\d+\/\d+$/);
        expect(s.accountId).toMatch(/^[0-9a-f]{32}$/);
      }
    }
  });

  it('prefers the gdate slot for the posting date', () => {
    const tx = book2025.transactions.find((t) => t.description === 'Vente XRP');
    expect(tx?.datePosted).toBe('2025-03-24');
    expect(tx?.dateEntered).toBe('2025-03-25T00:10:10.000Z');
  });

  it('skips the template commodity', () => {
    expect(book2025.commodities.map((c) => c.id).sort()).toEqual(['EUR', 'MAD']);
  });

  it('rejects a non-GnuCash document', () => {
    expect(() => parseGnuCashXml('<?xml version="1.0"?><root/>')).toThrow(/not a GnuCash XML file/);
  });

  it('parses GnuCash timestamps', () => {
    expect(parseGncTimestamp('2025-03-24 10:59:00 +0000')).toBe('2025-03-24T10:59:00.000Z');
    expect(parseGncTimestamp('2025-03-24 12:59:00 +0200')).toBe('2025-03-24T10:59:00.000Z');
    expect(parseGncTimestamp('nonsense')).toBeNull();
  });
});

describe('amount conversion', () => {
  it('converts exact GnuCash amounts to minor units', () => {
    expect(amountToMinor('1591/100', 100, 'test')).toBe(1591);
    expect(amountToMinor('-1591/100', 100, 'test')).toBe(-1591);
    expect(amountToMinor('0/100', 100, 'test')).toBe(0);
  });

  it('throws on a remainder rather than rounding', () => {
    expect(() => amountToMinor('1/3', 100, 'test')).toThrow(ImportMappingError);
    expect(() => amountToMinor('1/3', 100, 'test')).toThrow(/refusing to round/);
    expect(() => amountToMinor('1591/1000', 100, 'test')).toThrow(ImportMappingError);
  });

  it('rejects unparseable amounts', () => {
    expect(() => amountToMinor('1.59', 100, 'test')).toThrow(ImportMappingError);
  });
});

describe('account type mapping', () => {
  it('passes through the documented types', () => {
    expect(mapAccountType('EXPENSE').type).toBe('EXPENSE');
    expect(mapAccountType('BANK').type).toBe('BANK');
    expect(mapAccountType('ROOT').type).toBe('ROOT');
  });

  it('maps legacy and unknown types with a warning', () => {
    expect(mapAccountType('CURRENCY').type).toBe('CASH');
    expect(mapAccountType('TRADING')).toEqual({ type: 'EQUITY', warning: expect.any(String) });
    expect(mapAccountType('WAT')).toEqual({ type: 'ASSET', warning: expect.any(String) });
  });
});

describe.skipIf(!hasGnuCashFixtures)('merging both real files into one ledger', () => {
  let analysis: Awaited<ReturnType<typeof analyzeGnuCashFiles>>;

  beforeAll(async () => {
    INPUTS = gnuCashInputs();
    analysis = await analyzeGnuCashFiles(INPUTS);
  });

  it('produces 116 accounts — the union of both files by GUID', () => {
    expect(analysis.ledger.accounts).toHaveLength(116);
    // 115 in 2025 + 116 in 2026, sharing all but one GUID.
    expect(analysis.ledger.duplicateAccountIds).toHaveLength(115);
  });

  it('gives every account a unique GUID preserved as legacy_id', () => {
    const ids = analysis.ledger.accounts.map((a) => a.legacy_id);
    expect(new Set(ids).size).toBe(116);
    for (const id of ids) expect(id).toMatch(/^[0-9a-f]{32}$/);
  });

  it('merges every transaction from both files', () => {
    // 1168 + 707, with no GUID appearing in both files.
    expect(analysis.ledger.transactions).toHaveLength(1875);
    expect(analysis.ledger.duplicateTransactionIds).toHaveLength(0);
  });

  it('balances every imported transaction to exactly zero', () => {
    expect(analysis.ledger.unbalanced).toEqual([]);
    for (const t of analysis.ledger.transactions) {
      expect(sumValues(t.splits)).toBe(0);
    }
  });

  it('merges the price database, keeping rationals exact', () => {
    const eurMad = analysis.ledger.prices.filter(
      (p) => p.commodity === 'EUR' && p.currency === 'MAD',
    );
    const exact = eurMad.find((p) => p.date === '2026-06-03');
    expect(exact).toMatchObject({
      value_num: '3125',
      value_denom: '294',
      source: 'transaction',
    });
  });

  it('collapses same-day quotes to the latest one, not the last in the file', () => {
    // 2026-05-27 carries four EUR/MAD quotes; the 01:59:03 one (300/29) is the
    // day's rate. GnuCash writes its price database newest-first, so taking the
    // last row in document order would pick 4000/377 from 01:47:44.
    const may27 = analysis.ledger.prices.filter(
      (p) => p.commodity === 'EUR' && p.currency === 'MAD' && p.date === '2026-05-27',
    );
    expect(may27).toHaveLength(1);
    expect(may27[0]).toMatchObject({ value_num: '300', value_denom: '29' });
  });

  it('stores one rate per pair per day', () => {
    const keys = analysis.ledger.prices.map((p) => `${p.commodity}|${p.currency}|${p.date}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('drops non-positive rates rather than letting them flip signs', () => {
    for (const p of analysis.ledger.prices) {
      expect(BigInt(p.value_num) > 0n).toBe(true);
      expect(BigInt(p.value_denom) > 0n).toBe(true);
    }
    // The real files contain three negative "rates" from balancing artefacts.
    const dropped = analysis.ledger.warnings.filter((w) => w.includes('non-positive rate'));
    expect(dropped).toHaveLength(3);
  });

  it('flags the transfer-dialog artefact rates instead of storing them as real', () => {
    // The 2026 file holds six MAD→EUR quotes on 2026-06-03 (five 1/1 and one
    // 2/1) and the 2025 file one more 1/1 on 2025-06-08. The true rate is
    // ~0.094, so a rate of 1 is 10× out. Same-day quotes collapse to one row
    // first (the schema stores one rate per pair per day), leaving one flagged
    // row per bogus date.
    const flagged = analysis.ledger.implausiblePrices;
    expect(flagged.map((p) => p.date).sort()).toEqual(['2025-06-08', '2026-06-03']);
    for (const p of flagged) {
      expect(p.commodity).toBe('MAD');
      expect(p.currency).toBe('EUR');
      expect(p.value).toBe('1/1');
      expect(p.deviation).toBeGreaterThan(10);
    }
  });

  it('imports the flagged rates rather than dropping them', () => {
    const madEur = analysis.ledger.prices.filter(
      (p) => p.commodity === 'MAD' && p.currency === 'EUR',
    );
    expect(madEur.filter((p) => p.implausible).map((p) => p.date).sort()).toEqual([
      '2025-06-08',
      '2026-06-03',
    ]);
    // Every other MAD→EUR quote is left usable.
    for (const p of madEur.filter((x) => !x.implausible)) {
      const rate = Number(p.value_num) / Number(p.value_denom);
      expect(rate).toBeGreaterThan(0.09);
      expect(rate).toBeLessThan(0.1);
    }
  });

  it('leaves the sound EUR→MAD quotes alone', () => {
    const eurMad = analysis.ledger.prices.filter(
      (p) => p.commodity === 'EUR' && p.currency === 'MAD',
    );
    expect(eurMad.length).toBeGreaterThan(0);
    expect(eurMad.every((p) => !p.implausible)).toBe(true);
  });

  it('warns about every rate it flagged', () => {
    const warned = analysis.ledger.warnings.filter((w) => w.includes('flagged price'));
    expect(warned).toHaveLength(analysis.ledger.implausiblePrices.length);
  });

  it('resolves a date covered only by an artefact through the previous sound rate', () => {
    // 2026-06-03 has nothing but 1/1 quotes; the chain must fall back to
    // 2026-05-31 (227/2300 ≈ 0.0987) rather than convert MAD 1:1 into EUR.
    const rate = findRate('MAD', 'EUR', '2026-06-03', analysis.ledger.prices);
    expect(rate?.date).toBe('2026-05-31');
    expect(R.toApproximateNumber(rate?.rate as R.Rational)).toBeCloseTo(0.0987, 4);
  });

  it('maps both commodities with fraction 100', () => {
    expect(analysis.ledger.commodities.map((c) => c.code).sort()).toEqual(['EUR', 'MAD']);
    for (const c of analysis.ledger.commodities) {
      expect(c.fraction).toBe(100);
      expect(c.kind).toBe('currency');
    }
  });

  it('imports Imbalance-EUR as a normal account', () => {
    const names = analysis.ledger.accounts.map((a) => a.name);
    expect(names.some((n) => n.startsWith('Imbalance'))).toBe(true);
  });

  it('resolves every split to an account in the import', () => {
    const known = new Set(analysis.ledger.accounts.map((a) => a.legacy_id));
    for (const t of analysis.ledger.transactions) {
      for (const s of t.splits) expect(known.has(s.account_legacy_id)).toBe(true);
    }
  });

  it('finds a rate for every cross-currency transaction', () => {
    expect(analysis.ledger.missingPrices).toEqual([]);
  });

  it('is order-independent for the account set', () => {
    const reversed = mergeBooks([...analysis.books].reverse());
    expect(reversed.accounts).toHaveLength(116);
    expect(new Set(reversed.transactions.map((t) => t.legacy_id))).toEqual(
      new Set(analysis.ledger.transactions.map((t) => t.legacy_id)),
    );
  });
});

describe.skipIf(!hasGnuCashFixtures)('importing into the database', () => {
  let db: BudgetDb;
  let counter = 0;

  beforeAll(() => {
    INPUTS = gnuCashInputs();
  });

  beforeEach(async () => {
    db = createDb(`import-test-${Date.now()}-${counter++}`);
    await db.open();
    await initContext(db);
  });

  afterEach(async () => {
    await db.delete();
    resetContext();
  });

  it('writes the full ledger and reports what it did', async () => {
    const report = await importGnuCashFiles(INPUTS, { database: db });

    expect(report.written).toBe(true);
    expect(report.files.map((f) => f.name)).toEqual([
      'Finance_2025.xac',
      'Finance_2026.gnucash',
    ]);
    expect(report.files.every((f) => f.gzipped)).toBe(true);

    expect(report.accounts.created).toBe(116);
    expect(report.accounts.matched).toBe(0);
    expect(report.accounts.total).toBe(116);

    expect(report.transactions.imported).toBe(1875);
    expect(report.transactions.duplicatesSkipped).toBe(0);
    expect(report.transactions.splitsImported).toBeGreaterThan(1875 * 2 - 1);

    expect(report.commodities.created).toBe(2);
    expect(report.prices.created).toBe(12);
    expect(report.prices.skipped).toBe(0);

    expect(report.unbalanced).toEqual([]);
    expect(report.missingPrices).toEqual([]);
  }, 180_000);

  it('stores 116 accounts with a coherent tree', async () => {
    await importGnuCashFiles(INPUTS, { database: db });
    const accounts = createAccountsRepository(db);

    expect(await accounts.count()).toBe(116);

    const roots = await accounts.tree();
    expect(roots).toHaveLength(1);
    expect(roots[0]?.account.type).toBe('ROOT');

    const names = [...(await accounts.fullNames()).values()];
    expect(names).toContain('Assets');
    // The ROOT account contributes no segment, and the accented name survives
    // the whole gzip → decode → parse → store round trip.
    expect(names.filter((n) => n === '')).toHaveLength(1);
    expect(names.some((n) => n.includes('Dépenses Maroc'))).toBe(true);
    expect(names.some((n) => n.split(':').length >= 3)).toBe(true);
  }, 180_000);

  it('balances every stored transaction to zero', async () => {
    await importGnuCashFiles(INPUTS, { database: db });

    const transactions = createTransactionsRepository(db);
    const splits = createSplitsRepository(db);

    const all = await transactions.getAll();
    expect(all).toHaveLength(1875);

    const byTransaction = await splits.forTransactions(all.map((t) => t.id));
    expect(byTransaction.size).toBe(1875);

    for (const [transactionId, group] of byTransaction) {
      expect(group.length).toBeGreaterThanOrEqual(2);
      const imbalance = sumValues(group);
      if (imbalance !== 0) {
        throw new Error(`transaction ${transactionId} does not balance: ${imbalance}`);
      }
    }
  }, 180_000);

  it('queues every written row in the outbox, grouped per transaction', async () => {
    await importGnuCashFiles(INPUTS, { database: db });

    const outbox = createOutboxRepository(db);
    const transactions = createTransactionsRepository(db);
    const splits = createSplitsRepository(db);
    const accounts = createAccountsRepository(db);
    const prices = createPricesRepository(db);
    const commodities = createCommoditiesRepository(db);

    const expected =
      (await transactions.count()) +
      (await splits.count()) +
      (await accounts.count()) +
      (await prices.count()) +
      (await commodities.count());

    expect(await outbox.count()).toBe(expected);

    const entries = await outbox.forTable('splits');
    expect(entries.every((e) => e.group_id !== null)).toBe(true);
  }, 180_000);

  it('is idempotent — a second import matches instead of duplicating', async () => {
    const first = await importGnuCashFiles(INPUTS, { database: db });
    expect(first.accounts.created).toBe(116);

    const second = await importGnuCashFiles(INPUTS, { database: db });

    expect(second.accounts.created).toBe(0);
    expect(second.accounts.matched).toBe(116);
    expect(second.transactions.imported).toBe(0);
    expect(second.transactions.duplicatesSkipped).toBe(1875);
    expect(second.commodities.created).toBe(0);
    expect(second.commodities.matched).toBe(2);
    expect(second.prices.created).toBe(0);

    const accounts = createAccountsRepository(db);
    const transactions = createTransactionsRepository(db);
    expect(await accounts.count()).toBe(116);
    expect(await transactions.count()).toBe(1875);
  }, 300_000);

  it('preserves the exact cross-currency value/quantity pair', async () => {
    await importGnuCashFiles(INPUTS, { database: db });

    const splits = createSplitsRepository(db);
    const all = await splits.getAll();
    const crossCurrency = all.filter((s) => s.value_minor !== s.quantity_minor);

    expect(crossCurrency.length).toBeGreaterThan(0);
    for (const s of crossCurrency) {
      expect(Number.isSafeInteger(s.value_minor)).toBe(true);
      expect(Number.isSafeInteger(s.quantity_minor)).toBe(true);
    }
  }, 180_000);
});

describe.skipIf(!hasGnuCashFixtures)('dry run', () => {
  beforeAll(() => {
    INPUTS = gnuCashInputs();
  });

  it('reports without writing anything', async () => {
    const db = createDb(`dry-run-${Date.now()}`);
    await db.open();
    await initContext(db);

    const report = await importGnuCashFiles(INPUTS, { database: db, dryRun: true });

    expect(report.written).toBe(false);
    expect(report.accounts.total).toBe(116);
    expect(report.transactions.imported).toBe(1875);
    expect(await createAccountsRepository(db).count()).toBe(0);
    expect(await createOutboxRepository(db).count()).toBe(0);

    await db.delete();
    resetContext();
  }, 120_000);

  it('reports progress', async () => {
    const seen: number[] = [];
    await analyzeGnuCashFiles(INPUTS);
    const db = createDb(`progress-${Date.now()}`);
    await db.open();
    await initContext(db);

    await importGnuCashFiles(INPUTS, {
      database: db,
      dryRun: true,
      onProgress: (f) => seen.push(f),
    });

    expect(seen[0]).toBe(0);
    expect(seen.at(-1)).toBeGreaterThan(0);

    await db.delete();
    resetContext();
  }, 120_000);

  it('rejects an empty input list', async () => {
    await expect(analyzeGnuCashFiles([])).rejects.toThrow(/no GnuCash files/);
  });
});

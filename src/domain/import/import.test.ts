/**
 * The importer's contract.
 *
 * Two things are load-bearing and get most of the attention here: **no float
 * ever touches an amount**, and **no row is ever dropped without saying so**.
 * European formatting is not an edge case for this ledger — it is the normal
 * case — so it is tested as the normal case.
 */

import { describe, expect, it } from 'vitest';

import {
  applyMapping,
  combineDebitCredit,
  comparableText,
  detectDelimiter,
  detectDuplicates,
  detectFormat,
  detectDateFormat,
  emptyColumns,
  headerFingerprint,
  normalizeAmountText,
  parseAmount,
  parseCsv,
  parseDelimited,
  parseImportDate,
  parseOfx,
  parseOfxTree,
  parseQif,
  rankDateFormats,
  similarity,
  suggestColumns,
  suggestMapping,
  summarizeDuplicates,
  validateMapping,
  type CsvMapping,
  type ExistingEntry,
} from './index';

const EUR = 100;
const BTC = 100_000_000;

// ---------------------------------------------------------------------------
// Amounts
// ---------------------------------------------------------------------------

describe('amount parsing', () => {
  it('reads the anglophone form', () => {
    expect(parseAmount('1,234.56', EUR)).toBe(123_456);
    expect(parseAmount('0.01', EUR)).toBe(1);
    expect(parseAmount('-42', EUR)).toBe(-4200);
  });

  it('reads the European form', () => {
    expect(parseAmount('1.234,56', EUR)).toBe(123_456);
    expect(parseAmount('1 234,56', EUR)).toBe(123_456);
    // Non-breaking and narrow non-breaking spaces are what French locales emit.
    expect(parseAmount('1 234,56', EUR)).toBe(123_456);
    expect(parseAmount('1 234,56', EUR)).toBe(123_456);
    expect(parseAmount("1'234,56", EUR)).toBe(123_456);
    expect(parseAmount('12,50', EUR)).toBe(1250);
  });

  it('reads every way a bank writes a negative', () => {
    expect(parseAmount('-1.234,56', EUR)).toBe(-123_456);
    expect(parseAmount('1.234,56-', EUR)).toBe(-123_456);
    expect(parseAmount('(1.234,56)', EUR)).toBe(-123_456);
    expect(parseAmount('−1.234,56', EUR)).toBe(-123_456);
    expect(parseAmount('12,50 DB', EUR)).toBe(-1250);
  });

  it('ignores currency symbols and codes wherever they sit', () => {
    expect(parseAmount('€1.234,56', EUR)).toBe(123_456);
    expect(parseAmount('1 234,56 €', EUR)).toBe(123_456);
    expect(parseAmount('EUR 12,50', EUR)).toBe(1250);
    expect(parseAmount('12.50 MAD', EUR)).toBe(1250);
    expect(parseAmount('€-12,50', EUR)).toBe(-1250);
  });

  it('resolves the three-digit ambiguity from the commodity, not a guess', () => {
    // Two decimals cannot express 1.234, so in EUR this is one thousand.
    expect(parseAmount('1.234', EUR)).toBe(123_400);
    expect(parseAmount('1,234', EUR)).toBe(123_400);
    // Eight decimals can, so in BTC it is one and a bit.
    expect(parseAmount('1.234', BTC)).toBe(123_400_000);
  });

  it('reads repeated separators as grouping', () => {
    expect(parseAmount('1.234.567,89', EUR)).toBe(123_456_789);
    expect(parseAmount('1,234,567.89', EUR)).toBe(123_456_789);
    expect(parseAmount('1.234.567', EUR)).toBe(123_456_700);
  });

  it('obeys an explicit style over its own detection', () => {
    // In `dot` the comma can only be grouping, and in `comma` the dot can only
    // be grouping — the three-digit ambiguity does not arise at all.
    expect(parseAmount('1,234.50', EUR, 'dot')).toBe(123_450);
    expect(parseAmount('1.234,50', EUR, 'comma')).toBe(123_450);
    expect(parseAmount('1.234', EUR, 'comma')).toBe(123_400);
    expect(parseAmount('1,234', EUR, 'dot')).toBe(123_400);
    // `dot` reads `1.234` as one and a bit, which two decimals cannot hold.
    expect(() => parseAmount('1.234', EUR, 'dot')).toThrow(/precision/);
  });

  it('refuses precision the commodity cannot hold rather than rounding', () => {
    expect(() => parseAmount('12,345', EUR, 'comma')).toThrow(/precision/);
  });

  it('refuses text that is not a number', () => {
    expect(() => parseAmount('pending', EUR)).toThrow();
    expect(() => parseAmount('', EUR)).toThrow();
    expect(() => parseAmount('12,,34', EUR)).toThrow();
  });

  it('does not produce a negative zero', () => {
    expect(normalizeAmountText('-0,00').negative).toBe(false);
    expect(parseAmount('(0,00)', EUR)).toBe(0);
  });

  it('folds debit and credit columns into one signed amount', () => {
    expect(combineDebitCredit('12,50', '', EUR)).toBe(-1250);
    expect(combineDebitCredit('', '12,50', EUR)).toBe(1250);
    // A signed debit stays a debit rather than being negated twice.
    expect(combineDebitCredit('-12,50', '', EUR)).toBe(-1250);
    expect(combineDebitCredit('0,00', '', EUR)).toBe(0);
    // Both empty is a row with no amount at all, and the preview says so.
    expect(() => combineDebitCredit('', '', EUR)).toThrow(/empty/);
    expect(() => combineDebitCredit('1,00', '2,00', EUR)).toThrow(/both/);
  });
});

// ---------------------------------------------------------------------------
// Dates
// ---------------------------------------------------------------------------

describe('date parsing', () => {
  it('parses each supported format', () => {
    expect(parseImportDate('2026-08-04', 'YYYY-MM-DD')).toBe('2026-08-04');
    expect(parseImportDate('04/08/2026', 'DD/MM/YYYY')).toBe('2026-08-04');
    expect(parseImportDate('08/04/2026', 'MM/DD/YYYY')).toBe('2026-08-04');
    expect(parseImportDate('04.08.2026', 'DD.MM.YYYY')).toBe('2026-08-04');
    expect(parseImportDate('20260804', 'YYYYMMDD')).toBe('2026-08-04');
    expect(parseImportDate('4 Aug 2026', 'DD MMM YYYY')).toBe('2026-08-04');
    expect(parseImportDate('Aug 4, 2026', 'MMM DD YYYY')).toBe('2026-08-04');
  });

  it('reads accented month names', () => {
    expect(parseImportDate('4 févr 2026', 'DD MMM YYYY')).toBe('2026-02-04');
    expect(parseImportDate('4 déc 2026', 'DD MMM YYYY')).toBe('2026-12-04');
  });

  it('ignores a time component', () => {
    expect(parseImportDate('2026-08-04T13:22:01Z', 'YYYY-MM-DD')).toBe('2026-08-04');
    expect(parseImportDate('20260804120000.000[-5:EST]', 'YYYYMMDD')).toBe('2026-08-04');
  });

  it('rejects a date that does not exist', () => {
    expect(parseImportDate('31/02/2026', 'DD/MM/YYYY')).toBeNull();
    expect(parseImportDate('29/02/2025', 'DD/MM/YYYY')).toBeNull();
    expect(parseImportDate('29/02/2024', 'DD/MM/YYYY')).toBe('2024-02-29');
  });

  it('expands two-digit years around 1970', () => {
    expect(parseImportDate('04/08/26', 'DD/MM/YY')).toBe('2026-08-04');
    expect(parseImportDate('04/08/85', 'DD/MM/YY')).toBe('1985-08-04');
  });

  it('detects day-first from a value that rules out month-first', () => {
    const format = detectDateFormat(['04/08/2026', '17/08/2026', '23/09/2026']);
    expect(format).toBe('DD/MM/YYYY');
    const ranked = rankDateFormats(['04/08/2026', '17/08/2026']);
    expect(ranked[0]?.format).toBe('DD/MM/YYYY');
    expect(ranked[0]?.unambiguous).toBe(true);
  });

  it('says so when nothing in the data settles the order', () => {
    const ranked = rankDateFormats(['04/08/2026', '05/09/2026']);
    // Both readings parse every value, so the winner is a convention.
    expect(ranked.filter((g) => g.parsed === 1).every((g) => !g.unambiguous)).toBe(true);
  });

  it('detects ISO without needing a disambiguating value', () => {
    expect(detectDateFormat(['2026-08-04', '2026-09-05'])).toBe('YYYY-MM-DD');
  });
});

// ---------------------------------------------------------------------------
// CSV
// ---------------------------------------------------------------------------

const FRENCH_CSV = [
  'Date;Libellé;Débit;Crédit;Devise',
  '04/08/2026;CARREFOUR MARKET 3345;1 234,56;;EUR',
  '17/08/2026;"SALAIRE AOÛT";;2.500,00;EUR',
  '23/09/2026;"LOYER, septembre";850,00;;EUR',
].join('\r\n');

describe('CSV tokenising', () => {
  it('handles quotes, doubled quotes and embedded newlines', () => {
    const rows = parseDelimited('a,"b,c","d""e"\r\n1,"two\nlines",3\r\n', ',');
    expect(rows).toEqual([
      ['a', 'b,c', 'd"e'],
      ['1', 'two\nlines', '3'],
    ]);
  });

  it('strips a UTF-8 BOM so the first header still matches', () => {
    const rows = parseDelimited('﻿Date,Amount\n2026-08-04,1.00\n', ',');
    expect(rows[0]).toEqual(['Date', 'Amount']);
  });

  it('drops blank lines rather than emitting empty rows', () => {
    expect(parseDelimited('a,b\n\n1,2\n\n', ',')).toEqual([
      ['a', 'b'],
      ['1', '2'],
    ]);
  });

  it('detects a semicolon delimiter even when the data is full of commas', () => {
    expect(detectDelimiter(FRENCH_CSV)).toBe(';');
    expect(detectDelimiter('a,b,c\n1,2,3\n')).toBe(',');
    expect(detectDelimiter('a\tb\n1\t2\n')).toBe('\t');
  });
});

describe('CSV mapping', () => {
  it('suggests columns from French headers', () => {
    const columns = suggestColumns(['Date', 'Libellé', 'Débit', 'Crédit', 'Devise']);
    expect(columns.date).toBe(0);
    expect(columns.description).toBe(1);
    expect(columns.debit).toBe(2);
    expect(columns.credit).toBe(3);
    expect(columns.currency).toBe(4);
  });

  it('suggests columns from English headers', () => {
    const columns = suggestColumns(['Transaction Date', 'Description', 'Amount', 'Category']);
    expect(columns.date).toBe(0);
    expect(columns.description).toBe(1);
    expect(columns.amount).toBe(2);
    expect(columns.category).toBe(3);
  });

  it('never assigns one column to two fields', () => {
    const columns = suggestColumns(['Date', 'Value date', 'Amount']);
    const used = Object.values(columns).filter((v): v is number => v !== null);
    expect(new Set(used).size).toBe(used.length);
  });

  it('fingerprints on the header names, not their order', () => {
    const a = headerFingerprint(['Date', 'Libellé', 'Débit']);
    const b = headerFingerprint(['Débit', 'DATE', 'libelle']);
    expect(a).toBe(b);
    expect(a).not.toBe(headerFingerprint(['Date', 'Amount']));
  });

  it('builds a working mapping for a French export with no help', () => {
    const rows = parseDelimited(FRENCH_CSV, ';');
    const mapping = suggestMapping(rows, { delimiter: ';', defaultCurrency: 'EUR' });

    expect(mapping.hasHeader).toBe(true);
    expect(mapping.dateFormat).toBe('DD/MM/YYYY');
    expect(validateMapping(mapping)).toEqual([]);

    const parsed = applyMapping(rows, mapping, { fraction: EUR });
    expect(parsed.errors).toEqual([]);
    expect(parsed.transactions).toHaveLength(3);

    const [first, second, third] = parsed.transactions;
    expect(first?.date).toBe('2026-08-04');
    expect(first?.description).toBe('CARREFOUR MARKET 3345');
    // 1 234,56 out of the account.
    expect(first?.amount_minor).toBe(-123_456);
    expect(second?.amount_minor).toBe(250_000);
    expect(third?.amount_minor).toBe(-85_000);
    expect(first?.currency).toBe('EUR');
  });

  it('reports the rows it could not read instead of dropping them', () => {
    const text = [
      'Date,Description,Amount',
      '2026-08-04,Coffee,3.50',
      'not a date,Broken,1.00',
      '2026-08-06,No amount,',
      '2026-08-07,Good,-9.99',
    ].join('\n');

    const rows = parseDelimited(text, ',');
    const mapping: CsvMapping = {
      fingerprint: headerFingerprint(rows[0] ?? []),
      name: 'test',
      delimiter: ',',
      hasHeader: true,
      dateFormat: 'YYYY-MM-DD',
      decimal: 'dot',
      columns: { ...emptyColumns(), date: 0, description: 1, amount: 2 },
      invertSign: false,
      defaultCurrency: 'EUR',
    };

    const parsed = applyMapping(rows, mapping, { fraction: EUR });
    expect(parsed.transactions.map((t) => t.description)).toEqual(['Coffee', 'Good']);
    expect(parsed.errors).toHaveLength(2);
    expect(parsed.errors[0]?.message).toMatch(/not a date/);
    expect(parsed.errors[1]?.message).toMatch(/empty/);
    // The failing rows keep their source, so the user can see what confused it.
    expect(parsed.errors[0]?.raw).toContain('Broken');
  });

  it('inverts the sign when the file means "money out" by a positive number', () => {
    const rows = parseDelimited('Date,Description,Amount\n2026-08-04,Rent,850.00\n', ',');
    const mapping = suggestMapping(rows, { delimiter: ',', defaultCurrency: 'EUR' });
    const plain = applyMapping(rows, mapping, { fraction: EUR });
    expect(plain.transactions[0]?.amount_minor).toBe(85_000);

    const inverted = applyMapping(rows, { ...mapping, invertSign: true }, { fraction: EUR });
    expect(inverted.transactions[0]?.amount_minor).toBe(-85_000);
  });

  it('parses a headerless file by looking at the data', () => {
    const text = '04/08/2026;CARREFOUR;-12,50\n17/08/2026;SALAIRE;2.500,00\n';
    const rows = parseDelimited(text, ';');
    const mapping = suggestMapping(rows, { delimiter: ';', defaultCurrency: 'EUR' });
    expect(mapping.hasHeader).toBe(false);
    expect(mapping.columns.date).toBe(0);

    const parsed = parseCsv(text, mapping, { fraction: EUR });
    expect(parsed.transactions).toHaveLength(2);
    expect(parsed.transactions[0]?.amount_minor).toBe(-1250);
  });
});

// ---------------------------------------------------------------------------
// QIF
// ---------------------------------------------------------------------------

const QIF = [
  '!Account',
  'NChecking',
  'TBank',
  '^',
  '!Type:Bank',
  'D04/08/2026',
  'T-1.234,56',
  'PCARREFOUR MARKET',
  'MWeekly shop',
  'LExpenses:Food',
  'C*',
  '^',
  'D17/08/2026',
  'T2.500,00',
  'PEMPLOYER SARL',
  'LIncome:Salary',
  '^',
  'D23/09/2026',
  'T-100,00',
  'PSPLIT TEST',
  'SExpenses:Food',
  'EGroceries',
  '$-60,00',
  'SExpenses:Fun',
  'ECinema',
  '$-40,00',
  '^',
].join('\n');

describe('QIF', () => {
  it('reads records, the account block and the field codes', () => {
    const parsed = parseQif(QIF, { fraction: EUR, defaultCurrency: 'EUR', decimal: 'comma' });

    expect(parsed.errors).toEqual([]);
    expect(parsed.account?.name).toBe('Checking');
    expect(parsed.transactions).toHaveLength(3);

    const [first] = parsed.transactions;
    expect(first?.date).toBe('2026-08-04');
    expect(first?.amount_minor).toBe(-123_456);
    expect(first?.payee).toBe('CARREFOUR MARKET');
    expect(first?.memo).toBe('Weekly shop');
    expect(first?.category).toBe('Expenses:Food');
    expect(first?.cleared).toBe(true);
  });

  it('reads split entries', () => {
    const parsed = parseQif(QIF, { fraction: EUR, defaultCurrency: 'EUR', decimal: 'comma' });
    const split = parsed.transactions[2];
    expect(split?.splits).toHaveLength(2);
    expect(split?.splits[0]).toMatchObject({ category: 'Expenses:Food', amount_minor: -6000 });
    expect(split?.splits[1]).toMatchObject({ category: 'Expenses:Fun', amount_minor: -4000 });
    expect(split?.warnings).toEqual([]);
  });

  it('warns rather than corrects when splits do not add up', () => {
    const bad = QIF.replace('$-40,00', '$-30,00');
    const parsed = parseQif(bad, { fraction: EUR, defaultCurrency: 'EUR', decimal: 'comma' });
    expect(parsed.transactions[2]?.warnings[0]).toMatch(/add up to/);
  });

  it('strips the brackets that mark a transfer', () => {
    const text = ['!Type:Bank', 'D04/08/2026', 'T-50,00', 'PTransfer', 'L[Savings]', '^'].join('\n');
    const parsed = parseQif(text, { fraction: EUR, defaultCurrency: 'EUR', decimal: 'comma' });
    expect(parsed.transactions[0]?.category).toBe('Savings');
  });

  it('skips the category-list section instead of reading it as transactions', () => {
    const text = ['!Type:Cat', 'NFood', 'E', '^', '!Type:Bank', 'D04/08/2026', 'T-1,00', 'PX', '^'].join(
      '\n',
    );
    const parsed = parseQif(text, { fraction: EUR, defaultCurrency: 'EUR' });
    expect(parsed.transactions).toHaveLength(1);
    expect(parsed.warnings.some((w) => w.includes('!Type:cat'))).toBe(true);
  });

  it('reports a record it cannot read', () => {
    const text = ['!Type:Bank', 'D04/08/2026', 'PNo amount here', '^'].join('\n');
    const parsed = parseQif(text, { fraction: EUR, defaultCurrency: 'EUR' });
    expect(parsed.transactions).toHaveLength(0);
    expect(parsed.errors[0]?.message).toMatch(/no T \(amount\) field/);
  });
});

// ---------------------------------------------------------------------------
// OFX
// ---------------------------------------------------------------------------

const OFX_SGML = `OFXHEADER:100
DATA:OFXSGML
VERSION:102
SECURITY:NONE
ENCODING:UTF-8

<OFX>
<BANKMSGSRSV1>
<STMTTRNRS>
<STMTRS>
<CURDEF>EUR
<BANKACCTFROM>
<BANKID>30003
<ACCTID>00012345678
<ACCTTYPE>CHECKING
</BANKACCTFROM>
<BANKTRANLIST>
<DTSTART>20260801
<DTEND>20260831
<STMTTRN>
<TRNTYPE>DEBIT
<DTPOSTED>20260804120000
<TRNAMT>-1234.56
<FITID>2026080400001
<NAME>CARREFOUR MARKET 3345
<MEMO>CB 04/08
</STMTTRN>
<STMTTRN>
<TRNTYPE>CREDIT
<DTPOSTED>20260817
<TRNAMT>2500.00
<FITID>2026081700002
<NAME>SALAIRE AO&amp;UT
</STMTTRN>
</BANKTRANLIST>
<LEDGERBAL>
<BALAMT>1265.44
<DTASOF>20260831
</LEDGERBAL>
</STMTRS>
</STMTTRNRS>
</BANKMSGSRSV1>
</OFX>`;

const OFX_XML = `<?xml version="1.0" encoding="UTF-8"?>
<?OFX OFXHEADER="200" VERSION="211" SECURITY="NONE"?>
<OFX>
  <CREDITCARDMSGSRSV1>
    <CCSTMTTRNRS>
      <CCSTMTRS>
        <CURDEF>EUR</CURDEF>
        <CCACCTFROM><ACCTID>XXXX1234</ACCTID></CCACCTFROM>
        <BANKTRANLIST>
          <STMTTRN>
            <TRNTYPE>DEBIT</TRNTYPE>
            <DTPOSTED>20260804</DTPOSTED>
            <TRNAMT>-9.99</TRNAMT>
            <FITID>CC-1</FITID>
            <PAYEE><NAME>STREAMING SERVICE</NAME></PAYEE>
            <MEMO>Monthly</MEMO>
          </STMTTRN>
        </BANKTRANLIST>
      </CCSTMTRS>
    </CCSTMTTRNRS>
  </CREDITCARDMSGSRSV1>
</OFX>`;

describe('OFX', () => {
  it('reads the SGML dialect, where nothing is closed', () => {
    const parsed = parseOfx(OFX_SGML, { fraction: EUR, defaultCurrency: 'EUR' });

    expect(parsed.errors).toEqual([]);
    expect(parsed.currency).toBe('EUR');
    expect(parsed.account?.id).toBe('00012345678');
    expect(parsed.transactions).toHaveLength(2);

    const [first, second] = parsed.transactions;
    expect(first?.date).toBe('2026-08-04');
    expect(first?.amount_minor).toBe(-123_456);
    expect(first?.external_id).toBe('2026080400001');
    expect(first?.description).toBe('CARREFOUR MARKET 3345');
    expect(first?.memo).toBe('CB 04/08');
    expect(first?.cleared).toBe(true);
    expect(second?.amount_minor).toBe(250_000);
    // The entity is decoded, not left as source text.
    expect(second?.description).toContain('&UT');
  });

  it('reads the XML dialect and a nested PAYEE block', () => {
    const parsed = parseOfx(OFX_XML, { fraction: EUR, defaultCurrency: 'EUR' });
    expect(parsed.errors).toEqual([]);
    expect(parsed.account?.id).toBe('XXXX1234');
    expect(parsed.transactions).toHaveLength(1);
    expect(parsed.transactions[0]).toMatchObject({
      date: '2026-08-04',
      amount_minor: -999,
      external_id: 'CC-1',
      description: 'STREAMING SERVICE',
      memo: 'Monthly',
    });
  });

  it('builds a tree either way', () => {
    for (const source of [OFX_SGML, OFX_XML]) {
      const tree = parseOfxTree(source);
      expect(tree.children.length).toBeGreaterThan(0);
    }
  });

  it('says so when there is nothing to import', () => {
    const parsed = parseOfx('<OFX></OFX>', { fraction: EUR, defaultCurrency: 'EUR' });
    expect(parsed.transactions).toEqual([]);
    expect(parsed.warnings.length).toBeGreaterThan(0);
  });

  it('flags an entry with no FITID rather than inventing one', () => {
    const stripped = OFX_SGML.replace(/<FITID>[^\n]*\n/g, '');
    const parsed = parseOfx(stripped, { fraction: EUR, defaultCurrency: 'EUR' });
    expect(parsed.transactions[0]?.external_id).toBeNull();
    expect(parsed.transactions[0]?.warnings[0]).toMatch(/FITID/);
  });
});

// ---------------------------------------------------------------------------
// Format sniffing
// ---------------------------------------------------------------------------

describe('format detection', () => {
  it('reads the extension first', () => {
    expect(detectFormat('statement.qif', '')).toBe('qif');
    expect(detectFormat('statement.QFX', '')).toBe('ofx');
    expect(detectFormat('books.gnucash', '')).toBe('gnucash');
    expect(detectFormat('export.csv', '')).toBe('csv');
  });

  it('falls back to the content when the extension lies', () => {
    expect(detectFormat('download.txt', OFX_SGML)).toBe('ofx');
    expect(detectFormat('download', '!Type:Bank\nD04/08/2026\n')).toBe('qif');
    expect(detectFormat('download', '{"format":"budget-tracker.backup"}')).toBe('json');
  });
});

// ---------------------------------------------------------------------------
// Duplicates
// ---------------------------------------------------------------------------

function row(
  index: number,
  date: string,
  description: string,
  amount: number,
  external: string | null = null,
) {
  return {
    index,
    date,
    description,
    amount_minor: amount,
    currency: 'EUR',
    payee: null,
    memo: null,
    category: null,
    external_id: external,
    num: null,
    cleared: false,
    splits: [],
    warnings: [],
  };
}

const LEDGER: ExistingEntry[] = [
  {
    transaction_id: 't1',
    date: '2026-08-04',
    description: 'CARREFOUR MARKET 3345',
    amount_minor: -123_456,
    external_id: '2026080400001',
  },
  {
    transaction_id: 't2',
    date: '2026-08-17',
    description: 'SALAIRE',
    amount_minor: 250_000,
    external_id: null,
  },
];

describe('duplicate detection', () => {
  it('matches the bank id exactly', () => {
    const matches = detectDuplicates(
      [row(1, '2026-08-05', 'Different wording entirely', -1, '2026080400001')],
      LEDGER,
    );
    expect(matches.get(1)?.kind).toBe('external');
    expect(matches.get(1)?.existing?.transaction_id).toBe('t1');
  });

  it('matches date + amount + description', () => {
    const matches = detectDuplicates([row(1, '2026-08-17', 'Salaire', 250_000)], LEDGER);
    expect(matches.get(1)?.kind).toBe('exact');
  });

  it('flags a near match as possible, not certain', () => {
    const matches = detectDuplicates(
      [row(1, '2026-08-05', 'CARREFOUR MARKET 3345 PARIS', -123_456)],
      LEDGER,
    );
    const match = matches.get(1);
    expect(match?.kind).toBe('possible');
    expect(match?.score).toBeGreaterThan(0.75);
    expect(match?.reason).toMatch(/1 day apart/);
  });

  it('does not fuzz the amount', () => {
    const matches = detectDuplicates(
      [row(1, '2026-08-04', 'CARREFOUR MARKET 3345', -123_455)],
      LEDGER,
    );
    expect(matches.get(1)).toBeUndefined();
  });

  it('does not match beyond the day window', () => {
    const matches = detectDuplicates(
      [row(1, '2026-08-20', 'CARREFOUR MARKET 3345', -123_456)],
      LEDGER,
      { windowDays: 3 },
    );
    expect(matches.get(1)).toBeUndefined();
  });

  it('catches a file that repeats itself', () => {
    const matches = detectDuplicates(
      [row(1, '2026-09-01', 'Coffee', -350), row(2, '2026-09-01', 'Coffee', -350)],
      [],
    );
    expect(matches.get(1)).toBeUndefined();
    expect(matches.get(2)?.kind).toBe('exact');
    expect(matches.get(2)?.withinFileIndex).toBe(1);
  });

  it('leaves a genuinely new row alone', () => {
    const incoming = [row(1, '2026-09-01', 'Something new', -1000)];
    const matches = detectDuplicates(incoming, LEDGER);
    expect(matches.size).toBe(0);
    expect(summarizeDuplicates(incoming, matches)).toEqual({
      external: 0,
      exact: 0,
      possible: 0,
      clean: 1,
    });
  });

  it('scores an addition to a description as similar', () => {
    expect(similarity(comparableText('CARREFOUR MARKET'), comparableText('CARREFOUR MARKET PARIS'))).toBeGreaterThan(
      0.75,
    );
    expect(similarity(comparableText('CARREFOUR'), comparableText('AMAZON'))).toBeLessThan(0.3);
  });

  it('ignores the reference numbers a terminal appends', () => {
    expect(comparableText('CARREFOUR 3345 04/08')).toBe('carrefour');
  });

  it('re-importing the same statement catches every row', () => {
    const parsed = parseOfx(OFX_SGML, { fraction: EUR, defaultCurrency: 'EUR' });
    const existing: ExistingEntry[] = parsed.transactions.map((t, i) => ({
      transaction_id: `x${i}`,
      date: t.date,
      description: t.description,
      amount_minor: t.amount_minor,
      external_id: t.external_id,
    }));
    const matches = detectDuplicates(parsed.transactions, existing);
    expect(matches.size).toBe(parsed.transactions.length);
    expect([...matches.values()].every((m) => m.kind === 'external')).toBe(true);
  });
});

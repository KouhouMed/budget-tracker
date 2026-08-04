/**
 * Recurring-spend detection, the forecast, and the XLSX writer.
 *
 * The two things worth guarding here are judgements, not arithmetic: that the
 * recurring report ranks the forgettable above the large, and that the forecast
 * keeps what is scheduled separable from what is guessed at every point. Both
 * are easy to break with a plausible-looking refactor and neither would show up
 * as a wrong total.
 */

import { describe, expect, it } from 'vitest';

import { addMonthsToDate } from '../dates';
import type { CommodityUnit, Minor } from '../types';
import { detectRecurring, annualTotal, cadenceFor } from './recurring';
import {
  forecastBalances,
  forecastMonths,
  trailingAverages,
  type ScheduledMovement,
} from './forecast';
import {
  buildXlsx,
  columnName,
  crc32,
  date as dateCell,
  money,
  percent,
  safeSheetName,
  text,
  workbookFiles,
  zip,
  type SheetSpec,
} from './xlsx';
import type { ReportRow } from './types';

const EUR: CommodityUnit = { code: 'EUR', fraction: 100 };

// ---------------------------------------------------------------------------
// Row fixtures
// ---------------------------------------------------------------------------

let seq = 0;

function row(
  date: string,
  payee: string,
  amount: Minor,
  account: { id: string; name: string } = { id: 'food', name: 'Expenses:Food' },
): ReportRow {
  seq += 1;
  return {
    transaction_id: `t${seq}`,
    split_id: `s${seq}`,
    date,
    month: date.slice(0, 7),
    description: payee,
    memo: null,
    payee_id: null,
    payee,
    currency: 'EUR',
    tags: [],
    reconcile_state: 'n',
    reconcile_date: null,
    split_count: 2,
    account_id: account.id,
    account_name: account.name,
    account_type: 'EXPENSE',
    commodity: 'EUR',
    quantity_minor: amount,
    value_minor: amount,
    base_historical: amount,
    base_current: amount,
    account_ids: [account.id, 'bank'],
  };
}

/** `count` monthly charges of `amount`, starting at `start`. */
function monthly(
  start: string,
  count: number,
  payee: string,
  amount: Minor,
  account?: { id: string; name: string },
): ReportRow[] {
  const out: ReportRow[] = [];
  for (let i = 0; i < count; i++) {
    out.push(row(addMonthsToDate(start, i), payee, amount, account));
  }
  return out;
}

const native = (r: ReportRow): Minor => r.quantity_minor;

// ---------------------------------------------------------------------------
// Recurring spend
// ---------------------------------------------------------------------------

describe('recurring-spend detection', () => {
  it('names a cadence from the median gap', () => {
    expect(cadenceFor(7)).toBe('weekly');
    expect(cadenceFor(14)).toBe('fortnightly');
    expect(cadenceFor(30)).toBe('monthly');
    expect(cadenceFor(31)).toBe('monthly');
    expect(cadenceFor(91)).toBe('quarterly');
    expect(cadenceFor(365)).toBe('yearly');
    expect(cadenceFor(45)).toBe('irregular');
  });

  it('finds a monthly subscription and states its cadence and next date', () => {
    const rows = monthly('2026-01-15', 8, 'STREAMING SERVICE', 999, {
      id: 'fun',
      name: 'Expenses:Fun',
    });
    const { candidates } = detectRecurring(rows, native, { today: '2026-08-20' });

    expect(candidates).toHaveLength(1);
    const [found] = candidates;
    expect(found?.cadence).toBe('monthly');
    expect(found?.count).toBe(8);
    expect(found?.averageAmount).toBe(999);
    expect(found?.amountSpread).toBe(0);
    expect(found?.lastSeen).toBe('2026-08-15');
    expect(found?.nextExpected).toBe('2026-09-15');
    expect(found?.confidence).toBeGreaterThan(0.9);
    // 12 charges of 9.99 a year.
    expect(found?.annualised).toBeCloseTo(999 * 12, -2);
  });

  it('ranks the small forgettable charge above the large obvious one', () => {
    const rows = [
      ...monthly('2026-01-01', 8, 'LANDLORD', 85_000, { id: 'rent', name: 'Expenses:Rent' }),
      ...monthly('2026-01-15', 8, 'STREAMING SERVICE', 999, { id: 'fun', name: 'Expenses:Fun' }),
      ...monthly('2026-01-20', 8, 'GYM MEMBERSHIP', 2900, { id: 'fun', name: 'Expenses:Fun' }),
    ];
    const { candidates } = detectRecurring(rows, native, { today: '2026-08-25' });

    expect(candidates.map((c) => c.label)).toEqual([
      'STREAMING SERVICE',
      'GYM MEMBERSHIP',
      'LANDLORD',
    ]);
    // Ranked by forgettability, but the rent is still the biggest annual bill.
    expect(Math.max(...candidates.map((c) => c.annualised))).toBe(
      candidates.find((c) => c.label === 'LANDLORD')?.annualised,
    );
  });

  it('rejects a payee whose amounts wander', () => {
    const rows = [
      row('2026-01-05', 'SUPERMARKET', 4_312),
      row('2026-02-04', 'SUPERMARKET', 12_890),
      row('2026-03-06', 'SUPERMARKET', 7_450),
      row('2026-04-05', 'SUPERMARKET', 22_100),
    ];
    expect(detectRecurring(rows, native, { today: '2026-05-01' }).candidates).toEqual([]);
  });

  it('rejects a stable amount at irregular intervals', () => {
    const rows = [
      row('2026-01-05', 'RANDOM SHOP', 1000),
      row('2026-01-09', 'RANDOM SHOP', 1000),
      row('2026-04-27', 'RANDOM SHOP', 1000),
      row('2026-05-02', 'RANDOM SHOP', 1000),
    ];
    const { candidates } = detectRecurring(rows, native, { today: '2026-06-01', minConfidence: 0.6 });
    expect(candidates).toEqual([]);
  });

  it('needs more than two occurrences', () => {
    const rows = monthly('2026-01-15', 2, 'MAYBE', 500);
    expect(detectRecurring(rows, native, { today: '2026-03-01' }).candidates).toEqual([]);
  });

  it('groups a payee whose reference number changes every month', () => {
    const rows = [
      row('2026-01-15', 'STREAMING 8891 PARIS', 999),
      row('2026-02-15', 'STREAMING 2214 PARIS', 999),
      row('2026-03-15', 'STREAMING 7781 PARIS', 999),
      row('2026-04-15', 'STREAMING 3390 PARIS', 999),
    ];
    const { candidates } = detectRecurring(rows, native, { today: '2026-05-01' });
    expect(candidates).toHaveLength(1);
    expect(candidates[0]?.count).toBe(4);
  });

  it('sums the splits of one transaction into one occurrence', () => {
    const rows = monthly('2026-01-15', 4, 'INSURER', 5000);
    // A second split of the same transaction, in another category.
    const extra = rows.map((r) => ({ ...r, split_id: `${r.split_id}b`, quantity_minor: 1000, account_id: 'other', account_name: 'Expenses:Other' }));
    const { candidates } = detectRecurring([...rows, ...extra], native, { today: '2026-05-01' });
    expect(candidates).toHaveLength(1);
    expect(candidates[0]?.count).toBe(4);
    expect(candidates[0]?.averageAmount).toBe(6000);
  });

  it('flags an overdue charge', () => {
    const rows = monthly('2026-01-15', 6, 'STREAMING', 999);
    const { candidates } = detectRecurring(rows, native, { today: '2026-08-20' });
    // Last seen June 15; next expected July 15; today is late August.
    expect(candidates[0]?.overdue).toBe(true);
  });

  it('drops a dismissed candidate and counts it', () => {
    const rows = monthly('2026-01-15', 6, 'STREAMING SERVICE', 999);
    const key = detectRecurring(rows, native, { today: '2026-07-01' }).candidates[0]?.key as string;
    const after = detectRecurring(rows, native, { today: '2026-07-01', dismissed: [key] });
    expect(after.candidates).toEqual([]);
    expect(after.dismissedCount).toBe(1);
  });

  it('totals what a year of the findings costs', () => {
    const rows = [
      ...monthly('2026-01-15', 6, 'A SUBSCRIPTION', 1000),
      ...monthly('2026-01-20', 6, 'B SUBSCRIPTION', 2000),
    ];
    const { candidates } = detectRecurring(rows, native, { today: '2026-07-01' });
    expect(annualTotal(candidates)).toBeGreaterThan(35_000);
    expect(annualTotal(candidates)).toBeLessThan(37_000);
  });
});

// ---------------------------------------------------------------------------
// Forecast
// ---------------------------------------------------------------------------

describe('forecast', () => {
  const months = forecastMonths('2026-08', 6);

  it('starts the month after the one it is anchored on', () => {
    expect(months).toEqual([
      '2026-09',
      '2026-10',
      '2026-11',
      '2026-12',
      '2027-01',
      '2027-02',
    ]);
  });

  it('keeps scheduled and extrapolated separable at every point', () => {
    const scheduled: ScheduledMovement[] = months.map((m) => ({
      date: `${m}-01`,
      amount_minor: -85_000,
      schedule_id: 'rent',
      name: 'Rent',
      estimated: false,
    }));

    const run = forecastBalances({
      opening: 500_000,
      months,
      scheduled,
      trailing: [
        { account_id: 'food', account_name: 'Food', monthly_minor: -40_000, stdev_minor: 5_000, months: 12 },
      ],
    });

    const first = run.points[0];
    expect(first?.scheduled).toBe(-85_000);
    expect(first?.extrapolated).toBe(-40_000);
    // The known floor counts only the rent.
    expect(first?.scheduledBalance).toBe(415_000);
    expect(first?.projected).toBe(375_000);

    const last = run.points[5];
    expect(last?.scheduledBalance).toBe(500_000 - 6 * 85_000);
    expect(last?.projected).toBe(500_000 - 6 * 125_000);
    // 85 of every 125 that moves is scheduled.
    expect(run.knownShare).toBeCloseTo(85 / 125, 6);
  });

  it('widens the band as a random walk, not linearly', () => {
    const run = forecastBalances({
      opening: 0,
      months,
      scheduled: [],
      trailing: [
        { account_id: 'food', account_name: 'Food', monthly_minor: -10_000, stdev_minor: 3_000, months: 12 },
      ],
    });

    const spread = (i: number): number => {
      const point = run.points[i];
      return point ? (point.high - point.low) / 2 : 0;
    };

    expect(spread(0)).toBe(3_000);
    // Four months in, the band is sqrt(4) = 2x the one-month band, not 4x.
    expect(spread(3)).toBe(6_000);
    expect(run.finalUncertainty).toBe(Math.round(3_000 * Math.sqrt(6)));
  });

  it('adds variances rather than deviations across categories', () => {
    const run = forecastBalances({
      opening: 0,
      months: ['2026-09'],
      scheduled: [],
      trailing: [
        { account_id: 'a', account_name: 'A', monthly_minor: -1000, stdev_minor: 300, months: 12 },
        { account_id: 'b', account_name: 'B', monthly_minor: -1000, stdev_minor: 400, months: 12 },
      ],
    });
    // sqrt(300^2 + 400^2) = 500, not 700.
    expect(run.finalUncertainty).toBe(500);
  });

  it('says out loud when everything is a guess', () => {
    const run = forecastBalances({
      opening: 100,
      months,
      scheduled: [],
      trailing: [
        { account_id: 'food', account_name: 'Food', monthly_minor: -100, stdev_minor: 10, months: 2 },
      ],
    });
    expect(run.knownShare).toBe(0);
    expect(run.caveats.join(' ')).toMatch(/every figure here is extrapolated/);
    expect(run.caveats.join(' ')).toMatch(/2 months of history/);
  });

  it('flags scheduled amounts that were themselves estimated', () => {
    const run = forecastBalances({
      opening: 0,
      months: ['2026-09'],
      scheduled: [
        { date: '2026-09-01', amount_minor: -5000, schedule_id: 'x', name: 'Electricity', estimated: true },
      ],
      trailing: [],
    });
    expect(run.caveats.join(' ')).toMatch(/filled in from their own history/);
    // Still counted as known timing — only the figure is an estimate.
    expect(run.knownShare).toBe(1);
  });

  it('averages over every month in the window, not just the active ones', () => {
    const window = ['2026-01', '2026-02', '2026-03', '2026-04'];
    const averages = trailingAverages(
      [
        { month: '2026-01', account_id: 'gifts', account_name: 'Gifts', amount_minor: -40_000 },
        { month: '2026-03', account_id: 'gifts', account_name: 'Gifts', amount_minor: -40_000 },
      ],
      window,
    );
    // 80,000 over four months, not over the two that had activity.
    expect(averages[0]?.monthly_minor).toBe(-20_000);
    expect(averages[0]?.months).toBe(4);
  });

  it('excludes categories a schedule already covers, so nothing is double counted', () => {
    const window = ['2026-01', '2026-02'];
    const history = [
      { month: '2026-01', account_id: 'rent', account_name: 'Rent', amount_minor: -85_000 },
      { month: '2026-02', account_id: 'rent', account_name: 'Rent', amount_minor: -85_000 },
      { month: '2026-01', account_id: 'food', account_name: 'Food', amount_minor: -30_000 },
    ];
    const averages = trailingAverages(history, window, new Set(['rent']));
    expect(averages.map((a) => a.account_id)).toEqual(['food']);
  });

  it('has no band at all when the history was flat, and says why', () => {
    const run = forecastBalances({
      opening: 0,
      months: ['2026-09'],
      scheduled: [],
      trailing: [
        { account_id: 'a', account_name: 'A', monthly_minor: -1000, stdev_minor: 0, months: 12 },
      ],
    });
    expect(run.points[0]?.low).toBe(run.points[0]?.high);
    expect(run.caveats.join(' ')).toMatch(/band is zero wide/);
  });
});

// ---------------------------------------------------------------------------
// XLSX
// ---------------------------------------------------------------------------

/** Read a stored-method ZIP back, so the round trip is actually verified. */
function unzip(bytes: Uint8Array): Map<string, string> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder = new TextDecoder();
  const out = new Map<string, string>();
  let offset = 0;

  while (offset + 4 <= bytes.length && view.getUint32(offset, true) === 0x04034b50) {
    const method = view.getUint16(offset + 8, true);
    const crc = view.getUint32(offset + 14, true);
    const size = view.getUint32(offset + 18, true);
    const nameLength = view.getUint16(offset + 26, true);
    const extraLength = view.getUint16(offset + 28, true);
    const nameStart = offset + 30;
    const dataStart = nameStart + nameLength + extraLength;

    expect(method).toBe(0);
    const name = decoder.decode(bytes.subarray(nameStart, nameStart + nameLength));
    const data = bytes.subarray(dataStart, dataStart + size);
    expect(crc32(data)).toBe(crc);
    out.set(name, decoder.decode(data));
    offset = dataStart + size;
  }

  return out;
}

const SHEET: SheetSpec = {
  name: 'Transactions',
  columns: ['Date', 'Description', 'Amount', 'Share'],
  rows: [
    [dateCell('2026-08-04'), text('CARREFOUR & CO <3'), money(-123_456, EUR), percent(0.25)],
    [dateCell('2026-08-17'), text('SALAIRE'), money(250_000, EUR), percent(0.75)],
  ],
};

describe('xlsx', () => {
  it('names columns the way a spreadsheet does', () => {
    expect(columnName(0)).toBe('A');
    expect(columnName(25)).toBe('Z');
    expect(columnName(26)).toBe('AA');
    expect(columnName(27)).toBe('AB');
  });

  it('produces the parts an xlsx package must have', () => {
    const files = workbookFiles([SHEET]);
    const paths = files.map((f) => f.path);
    expect(paths).toContain('[Content_Types].xml');
    expect(paths).toContain('_rels/.rels');
    expect(paths).toContain('xl/workbook.xml');
    expect(paths).toContain('xl/_rels/workbook.xml.rels');
    expect(paths).toContain('xl/styles.xml');
    expect(paths).toContain('xl/worksheets/sheet1.xml');
  });

  it('writes amounts as numbers, not as text', () => {
    const sheet = workbookFiles([SHEET]).find((f) => f.path.endsWith('sheet1.xml'))?.text ?? '';
    // The amount cell carries a <v> value with a numeric style, and no type
    // attribute — which is what makes a spreadsheet sum the column.
    expect(sheet).toContain('<v>-1234.56</v>');
    expect(sheet).toContain('<v>2500.00</v>');
    expect(sheet).not.toContain('>-1234.56</t>');
  });

  it('writes dates as serial numbers Excel understands', () => {
    const sheet = workbookFiles([SHEET]).find((f) => f.path.endsWith('sheet1.xml'))?.text ?? '';
    // 2026-08-04 is 46238 days after 1899-12-30.
    expect(sheet).toContain('<v>46238</v>');
  });

  it('escapes what would otherwise break the XML', () => {
    const sheet = workbookFiles([SHEET]).find((f) => f.path.endsWith('sheet1.xml'))?.text ?? '';
    expect(sheet).toContain('CARREFOUR &amp; CO &lt;3');
  });

  it('round-trips through the zip writer with valid CRCs', () => {
    const bytes = buildXlsx([SHEET, { ...SHEET, name: 'Accounts' }]);
    // "PK\x03\x04"
    expect([bytes[0], bytes[1], bytes[2], bytes[3]]).toEqual([0x50, 0x4b, 0x03, 0x04]);

    const entries = unzip(bytes);
    expect(entries.has('xl/worksheets/sheet2.xml')).toBe(true);
    expect(entries.get('xl/workbook.xml')).toContain('name="Accounts"');
  });

  it('records the same entry count in the central directory as it wrote', () => {
    const files = workbookFiles([SHEET]);
    const bytes = zip(files);
    const view = new DataView(bytes.buffer);
    // End-of-central-directory sits in the last 22 bytes for a comment-less zip.
    const end = bytes.length - 22;
    expect(view.getUint32(end, true)).toBe(0x06054b50);
    expect(view.getUint16(end + 10, true)).toBe(files.length);
  });

  it('makes sheet names legal and unique', () => {
    const taken = new Set(['transactions']);
    expect(safeSheetName('Trans[actions]', taken)).toBe('Trans actions');
    expect(safeSheetName('Transactions', taken)).toBe('Transactions (2)');
    expect(safeSheetName('A'.repeat(60), new Set()).length).toBe(31);
  });
});

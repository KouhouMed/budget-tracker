import { describe, it, expect } from 'vitest';
import {
  convert,
  convertMany,
  findImplausiblePrices,
  findRate,
  impliedRate,
  isImplausibleRate,
  medianRational,
  tryConvert,
  MissingRateError,
  type PriceLike,
} from './fx';
import * as R from './rational';

const EUR = { code: 'EUR', fraction: 100 };
const MAD = { code: 'MAD', fraction: 100 };
const USD = { code: 'USD', fraction: 100 };

const price = (
  commodity: string,
  currency: string,
  date: string,
  num: string,
  denom: string,
): PriceLike => ({ commodity, currency, date, value_num: num, value_denom: denom });

// EUR priced in MAD across three dates.
const EUR_MAD: PriceLike[] = [
  price('EUR', 'MAD', '2026-01-10', '1050', '100'),
  price('EUR', 'MAD', '2026-03-15', '3125', '294'),
  price('EUR', 'MAD', '2026-06-03', '1100', '100'),
];

describe('findRate', () => {
  it('returns identity for the same commodity', () => {
    const r = findRate('EUR', 'EUR', '2026-01-01', []);
    expect(r).toEqual({ rate: R.ONE, provenance: 'identity', date: null });
  });

  it('takes the most recent price at or before the date', () => {
    const r = findRate('EUR', 'MAD', '2026-04-01', EUR_MAD);
    expect(r?.provenance).toBe('direct');
    expect(r?.date).toBe('2026-03-15');
    expect(r?.rate).toEqual(R.make(3125, 294));
  });

  it('matches a price exactly on the date', () => {
    const r = findRate('EUR', 'MAD', '2026-03-15', EUR_MAD);
    expect(r?.date).toBe('2026-03-15');
    expect(r?.provenance).toBe('direct');
  });

  it('falls back to the nearest later price when nothing precedes the date', () => {
    const r = findRate('EUR', 'MAD', '2025-12-01', EUR_MAD);
    expect(r?.provenance).toBe('later');
    expect(r?.date).toBe('2026-01-10');
    expect(r?.rate).toEqual(R.make(1050, 100));
  });

  it('falls back to the inverse pair', () => {
    const prices = [price('MAD', 'EUR', '2026-01-01', '294', '3125')];
    const r = findRate('EUR', 'MAD', '2026-06-01', prices);
    expect(r?.provenance).toBe('inverse');
    expect(r?.rate).toEqual(R.make(3125, 294));
  });

  it('prefers a direct pair over the inverse', () => {
    const prices = [
      price('EUR', 'MAD', '2026-01-01', '11', '1'),
      price('MAD', 'EUR', '2026-01-01', '1', '99'),
    ];
    expect(findRate('EUR', 'MAD', '2026-06-01', prices)?.provenance).toBe('direct');
  });

  it('triangulates through the base currency', () => {
    // USD -> EUR (base) -> MAD
    const prices = [
      price('USD', 'EUR', '2026-01-01', '9', '10'), // 1 USD = 0.9 EUR
      price('EUR', 'MAD', '2026-01-01', '11', '1'), // 1 EUR = 11 MAD
    ];
    const r = findRate('USD', 'MAD', '2026-06-01', prices);
    expect(r?.provenance).toBe('triangulated');
    expect(r?.rate).toEqual(R.make(99, 10)); // 9.9 MAD per USD
    expect(r?.date).toBeNull();
  });

  it('triangulates using inverted legs', () => {
    const prices = [
      price('EUR', 'USD', '2026-01-01', '10', '9'),
      price('MAD', 'EUR', '2026-01-01', '1', '11'),
    ];
    const r = findRate('USD', 'MAD', '2026-06-01', prices);
    expect(r?.provenance).toBe('triangulated');
    expect(r?.rate).toEqual(R.make(99, 10));
  });

  it('honours a custom base currency', () => {
    const prices = [
      price('USD', 'GBP', '2026-01-01', '4', '5'),
      price('GBP', 'MAD', '2026-01-01', '14', '1'),
    ];
    expect(findRate('USD', 'MAD', '2026-06-01', prices)).toBeNull();
    const r = findRate('USD', 'MAD', '2026-06-01', prices, { base: 'GBP' });
    expect(r?.provenance).toBe('triangulated');
    expect(r?.rate).toEqual(R.make(56, 5));
  });

  it('does not triangulate when one side is already the base', () => {
    // Only a USD->GBP leg exists; EUR is the base and cannot bridge to MAD.
    const prices = [price('USD', 'GBP', '2026-01-01', '4', '5')];
    expect(findRate('EUR', 'MAD', '2026-06-01', prices)).toBeNull();
  });

  it('returns null when no chain applies', () => {
    expect(findRate('BTC', 'JPY', '2026-06-01', EUR_MAD)).toBeNull();
    expect(findRate('EUR', 'MAD', '2026-06-01', [])).toBeNull();
  });

  it('never loses precision to a float', () => {
    const r = findRate('EUR', 'MAD', '2026-04-01', EUR_MAD);
    expect(R.serialize(r?.rate as R.Rational)).toBe('3125/294');
  });
});

describe('convert', () => {
  it('returns the amount unchanged for the same commodity', () => {
    expect(convert(12_345, EUR, EUR, '2026-01-01', [])).toBe(12_345);
  });

  it('converts at the historical rate', () => {
    // 100.00 EUR at 11 MAD/EUR = 1100.00 MAD
    const prices = [price('EUR', 'MAD', '2026-01-01', '11', '1')];
    expect(convert(10_000, EUR, MAD, '2026-06-01', prices)).toBe(110_000);
  });

  it('rounds half away from zero on the final step only', () => {
    // 1.00 EUR at 3125/294 MAD/EUR = 10.62925... -> 1063 centimes
    const r = convert(100, EUR, MAD, '2026-04-01', EUR_MAD);
    expect(r).toBe(1063);
    expect(convert(-100, EUR, MAD, '2026-04-01', EUR_MAD)).toBe(-1063);
  });

  it('converts across fraction sizes', () => {
    const BTC = { code: 'BTC', fraction: 100_000_000 };
    const prices = [price('BTC', 'EUR', '2026-01-01', '50000', '1')];
    // 0.5 BTC = 25000 EUR
    expect(convert(50_000_000, BTC, EUR, '2026-06-01', prices)).toBe(2_500_000);
  });

  it('converts zero to zero', () => {
    expect(convert(0, EUR, MAD, '2026-06-01', EUR_MAD)).toBe(0);
  });

  it('throws MissingRateError rather than assuming parity', () => {
    expect(() => convert(100, EUR, USD, '2026-06-01', [])).toThrow(MissingRateError);
    try {
      convert(100, EUR, USD, '2026-06-01', []);
    } catch (err) {
      expect(err).toBeInstanceOf(MissingRateError);
      expect((err as MissingRateError).from).toBe('EUR');
      expect((err as MissingRateError).to).toBe('USD');
      expect((err as MissingRateError).date).toBe('2026-06-01');
    }
  });

  it('tryConvert returns null instead of throwing', () => {
    expect(tryConvert(100, EUR, USD, '2026-06-01', [])).toBeNull();
    expect(tryConvert(100, EUR, MAD, '2026-04-01', EUR_MAD)).toBe(1063);
  });
});

describe('impliedRate', () => {
  it('derives the rate a cross-currency split actually used', () => {
    // 100.00 EUR value, 1063.00 MAD quantity
    const rate = impliedRate(10_000, EUR, 106_300, MAD);
    expect(rate).toEqual(R.make(1063, 100));
  });

  it('returns null for a zero value', () => {
    expect(impliedRate(0, EUR, 100, MAD)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Plausibility
// ---------------------------------------------------------------------------

describe('medianRational', () => {
  it('returns null for an empty list', () => {
    expect(medianRational([])).toBeNull();
  });

  it('takes the middle value for an odd count', () => {
    expect(medianRational([R.make(3, 1), R.make(1, 1), R.make(2, 1)])).toEqual(R.make(2, 1));
  });

  it('averages the two middle values for an even count', () => {
    // sorted: 1, 2, 3, 4 → (2 + 3) / 2
    const values = [R.make(1, 1), R.make(2, 1), R.make(4, 1), R.make(3, 1)];
    expect(medianRational(values)).toEqual(R.make(5, 2));
  });

  it('averages exactly, never through a float', () => {
    // (1/3 + 1/7) / 2 = (10/21) / 2 = 5/21
    expect(medianRational([R.make(1, 3), R.make(1, 7)])).toEqual(R.make(5, 21));
  });

  it('sorts by value, not by numerator', () => {
    // 1/2 < 2/3 < 9/10 — ordering on numerators alone would pick 1/2.
    expect(medianRational([R.make(9, 10), R.make(1, 2), R.make(2, 3)])).toEqual(R.make(2, 3));
  });

  it('handles a single value', () => {
    expect(medianRational([R.make(3125, 294)])).toEqual(R.make(3125, 294));
  });
});

describe('isImplausibleRate', () => {
  const median = R.make(94, 1000); // 0.094 — the true MAD→EUR rate

  it('accepts a rate at the median', () => {
    expect(isImplausibleRate(median, median)).toBe(false);
  });

  it('accepts a rate exactly at the factor, either way', () => {
    expect(isImplausibleRate(R.make(376, 1000), median)).toBe(false); // 4×
    expect(isImplausibleRate(R.make(235, 10_000), median)).toBe(false); // 1/4×
  });

  it('rejects a rate just outside the factor, either way', () => {
    expect(isImplausibleRate(R.make(3761, 10_000), median)).toBe(true);
    expect(isImplausibleRate(R.make(2349, 100_000), median)).toBe(true);
  });

  it('honours a custom factor', () => {
    expect(isImplausibleRate(R.make(188, 1000), median, 2)).toBe(false); // exactly 2×
    expect(isImplausibleRate(R.make(188, 1000), median, 1.5)).toBe(true);
  });

  it('treats a non-positive rate as implausible', () => {
    expect(isImplausibleRate(R.make(-94, 1000), median)).toBe(true);
    expect(isImplausibleRate(R.ZERO, median)).toBe(true);
  });
});

describe('findImplausiblePrices', () => {
  /**
   * The real MAD→EUR quotes from the user's two GnuCash files, as the importer
   * stores them (one row per pair per date). The true rate is ~0.094; the `1/1`
   * rows are GnuCash transfer-dialog artefacts, off by 10.6×.
   */
  const MAD_EUR: PriceLike[] = [
    price('MAD', 'EUR', '2025-06-08', '1', '1'), // artefact
    price('MAD', 'EUR', '2025-11-30', '28169', '300000'), // 0.0938967
    price('MAD', 'EUR', '2026-01-01', '2937', '31250'), // 0.093984
    price('MAD', 'EUR', '2026-05-27', '939', '10000'), // 0.0939
    price('MAD', 'EUR', '2026-05-29', '24', '241'), // 0.0995851
    price('MAD', 'EUR', '2026-05-31', '227', '2300'), // 0.0986957
    price('MAD', 'EUR', '2026-06-03', '1', '1'), // artefact
    price('MAD', 'EUR', '2026-07-04', '2937', '31250'), // 0.093984
  ];

  it('flags the real-world 1/1 MAD→EUR quotes and nothing else', () => {
    const issues = findImplausiblePrices(MAD_EUR);
    expect(issues.map((i) => i.price.date).sort()).toEqual(['2025-06-08', '2026-06-03']);
    for (const issue of issues) {
      expect(issue.price.value_num).toBe('1');
      expect(issue.deviation).toBeGreaterThan(10);
    }
  });

  it('does not flag 0.0939 or 0.0968 against a ~0.094 median', () => {
    const prices = [
      ...MAD_EUR,
      price('MAD', 'EUR', '2026-08-01', '939', '10000'), // 0.0939
      price('MAD', 'EUR', '2026-08-02', '968', '10000'), // 0.0968
    ];
    const flagged = findImplausiblePrices(prices).map((i) => i.price.date);
    expect(flagged).not.toContain('2026-08-01');
    expect(flagged).not.toContain('2026-08-02');
  });

  it('flags a 2/1 quote as further off than a 1/1 one', () => {
    const prices = [...MAD_EUR, price('MAD', 'EUR', '2026-06-04', '2', '1')];
    const two = findImplausiblePrices(prices).find((i) => i.price.date === '2026-06-04');
    expect(two).toBeDefined();
    expect(two?.deviation).toBeGreaterThan(20);
  });

  it('reports the median each quote was compared against', () => {
    const issues = findImplausiblePrices(MAD_EUR);
    const median = issues[0]?.median as R.Rational;
    expect(R.toApproximateNumber(median)).toBeGreaterThan(0.09);
    expect(R.toApproximateNumber(median)).toBeLessThan(0.1);
  });

  it('is not hardcoded to a currency pair', () => {
    const prices = [
      price('BTC', 'EUR', '2026-01-01', '50000', '1'),
      price('BTC', 'EUR', '2026-01-02', '51000', '1'),
      price('BTC', 'EUR', '2026-01-03', '49000', '1'),
      price('BTC', 'EUR', '2026-01-04', '1', '1'),
    ];
    const issues = findImplausiblePrices(prices);
    expect(issues).toHaveLength(1);
    expect(issues[0]?.price.date).toBe('2026-01-04');
  });

  it('never flags a pair with too few quotes to have a median', () => {
    const prices = [
      price('USD', 'EUR', '2026-01-01', '1', '1'),
      price('USD', 'EUR', '2026-01-02', '92', '100'),
    ];
    expect(findImplausiblePrices(prices)).toHaveLength(0);
  });

  it('measures each ordered pair against itself, not against its inverse', () => {
    const prices = [
      ...MAD_EUR,
      price('EUR', 'MAD', '2026-01-08', '429', '40'), // 10.725
      price('EUR', 'MAD', '2026-05-27', '4000', '377'), // 10.610
      price('EUR', 'MAD', '2026-06-03', '3125', '294'), // 10.629
    ];
    const issues = findImplausiblePrices(prices);
    expect(issues.map((i) => i.price.date).sort()).toEqual(['2025-06-08', '2026-06-03']);
    expect(issues.every((i) => i.price.commodity === 'MAD')).toBe(true);
  });

  it('honours a custom factor', () => {
    expect(findImplausiblePrices(MAD_EUR, { factor: 100 })).toHaveLength(0);
  });
});

describe('findRate with flagged rates', () => {
  const flagged = (p: PriceLike): PriceLike => ({ ...p, implausible: true });

  const PRICES: PriceLike[] = [
    price('MAD', 'EUR', '2026-05-27', '939', '10000'),
    flagged(price('MAD', 'EUR', '2026-06-03', '1', '1')),
  ];

  it('skips a flagged rate and falls through to the previous one', () => {
    const r = findRate('MAD', 'EUR', '2026-06-05', PRICES);
    expect(r?.date).toBe('2026-05-27');
    expect(r?.rate).toEqual(R.make(939, 10_000));
  });

  it('skips a flagged rate dated exactly on the requested day', () => {
    expect(findRate('MAD', 'EUR', '2026-06-03', PRICES)?.date).toBe('2026-05-27');
  });

  it('uses the flagged rate when asked explicitly', () => {
    const r = findRate('MAD', 'EUR', '2026-06-05', PRICES, { includeImplausible: true });
    expect(r?.date).toBe('2026-06-03');
    expect(r?.rate).toEqual(R.ONE);
  });

  it('skips a flagged rate on the inverse leg too', () => {
    const prices = [flagged(price('EUR', 'MAD', '2026-06-03', '1', '1'))];
    expect(findRate('MAD', 'EUR', '2026-06-05', prices)).toBeNull();
  });

  it('reports no rate at all rather than converting through an artefact', () => {
    const prices = [flagged(price('MAD', 'EUR', '2026-06-03', '1', '1'))];
    expect(findRate('MAD', 'EUR', '2026-06-05', prices)).toBeNull();
  });

  it('converts through the sound rate, not the artefact', () => {
    // 1000.00 MAD at 0.0939 is 93.90 EUR, not 1000.00 EUR.
    expect(convert(100_000, MAD, EUR, '2026-06-05', PRICES)).toBe(9390);
  });
});

describe('convertMany', () => {
  const rate = R.make(2937n, 31_250n); // MAD → EUR, the real ledger's current rate

  it('rounds once for the whole set, not once per amount', () => {
    // 5,063.50 MAD is €475.887984 — €475.89. Converting the parts separately
    // and adding them gives €475.83, which is the bug this exists to prevent.
    const amounts = new Array<number>(233).fill(2173);
    const parts = convertMany(amounts, MAD, EUR, rate);
    const total = parts.reduce((a, b) => a + b, 0);

    const perAmount = amounts.reduce(
      (a, amount) => a + convert(amount, MAD, EUR, '2026-08-04', [price('MAD', 'EUR', '2026-01-01', '2937', '31250')]),
      0,
    );

    expect(total).toBe(
      convert(
        amounts.reduce((a, b) => a + b, 0),
        MAD,
        EUR,
        '2026-08-04',
        [price('MAD', 'EUR', '2026-01-01', '2937', '31250')],
      ),
    );
    expect(perAmount).toBeLessThan(total);
  });

  it('keeps every part within one minor unit of its own exact value', () => {
    const amounts = [1, 7, 33, 250, 1099, 5_000, 123_456];
    const parts = convertMany(amounts, MAD, EUR, rate);
    for (let i = 0; i < amounts.length; i++) {
      const exact = R.toApproximateNumber(
        R.multiply(R.fromMinor(amounts[i] as number, MAD.fraction), rate),
      ) * EUR.fraction;
      expect(Math.abs((parts[i] as number) - exact)).toBeLessThan(1);
    }
  });

  it('adds up for a mix of debits and credits', () => {
    const amounts = [-12_345, 6_789, -1, 0, 55_555, -99_999];
    const parts = convertMany(amounts, MAD, EUR, rate);
    const total = amounts.reduce((a, b) => a + b, 0);
    expect(parts.reduce((a, b) => a + b, 0)).toBe(
      R.toMinorRounded(R.multiply(R.fromMinor(total, MAD.fraction), rate), EUR.fraction),
    );
  });

  it('does not depend on the order the amounts arrive in', () => {
    const amounts = [1, 7, 33, 250, 1099, 5_000, 123_456];
    const forward = convertMany(amounts, MAD, EUR, rate).reduce((a, b) => a + b, 0);
    const reverse = convertMany([...amounts].reverse(), MAD, EUR, rate).reduce((a, b) => a + b, 0);
    expect(reverse).toBe(forward);
  });

  it('is the identity-shaped case for an empty set', () => {
    expect(convertMany([], MAD, EUR, rate)).toEqual([]);
  });

  it('sums exactly across a wide sweep of rates and amounts', () => {
    for (let denom = 1; denom <= 40; denom++) {
      for (let num = 1; num <= 20; num++) {
        const r = R.make(BigInt(num), BigInt(denom * 7));
        const amounts = [3, -17, 101, 9_999, -250_000, 1];
        const parts = convertMany(amounts, MAD, EUR, r);
        const total = amounts.reduce((a, b) => a + b, 0);
        expect(parts.reduce((a, b) => a + b, 0)).toBe(
          R.toMinorRounded(R.multiply(R.fromMinor(total, MAD.fraction), r), EUR.fraction),
        );
      }
    }
  });
});

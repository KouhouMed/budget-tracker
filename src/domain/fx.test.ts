import { describe, it, expect } from 'vitest';
import { findRate, convert, tryConvert, impliedRate, MissingRateError, type PriceLike } from './fx';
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

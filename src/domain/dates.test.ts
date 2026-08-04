import { describe, it, expect } from 'vitest';
import {
  today,
  monthOf,
  monthStart,
  monthEnd,
  addMonths,
  monthRange,
  trailingMonths,
  formatMonth,
  formatMonthShort,
  formatDate,
  inDateRange,
} from './dates';

describe('today', () => {
  it('reads the local calendar date, not a UTC instant', () => {
    // 23:30 local on the 4th is still the 4th, whatever the offset.
    const local = new Date(2026, 7, 4, 23, 30);
    expect(today(local)).toBe('2026-08-04');
  });

  it('zero-pads month and day', () => {
    expect(today(new Date(2026, 0, 9))).toBe('2026-01-09');
  });
});

describe('month arithmetic', () => {
  it('buckets a date', () => {
    expect(monthOf('2026-08-04')).toBe('2026-08');
  });

  it('bounds a month', () => {
    expect(monthStart('2026-08')).toBe('2026-08-01');
    expect(monthEnd('2026-08')).toBe('2026-08-31');
    expect(monthEnd('2026-02')).toBe('2026-02-28');
    expect(monthEnd('2028-02')).toBe('2028-02-29');
  });

  it('shifts across a year boundary in both directions', () => {
    expect(addMonths('2026-01', -1)).toBe('2025-12');
    expect(addMonths('2025-12', 1)).toBe('2026-01');
    expect(addMonths('2026-08', -12)).toBe('2025-08');
    expect(addMonths('2024-12', 20)).toBe('2026-08');
  });

  it('lists an inclusive range', () => {
    expect(monthRange('2026-06', '2026-08')).toEqual(['2026-06', '2026-07', '2026-08']);
    expect(monthRange('2026-08', '2026-08')).toEqual(['2026-08']);
  });

  it('returns nothing for a reversed range instead of looping', () => {
    expect(monthRange('2026-08', '2026-06')).toEqual([]);
  });

  it('spans the user real ledger: Dec 2024 to Aug 2026 is 21 months', () => {
    expect(monthRange('2024-12', '2026-08')).toHaveLength(21);
  });

  it('lists the trailing N months ending at the given one', () => {
    expect(trailingMonths('2026-03', 3)).toEqual(['2026-01', '2026-02', '2026-03']);
  });
});

describe('formatting', () => {
  it('formats a month', () => {
    expect(formatMonth('2026-08')).toBe('Aug 2026');
    expect(formatMonthShort('2026-01')).toBe('Jan');
  });

  it('formats a date without a timezone round-trip', () => {
    expect(formatDate('2026-08-04')).toBe('4 Aug 2026');
    expect(formatDate('2024-12-31')).toBe('31 Dec 2024');
  });
});

describe('inDateRange', () => {
  it('is inclusive at both ends', () => {
    expect(inDateRange('2026-01-01', '2026-01-01', '2026-01-31')).toBe(true);
    expect(inDateRange('2026-01-31', '2026-01-01', '2026-01-31')).toBe(true);
    expect(inDateRange('2026-02-01', '2026-01-01', '2026-01-31')).toBe(false);
  });

  it('treats a null bound as open-ended', () => {
    expect(inDateRange('1999-01-01', null, '2026-01-31')).toBe(true);
    expect(inDateRange('2099-01-01', '2026-01-01', null)).toBe(true);
  });
});

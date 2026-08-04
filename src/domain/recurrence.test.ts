import { describe, it, expect } from 'vitest';
import {
  describeRecurrence,
  dueOccurrences,
  expandRecurrence,
  formatRRule,
  nextOccurrence,
  parseRRule,
  recurrence,
  RecurrenceError,
} from './recurrence';

describe('parseRRule', () => {
  it('reads the common monthly rule', () => {
    expect(parseRRule('FREQ=MONTHLY;INTERVAL=1')).toMatchObject({
      freq: 'MONTHLY',
      interval: 1,
      count: null,
      until: null,
    });
  });

  it('tolerates the RRULE: prefix and lower case', () => {
    expect(parseRRule('rrule:freq=weekly;byday=mo,we').freq).toBe('WEEKLY');
    expect(parseRRule('rrule:freq=weekly;byday=mo,we').byWeekday).toEqual(['MO', 'WE']);
  });

  it('reads UNTIL in both compact and dashed form', () => {
    expect(parseRRule('FREQ=DAILY;UNTIL=20260831').until).toBe('2026-08-31');
    expect(parseRRule('FREQ=DAILY;UNTIL=20260831T235959Z').until).toBe('2026-08-31');
  });

  it('ignores parts it does not implement rather than refusing the rule', () => {
    expect(parseRRule('FREQ=MONTHLY;BYSETPOS=-1;X-THING=7').freq).toBe('MONTHLY');
  });

  it('drops an ordinal prefix on BYDAY instead of failing to load', () => {
    expect(parseRRule('FREQ=MONTHLY;BYDAY=2FR').byWeekday).toEqual(['FR']);
  });

  it('rejects a rule with no FREQ, an unknown FREQ, or a nonsense interval', () => {
    expect(() => parseRRule('INTERVAL=2')).toThrow(RecurrenceError);
    expect(() => parseRRule('FREQ=HOURLY')).toThrow(RecurrenceError);
    expect(() => parseRRule('FREQ=DAILY;INTERVAL=0')).toThrow(RecurrenceError);
    expect(() => parseRRule('FREQ=MONTHLY;BYMONTHDAY=0')).toThrow(RecurrenceError);
    expect(() => parseRRule('')).toThrow(RecurrenceError);
  });
});

describe('formatRRule', () => {
  it('round-trips every field', () => {
    const rule = recurrence({
      freq: 'YEARLY',
      interval: 2,
      byWeekday: ['MO', 'FR'],
      byMonthDay: [1, 15],
      byMonth: [3, 9],
      until: '2030-12-31',
      weekStart: 'SU',
    });
    expect(parseRRule(formatRRule(rule))).toEqual(rule);
  });

  it('leaves defaults out of the string', () => {
    expect(formatRRule(recurrence({ freq: 'MONTHLY' }))).toBe('FREQ=MONTHLY');
  });
});

describe('expandRecurrence — daily', () => {
  it('includes the start date', () => {
    expect(expandRecurrence(recurrence({ freq: 'DAILY', count: 3 }), '2026-08-04')).toEqual([
      '2026-08-04',
      '2026-08-05',
      '2026-08-06',
    ]);
  });

  it('honours an interval', () => {
    expect(
      expandRecurrence(recurrence({ freq: 'DAILY', interval: 10, count: 3 }), '2026-01-25'),
    ).toEqual(['2026-01-25', '2026-02-04', '2026-02-14']);
  });

  it('stops at UNTIL, inclusive', () => {
    expect(
      expandRecurrence(recurrence({ freq: 'DAILY', until: '2026-08-06' }), '2026-08-04'),
    ).toEqual(['2026-08-04', '2026-08-05', '2026-08-06']);
  });
});

describe('expandRecurrence — weekly', () => {
  it('repeats the start date’s own weekday when no BYDAY is given', () => {
    // 2026-08-04 is a Tuesday.
    expect(
      expandRecurrence(recurrence({ freq: 'WEEKLY', count: 3 }), '2026-08-04'),
    ).toEqual(['2026-08-04', '2026-08-11', '2026-08-18']);
  });

  it('emits every named weekday, in calendar order', () => {
    expect(
      expandRecurrence(
        recurrence({ freq: 'WEEKLY', byWeekday: ['FR', 'MO'], count: 4 }),
        '2026-08-04',
      ),
    ).toEqual(['2026-08-07', '2026-08-10', '2026-08-14', '2026-08-17']);
  });

  it('counts weeks, not seven-day blocks, when INTERVAL > 1', () => {
    // Fortnightly on Monday and Friday: both days in one week, then a week off.
    expect(
      expandRecurrence(
        recurrence({ freq: 'WEEKLY', interval: 2, byWeekday: ['MO', 'FR'], count: 4 }),
        '2026-08-03',
      ),
    ).toEqual(['2026-08-03', '2026-08-07', '2026-08-17', '2026-08-21']);
  });

  it('never emits a date before the start', () => {
    // Start on a Wednesday with BYDAY=MO: the Monday of that week is earlier.
    const dates = expandRecurrence(
      recurrence({ freq: 'WEEKLY', byWeekday: ['MO'], count: 2 }),
      '2026-08-05',
    );
    expect(dates).toEqual(['2026-08-10', '2026-08-17']);
  });
});

describe('expandRecurrence — monthly month ends', () => {
  it('clamps a 31st anchor to the end of a short month and comes back', () => {
    expect(
      expandRecurrence(recurrence({ freq: 'MONTHLY', count: 5 }), '2026-01-31'),
    ).toEqual(['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30', '2026-05-31']);
  });

  it('clamps to 29 February in a leap year', () => {
    expect(
      expandRecurrence(recurrence({ freq: 'MONTHLY', count: 2 }), '2028-01-31'),
    ).toEqual(['2028-01-31', '2028-02-29']);
  });

  it('skips short months when BYMONTHDAY names the day explicitly', () => {
    expect(
      expandRecurrence(
        recurrence({ freq: 'MONTHLY', byMonthDay: [31], count: 3 }),
        '2026-01-31',
      ),
    ).toEqual(['2026-01-31', '2026-03-31', '2026-05-31']);
  });

  it('reads BYMONTHDAY=-1 as the last day, whatever it is', () => {
    expect(
      expandRecurrence(
        recurrence({ freq: 'MONTHLY', byMonthDay: [-1], count: 3 }),
        '2026-01-01',
      ),
    ).toEqual(['2026-01-31', '2026-02-28', '2026-03-31']);
  });

  it('emits several days a month, in order', () => {
    expect(
      expandRecurrence(
        recurrence({ freq: 'MONTHLY', byMonthDay: [15, 1], count: 4 }),
        '2026-01-01',
      ),
    ).toEqual(['2026-01-01', '2026-01-15', '2026-02-01', '2026-02-15']);
  });

  it('honours a quarterly interval', () => {
    expect(
      expandRecurrence(recurrence({ freq: 'MONTHLY', interval: 3, count: 4 }), '2026-02-10'),
    ).toEqual(['2026-02-10', '2026-05-10', '2026-08-10', '2026-11-10']);
  });
});

describe('expandRecurrence — yearly', () => {
  it('repeats the start date’s month and day', () => {
    expect(
      expandRecurrence(recurrence({ freq: 'YEARLY', count: 3 }), '2026-06-15'),
    ).toEqual(['2026-06-15', '2027-06-15', '2028-06-15']);
  });

  it('clamps 29 February to the 28th in common years', () => {
    expect(
      expandRecurrence(recurrence({ freq: 'YEARLY', count: 3 }), '2028-02-29'),
    ).toEqual(['2028-02-29', '2029-02-28', '2030-02-28']);
  });

  it('emits each named month', () => {
    expect(
      expandRecurrence(
        recurrence({ freq: 'YEARLY', byMonth: [1, 7], byMonthDay: [1], count: 4 }),
        '2026-01-01',
      ),
    ).toEqual(['2026-01-01', '2026-07-01', '2027-01-01', '2027-07-01']);
  });
});

describe('expandRecurrence — windows and bounds', () => {
  const monthly = recurrence({ freq: 'MONTHLY' });

  it('windows without changing how long the series is', () => {
    const bounded = recurrence({ freq: 'MONTHLY', count: 6 });
    // COUNT=6 from January ends in June; a window starting in April sees three.
    expect(expandRecurrence(bounded, '2026-01-10', { from: '2026-04-01' })).toEqual([
      '2026-04-10',
      '2026-05-10',
      '2026-06-10',
    ]);
  });

  it('applies both COUNT and UNTIL, whichever bites first', () => {
    const rule = recurrence({ freq: 'MONTHLY', count: 12, until: '2026-03-31' });
    expect(expandRecurrence(rule, '2026-01-10')).toHaveLength(3);
  });

  it('caps an unbounded rule rather than running forever', () => {
    expect(expandRecurrence(monthly, '2026-01-01', { limit: 7 })).toHaveLength(7);
    expect(expandRecurrence(monthly, '2026-01-01').length).toBeLessThanOrEqual(500);
  });

  it('returns nothing for a window that ends before the series starts', () => {
    expect(expandRecurrence(monthly, '2026-05-01', { to: '2026-04-30' })).toEqual([]);
  });
});

describe('nextOccurrence', () => {
  it('is strictly after the given date', () => {
    const rule = recurrence({ freq: 'MONTHLY' });
    expect(nextOccurrence(rule, '2026-01-15', '2026-03-15')).toBe('2026-04-15');
  });

  it('is null once the series has ended', () => {
    const rule = recurrence({ freq: 'MONTHLY', count: 2 });
    expect(nextOccurrence(rule, '2026-01-15', '2026-03-01')).toBeNull();
  });
});

describe('dueOccurrences', () => {
  const rent = recurrence({ freq: 'MONTHLY' });

  it('lists everything missed while the app was closed', () => {
    expect(
      dueOccurrences(rent, '2026-01-01', { lastCreated: '2026-03-01', today: '2026-06-15' }),
    ).toEqual(['2026-04-01', '2026-05-01', '2026-06-01']);
  });

  it('starts from the schedule when nothing has been created yet', () => {
    expect(
      dueOccurrences(rent, '2026-05-01', { lastCreated: null, today: '2026-06-15' }),
    ).toEqual(['2026-05-01', '2026-06-01']);
  });

  it('treats the last-created date as already done', () => {
    expect(
      dueOccurrences(rent, '2026-01-01', { lastCreated: '2026-06-01', today: '2026-06-15' }),
    ).toEqual([]);
  });

  it('pulls the horizon forward by the lead time', () => {
    expect(
      dueOccurrences(rent, '2026-01-01', {
        lastCreated: '2026-05-01',
        today: '2026-05-28',
        advanceDays: 5,
      }),
    ).toEqual(['2026-06-01']);
  });
});

describe('describeRecurrence', () => {
  it('says what the rule does in a sentence', () => {
    expect(describeRecurrence(recurrence({ freq: 'MONTHLY' }), '2026-01-31')).toBe(
      'Every month on the 31st',
    );
    expect(
      describeRecurrence(recurrence({ freq: 'WEEKLY', interval: 2, byWeekday: ['MO', 'FR'] })),
    ).toBe('Every 2 weeks on Monday and Friday');
    expect(describeRecurrence(recurrence({ freq: 'MONTHLY', byMonthDay: [-1] }))).toBe(
      'Every month on the last day',
    );
    expect(describeRecurrence(recurrence({ freq: 'DAILY', count: 1 }))).toBe('Every day, 1 time');
    expect(describeRecurrence(recurrence({ freq: 'DAILY', until: '2026-12-31' }))).toBe(
      'Every day, until 2026-12-31',
    );
  });
});

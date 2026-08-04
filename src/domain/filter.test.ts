import { describe, it, expect } from 'vitest';
import {
  applyFilter,
  cloneFilter,
  compileFilter,
  describeFilter,
  filterFromQueryString,
  filterToQueryString,
  isEmptyFilter,
  matches,
  normalizeSavedView,
  resolveDateRange,
  validateFilter,
  EMPTY_FILTER,
  type Filter,
  type FilterableRow,
} from './filter';

const TODAY = '2026-08-04';

const filter = (patch: Partial<Filter> = {}): Filter => ({
  ...cloneFilter(EMPTY_FILTER),
  ...patch,
});

const row = (patch: Partial<FilterableRow> = {}): FilterableRow => ({
  date: '2026-08-01',
  description: 'Marjane groceries',
  memo: null,
  payee: null,
  currency: 'EUR',
  tags: [],
  reconcile_state: 'n',
  split_count: 2,
  amount_minor: -4500,
  account_ids: ['bank', 'food'],
  ...patch,
});

const compiled = (f: Filter, expand?: (id: string) => string[]) =>
  compileFilter(f, { today: TODAY, ...(expand ? { expandAccount: expand } : {}) });

describe('resolveDateRange', () => {
  const of = (preset: Filter['date']['preset'], from = null, to = null) =>
    resolveDateRange({ preset, from, to }, TODAY);

  it('leaves "all time" open at both ends', () => {
    expect(of('all')).toEqual({ from: null, to: null });
  });

  it('resolves this month', () => {
    expect(of('this-month')).toEqual({ from: '2026-08-01', to: '2026-08-31' });
  });

  it('resolves last month', () => {
    expect(of('last-month')).toEqual({ from: '2026-07-01', to: '2026-07-31' });
  });

  it('crosses a year boundary going back a month', () => {
    expect(resolveDateRange({ preset: 'last-month', from: null, to: null }, '2026-01-15')).toEqual({
      from: '2025-12-01',
      to: '2025-12-31',
    });
  });

  it('resolves this quarter', () => {
    // August is in Q3: July–September.
    expect(of('this-quarter')).toEqual({ from: '2026-07-01', to: '2026-09-30' });
  });

  it('resolves last quarter', () => {
    expect(of('last-quarter')).toEqual({ from: '2026-04-01', to: '2026-06-30' });
  });

  it('rolls last quarter back across a year boundary', () => {
    expect(
      resolveDateRange({ preset: 'last-quarter', from: null, to: null }, '2026-02-10'),
    ).toEqual({ from: '2025-10-01', to: '2025-12-31' });
  });

  it('resolves year to date, ending today rather than at the year end', () => {
    expect(of('ytd')).toEqual({ from: '2026-01-01', to: TODAY });
  });

  it('resolves last 12 months as twelve whole months', () => {
    expect(of('last-12-months')).toEqual({ from: '2025-09-01', to: '2026-08-31' });
  });

  it('passes a custom range through untouched', () => {
    expect(
      resolveDateRange({ preset: 'custom', from: '2025-01-01', to: '2025-06-30' }, TODAY),
    ).toEqual({ from: '2025-01-01', to: '2025-06-30' });
  });

  it('handles February in a leap year', () => {
    expect(resolveDateRange({ preset: 'this-month', from: null, to: null }, '2024-02-10')).toEqual({
      from: '2024-02-01',
      to: '2024-02-29',
    });
  });

  it('never reads the clock — the same filter and today always agree', () => {
    const f: Filter['date'] = { preset: 'this-month', from: null, to: null };
    expect(resolveDateRange(f, '2020-03-09')).toEqual({ from: '2020-03-01', to: '2020-03-31' });
    expect(resolveDateRange(f, '2020-03-09')).toEqual({ from: '2020-03-01', to: '2020-03-31' });
  });
});

describe('matches — dates', () => {
  it('keeps a row inside the range and drops one outside', () => {
    const c = compiled(filter({ date: { preset: 'custom', from: '2026-08-01', to: '2026-08-31' } }));
    expect(matches(row({ date: '2026-08-15' }), c)).toBe(true);
    expect(matches(row({ date: '2026-07-31' }), c)).toBe(false);
    expect(matches(row({ date: '2026-09-01' }), c)).toBe(false);
  });

  it('includes both endpoints', () => {
    const c = compiled(filter({ date: { preset: 'custom', from: '2026-08-01', to: '2026-08-31' } }));
    expect(matches(row({ date: '2026-08-01' }), c)).toBe(true);
    expect(matches(row({ date: '2026-08-31' }), c)).toBe(true);
  });
});

describe('matches — accounts and categories', () => {
  const tree: Record<string, string[]> = {
    expenses: ['expenses', 'food', 'rent'],
    food: ['food'],
    bank: ['bank'],
  };
  const expand = (id: string) => tree[id] ?? [id];

  it('keeps a row touching a selected account', () => {
    const c = compiled(filter({ accounts: { ids: ['bank'], includeChildren: false } }), expand);
    expect(matches(row({ account_ids: ['bank', 'food'] }), c)).toBe(true);
    expect(matches(row({ account_ids: ['cash', 'food'] }), c)).toBe(false);
  });

  it('includes sub-accounts when asked', () => {
    const c = compiled(filter({ categories: { ids: ['expenses'], includeChildren: true } }), expand);
    expect(matches(row({ account_ids: ['bank', 'food'] }), c)).toBe(true);
  });

  it('excludes sub-accounts when not asked', () => {
    const c = compiled(
      filter({ categories: { ids: ['expenses'], includeChildren: false } }),
      expand,
    );
    expect(matches(row({ account_ids: ['bank', 'food'] }), c)).toBe(false);
    expect(matches(row({ account_ids: ['bank', 'expenses'] }), c)).toBe(true);
  });

  it('unions accounts and categories rather than intersecting them', () => {
    const c = compiled(
      filter({
        accounts: { ids: ['bank'], includeChildren: false },
        categories: { ids: ['food'], includeChildren: false },
      }),
      expand,
    );
    expect(matches(row({ account_ids: ['bank', 'rent'] }), c)).toBe(true);
    expect(matches(row({ account_ids: ['cash', 'food'] }), c)).toBe(true);
    expect(matches(row({ account_ids: ['cash', 'rent'] }), c)).toBe(false);
  });
});

describe('matches — amount', () => {
  it('compares "greater than" on magnitude', () => {
    const c = compiled(filter({ amount: { op: 'gt', min: 5000, max: null, sign: 'any' } }));
    expect(matches(row({ amount_minor: -6000 }), c)).toBe(true);
    expect(matches(row({ amount_minor: 6000 }), c)).toBe(true);
    expect(matches(row({ amount_minor: -4000 }), c)).toBe(false);
  });

  it('compares "less than" on magnitude', () => {
    const c = compiled(filter({ amount: { op: 'lt', min: null, max: 5000, sign: 'any' } }));
    expect(matches(row({ amount_minor: 4000 }), c)).toBe(true);
    expect(matches(row({ amount_minor: 6000 }), c)).toBe(false);
  });

  it('keeps a "between" range inclusive at both ends', () => {
    const c = compiled(filter({ amount: { op: 'between', min: 1000, max: 2000, sign: 'any' } }));
    expect(matches(row({ amount_minor: 1000 }), c)).toBe(true);
    expect(matches(row({ amount_minor: 2000 }), c)).toBe(true);
    expect(matches(row({ amount_minor: 999 }), c)).toBe(false);
    expect(matches(row({ amount_minor: 2001 }), c)).toBe(false);
  });

  it('filters on sign independently of the threshold', () => {
    const c = compiled(filter({ amount: { op: 'any', min: null, max: null, sign: 'negative' } }));
    expect(matches(row({ amount_minor: -1 }), c)).toBe(true);
    expect(matches(row({ amount_minor: 1 }), c)).toBe(false);
    expect(matches(row({ amount_minor: 0 }), c)).toBe(false);
  });
});

describe('matches — text', () => {
  it('is case-insensitive for contains', () => {
    const c = compiled(filter({ text: { query: 'MARJANE', mode: 'contains', fields: [] } }));
    expect(matches(row(), c)).toBe(true);
  });

  it('searches memo and payee too', () => {
    const c = compiled(filter({ text: { query: 'landlord', mode: 'contains', fields: [] } }));
    expect(matches(row({ payee: 'The Landlord' }), c)).toBe(true);
    expect(matches(row({ memo: 'paid landlord' }), c)).toBe(true);
  });

  it('respects a field restriction', () => {
    const c = compiled(
      filter({ text: { query: 'landlord', mode: 'contains', fields: ['description'] } }),
    );
    expect(matches(row({ payee: 'The Landlord' }), c)).toBe(false);
    expect(matches(row({ description: 'Landlord rent' }), c)).toBe(true);
  });

  it('matches a regex', () => {
    const c = compiled(filter({ text: { query: '^Marjane', mode: 'regex', fields: [] } }));
    expect(matches(row(), c)).toBe(true);
    expect(matches(row({ description: 'A Marjane run' }), c)).toBe(false);
  });

  it('does not throw on an invalid regex', () => {
    const f = filter({ text: { query: '(unclosed', mode: 'regex', fields: [] } });
    expect(() => compiled(f)).not.toThrow();
    expect(() => matches(row(), compiled(f))).not.toThrow();
  });

  it('reports an invalid regex as a validation message', () => {
    const f = filter({ text: { query: '(unclosed', mode: 'regex', fields: [] } });
    const result = validateFilter(f);
    expect(result.valid).toBe(false);
    expect(result.messages[0]).toContain('not a valid regular expression');
  });

  it('drops the clause rather than blanking the view while a regex is half-typed', () => {
    const c = compiled(filter({ text: { query: '(unclosed', mode: 'regex', fields: [] } }));
    expect(matches(row(), c)).toBe(true);
    expect(c.validation.valid).toBe(false);
  });
});

describe('matches — tags', () => {
  const tagged = row({ tags: ['work', 'travel'] });

  it('matches any', () => {
    const c = compiled(filter({ tags: { mode: 'any', tags: ['travel', 'food'] } }));
    expect(matches(tagged, c)).toBe(true);
    expect(matches(row({ tags: ['food'] }), c)).toBe(true);
    expect(matches(row({ tags: ['home'] }), c)).toBe(false);
  });

  it('matches all', () => {
    const c = compiled(filter({ tags: { mode: 'all', tags: ['work', 'travel'] } }));
    expect(matches(tagged, c)).toBe(true);
    expect(matches(row({ tags: ['work'] }), c)).toBe(false);
  });

  it('matches none', () => {
    const c = compiled(filter({ tags: { mode: 'none', tags: ['work'] } }));
    expect(matches(tagged, c)).toBe(false);
    expect(matches(row({ tags: ['home'] }), c)).toBe(true);
    expect(matches(row({ tags: [] }), c)).toBe(true);
  });
});

describe('matches — currency, reconcile state, split count', () => {
  it('filters by currency', () => {
    const c = compiled(filter({ currencies: ['MAD'] }));
    expect(matches(row({ currency: 'MAD' }), c)).toBe(true);
    expect(matches(row({ currency: 'EUR' }), c)).toBe(false);
  });

  it('filters by reconcile state', () => {
    const c = compiled(filter({ reconcile: ['y', 'c'] }));
    expect(matches(row({ reconcile_state: 'y' }), c)).toBe(true);
    expect(matches(row({ reconcile_state: 'n' }), c)).toBe(false);
  });

  it('separates simple from multi-split transactions', () => {
    const simple = compiled(filter({ splitCount: 'simple' }));
    const multi = compiled(filter({ splitCount: 'multi' }));
    expect(matches(row({ split_count: 2 }), simple)).toBe(true);
    expect(matches(row({ split_count: 3 }), simple)).toBe(false);
    expect(matches(row({ split_count: 3 }), multi)).toBe(true);
    expect(matches(row({ split_count: 2 }), multi)).toBe(false);
  });
});

describe('applyFilter', () => {
  it('keeps only matching rows and preserves order', () => {
    const rows = [
      row({ date: '2026-08-01', description: 'a' }),
      row({ date: '2026-06-01', description: 'b' }),
      row({ date: '2026-08-02', description: 'c' }),
    ];
    const c = compiled(filter({ date: { preset: 'custom', from: '2026-08-01', to: null } }));
    expect(applyFilter(rows, c).map((r) => r.description)).toEqual(['a', 'c']);
  });

  it('an empty filter keeps everything', () => {
    const rows = [row(), row({ currency: 'MAD' }), row({ amount_minor: 0 })];
    expect(applyFilter(rows, compiled(EMPTY_FILTER))).toHaveLength(3);
  });
});

describe('validateFilter', () => {
  it('accepts the empty filter', () => {
    expect(validateFilter(EMPTY_FILTER).valid).toBe(true);
  });

  it('rejects a backwards date range', () => {
    const f = filter({ date: { preset: 'custom', from: '2026-08-31', to: '2026-08-01' } });
    expect(validateFilter(f).messages[0]).toContain('starts after it ends');
  });

  it('rejects a backwards amount range', () => {
    const f = filter({ amount: { op: 'between', min: 5000, max: 1000, sign: 'any' } });
    expect(validateFilter(f).messages[0]).toContain('starts above where it ends');
  });

  it('accepts a valid regex', () => {
    expect(
      validateFilter(filter({ text: { query: '^rent|mortgage$', mode: 'regex', fields: [] } }))
        .valid,
    ).toBe(true);
  });
});

describe('URL serialization', () => {
  it('serializes the empty filter to nothing', () => {
    expect(filterToQueryString(EMPTY_FILTER)).toBe('');
  });

  it('round-trips a filter with every field set', () => {
    const f: Filter = {
      date: { preset: 'custom', from: '2025-01-01', to: '2025-12-31' },
      accounts: { ids: ['bank', 'cash'], includeChildren: false },
      categories: { ids: ['food'], includeChildren: true },
      amount: { op: 'between', min: 1000, max: 50_000, sign: 'negative' },
      text: { query: 'rent', mode: 'regex', fields: ['description', 'memo'] },
      tags: { mode: 'all', tags: ['work', 'travel'] },
      currencies: ['EUR', 'MAD'],
      reconcile: ['y', 'c'],
      splitCount: 'multi',
    };
    expect(filterFromQueryString(filterToQueryString(f))).toEqual(f);
  });

  it('round-trips each preset', () => {
    for (const preset of ['this-month', 'last-quarter', 'ytd', 'last-12-months'] as const) {
      const f = filter({ date: { preset, from: null, to: null } });
      expect(filterFromQueryString(filterToQueryString(f)).date.preset).toBe(preset);
    }
  });

  it('omits defaults so the link stays readable', () => {
    const f = filter({ date: { preset: 'ytd', from: null, to: null } });
    expect(filterToQueryString(f)).toBe('?d=ytd');
  });

  it('survives a hand-edited URL by falling back to defaults', () => {
    const f = filterFromQueryString('?d=nonsense&ao=weird&r=zzz&s=maybe&amin=notanumber');
    expect(f.date.preset).toBe('all');
    expect(f.amount.op).toBe('any');
    expect(f.amount.min).toBeNull();
    expect(f.reconcile).toEqual([]);
    expect(f.splitCount).toBe('any');
  });

  it('reads an entirely empty query string as the empty filter', () => {
    expect(filterFromQueryString('')).toEqual(EMPTY_FILTER);
    expect(isEmptyFilter(filterFromQueryString(''))).toBe(true);
  });

  it('preserves a query containing a comma or an ampersand', () => {
    const f = filter({ text: { query: 'rent, water & power', mode: 'contains', fields: [] } });
    expect(filterFromQueryString(filterToQueryString(f)).text.query).toBe('rent, water & power');
  });

  it('keeps includeChildren=false through a round trip', () => {
    const f = filter({ accounts: { ids: ['bank'], includeChildren: false } });
    expect(filterFromQueryString(filterToQueryString(f)).accounts.includeChildren).toBe(false);
  });
});

describe('describeFilter', () => {
  it('has no chips for an empty filter', () => {
    expect(describeFilter(EMPTY_FILTER)).toEqual([]);
  });

  it('produces one chip per clause', () => {
    const f = filter({
      date: { preset: 'ytd', from: null, to: null },
      accounts: { ids: ['bank'], includeChildren: true },
      currencies: ['MAD'],
    });
    expect(describeFilter(f).map((c) => c.id)).toEqual(['date', 'account:bank', 'currency:MAD']);
  });

  it('removing a chip leaves the rest of the filter alone', () => {
    const f = filter({
      date: { preset: 'ytd', from: null, to: null },
      accounts: { ids: ['bank', 'cash'], includeChildren: true },
    });
    const chips = describeFilter(f);
    const removed = chips.find((c) => c.id === 'account:bank')?.remove as Filter;
    expect(removed.accounts.ids).toEqual(['cash']);
    expect(removed.date.preset).toBe('ytd');
  });

  it('removing the last chip yields an empty filter', () => {
    const f = filter({ date: { preset: 'ytd', from: null, to: null } });
    const removed = describeFilter(f)[0]?.remove as Filter;
    expect(isEmptyFilter(removed)).toBe(true);
  });

  it('uses the supplied account names', () => {
    const f = filter({ accounts: { ids: ['a1'], includeChildren: true } });
    const chips = describeFilter(f, { accountName: (id) => (id === 'a1' ? 'Current' : id) });
    expect(chips[0]?.value).toBe('Current');
  });

  it('does not mutate the filter it describes', () => {
    const f = filter({ accounts: { ids: ['bank', 'cash'], includeChildren: true } });
    describeFilter(f).forEach((chip) => chip.remove);
    expect(f.accounts.ids).toEqual(['bank', 'cash']);
  });
});

describe('normalizeSavedView', () => {
  it('rejects junk', () => {
    expect(normalizeSavedView(null)).toBeNull();
    expect(normalizeSavedView(42)).toBeNull();
    expect(normalizeSavedView({ name: 'no id' })).toBeNull();
  });

  it('fills in fields a stored view predates', () => {
    const view = normalizeSavedView({
      id: 'v1',
      name: 'Old view',
      filter: { date: { preset: 'ytd' } },
    });
    expect(view?.filter.date.preset).toBe('ytd');
    expect(view?.filter.tags).toEqual({ mode: 'any', tags: [] });
    expect(view?.filter.splitCount).toBe('any');
    expect(view?.pinned).toBe(false);
  });

  it('round-trips a complete view', () => {
    const stored = {
      id: 'v1',
      name: 'Rent',
      filter: filter({ text: { query: 'rent', mode: 'contains', fields: [] } }),
      pinned: true,
      created_at: '2026-08-04T10:00:00.000Z',
    };
    expect(normalizeSavedView(stored)).toEqual(stored);
  });
});

describe('cloneFilter', () => {
  it('does not share arrays with the original', () => {
    const original = filter({ accounts: { ids: ['bank'], includeChildren: true } });
    const copy = cloneFilter(original);
    copy.accounts.ids.push('cash');
    expect(original.accounts.ids).toEqual(['bank']);
  });

  it('leaves EMPTY_FILTER untouched when a clone is edited', () => {
    const copy = cloneFilter(EMPTY_FILTER);
    copy.currencies.push('MAD');
    expect(EMPTY_FILTER.currencies).toEqual([]);
  });
});

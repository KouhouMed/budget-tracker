import { describe, it, expect } from 'vitest';
import {
  applyRules,
  compileRegex,
  matchesCondition,
  matchesRule,
  normalise,
  orderedRules,
  ruleFromSuggestion,
  suggestRules,
  testRules,
  type RuleSubject,
} from './rules';
import type { Rule, RuleCondition } from './types';

const subject = (over: Partial<RuleSubject> = {}): RuleSubject => ({
  description: 'CARREFOUR MARKET 4821 CASABLANCA',
  memo: 'weekly shop',
  amount_minor: -4_512,
  account_ids: ['bank', 'groceries'],
  date: '2026-08-04',
  currency: 'EUR',
  ...over,
});

const rule = (over: Partial<Rule> = {}): Rule => ({
  id: 'r1',
  user_id: '',
  updated_at: '',
  deleted_at: null,
  name: 'Carrefour → Groceries',
  priority: 10,
  conditions: [{ field: 'description', op: 'contains', value: 'carrefour' }],
  actions: { account_id: 'groceries' },
  enabled: true,
  ...over,
});

const condition = (c: RuleCondition): RuleCondition => c;

describe('matchesCondition — text', () => {
  it('matches case-insensitively on contains, equals and starts_with', () => {
    expect(matchesCondition(condition({ field: 'description', op: 'contains', value: 'carrefour' }), subject())).toBe(true);
    expect(matchesCondition(condition({ field: 'description', op: 'starts_with', value: 'CARRE' }), subject())).toBe(true);
    expect(matchesCondition(condition({ field: 'description', op: 'equals', value: 'carrefour' }), subject())).toBe(false);
    expect(matchesCondition(condition({ field: 'memo', op: 'contains', value: 'shop' }), subject())).toBe(true);
  });

  it('treats an absent memo as empty rather than throwing', () => {
    expect(
      matchesCondition(condition({ field: 'memo', op: 'contains', value: 'x' }), subject({ memo: null })),
    ).toBe(false);
  });

  it('never matches on an empty needle', () => {
    expect(matchesCondition(condition({ field: 'description', op: 'contains', value: '' }), subject())).toBe(false);
  });

  it('runs a regex, and matches nothing when the regex is broken', () => {
    expect(matchesCondition(condition({ field: 'description', op: 'regex', value: 'CARRE(FOUR|4)' }), subject())).toBe(true);
    expect(matchesCondition(condition({ field: 'description', op: 'regex', value: '([' }), subject())).toBe(false);
    expect(compileRegex('([')).toBeNull();
  });
});

describe('matchesCondition — amount, date, account, currency', () => {
  it('compares amounts on the magnitude, so sign conventions do not matter', () => {
    expect(matchesCondition(condition({ field: 'amount', op: 'gt', value: 4_000 }), subject())).toBe(true);
    expect(matchesCondition(condition({ field: 'amount', op: 'lt', value: 4_000 }), subject())).toBe(false);
    expect(
      matchesCondition(condition({ field: 'amount', op: 'gt', value: 4_000 }), subject({ amount_minor: 4_512 })),
    ).toBe(true);
  });

  it('reads a between range from a pair or from "a..b"', () => {
    expect(matchesCondition(condition({ field: 'amount', op: 'between', value: [4_000, 5_000] }), subject())).toBe(true);
    expect(matchesCondition(condition({ field: 'amount', op: 'between', value: '5000..6000' }), subject())).toBe(false);
    // A reversed range is read as the range the user meant.
    expect(matchesCondition(condition({ field: 'amount', op: 'between', value: [5_000, 4_000] }), subject())).toBe(true);
  });

  it('rejects a non-numeric amount value instead of coercing it to zero', () => {
    expect(matchesCondition(condition({ field: 'amount', op: 'gt', value: 'lots' }), subject())).toBe(false);
  });

  it('compares dates as ISO strings, which sort correctly', () => {
    expect(matchesCondition(condition({ field: 'date', op: 'gt', value: '2026-01-01' }), subject())).toBe(true);
    expect(matchesCondition(condition({ field: 'date', op: 'between', value: '2026-08-01..2026-08-31' }), subject())).toBe(true);
    expect(matchesCondition(condition({ field: 'date', op: 'between', value: '2026-09-01..2026-09-30' }), subject())).toBe(false);
  });

  it('matches an account anywhere in the transaction', () => {
    expect(matchesCondition(condition({ field: 'account', op: 'equals', value: 'bank' }), subject())).toBe(true);
    expect(matchesCondition(condition({ field: 'account', op: 'equals', value: 'savings' }), subject())).toBe(false);
  });

  it('matches the currency', () => {
    expect(matchesCondition(condition({ field: 'currency', op: 'equals', value: 'eur' }), subject())).toBe(true);
  });
});

describe('matchesRule', () => {
  it('requires every condition', () => {
    const r = rule({
      conditions: [
        { field: 'description', op: 'contains', value: 'carrefour' },
        { field: 'amount', op: 'gt', value: 10_000 },
      ],
    });
    expect(matchesRule(r, subject())).toBe(false);
    expect(matchesRule(r, subject({ amount_minor: -20_000 }))).toBe(true);
  });

  it('matches nothing when a rule has no conditions', () => {
    expect(matchesRule(rule({ conditions: [] }), subject())).toBe(false);
  });
});

describe('orderedRules', () => {
  it('drops disabled and deleted rules and sorts by priority', () => {
    const rules = [
      rule({ id: 'c', priority: 30 }),
      rule({ id: 'a', priority: 10 }),
      rule({ id: 'off', priority: 1, enabled: false }),
      rule({ id: 'gone', priority: 2, deleted_at: '2026-01-01T00:00:00Z' }),
      rule({ id: 'b', priority: 20 }),
    ];
    expect(orderedRules(rules).map((r) => r.id)).toEqual(['a', 'b', 'c']);
  });
});

describe('applyRules', () => {
  it('lets the first matching rule win each action', () => {
    const outcome = applyRules(
      [
        rule({ id: 'late', priority: 20, actions: { account_id: 'dining' } }),
        rule({ id: 'early', priority: 10, actions: { account_id: 'groceries' } }),
      ],
      subject(),
    );
    expect(outcome.actions.account_id).toBe('groceries');
    expect(outcome.source.account_id).toBe('early');
    expect(outcome.matched.map((r) => r.id)).toEqual(['early', 'late']);
  });

  it('lets a later rule fill an action an earlier one left alone', () => {
    const outcome = applyRules(
      [
        rule({ id: 'tagger', priority: 10, actions: { tags: ['maroc'] } }),
        rule({ id: 'categoriser', priority: 20, actions: { account_id: 'groceries' } }),
      ],
      subject(),
    );
    expect(outcome.actions).toEqual({ account_id: 'groceries', tags: ['maroc'] });
  });

  it('accumulates tags instead of replacing them', () => {
    const outcome = applyRules(
      [
        rule({ id: 'a', priority: 10, actions: { tags: ['maroc'] } }),
        rule({ id: 'b', priority: 20, actions: { tags: ['food', 'maroc'] } }),
      ],
      subject(),
    );
    expect(outcome.actions.tags).toEqual(['maroc', 'food']);
  });

  it('does nothing when nothing matches', () => {
    const outcome = applyRules([rule({ conditions: [{ field: 'description', op: 'contains', value: 'zzz' }] })], subject());
    expect(outcome.matched).toEqual([]);
    expect(outcome.actions).toEqual({});
  });
});

describe('testRules', () => {
  interface Row {
    id: string;
    subject: RuleSubject;
    account: string | null;
  }

  const rows: Row[] = [
    { id: '1', subject: subject(), account: null },
    { id: '2', subject: subject(), account: 'groceries' },
    { id: '3', subject: subject({ description: 'RENT' }), account: null },
  ];

  it('separates "matches" from "would change something"', () => {
    const result = testRules(
      [rule()],
      rows,
      (r) => r.subject,
      (r) => r.account,
    );
    expect(result.tested).toBe(3);
    expect(result.matches).toHaveLength(2);
    expect(result.unchanged).toBe(1);
    expect(result.matches.filter((m) => m.changes).map((m) => m.subject.id)).toEqual(['1']);
  });

  it('reports every match as a change when no current category is supplied', () => {
    const result = testRules([rule()], rows, (r) => r.subject);
    expect(result.unchanged).toBe(0);
  });
});

describe('normalise', () => {
  it('strips the reference numbers card terminals append', () => {
    expect(normalise('CARREFOUR MARKET 4821 CASABLANCA')).toBe('carrefour market casablanca');
    expect(normalise('SPOTIFY  P2E9F8A1')).toBe('spotify p e f a');
    expect(normalise('Café Résidence #12')).toBe('café résidence');
  });
});

describe('suggestRules', () => {
  const history = [
    { description: 'CARREFOUR 1', account_id: 'groceries', account_name: 'Groceries' },
    { description: 'CARREFOUR 2', account_id: 'groceries', account_name: 'Groceries' },
    { description: 'CARREFOUR 3', account_id: 'groceries', account_name: 'Groceries' },
    { description: 'CARREFOUR 4', account_id: 'dining', account_name: 'Dining' },
    { description: 'ONE OFF', account_id: 'misc', account_name: 'Misc' },
  ];

  it('proposes the rule the user has been applying by hand', () => {
    const [first] = suggestRules(history);
    expect(first).toMatchObject({ needle: 'carrefour', account_id: 'groceries', count: 3 });
    expect(first?.confidence).toBeCloseTo(0.75, 2);
  });

  it('will not propose a description that goes several ways', () => {
    expect(suggestRules(history, { minConfidence: 0.9 })).toEqual([]);
  });

  it('needs enough evidence', () => {
    expect(suggestRules(history, { minCount: 4 })).toEqual([]);
  });

  it('turns a suggestion into a rule that would match it', () => {
    const [suggestion] = suggestRules(history);
    const proposed = ruleFromSuggestion(suggestion!, 50);
    expect(proposed.conditions).toEqual([
      { field: 'description', op: 'contains', value: 'carrefour' },
    ]);
    expect(proposed.actions).toEqual({ account_id: 'groceries' });
    expect(matchesRule(rule(proposed), subject())).toBe(true);
  });
});

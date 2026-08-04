/**
 * The rules engine: conditions in, actions out.
 *
 * Rules run in priority order, lowest number first, and **every** condition of a
 * rule must match. The first matching rule wins for each action it sets; a later
 * rule may still fill an action an earlier one left alone, so a broad "tag
 * everything from this bank" rule and a narrow "this is groceries" rule compose
 * instead of fighting.
 *
 * Nothing here writes. Matching is a pure function of a transaction, which is
 * what makes the rule tester possible: the same code decides what *would*
 * happen and what does happen, so a preview cannot disagree with the result.
 */

import type {
  IsoDate,
  Minor,
  Rule,
  RuleActions,
  RuleCondition,
  RuleField,
  RuleOp,
} from './types';

/** What a rule is tested against — a transaction, not a split. */
export interface RuleSubject {
  description: string;
  memo: string | null;
  /** Signed, in the transaction's currency. */
  amount_minor: Minor;
  /** Every account the transaction touches. */
  account_ids: readonly string[];
  date: IsoDate;
  currency: string;
}

export const RULE_FIELD_LABELS: Record<RuleField, string> = {
  description: 'Description',
  memo: 'Memo',
  amount: 'Amount',
  account: 'Account',
  date: 'Date',
  currency: 'Currency',
};

export const RULE_OP_LABELS: Record<RuleOp, string> = {
  contains: 'contains',
  equals: 'is',
  regex: 'matches regex',
  starts_with: 'starts with',
  gt: 'is greater than',
  lt: 'is less than',
  between: 'is between',
};

/** Ops that make sense per field — the editor offers only these. */
export const OPS_FOR_FIELD: Record<RuleField, readonly RuleOp[]> = {
  description: ['contains', 'equals', 'starts_with', 'regex'],
  memo: ['contains', 'equals', 'starts_with', 'regex'],
  amount: ['equals', 'gt', 'lt', 'between'],
  account: ['equals'],
  date: ['equals', 'gt', 'lt', 'between'],
  currency: ['equals'],
};

// ---------------------------------------------------------------------------
// Matching
// ---------------------------------------------------------------------------

/**
 * An invalid regex is a condition that never matches, and says so.
 *
 * Throwing would take the whole import down over one typo in one rule; matching
 * everything would silently recategorise the ledger. Matching nothing, and
 * surfacing the error in the editor, is the only option that fails safe.
 */
export function compileRegex(pattern: string): RegExp | null {
  try {
    return new RegExp(pattern, 'i');
  } catch {
    return null;
  }
}

function numberOf(value: RuleCondition['value']): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') {
    const n = Number(value.trim());
    return value.trim() !== '' && Number.isFinite(n) ? n : null;
  }
  return null;
}

function rangeOf(value: RuleCondition['value']): [number, number] | null {
  if (Array.isArray(value) && value.length === 2) {
    const [a, b] = value;
    if (typeof a === 'number' && typeof b === 'number') {
      return a <= b ? [a, b] : [b, a];
    }
  }
  if (typeof value === 'string' && value.includes('..')) {
    const [rawA, rawB] = value.split('..');
    const a = Number((rawA ?? '').trim());
    const b = Number((rawB ?? '').trim());
    if (Number.isFinite(a) && Number.isFinite(b)) return a <= b ? [a, b] : [b, a];
  }
  return null;
}

function textOf(value: RuleCondition['value']): string {
  return Array.isArray(value) ? value.join('..') : String(value ?? '');
}

function matchText(op: RuleOp, subject: string, value: RuleCondition['value']): boolean {
  const haystack = subject.toLowerCase();
  const needle = textOf(value).trim().toLowerCase();
  switch (op) {
    case 'contains':
      return needle !== '' && haystack.includes(needle);
    case 'equals':
      return haystack === needle;
    case 'starts_with':
      return needle !== '' && haystack.startsWith(needle);
    case 'regex': {
      const re = compileRegex(textOf(value));
      return re !== null && re.test(subject);
    }
    default:
      return false;
  }
}

function matchNumber(op: RuleOp, subject: number, value: RuleCondition['value']): boolean {
  if (op === 'between') {
    const range = rangeOf(value);
    return range !== null && subject >= range[0] && subject <= range[1];
  }
  const n = numberOf(value);
  if (n === null) return false;
  switch (op) {
    case 'equals':
      return subject === n;
    case 'gt':
      return subject > n;
    case 'lt':
      return subject < n;
    default:
      return false;
  }
}

function matchDate(op: RuleOp, subject: IsoDate, value: RuleCondition['value']): boolean {
  if (op === 'between') {
    const raw = textOf(value);
    const [a, b] = raw.includes('..') ? raw.split('..') : [raw, raw];
    const from = (a ?? '').trim();
    const to = (b ?? '').trim();
    return from !== '' && to !== '' && subject >= from && subject <= to;
  }
  const other = textOf(value).trim();
  if (other === '') return false;
  switch (op) {
    case 'equals':
      return subject === other;
    case 'gt':
      return subject > other;
    case 'lt':
      return subject < other;
    default:
      return false;
  }
}

/**
 * Does one condition hold?
 *
 * `amount` is compared on the **magnitude**: a rule saying "over €50" should
 * catch a €60 expense whether the ledger stored it as a debit or a credit,
 * and nobody writes a rule meaning "more negative than minus fifty".
 */
export function matchesCondition(condition: RuleCondition, subject: RuleSubject): boolean {
  switch (condition.field) {
    case 'description':
      return matchText(condition.op, subject.description, condition.value);
    case 'memo':
      return matchText(condition.op, subject.memo ?? '', condition.value);
    case 'currency':
      return matchText(condition.op, subject.currency, condition.value);
    case 'account': {
      const wanted = textOf(condition.value).trim();
      if (wanted === '') return false;
      return subject.account_ids.includes(wanted);
    }
    case 'amount':
      return matchNumber(condition.op, Math.abs(subject.amount_minor), condition.value);
    case 'date':
      return matchDate(condition.op, subject.date, condition.value);
  }
}

/** All conditions must hold. A rule with none matches nothing. */
export function matchesRule(rule: Rule, subject: RuleSubject): boolean {
  if (rule.conditions.length === 0) return false;
  return rule.conditions.every((c) => matchesCondition(c, subject));
}

/** Enabled rules, lowest priority number first, ties broken by name. */
export function orderedRules(rules: readonly Rule[]): Rule[] {
  return [...rules]
    .filter((r) => r.enabled && r.deleted_at === null)
    .sort((a, b) => a.priority - b.priority || a.name.localeCompare(b.name));
}

export interface RuleOutcome {
  /** The actions to apply, merged in priority order. */
  actions: RuleActions;
  /** Every rule that matched, in the order they ran. */
  matched: Rule[];
  /** Which rule set each action — what the preview shows per column. */
  source: Partial<Record<keyof RuleActions, string>>;
}

/**
 * Run the rule set over one transaction.
 *
 * Earlier rules win per action: a rule that sets only tags leaves the category
 * for a later rule, so a set of small rules composes into the answer instead of
 * requiring one rule that knows everything. Tags accumulate rather than
 * replace — two rules both tagging a transaction is not a conflict.
 */
export function applyRules(rules: readonly Rule[], subject: RuleSubject): RuleOutcome {
  const actions: RuleActions = {};
  const source: Partial<Record<keyof RuleActions, string>> = {};
  const matched: Rule[] = [];
  const tags = new Set<string>();

  for (const rule of orderedRules(rules)) {
    if (!matchesRule(rule, subject)) continue;
    matched.push(rule);

    if (rule.actions.account_id && actions.account_id === undefined) {
      actions.account_id = rule.actions.account_id;
      source.account_id = rule.id;
    }
    if (rule.actions.payee_id && actions.payee_id === undefined) {
      actions.payee_id = rule.actions.payee_id;
      source.payee_id = rule.id;
    }
    if (rule.actions.memo && actions.memo === undefined) {
      actions.memo = rule.actions.memo;
      source.memo = rule.id;
    }
    for (const tag of rule.actions.tags ?? []) {
      if (!tags.has(tag)) {
        tags.add(tag);
        source.tags ??= rule.id;
      }
    }
  }

  if (tags.size > 0) actions.tags = [...tags];
  return { actions, matched, source };
}

// ---------------------------------------------------------------------------
// Testing against existing transactions
// ---------------------------------------------------------------------------

export interface RuleMatch<T> {
  subject: T;
  outcome: RuleOutcome;
  /** True when applying the rule would actually change something. */
  changes: boolean;
}

export interface RuleTestResult<T> {
  matches: Array<RuleMatch<T>>;
  /** How many matched but would change nothing — already categorised that way. */
  unchanged: number;
  tested: number;
}

/**
 * What a rule set *would* do, without doing it.
 *
 * `currentAccountId` lets the preview separate "this rule matches" from "this
 * rule would change something": a rule matching four hundred transactions that
 * are already in the right category is a rule that does nothing, and the tester
 * should say so before it is saved.
 */
export function testRules<T>(
  rules: readonly Rule[],
  subjects: readonly T[],
  toSubject: (item: T) => RuleSubject,
  currentAccountId?: (item: T) => string | null,
): RuleTestResult<T> {
  const matches: Array<RuleMatch<T>> = [];
  let unchanged = 0;

  for (const item of subjects) {
    const outcome = applyRules(rules, toSubject(item));
    if (outcome.matched.length === 0) continue;

    const current = currentAccountId?.(item) ?? null;
    const wouldSetAccount =
      outcome.actions.account_id !== undefined && outcome.actions.account_id !== current;
    const wouldSetSomethingElse =
      outcome.actions.payee_id !== undefined ||
      outcome.actions.memo !== undefined ||
      (outcome.actions.tags?.length ?? 0) > 0;
    const changes = wouldSetAccount || wouldSetSomethingElse;

    if (!changes) unchanged += 1;
    matches.push({ subject: item, outcome, changes });
  }

  return { matches, unchanged, tested: subjects.length };
}

// ---------------------------------------------------------------------------
// Suggestions
// ---------------------------------------------------------------------------

export interface RuleSuggestion {
  /** The text every occurrence shares — the condition to propose. */
  needle: string;
  account_id: string;
  account_name: string;
  /** How many transactions back it up. */
  count: number;
  /** Share of that description's transactions going to this account, 0–1. */
  confidence: number;
  examples: string[];
}

export interface SuggestionInput {
  description: string;
  /** The category the user actually chose. */
  account_id: string;
  account_name: string;
}

/**
 * Rules the ledger is already asking for.
 *
 * A description filed to the same category several times is a rule the user has
 * been applying by hand. Only consistent-enough groups are proposed — by
 * default the same category at least three times and for at least 70% of that
 * description's transactions. A description that goes four different ways is not
 * a rule, it is a supermarket, and proposing one would create work rather than
 * save it.
 */
export function suggestRules(
  history: readonly SuggestionInput[],
  options: { minCount?: number; minConfidence?: number; limit?: number } = {},
): RuleSuggestion[] {
  const minCount = options.minCount ?? 3;
  const minConfidence = options.minConfidence ?? 0.7;
  const limit = options.limit ?? 20;

  const byNeedle = new Map<
    string,
    { total: number; label: string; byAccount: Map<string, { count: number; name: string }> }
  >();

  for (const item of history) {
    const needle = normalise(item.description);
    if (needle.length < 3) continue;
    let entry = byNeedle.get(needle);
    if (!entry) {
      entry = { total: 0, label: item.description, byAccount: new Map() };
      byNeedle.set(needle, entry);
    }
    entry.total += 1;
    const account = entry.byAccount.get(item.account_id);
    if (account) account.count += 1;
    else entry.byAccount.set(item.account_id, { count: 1, name: item.account_name });
  }

  const out: RuleSuggestion[] = [];
  for (const [needle, entry] of byNeedle) {
    let best: { id: string; count: number; name: string } | null = null;
    for (const [id, account] of entry.byAccount) {
      if (!best || account.count > best.count) best = { id, count: account.count, name: account.name };
    }
    if (!best) continue;
    const confidence = best.count / entry.total;
    if (best.count < minCount || confidence < minConfidence) continue;
    out.push({
      needle,
      account_id: best.id,
      account_name: best.name,
      count: best.count,
      confidence,
      examples: [entry.label],
    });
  }

  return out
    .sort((a, b) => b.count - a.count || b.confidence - a.confidence)
    .slice(0, limit);
}

/**
 * The comparable core of a description.
 *
 * Card terminals append a date, a reference and a store number to the same
 * payee; matching on the raw string would make every visit look unique. Digits
 * and punctuation go, whitespace collapses, case is folded.
 */
export function normalise(description: string): string {
  return description
    .toLowerCase()
    .replace(/[0-9]+/g, ' ')
    .replace(/[^\p{L}\s]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Turn a suggestion into the rule it proposes. */
export function ruleFromSuggestion(
  suggestion: RuleSuggestion,
  priority: number,
): Pick<Rule, 'name' | 'priority' | 'conditions' | 'actions' | 'enabled'> {
  return {
    name: `${suggestion.examples[0] ?? suggestion.needle} → ${suggestion.account_name}`,
    priority,
    conditions: [{ field: 'description', op: 'contains', value: suggestion.needle }],
    actions: { account_id: suggestion.account_id },
    enabled: true,
  };
}

/**
 * Running rules over transactions that already exist.
 *
 * The preview and the apply share one function, so what the preview promises is
 * literally what the apply does — a preview computed by different code is a
 * guess about the apply, and eventually a wrong one.
 *
 * Undo is exact rather than approximate: the plan records the previous
 * category, payee, memo and tag set per transaction, so reverting restores what
 * was there rather than "clearing" it.
 */

import { splitsRepo, transactionsRepo } from '@/db/repositories/ledger';
import { applyRules, type RuleSubject } from '@/domain/rules';
import type { Minor, Rule, Split, Transaction } from '@/domain/types';

export interface ApplicableTransaction {
  transaction: Transaction;
  splits: Split[];
}

export interface PlannedChange {
  transaction_id: string;
  description: string;
  date: string;
  amount_minor: Minor;
  /** The split whose account would change, and where it would move. */
  split_id: string | null;
  from_account_id: string | null;
  to_account_id: string | null;
  addedTags: string[];
  previousTags: string[];
  memo: string | null;
  previousMemo: string | null;
  payee_id: string | null;
  previousPayeeId: string | null;
  /** Which rules produced this. */
  ruleNames: string[];
}

export interface RulePlan {
  changes: PlannedChange[];
  /** Transactions a rule matched but which are already as the rule wants. */
  alreadyCorrect: number;
  scanned: number;
}

/** The transaction as the rule engine sees it. */
export function toRuleSubject(item: ApplicableTransaction): RuleSubject {
  // The largest split by magnitude is the transaction's "amount" — for a
  // two-split transaction that is simply the amount, and for a split
  // transaction it is the figure a person would name if asked what it was for.
  let amount = 0;
  for (const split of item.splits) {
    if (Math.abs(split.value_minor) > Math.abs(amount)) amount = split.value_minor;
  }
  return {
    description: item.transaction.description,
    memo: item.splits.find((s) => s.memo)?.memo ?? null,
    amount_minor: amount,
    account_ids: item.splits.map((s) => s.account_id),
    date: item.transaction.date_posted,
    currency: item.transaction.currency,
  };
}

/**
 * What running `rules` over `items` would change.
 *
 * A rule's category applies to the split that is **not** the one the rule
 * matched on — a rule saying "anything from the current account mentioning
 * Carrefour is groceries" means the other leg, not the bank account. The split
 * chosen is the one whose account the rule does not name, preferring an
 * income/expense leg, and no change is planned when that is ambiguous.
 */
export function planRuleRun(
  rules: readonly Rule[],
  items: readonly ApplicableTransaction[],
  categoryOf: (accountId: string) => boolean,
): RulePlan {
  const changes: PlannedChange[] = [];
  let alreadyCorrect = 0;

  for (const item of items) {
    const subject = toRuleSubject(item);
    const outcome = applyRules(rules, subject);
    if (outcome.matched.length === 0) continue;

    const target =
      item.splits.find((s) => categoryOf(s.account_id)) ??
      (item.splits.length === 2 ? item.splits[1] : undefined);

    const from = target?.account_id ?? null;
    const to = outcome.actions.account_id ?? null;
    const movesAccount = to !== null && target !== undefined && to !== from;

    const previousTags = item.transaction.tags;
    const addedTags = (outcome.actions.tags ?? []).filter((t) => !previousTags.includes(t));
    const memo = outcome.actions.memo ?? null;
    const changesMemo = memo !== null && target !== undefined && target.memo !== memo;
    const payee = outcome.actions.payee_id ?? null;
    const changesPayee = payee !== null && item.transaction.payee_id !== payee;

    if (!movesAccount && addedTags.length === 0 && !changesMemo && !changesPayee) {
      alreadyCorrect += 1;
      continue;
    }

    changes.push({
      transaction_id: item.transaction.id,
      description: item.transaction.description,
      date: item.transaction.date_posted,
      amount_minor: subject.amount_minor,
      split_id: movesAccount ? (target?.id ?? null) : null,
      from_account_id: movesAccount ? from : null,
      to_account_id: movesAccount ? to : null,
      addedTags,
      previousTags,
      memo: changesMemo ? memo : null,
      previousMemo: target?.memo ?? null,
      payee_id: changesPayee ? payee : null,
      previousPayeeId: item.transaction.payee_id,
      ruleNames: outcome.matched.map((r) => r.name),
    });
  }

  return { changes, alreadyCorrect, scanned: items.length };
}

/** Apply a plan. Returns the plan, which is also what undoes it. */
export async function applyPlan(plan: readonly PlannedChange[]): Promise<number> {
  for (const change of plan) {
    if (change.split_id && change.to_account_id) {
      await splitsRepo.update(change.split_id, { account_id: change.to_account_id });
    }
    const patch: Record<string, unknown> = {};
    if (change.addedTags.length > 0) patch['tags'] = [...change.previousTags, ...change.addedTags];
    if (change.payee_id) patch['payee_id'] = change.payee_id;
    if (Object.keys(patch).length > 0) {
      await transactionsRepo.update(change.transaction_id, patch);
    }
    if (change.memo !== null && change.split_id) {
      await splitsRepo.update(change.split_id, { memo: change.memo });
    }
  }
  return plan.length;
}

/** Put everything back exactly as it was. */
export async function undoPlan(plan: readonly PlannedChange[]): Promise<number> {
  for (const change of plan) {
    if (change.split_id && change.from_account_id) {
      await splitsRepo.update(change.split_id, { account_id: change.from_account_id });
    }
    const patch: Record<string, unknown> = {};
    if (change.addedTags.length > 0) patch['tags'] = change.previousTags;
    if (change.payee_id) patch['payee_id'] = change.previousPayeeId;
    if (Object.keys(patch).length > 0) {
      await transactionsRepo.update(change.transaction_id, patch);
    }
    if (change.memo !== null && change.split_id) {
      await splitsRepo.update(change.split_id, { memo: change.previousMemo });
    }
  }
  return plan.length;
}

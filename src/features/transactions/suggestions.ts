/**
 * What the entry form guesses for you.
 *
 * Everything here is derived from what you actually did last time — no rules
 * engine, no training. If the last three coffees went to `Expenses:Food:Cafés`
 * for €2.50, that is what the form offers.
 */

import { isIncomeStatementType } from '@/domain/accounts';
import type { Minor } from '@/domain/types';
import type { LedgerSnapshot } from '@/features/ledger/LedgerContext';

export interface EntrySuggestion {
  /** The category or counter-account last used. */
  accountId: string | null;
  /** The account the money came from last time. */
  sourceAccountId: string | null;
  amountMinor: Minor | null;
  currency: string | null;
  description: string | null;
}

/**
 * The most recent transaction whose payee — or, failing that, whose description
 * — matches, reduced to the fields the form can prefill.
 *
 * `ledger.transactions` is already newest-first, so the first hit wins and the
 * scan stops early.
 */
export function suggestFrom(
  ledger: LedgerSnapshot,
  match: { payeeId?: string | null; description?: string | null },
  limit = 500,
): EntrySuggestion | null {
  const payeeId = match.payeeId ?? null;
  const description = match.description?.trim().toLowerCase() ?? '';
  if (!payeeId && !description) return null;

  let scanned = 0;
  for (const transaction of ledger.transactions) {
    if (scanned++ > limit) break;

    const hit = payeeId
      ? transaction.payee_id === payeeId
      : transaction.description.trim().toLowerCase() === description;
    if (!hit) continue;

    const splits = ledger.splitsByTransaction.get(transaction.id) ?? [];
    if (splits.length === 0) continue;

    let categorySplit = splits.find((s) => {
      const account = ledger.accountById.get(s.account_id);
      return account ? isIncomeStatementType(account.type) : false;
    });
    let sourceSplit = splits.find((s) => s !== categorySplit && s.value_minor < 0);

    // A pure transfer has no income-statement leg; fall back to the debit side.
    if (!categorySplit) {
      categorySplit = splits.find((s) => s.value_minor > 0);
      sourceSplit = splits.find((s) => s.value_minor < 0);
    }

    return {
      accountId: categorySplit?.account_id ?? null,
      sourceAccountId: sourceSplit?.account_id ?? null,
      amountMinor: categorySplit ? Math.abs(categorySplit.value_minor) : null,
      currency: transaction.currency,
      description: transaction.description,
    };
  }

  return null;
}

/** Distinct recent descriptions, newest first — the description autocomplete. */
export function recentDescriptions(ledger: LedgerSnapshot, limit = 400): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const transaction of ledger.transactions) {
    const key = transaction.description.trim();
    if (!key || seen.has(key.toLowerCase())) continue;
    seen.add(key.toLowerCase());
    out.push(key);
    if (out.length >= limit) break;
  }
  return out;
}

/** Accounts touched most recently, for the "recent first" picker order. */
export function recentAccountIds(ledger: LedgerSnapshot, limit = 12): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const transaction of ledger.transactions) {
    for (const split of ledger.splitsByTransaction.get(transaction.id) ?? []) {
      if (seen.has(split.account_id)) continue;
      seen.add(split.account_id);
      out.push(split.account_id);
      if (out.length >= limit) return out;
    }
  }
  return out;
}

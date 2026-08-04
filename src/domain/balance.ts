/**
 * Transaction balancing.
 *
 * The ledger's central invariant: for every transaction,
 * `sum(value_minor) === 0`. It is enforced here, in the repositories that write
 * to Dexie, and by a deferred Postgres constraint trigger.
 */

import { negate, sum } from './money';
import type { Minor, ReconcileState } from './types';

/**
 * The minimum needed to check a balance: just the amount.
 *
 * Kept separate from {@link SplitLike} so the importer can verify a set of
 * mapped rows before they have been resolved to account ids.
 */
export interface ValuedSplit {
  value_minor: Minor;
}

/** The minimum a balancing routine needs from a split. */
export interface SplitLike extends ValuedSplit {
  account_id: string;
  quantity_minor?: Minor;
  memo?: string | null;
  action?: string | null;
  reconcile_state?: ReconcileState;
}

/** Sum of `value_minor` across splits, in the transaction currency. */
export function sumValues(splits: readonly ValuedSplit[]): Minor {
  return sum(splits.map((s) => s.value_minor));
}

/**
 * How far from zero the transaction is. `0` means balanced. The value is the
 * amount that must be *added* to reach zero, negated — i.e. a balancing split
 * carries `-imbalanceOf(splits)`.
 */
export function imbalanceOf(splits: readonly ValuedSplit[]): Minor {
  return sumValues(splits);
}

export function isBalanced(splits: readonly ValuedSplit[]): boolean {
  return sumValues(splits) === 0;
}

/**
 * Append a split against `targetAccountId` that brings the transaction to zero.
 *
 * Returns the original array unchanged when it already balances. `quantity_minor`
 * on the generated split mirrors `value_minor`, which is correct when the target
 * account's commodity is the transaction currency — the caller must re-derive it
 * for a cross-currency balancing account.
 */
export function autoBalance(
  splits: readonly SplitLike[],
  targetAccountId: string,
): SplitLike[] {
  const imbalance = imbalanceOf(splits);
  if (imbalance === 0) return [...splits];

  const value = negate(imbalance);
  return [
    ...splits,
    {
      account_id: targetAccountId,
      value_minor: value,
      quantity_minor: value,
      memo: null,
      action: null,
      reconcile_state: 'n' as ReconcileState,
    },
  ];
}

/**
 * Validate a split set before it is written. Returns the list of problems;
 * empty means the set is safe to persist.
 */
export function validateSplits(splits: readonly SplitLike[]): string[] {
  const problems: string[] = [];
  if (splits.length === 0) {
    problems.push('a transaction must have at least one split');
  }
  if (splits.length === 1) {
    problems.push('a transaction must have at least two splits to balance');
  }
  let amountsUsable = true;
  for (const [i, s] of splits.entries()) {
    if (!s.account_id) problems.push(`split ${i} has no account`);
    if (!Number.isSafeInteger(s.value_minor)) {
      problems.push(`split ${i} has a non-integer value_minor (${s.value_minor})`);
      amountsUsable = false;
    }
    if (s.quantity_minor !== undefined && !Number.isSafeInteger(s.quantity_minor)) {
      problems.push(`split ${i} has a non-integer quantity_minor (${s.quantity_minor})`);
    }
  }

  // Summing non-integer amounts would throw; the bad amounts are already reported.
  if (amountsUsable) {
    const imbalance = imbalanceOf(splits);
    if (imbalance !== 0) {
      problems.push(`splits do not balance: sum(value_minor) = ${imbalance}, expected 0`);
    }
  }
  return problems;
}

/**
 * Group splits by transaction id and return the ids that do not balance,
 * with their imbalance. Used by the importer report and the data-health panel.
 */
export function findImbalances<T extends ValuedSplit & { transaction_id: string }>(
  splits: readonly T[],
): Array<{ transaction_id: string; imbalance: Minor }> {
  const byTx = new Map<string, T[]>();
  for (const s of splits) {
    const list = byTx.get(s.transaction_id);
    if (list) list.push(s);
    else byTx.set(s.transaction_id, [s]);
  }
  const out: Array<{ transaction_id: string; imbalance: Minor }> = [];
  for (const [transaction_id, list] of byTx) {
    const imbalance = sumValues(list);
    if (imbalance !== 0) out.push({ transaction_id, imbalance });
  }
  return out;
}

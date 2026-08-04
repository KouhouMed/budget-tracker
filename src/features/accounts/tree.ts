/**
 * Tree shaping for the accounts screen: which nodes survive the visibility
 * toggles, and which rows are on screen once collapsing is applied.
 *
 * Pure, so the expensive part (balances) and the cheap part (what is expanded)
 * memoise independently — toggling a chevron must not re-sum the ledger.
 */

import type { AccountNode } from '@/domain/accounts';
import type { Account } from '@/domain/types';

export interface AccountRowModel {
  node: AccountNode<Account>;
  /** Depth within its group, so a group's top-level accounts sit flush left. */
  depth: number;
  hasChildren: boolean;
  expanded: boolean;
}

/**
 * Keep every node that matches, plus every ancestor of a match.
 *
 * Dropping a parent because it is itself uninteresting would orphan the child
 * that the user was looking for, so a parent is kept whenever its subtree is.
 */
export function pruneTree(
  nodes: readonly AccountNode<Account>[],
  keep: (node: AccountNode<Account>) => boolean,
): Array<AccountNode<Account>> {
  const out: Array<AccountNode<Account>> = [];
  for (const node of nodes) {
    const children = pruneTree(node.children, keep);
    if (children.length > 0 || keep(node)) {
      out.push({ ...node, children });
    }
  }
  return out;
}

/** Depth-first list of the rows that are actually on screen. */
export function flattenVisible(
  nodes: readonly AccountNode<Account>[],
  expanded: ReadonlySet<string>,
  depth = 0,
): AccountRowModel[] {
  const out: AccountRowModel[] = [];
  for (const node of nodes) {
    const hasChildren = node.children.length > 0;
    const isExpanded = hasChildren && expanded.has(node.account.id);
    out.push({ node, depth, hasChildren, expanded: isExpanded });
    if (isExpanded) out.push(...flattenVisible(node.children, expanded, depth + 1));
  }
  return out;
}

/** Every id in the forest — the "expand all" set. */
export function allNodeIds(nodes: readonly AccountNode<Account>[]): string[] {
  const out: string[] = [];
  const walk = (node: AccountNode<Account>): void => {
    out.push(node.account.id);
    for (const child of node.children) walk(child);
  };
  for (const node of nodes) walk(node);
  return out;
}

/** Ids down to (and including) `depth`, used as the default expansion. */
export function idsToDepth(
  nodes: readonly AccountNode<Account>[],
  depth: number,
  current = 0,
): string[] {
  if (current > depth) return [];
  const out: string[] = [];
  for (const node of nodes) {
    out.push(node.account.id);
    out.push(...idsToDepth(node.children, depth, current + 1));
  }
  return out;
}

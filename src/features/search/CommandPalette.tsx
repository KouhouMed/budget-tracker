/**
 * Cmd/Ctrl-K search.
 *
 * Searches accounts, transactions (description, payee, memo) and amounts in one
 * ranked list, and lands you on the thing itself rather than on a results page.
 *
 * The index is built once per ledger change and reused across every keystroke;
 * matching is a linear scan over pre-lowercased strings, which on 1,875
 * transactions is well under a frame and stays interactive at 50k because the
 * result list is capped long before rendering.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import * as RadixDialog from '@radix-ui/react-dialog';
import { ArrowRight, Hash, Search, Wallet } from 'lucide-react';

import { formatDate } from '@/domain/dates';
import { format } from '@/domain/money';
import type { Minor } from '@/domain/types';
import { useLedger } from '@/features/ledger/LedgerContext';
import { TransactionEditor } from '@/features/transactions/TransactionEditor';
import { cn } from '@/ui/cn';

interface SearchEntry {
  kind: 'account' | 'transaction';
  id: string;
  title: string;
  subtitle: string;
  /** Pre-lowercased haystack. */
  haystack: string;
  amountMinor: Minor | null;
  commodity: string | null;
  date: string | null;
}

const MAX_RESULTS = 40;

export interface CommandPaletteProps {
  open: boolean;
  onOpenChange(open: boolean): void;
}

/**
 * Controlled by the layout, which owns the Cmd-K shortcut: this component is
 * lazily loaded, and a shortcut that only works once its own chunk has
 * downloaded would not be a shortcut.
 */
export function CommandPalette({ open, onOpenChange }: CommandPaletteProps) {
  const ledger = useLedger();
  const navigate = useNavigate();

  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const [editing, setEditing] = useState<string | null>(null);
  const listRef = useRef<HTMLUListElement>(null);

  useEffect(() => {
    if (!open) {
      setQuery('');
      setActive(0);
    }
  }, [open]);

  const index = useMemo<SearchEntry[]>(() => {
    const entries: SearchEntry[] = [];

    for (const account of ledger.accounts) {
      if (account.type === 'ROOT') continue;
      const path = ledger.fullNames.get(account.id) ?? account.name;
      entries.push({
        kind: 'account',
        id: account.id,
        title: account.name,
        subtitle: path,
        haystack: `${path} ${account.code ?? ''} ${account.description ?? ''}`.toLowerCase(),
        amountMinor: ledger.balances.get(account.id)?.subtreeOwn ?? 0,
        commodity: account.commodity,
        date: null,
      });
    }

    for (const transaction of ledger.transactions) {
      const splits = ledger.splitsByTransaction.get(transaction.id) ?? [];
      const payee = transaction.payee_id
        ? (ledger.payeeById.get(transaction.payee_id)?.name ?? '')
        : '';
      const memos = splits
        .map((s) => s.memo)
        .filter(Boolean)
        .join(' ');
      const accounts = splits
        .map((s) => ledger.fullNames.get(s.account_id) ?? '')
        .join(' ');
      const magnitude = splits.reduce(
        (sum, s) => (s.value_minor > 0 ? sum + s.value_minor : sum),
        0,
      );

      entries.push({
        kind: 'transaction',
        id: transaction.id,
        title: transaction.description,
        subtitle: `${formatDate(transaction.date_posted)}${payee ? ` · ${payee}` : ''}`,
        haystack:
          `${transaction.description} ${payee} ${memos} ${accounts} ${transaction.tags.join(' ')} ${
            magnitude / 100
          }`.toLowerCase(),
        amountMinor: magnitude,
        commodity: transaction.currency,
        date: transaction.date_posted,
      });
    }

    return entries;
  }, [
    ledger.accounts,
    ledger.fullNames,
    ledger.balances,
    ledger.transactions,
    ledger.splitsByTransaction,
    ledger.payeeById,
  ]);

  const results = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (needle === '') {
      // Nothing typed: offer the accounts, which is the most common jump.
      return index.filter((e) => e.kind === 'account').slice(0, MAX_RESULTS);
    }
    const terms = needle.split(/\s+/).filter(Boolean);
    const out: SearchEntry[] = [];
    // Accounts first — a name match on an account is almost always what was meant.
    for (const pass of ['account', 'transaction'] as const) {
      for (const entry of index) {
        if (entry.kind !== pass) continue;
        if (!terms.every((t) => entry.haystack.includes(t))) continue;
        out.push(entry);
        if (out.length >= MAX_RESULTS) return out;
      }
    }
    return out;
  }, [index, query]);

  useEffect(() => setActive(0), [query]);

  useEffect(() => {
    listRef.current
      ?.querySelector<HTMLElement>(`[data-index="${active}"]`)
      ?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  const go = useCallback(
    (entry: SearchEntry | undefined) => {
      if (!entry) return;
      onOpenChange(false);
      if (entry.kind === 'account') void navigate(`/accounts/${entry.id}`);
      else setEditing(entry.id);
    },
    [navigate, onOpenChange],
  );

  return (
    <>
      <RadixDialog.Root open={open} onOpenChange={onOpenChange}>
        <RadixDialog.Portal>
          <RadixDialog.Overlay className="fixed inset-0 z-50 bg-black/50 backdrop-blur-[2px]" />
          <RadixDialog.Content
            aria-label="Search"
            className={cn(
              'fixed top-[8vh] left-1/2 z-50 flex w-[calc(100vw-1.5rem)] max-w-xl -translate-x-1/2',
              'flex-col overflow-hidden rounded-[calc(var(--radius-card)+4px)] border border-border',
              'bg-surface shadow-[var(--shadow-card)] focus:outline-none',
            )}
          >
            <RadixDialog.Title className="sr-only">Search everything</RadixDialog.Title>
            <RadixDialog.Description className="sr-only">
              Search accounts, descriptions, payees, memos and amounts.
            </RadixDialog.Description>

            <div className="flex items-center gap-2.5 border-b border-border px-4">
              <Search className="size-4 shrink-0 text-faint" aria-hidden />
              <input
                autoFocus
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'ArrowDown') {
                    event.preventDefault();
                    setActive((i) => Math.min(i + 1, results.length - 1));
                  } else if (event.key === 'ArrowUp') {
                    event.preventDefault();
                    setActive((i) => Math.max(i - 1, 0));
                  } else if (event.key === 'Enter') {
                    event.preventDefault();
                    go(results[active]);
                  }
                }}
                role="combobox"
                aria-expanded
                aria-controls="command-results"
                aria-activedescendant={results[active] ? `command-result-${active}` : undefined}
                placeholder="Search accounts, descriptions, payees, amounts…"
                className="h-12 w-full bg-transparent text-sm text-text outline-none placeholder:text-faint"
              />
              <kbd className="hidden shrink-0 rounded border border-border px-1.5 py-0.5 text-[0.625rem] text-faint sm:block">
                esc
              </kbd>
            </div>

            <ul
              ref={listRef}
              id="command-results"
              role="listbox"
              aria-label="Search results"
              className="max-h-[55vh] overflow-y-auto overscroll-contain p-1.5"
            >
              {results.length === 0 ? (
                <li className="px-3 py-10 text-center text-sm text-muted">
                  Nothing matches “{query}”.
                </li>
              ) : (
                results.map((entry, i) => (
                  <li
                    key={`${entry.kind}-${entry.id}`}
                    id={`command-result-${i}`}
                    data-index={i}
                    role="option"
                    aria-selected={i === active}
                    onPointerMove={() => setActive(i)}
                    onPointerDown={(e) => {
                      e.preventDefault();
                      go(entry);
                    }}
                    className={cn(
                      'flex cursor-pointer items-center gap-3 rounded-md px-2.5 py-2 text-sm',
                      i === active && 'bg-surface-2',
                    )}
                  >
                    {entry.kind === 'account' ? (
                      <Wallet className="size-3.5 shrink-0 text-muted" aria-hidden />
                    ) : (
                      <Hash className="size-3.5 shrink-0 text-muted" aria-hidden />
                    )}
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-text">{entry.title}</span>
                      <span className="block truncate text-xs text-faint">{entry.subtitle}</span>
                    </span>
                    {entry.amountMinor !== null && entry.commodity ? (
                      <span className="tabular shrink-0 text-xs text-muted">
                        {format(
                          entry.amountMinor,
                          ledger.commodityByCode.get(entry.commodity) ?? {
                            code: entry.commodity,
                            fraction: 100,
                          },
                        )}
                      </span>
                    ) : null}
                    {i === active ? (
                      <ArrowRight className="size-3.5 shrink-0 text-accent" aria-hidden />
                    ) : null}
                  </li>
                ))
              )}
            </ul>
          </RadixDialog.Content>
        </RadixDialog.Portal>
      </RadixDialog.Root>

      <TransactionEditor
        open={editing !== null}
        onOpenChange={(next) => !next && setEditing(null)}
        transactionId={editing}
      />
    </>
  );
}

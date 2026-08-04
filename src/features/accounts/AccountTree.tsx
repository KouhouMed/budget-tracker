/**
 * The account tree.
 *
 * Balances roll up from the leaves: a parent shows its own splits plus every
 * descendant's, kept **per commodity** so a EUR parent of a MAD account reports
 * both rather than quietly converting one into the other. The base-currency
 * column is the converted view, at today's rate, and says so.
 *
 * Rendering is split from summing on purpose — expanding a node, typing in the
 * search box or flipping a visibility toggle re-runs the cheap pass only.
 */

import { useCallback, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router';
import {
  ChevronRight,
  CornerUpRight,
  EyeOff,
  FolderPlus,
  GripVertical,
  Lock,
  MoreHorizontal,
  Pencil,
  Plus,
  Search,
  Trash2,
  Wallet,
} from 'lucide-react';

import { accountsRepo } from '@/db/repositories/accounts';
import { wouldCreateCycle } from '@/domain/accounts';
import { displaySign } from '@/domain/accounts';
import { convertTotals, type AccountBalance } from '@/domain/ledger';
import type { Account, Minor } from '@/domain/types';
import { useLedger } from '@/features/ledger/LedgerContext';
import {
  ACCOUNT_GROUPS,
  ACCOUNT_TYPE_LABELS,
  groupTree,
  type AccountGroupKey,
} from '@/features/ledger/groups';
import {
  Badge,
  Button,
  Checkbox,
  EmptyState,
  Input,
  Menu,
  MenuContent,
  MenuItem,
  MenuSeparator,
  MenuTrigger,
  Money,
  PageHeader,
  useToast,
  useUiPref,
} from '@/ui';
import { cn } from '@/ui/cn';
import { PREF_KEYS } from '@/ui/prefs';
import { AccountDeleteDialog } from './AccountDeleteDialog';
import { AccountForm } from './AccountForm';
import { AccountMoveDialog } from './AccountMoveDialog';
import { accountIcon } from './icons';
import { allNodeIds, flattenVisible, idsToDepth, pruneTree, type AccountRowModel } from './tree';

interface TreeFilters {
  zero: boolean;
  hidden: boolean;
  closed: boolean;
}

const DEFAULT_FILTERS: TreeFilters = { zero: true, hidden: false, closed: false };

export function AccountTree() {
  const ledger = useLedger();
  const toast = useToast();

  const [filters, setFilters] = useUiPref<TreeFilters>(PREF_KEYS.accountTreeFilters, DEFAULT_FILTERS);
  const [expandedIds, setExpandedIds] = useUiPref<string[] | null>(
    PREF_KEYS.accountTreeExpanded,
    null,
  );
  const [query, setQuery] = useState('');

  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<Account | null>(null);
  const [defaultParent, setDefaultParent] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<Account | null>(null);
  const [moving, setMoving] = useState<Account | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropId, setDropId] = useState<string | null>(null);

  const grouped = useMemo(() => groupTree(ledger.tree), [ledger.tree]);

  // Default expansion: the top two levels. Deep enough to be useful, shallow
  // enough that 116 accounts do not arrive as a wall of rows.
  const defaultExpanded = useMemo(
    () => idsToDepth([...grouped.values()].flat(), 0),
    [grouped],
  );
  const expanded = useMemo(
    () => new Set(expandedIds ?? defaultExpanded),
    [expandedIds, defaultExpanded],
  );

  const needle = query.trim().toLowerCase();

  const visibleByGroup = useMemo(() => {
    const out = new Map<AccountGroupKey, ReturnType<typeof pruneTree>>();
    for (const group of ACCOUNT_GROUPS) {
      const roots = grouped.get(group.key) ?? [];
      out.set(
        group.key,
        pruneTree(roots, (node) => {
          const a = node.account;
          if (!filters.hidden && a.hidden) return false;
          if (!filters.closed && a.closed) return false;
          if (needle) {
            const path = ledger.fullNames.get(a.id) ?? a.name;
            if (!`${path} ${a.code ?? ''} ${a.description ?? ''}`.toLowerCase().includes(needle)) {
              return false;
            }
          }
          if (!filters.zero) {
            const balance = ledger.balances.get(a.id);
            if (!balance || balance.subtree.size === 0) return false;
          }
          return true;
        }),
      );
    }
    return out;
  }, [grouped, filters, needle, ledger.balances, ledger.fullNames]);

  // A search should reveal what it found, not leave it behind a collapsed parent.
  const effectiveExpanded = useMemo(() => {
    if (!needle) return expanded;
    return new Set(allNodeIds([...visibleByGroup.values()].flat()));
  }, [needle, expanded, visibleByGroup]);

  const baseOf = useCallback(
    (balance: AccountBalance | undefined): { minor: Minor; missing: string[] } => {
      if (!balance) return { minor: 0, missing: [] };
      return convertTotals(balance.subtree, ledger.base, ledger.units, ledger.asOf, ledger.prices);
    },
    [ledger.base, ledger.units, ledger.asOf, ledger.prices],
  );

  const groupTotals = useMemo(() => {
    const out = new Map<AccountGroupKey, { base: Minor; missing: string[] }>();
    for (const group of ACCOUNT_GROUPS) {
      const totals = new Map<string, number>();
      for (const root of grouped.get(group.key) ?? []) {
        const balance = ledger.balances.get(root.account.id);
        if (!balance) continue;
        for (const [code, amount] of balance.subtree) {
          totals.set(code, (totals.get(code) ?? 0) + amount);
        }
      }
      const converted = convertTotals(
        totals,
        ledger.base,
        ledger.units,
        ledger.asOf,
        ledger.prices,
      );
      out.set(group.key, { base: converted.minor, missing: converted.missing });
    }
    return out;
  }, [grouped, ledger.balances, ledger.base, ledger.units, ledger.asOf, ledger.prices]);

  const netWorth =
    (groupTotals.get('assets')?.base ?? 0) + (groupTotals.get('liabilities')?.base ?? 0);

  const toggle = useCallback(
    (id: string) => {
      const next = new Set(expanded);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      setExpandedIds([...next]);
    },
    [expanded, setExpandedIds],
  );

  const setAllExpanded = (open: boolean): void => {
    setExpandedIds(open ? allNodeIds([...grouped.values()].flat()) : []);
  };

  const reparent = useCallback(
    async (accountId: string, parentId: string | null): Promise<void> => {
      if (wouldCreateCycle(accountId, parentId, ledger.accounts)) {
        toast.error('That move is not possible', 'An account cannot sit inside its own subtree.');
        return;
      }
      const account = ledger.accountById.get(accountId);
      const parent = parentId ? ledger.accountById.get(parentId) : null;
      const previousParent = account?.parent_id ?? null;

      try {
        await accountsRepo.update(accountId, { parent_id: parentId });
        toast.toast({
          title: 'Account moved',
          description: `${account?.name ?? 'Account'} → ${parent ? (ledger.fullNames.get(parent.id) ?? parent.name) : 'top level'}`,
          tone: 'success',
        });
        // Undo is a second move, not a rollback: the write already synced.
        void previousParent;
      } catch (err) {
        toast.error('Could not move the account', err instanceof Error ? err.message : String(err));
      }
    },
    [ledger.accounts, ledger.accountById, ledger.fullNames, toast],
  );

  const openCreate = (parentId: string | null): void => {
    setEditing(null);
    setDefaultParent(parentId);
    setFormOpen(true);
  };

  const openEdit = (account: Account): void => {
    setEditing(account);
    setDefaultParent(null);
    setFormOpen(true);
  };

  const nothingVisible = [...visibleByGroup.values()].every((nodes) => nodes.length === 0);

  return (
    <>
      <PageHeader
        title="Accounts"
        description="Balances roll up from every sub-account. The EUR column converts at today's rate."
        actions={
          <Button onClick={() => openCreate(null)}>
            <Plus />
            New account
          </Button>
        }
      />

      {/* ------------------------------------------------------------ toolbar */}
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <div className="relative min-w-52 flex-1">
          <Search className="absolute top-1/2 left-3 size-4 -translate-y-1/2 text-faint" aria-hidden />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter accounts…"
            aria-label="Filter accounts"
            className="pl-9"
          />
        </div>

        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <Checkbox
            label="Zero balances"
            checked={filters.zero}
            onChange={(e) => setFilters({ ...filters, zero: e.target.checked })}
          />
          <Checkbox
            label="Hidden"
            checked={filters.hidden}
            onChange={(e) => setFilters({ ...filters, hidden: e.target.checked })}
          />
          <Checkbox
            label="Closed"
            checked={filters.closed}
            onChange={(e) => setFilters({ ...filters, closed: e.target.checked })}
          />
        </div>

        <div className="flex items-center gap-1">
          <Button size="sm" variant="ghost" onClick={() => setAllExpanded(true)}>
            Expand all
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setAllExpanded(false)}>
            Collapse
          </Button>
        </div>
      </div>

      {/* -------------------------------------------------------- net worth */}
      <div className="mb-5 flex flex-wrap items-end justify-between gap-4 rounded-[calc(var(--radius-card)+2px)] border border-border bg-surface px-5 py-4">
        <div>
          <p className="text-xs font-medium tracking-wide text-muted uppercase">Net worth</p>
          <p className="tabular mt-1 text-3xl font-semibold tracking-tight">
            <Money minor={netWorth} commodity={ledger.base} dimZero={false} />
          </p>
        </div>
        <dl className="flex flex-wrap gap-x-6 gap-y-2 text-right">
          {ACCOUNT_GROUPS.filter((g) => g.balanceSheet).map((group) => {
            const total = groupTotals.get(group.key);
            const shown = displaySign(group.types[0] ?? 'ASSET', total?.base ?? 0);
            return (
              <div key={group.key}>
                <dt className="text-xs text-muted">{group.label}</dt>
                <dd className="tabular text-sm font-medium">
                  <Money minor={shown} commodity={ledger.base} />
                </dd>
              </div>
            );
          })}
        </dl>
      </div>

      {nothingVisible ? (
        <EmptyState
          icon={<Wallet />}
          title={needle ? 'No account matches that' : 'No accounts yet'}
          description={
            needle
              ? 'Try a shorter search, or turn on hidden and closed accounts.'
              : 'Import your GnuCash files from Settings, or create the first account by hand.'
          }
          action={
            needle ? null : (
              <Button onClick={() => openCreate(null)}>
                <Plus />
                New account
              </Button>
            )
          }
        />
      ) : (
        <div className="space-y-6">
          {ACCOUNT_GROUPS.map((group) => {
            const roots = visibleByGroup.get(group.key) ?? [];
            if (roots.length === 0) return null;
            const rows = flattenVisible(roots, effectiveExpanded);
            const total = groupTotals.get(group.key);
            const shownTotal = displaySign(group.types[0] ?? 'ASSET', total?.base ?? 0);

            return (
              <section key={group.key} aria-labelledby={`group-${group.key}`}>
                <div className="mb-1.5 flex items-baseline justify-between gap-4 px-1">
                  <h2
                    id={`group-${group.key}`}
                    className="text-xs font-semibold tracking-wider text-muted uppercase"
                  >
                    {group.label}
                  </h2>
                  <span className="tabular text-sm font-medium text-text">
                    <Money minor={shownTotal} commodity={ledger.base} />
                    {total && total.missing.length > 0 ? (
                      <span className="ml-1.5 text-xs text-warning">
                        (missing {total.missing.join(', ')})
                      </span>
                    ) : null}
                  </span>
                </div>

                <div
                  role="tree"
                  aria-label={group.label}
                  className="overflow-hidden rounded-[calc(var(--radius-card)+2px)] border border-border bg-surface"
                >
                  {rows.map((row) => (
                    <AccountRow
                      key={row.node.account.id}
                      row={row}
                      baseOf={baseOf}
                      dragId={dragId}
                      dropId={dropId}
                      onDragState={(drag, drop) => {
                        setDragId(drag);
                        setDropId(drop);
                      }}
                      onToggle={toggle}
                      onEdit={openEdit}
                      onAddChild={openCreate}
                      onMove={setMoving}
                      onDelete={setDeleting}
                      onReparent={(childId, parentId) => void reparent(childId, parentId)}
                    />
                  ))}
                </div>
              </section>
            );
          })}
        </div>
      )}

      <AccountForm
        open={formOpen}
        onOpenChange={setFormOpen}
        account={editing}
        defaultParentId={defaultParent}
      />
      <AccountDeleteDialog
        open={deleting !== null}
        onOpenChange={(open) => !open && setDeleting(null)}
        account={deleting}
      />
      <AccountMoveDialog
        open={moving !== null}
        onOpenChange={(open) => !open && setMoving(null)}
        account={moving}
      />
    </>
  );
}

// ---------------------------------------------------------------------------

interface AccountRowProps {
  row: AccountRowModel;
  baseOf(balance: AccountBalance | undefined): { minor: Minor; missing: string[] };
  dragId: string | null;
  dropId: string | null;
  onDragState(dragId: string | null, dropId: string | null): void;
  onToggle(id: string): void;
  onEdit(account: Account): void;
  onAddChild(parentId: string): void;
  onMove(account: Account): void;
  onDelete(account: Account): void;
  onReparent(childId: string, parentId: string | null): void;
}

function AccountRow({
  row,
  baseOf,
  dragId,
  dropId,
  onDragState,
  onToggle,
  onEdit,
  onAddChild,
  onMove,
  onDelete,
  onReparent,
}: AccountRowProps) {
  const ledger = useLedger();
  const account = row.node.account;
  const balance = ledger.balances.get(account.id);
  const commodity = ledger.commodityByCode.get(account.commodity);
  const base = baseOf(balance);
  const rowRef = useRef<HTMLDivElement>(null);

  const native = displaySign(account.type, balance?.subtreeOwn ?? 0);
  const baseShown = displaySign(account.type, base.minor);
  const sameCommodity = account.commodity === ledger.base.code && !balance?.mixed;

  const Icon = accountIcon(account.icon);
  const isDropTarget = dropId === account.id && dragId !== null && dragId !== account.id;

  const onKeyDown = (event: React.KeyboardEvent): void => {
    if (!row.hasChildren) return;
    if (event.key === 'ArrowRight' && !row.expanded) {
      event.preventDefault();
      onToggle(account.id);
    } else if (event.key === 'ArrowLeft' && row.expanded) {
      event.preventDefault();
      onToggle(account.id);
    }
  };

  return (
    <div
      ref={rowRef}
      role="treeitem"
      aria-level={row.depth + 1}
      aria-expanded={row.hasChildren ? row.expanded : undefined}
      tabIndex={0}
      onKeyDown={onKeyDown}
      draggable
      onDragStart={(e) => {
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', account.id);
        onDragState(account.id, null);
      }}
      onDragEnd={() => onDragState(null, null)}
      onDragOver={(e) => {
        if (!dragId || dragId === account.id) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        if (dropId !== account.id) onDragState(dragId, account.id);
      }}
      onDragLeave={() => {
        if (dropId === account.id) onDragState(dragId, null);
      }}
      onDrop={(e) => {
        e.preventDefault();
        const childId = e.dataTransfer.getData('text/plain') || dragId;
        onDragState(null, null);
        if (childId && childId !== account.id) onReparent(childId, account.id);
      }}
      className={cn(
        // Phone: name | amounts | menu. Laptop: name | type | native | base | menu.
        // The same six children in the same order at both sizes, so the row
        // renders one action menu, not one per breakpoint.
        'group grid grid-cols-[1fr_auto_auto] items-center gap-3 border-b border-border px-2 py-1.5 last:border-b-0',
        'transition-colors hover:bg-surface-2/60 focus-visible:bg-surface-2',
        'md:grid-cols-[1fr_5.5rem_7rem_7rem_2rem]',
        isDropTarget && 'bg-accent-soft ring-1 ring-accent ring-inset',
        dragId === account.id && 'opacity-40',
        (account.hidden || account.closed) && 'opacity-70',
      )}
    >
      {/* --------------------------------------------------------- name cell */}
      <div className="flex min-w-0 items-center gap-1" style={{ paddingLeft: `${row.depth * 1.1}rem` }}>
        <GripVertical
          className="hidden size-3.5 shrink-0 cursor-grab text-transparent group-hover:text-faint md:block"
          aria-hidden
        />

        {row.hasChildren ? (
          <button
            type="button"
            onClick={() => onToggle(account.id)}
            aria-label={row.expanded ? `Collapse ${account.name}` : `Expand ${account.name}`}
            className="flex size-6 shrink-0 items-center justify-center rounded text-muted hover:bg-surface-2 hover:text-text"
          >
            <ChevronRight
              className={cn('size-3.5 transition-transform duration-150', row.expanded && 'rotate-90')}
            />
          </button>
        ) : (
          <span className="size-6 shrink-0" aria-hidden />
        )}

        {account.color ? (
          <span
            className="size-2 shrink-0 rounded-full"
            style={{ backgroundColor: account.color }}
            aria-hidden
          />
        ) : null}
        {Icon ? <Icon className="size-3.5 shrink-0 text-muted" aria-hidden /> : null}

        <Link
          to={`/accounts/${account.id}`}
          className={cn(
            'min-w-0 truncate rounded px-1 py-0.5 text-sm text-text',
            'hover:text-accent focus-visible:outline-2 focus-visible:outline-accent',
            account.placeholder && 'font-medium text-muted',
          )}
          title={ledger.fullNames.get(account.id)}
        >
          {account.name}
        </Link>

        {account.code ? (
          <span className="tabular hidden shrink-0 text-xs text-faint sm:inline">{account.code}</span>
        ) : null}
        {account.hidden ? <EyeOff className="size-3 shrink-0 text-faint" aria-label="Hidden" /> : null}
        {account.closed ? <Lock className="size-3 shrink-0 text-faint" aria-label="Closed" /> : null}
      </div>

      {/* ---------------------------------------------------------- type cell */}
      <div className="hidden md:block">
        <Badge tone={account.placeholder ? 'neutral' : 'neutral'} className="text-[0.6875rem]">
          {ACCOUNT_TYPE_LABELS[account.type]}
        </Badge>
      </div>

      {/* ------------------------------------------------------ balance cells */}
      <div className="hidden text-right text-sm md:block">
        <Money minor={native} commodity={commodity} />
        {balance?.mixed ? (
          <span className="ml-1 text-xs text-faint" title="This subtree holds more than one currency">
            +
          </span>
        ) : null}
      </div>

      <div className="hidden text-right text-sm md:block">
        <Money
          minor={baseShown}
          commodity={ledger.base}
          className={sameCommodity ? 'text-faint' : undefined}
          title={sameCommodity ? undefined : 'Converted at the latest known rate'}
        />
        {base.missing.length > 0 ? (
          <span className="ml-1 text-xs text-warning" title={`No rate for ${base.missing.join(', ')}`}>
            !
          </span>
        ) : null}
      </div>

      {/* Phone: one amount cell, with the converted figure beneath when it differs. */}
      <span className="flex flex-col items-end leading-tight md:hidden">
        <Money minor={native} commodity={commodity} className="text-sm" />
        {sameCommodity ? null : (
          <Money minor={baseShown} commodity={ledger.base} className="text-xs text-faint" />
        )}
      </span>

      <RowMenu
        account={account}
        onEdit={onEdit}
        onAddChild={onAddChild}
        onMove={onMove}
        onDelete={onDelete}
      />
    </div>
  );
}

function RowMenu({
  account,
  onEdit,
  onAddChild,
  onMove,
  onDelete,
}: {
  account: Account;
  onEdit(account: Account): void;
  onAddChild(parentId: string): void;
  onMove(account: Account): void;
  onDelete(account: Account): void;
}) {
  return (
    <Menu>
      <MenuTrigger asChild>
        <button
          type="button"
          aria-label={`Actions for ${account.name}`}
          className={cn(
            'flex size-7 items-center justify-center rounded-md text-muted',
            'transition-colors hover:bg-surface-2 hover:text-text',
            'focus-visible:outline-2 focus-visible:outline-accent',
          )}
        >
          <MoreHorizontal className="size-4" />
        </button>
      </MenuTrigger>
      <MenuContent>
        <MenuItem onSelect={() => onEdit(account)}>
          <Pencil />
          Edit
        </MenuItem>
        <MenuItem onSelect={() => onAddChild(account.id)}>
          <FolderPlus />
          Add sub-account
        </MenuItem>
        <MenuItem onSelect={() => onMove(account)}>
          <CornerUpRight />
          Move to…
        </MenuItem>
        <MenuSeparator />
        <MenuItem tone="danger" onSelect={() => onDelete(account)}>
          <Trash2 />
          Delete
        </MenuItem>
      </MenuContent>
    </Menu>
  );
}

/**
 * The transaction register.
 *
 * A virtualised grid: only the ~30 rows on screen exist in the DOM, so 1,875
 * transactions and 50,000 cost the same to scroll. The pipeline is four
 * separately-memoised stages — build → filter → sort → running balance — so
 * typing in the search box re-runs the last three over an array that was
 * already built, and never touches the ledger sums.
 *
 * The running-balance column appears only when the numbers in it mean
 * something: one account, sorted by date, no filter that would silently drop
 * rows out of the accumulation. Anywhere else it is hidden rather than wrong.
 */

import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import {
  ArrowDown,
  ArrowUp,
  Columns3,
  Copy,
  Pencil,
  Plus,
  Search,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react';

import { transactionsRepo } from '@/db/repositories/ledger';
import { formatDate } from '@/domain/dates';
import {
  buildRegisterRows,
  canShowRunningBalance,
  filterRows,
  sortRows,
  withRunningBalance,
  DEFAULT_SORT,
  type RegisterFilter,
  type RegisterRow,
  type RegisterSort,
  type RegisterSortKey,
} from '@/domain/register';
import type { IsoDate, Minor, ReconcileState, Split, Transaction } from '@/domain/types';
import { useLedger } from '@/features/ledger/LedgerContext';
import {
  Badge,
  Button,
  Checkbox,
  EmptyState,
  Input,
  Menu,
  MenuContent,
  MenuItem,
  MenuLabel,
  MenuSeparator,
  MenuTrigger,
  Money,
  useIsCompact,
  useToast,
  useUiPref,
} from '@/ui';
import { cn } from '@/ui/cn';
import { PREF_KEYS } from '@/ui/prefs';
import { BulkBar } from './BulkBar';
import {
  activeColumns,
  gridTemplate,
  normaliseColumns,
  reorderColumns,
  COLUMN_META,
  RECONCILE_LABELS,
  type ColumnConfig,
  type ColumnKey,
} from './columns';
import { TransactionEditor } from './TransactionEditor';

const ROW_HEIGHT = 34;
const ROW_HEIGHT_COMPACT = 52;

const RECONCILE_CYCLE: ReconcileState[] = ['n', 'c', 'y'];

/**
 * The phone layout is a different table, not the same one with columns hidden:
 * three columns, two lines per row, and the counterpart account tucked under
 * the description where it does not need a column of its own.
 */
const COMPACT_COLUMNS: ColumnConfig[] = [
  { key: 'date', width: 78, visible: true },
  { key: 'description', width: 140, visible: true },
  { key: 'amount', width: 96, visible: true },
];

export interface RegisterProps {
  /** Scope to one account. `null` is the all-accounts journal. */
  accountId?: string | null;
}

interface EditingCell {
  key: string;
  column: ColumnKey;
}

export function Register({ accountId = null }: RegisterProps) {
  const ledger = useLedger();
  const toast = useToast();
  const compact = useIsCompact();

  const [storedColumns, setStoredColumns] = useUiPref<ColumnConfig[] | null>(
    PREF_KEYS.registerColumns,
    null,
  );
  const [sort, setSort] = useUiPref<RegisterSort>(PREF_KEYS.registerSort, DEFAULT_SORT);

  const [text, setText] = useState('');
  const [from, setFrom] = useState<IsoDate | ''>('');
  const [to, setTo] = useState<IsoDate | ''>('');
  const [showFilters, setShowFilters] = useState(false);

  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [anchor, setAnchor] = useState<string | null>(null);
  const [editorFor, setEditorFor] = useState<string | null>(null);
  const [editorOpen, setEditorOpen] = useState(false);
  const [duplicateOf, setDuplicateOf] = useState<string | null>(null);
  const [editingCell, setEditingCell] = useState<EditingCell | null>(null);
  /**
   * Which row the pointer is over. Only that row mounts its action menu — a
   * Radix menu per visible row is around thirty menu roots, contexts and id
   * generators being created and thrown away on every scroll tick.
   */
  const [hovered, setHovered] = useState<string | null>(null);

  const scrollRef = useRef<HTMLDivElement>(null);

  const account = accountId ? ledger.accountById.get(accountId) : undefined;
  const accountCommodity = account?.commodity ?? ledger.base.code;

  const columns = useMemo(
    () => (compact ? COMPACT_COLUMNS : normaliseColumns(storedColumns)),
    [compact, storedColumns],
  );

  // ------------------------------------------------------- the four stages
  const allRows = useMemo(
    () =>
      buildRegisterRows(ledger.transactions, ledger.splitsByTransaction, {
        accountId,
        accountCommodity,
      }),
    [ledger.transactions, ledger.splitsByTransaction, accountId, accountCommodity],
  );

  const filter = useMemo<RegisterFilter>(
    () => ({ text, from: from || null, to: to || null }),
    [text, from, to],
  );

  /**
   * The searchable text for every row, built once per row set.
   *
   * Assembling these strings per keystroke is what makes a large register feel
   * slow: at 50k rows it is 50k template literals, six map lookups each, on
   * every character typed. Precomputed, a keystroke is a `String.includes` scan
   * and nothing else.
   */
  const haystacks = useMemo(() => {
    const map = new Map<string, string>();
    for (const row of allRows) {
      const payee = row.payee_id ? (ledger.payeeById.get(row.payee_id)?.name ?? '') : '';
      let others = '';
      for (const id of row.other_account_ids) others += `${ledger.fullNames.get(id) ?? ''} `;
      map.set(
        row.key,
        `${row.description} ${payee} ${row.memo ?? ''} ${others}${row.tags.join(' ')} ${
          row.amount_minor / 100
        }`.toLowerCase(),
      );
    }
    return map;
  }, [allRows, ledger.payeeById, ledger.fullNames]);

  const haystack = useCallback(
    (row: RegisterRow): string => haystacks.get(row.key) ?? '',
    [haystacks],
  );

  const filtered = useMemo(
    () => filterRows(allRows, filter, haystack),
    [allRows, filter, haystack],
  );

  const sortContext = useMemo(
    () => ({
      payeeName: (id: string | null) => (id ? (ledger.payeeById.get(id)?.name ?? '') : ''),
      otherLabel: (row: RegisterRow) => otherAccountLabel(row, ledger.fullNames),
    }),
    [ledger.payeeById, ledger.fullNames],
  );

  const sorted = useMemo(() => sortRows(filtered, sort, sortContext), [filtered, sort, sortContext]);

  // A text filter drops rows out of the middle of the account's history, so a
  // cumulative total over what is left would be a number that never existed.
  const narrowed = text.trim() !== '';
  const showBalance = canShowRunningBalance(sort, { accountId }) && !narrowed;

  const opening = useMemo<Minor>(() => {
    if (!showBalance || !from) return 0;
    let acc = 0;
    for (const row of allRows) if (row.date < from) acc += row.amount_minor;
    return acc;
  }, [showBalance, from, allRows]);

  const rows = useMemo(
    () => (showBalance ? withRunningBalance(sorted, sort.direction, opening) : sorted),
    [showBalance, sorted, sort.direction, opening],
  );

  const visibleColumns = useMemo(
    () => activeColumns(columns, { scoped: accountId !== null, showBalance }),
    [columns, accountId, showBalance],
  );
  const template = useMemo(() => gridTemplate(visibleColumns), [visibleColumns]);
  const minWidth = useMemo(
    () => visibleColumns.reduce((sum, column) => sum + column.width, 0),
    [visibleColumns],
  );

  const total = useMemo(() => rows.reduce((sum, row) => sum + row.amount_minor, 0), [rows]);

  // -------------------------------------------------------------- virtual
  const rowHeight = compact ? ROW_HEIGHT_COMPACT : ROW_HEIGHT;
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => rowHeight,
    overscan: 14,
    getItemKey: (index) => rows[index]?.key ?? index,
  });

  // Jumping to the top after a re-sort keeps the first row the one that was asked for.
  useLayoutEffect(() => {
    scrollRef.current?.scrollTo({ top: 0 });
  }, [sort, accountId]);

  useEffect(() => {
    setSelected(new Set());
  }, [accountId]);

  // ------------------------------------------------------------ selection
  const rowIndex = useMemo(() => new Map(rows.map((row, i) => [row.key, i])), [rows]);

  const onRowPointerDown = (row: RegisterRow, event: React.MouseEvent): void => {
    if (event.shiftKey && anchor) {
      const a = rowIndex.get(anchor);
      const b = rowIndex.get(row.key);
      if (a !== undefined && b !== undefined) {
        const next = new Set(selected);
        for (let i = Math.min(a, b); i <= Math.max(a, b); i++) {
          const key = rows[i]?.key;
          if (key) next.add(key);
        }
        setSelected(next);
        return;
      }
    }
    if (event.ctrlKey || event.metaKey) {
      const next = new Set(selected);
      if (next.has(row.key)) next.delete(row.key);
      else next.add(row.key);
      setSelected(next);
      setAnchor(row.key);
      return;
    }
    setSelected(new Set([row.key]));
    setAnchor(row.key);
  };

  const selectedRows = useMemo(
    () => rows.filter((row) => selected.has(row.key)),
    [rows, selected],
  );

  // ----------------------------------------------------------- inline edit
  const commitCell = async (row: RegisterRow, column: ColumnKey, raw: string): Promise<void> => {
    const transaction = ledger.transactionById.get(row.transaction_id);
    const splits = ledger.splitsByTransaction.get(row.transaction_id);
    if (!transaction || !splits) return;

    try {
      if (column === 'description') {
        if (raw === transaction.description) return;
        await transactionsRepo.save({ ...transaction, description: raw }, splits);
      } else if (column === 'date') {
        if (!raw || raw === transaction.date_posted) return;
        await transactionsRepo.save({ ...transaction, date_posted: raw }, splits);
      } else if (column === 'memo') {
        const memo = raw.trim() || null;
        await transactionsRepo.save(
          transaction,
          splits.map((s) => (s.id === row.split_id ? { ...s, memo } : s)),
        );
      }
    } catch (err) {
      toast.error('Could not save the edit', err instanceof Error ? err.message : String(err));
    }
  };

  const cycleReconcile = async (row: RegisterRow): Promise<void> => {
    const transaction = ledger.transactionById.get(row.transaction_id);
    const splits = ledger.splitsByTransaction.get(row.transaction_id);
    if (!transaction || !splits) return;

    const current = RECONCILE_CYCLE.indexOf(row.reconcile_state);
    const next = RECONCILE_CYCLE[(current + 1) % RECONCILE_CYCLE.length] as ReconcileState;

    try {
      await transactionsRepo.save(
        transaction,
        splits.map((s) =>
          row.split_id === null || s.id === row.split_id ? { ...s, reconcile_state: next } : s,
        ),
      );
    } catch (err) {
      toast.error('Could not change the state', err instanceof Error ? err.message : String(err));
    }
  };

  const openEditor = useCallback(
    (transactionId: string | null, duplicate: string | null = null): void => {
      setEditorFor(transactionId);
      setDuplicateOf(duplicate);
      setEditorOpen(true);
    },
    [],
  );

  const deleteRow = async (row: RegisterRow): Promise<void> => {
    const transaction = ledger.transactionById.get(row.transaction_id);
    const splits = ledger.splitsByTransaction.get(row.transaction_id) ?? [];
    if (!transaction) return;
    try {
      await transactionsRepo.removeWithSplits(row.transaction_id);
      toast.undoable('Transaction deleted', transaction.description, () => {
        void restore(transaction, splits);
      });
    } catch (err) {
      toast.error('Could not delete', err instanceof Error ? err.message : String(err));
    }
  };

  const restore = async (transaction: Transaction, splits: Split[]): Promise<void> => {
    try {
      await transactionsRepo.save(
        { ...transaction, deleted_at: null },
        splits.map((s) => ({ ...s, deleted_at: null })),
      );
      toast.success('Restored', transaction.description);
    } catch (err) {
      toast.error('Could not restore', err instanceof Error ? err.message : String(err));
    }
  };

  /**
   * One object of handlers, shared by every row.
   *
   * Rows are `memo`-wrapped, and inline arrow props would give each row a new
   * function identity on every render — which would make the memo useless
   * exactly when it matters, during a scroll.
   */
  const rowActions = useMemo<RowActionHandlers>(
    () => ({
      select: (row, event) => onRowPointerDown(row, event),
      open: (row) => openEditor(row.transaction_id),
      duplicate: (row) => openEditor(null, row.transaction_id),
      remove: (row) => void deleteRow(row),
      cycleReconcile: (row) => void cycleReconcile(row),
      editCell: (row, column) => setEditingCell({ key: row.key, column }),
      commitCell: (row, column, value) => {
        setEditingCell(null);
        void commitCell(row, column, value);
      },
      cancelCell: () => setEditingCell(null),
      hover: setHovered,
    }),
    // Rebuilt when the ledger or the selection model changes, never on scroll.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rows, rowIndex, selected, anchor, ledger.transactionById, ledger.splitsByTransaction, openEditor],
  );

  // ---------------------------------------------------------------- render
  const toggleSort = (key: RegisterSortKey): void => {
    setSort(
      sort.key === key
        ? { key, direction: sort.direction === 'asc' ? 'desc' : 'asc' }
        : { key, direction: key === 'date' ? 'desc' : 'asc' },
    );
  };

  const setColumnWidth = (key: ColumnKey, width: number): void => {
    setStoredColumns(
      normaliseColumns(storedColumns).map((column) =>
        column.key === key ? { ...column, width: Math.max(COLUMN_META[key].minWidth, width) } : column,
      ),
    );
  };

  return (
    <div className="flex min-h-0 flex-col">
      {/* ------------------------------------------------------------ toolbar */}
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <div className="relative min-w-48 flex-1">
          <Search className="absolute top-1/2 left-3 size-4 -translate-y-1/2 text-faint" aria-hidden />
          <Input
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="Search descriptions, payees, memos, accounts…"
            aria-label="Search transactions"
            className="pl-9"
          />
        </div>

        <Button
          variant={showFilters || from || to ? 'secondary' : 'ghost'}
          size="md"
          onClick={() => setShowFilters((v) => !v)}
          aria-expanded={showFilters}
        >
          <SlidersHorizontal />
          Dates
        </Button>

        {compact ? null : (
          <Menu>
            <MenuTrigger asChild>
              <Button variant="ghost" size="md">
                <Columns3 />
                Columns
              </Button>
            </MenuTrigger>
            <MenuContent>
              <MenuLabel>Visible columns</MenuLabel>
              {normaliseColumns(storedColumns).map((column) => {
                const meta = COLUMN_META[column.key];
                return (
                  <MenuItem
                    key={column.key}
                    disabled={meta.required}
                    onSelect={() => {
                      setStoredColumns(
                        normaliseColumns(storedColumns).map((c) =>
                          c.key === column.key ? { ...c, visible: !c.visible } : c,
                        ),
                      );
                    }}
                  >
                    <Checkbox checked={column.visible} readOnly tabIndex={-1} />
                    {meta.label === 'R' ? 'Reconcile' : meta.label}
                  </MenuItem>
                );
              })}
              <MenuSeparator />
              <MenuItem onSelect={() => setStoredColumns(null)}>Reset layout</MenuItem>
            </MenuContent>
          </Menu>
        )}

        <Button onClick={() => openEditor(null)}>
          <Plus />
          <span className="hidden sm:inline">New</span>
        </Button>
      </div>

      {showFilters ? (
        <div className="mb-3 flex flex-wrap items-end gap-3 rounded-[var(--radius-card)] border border-border bg-surface p-3">
          <Input
            type="date"
            label="From"
            value={from}
            className="w-40"
            onChange={(e) => setFrom(e.target.value)}
          />
          <Input
            type="date"
            label="To"
            value={to}
            className="w-40"
            onChange={(e) => setTo(e.target.value)}
          />
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setFrom('');
              setTo('');
            }}
          >
            Clear
          </Button>
        </div>
      ) : null}

      {/* -------------------------------------------------------------- grid */}
      <div className="flex min-h-0 flex-col overflow-hidden rounded-[calc(var(--radius-card)+2px)] border border-border bg-surface">
        <div
          ref={scrollRef}
          // No `flex-1` here: `flex: 1 1 0%` would replace this height with a
          // flex basis of 0 and let the box grow to its content, which silently
          // defeats virtualisation — the virtualiser would measure a viewport as
          // tall as the whole list and render every row.
          className="shrink-0 overflow-auto overscroll-contain"
          style={{ height: compact ? '60dvh' : 'min(62dvh, 44rem)' }}
          role="grid"
          aria-rowcount={rows.length}
          aria-label={account ? `${account.name} register` : 'All transactions'}
        >
          <div style={{ minWidth }}>
            {/* header */}
            <div
              role="row"
              className="sticky top-0 z-10 grid border-b border-border bg-surface"
              style={{ gridTemplateColumns: template }}
            >
              {visibleColumns.map((column) => {
                const meta = COLUMN_META[column.key];
                const isSorted = meta.sortKey !== null && sort.key === meta.sortKey;
                return (
                  <div
                    key={column.key}
                    role="columnheader"
                    aria-sort={
                      isSorted ? (sort.direction === 'asc' ? 'ascending' : 'descending') : 'none'
                    }
                    draggable={!compact}
                    onDragStart={(e) => e.dataTransfer.setData('text/column', column.key)}
                    onDragOver={(e) => {
                      if (e.dataTransfer.types.includes('text/column')) e.preventDefault();
                    }}
                    onDrop={(e) => {
                      const dragged = e.dataTransfer.getData('text/column') as ColumnKey;
                      if (!dragged || dragged === column.key) return;
                      e.preventDefault();
                      setStoredColumns(
                        reorderColumns(normaliseColumns(storedColumns), dragged, column.key),
                      );
                    }}
                    className={cn(
                      'relative flex items-center gap-1 px-2.5 py-2 text-xs font-medium',
                      'tracking-wide text-muted uppercase select-none',
                      meta.numeric && 'justify-end',
                    )}
                  >
                    {meta.sortKey ? (
                      <button
                        type="button"
                        onClick={() => toggleSort(meta.sortKey as RegisterSortKey)}
                        // `uppercase` is repeated here on purpose: the UA
                        // stylesheet resets `text-transform` on form controls,
                        // so inheriting from the header cell is not enough.
                        className="inline-flex items-center gap-1 rounded uppercase hover:text-text focus-visible:outline-2 focus-visible:outline-accent"
                        title={`Sort by ${meta.label}`}
                      >
                        {meta.label}
                        {isSorted ? (
                          sort.direction === 'asc' ? (
                            <ArrowUp className="size-3" />
                          ) : (
                            <ArrowDown className="size-3" />
                          )
                        ) : null}
                      </button>
                    ) : (
                      <span>{meta.label}</span>
                    )}

                    {compact ? null : (
                      <ColumnResizer
                        width={column.width}
                        onResize={(width) => setColumnWidth(column.key, width)}
                      />
                    )}
                  </div>
                );
              })}
            </div>

            {/* rows */}
            {rows.length === 0 ? (
              <div className="p-10">
                <EmptyState
                  title={
                    allRows.length === 0
                      ? 'No transactions here yet'
                      : 'Nothing matches those filters'
                  }
                  description={
                    allRows.length === 0
                      ? 'Import from Settings, or add the first one.'
                      : 'Try a shorter search or a wider date range.'
                  }
                  action={
                    allRows.length === 0 ? (
                      <Button onClick={() => openEditor(null)}>
                        <Plus />
                        New transaction
                      </Button>
                    ) : null
                  }
                />
              </div>
            ) : (
              <div style={{ height: virtualizer.getTotalSize(), position: 'relative' }}>
                {virtualizer.getVirtualItems().map((item) => {
                  const row = rows[item.index];
                  if (!row) return null;
                  return (
                    <RegisterRowView
                      key={item.key}
                      row={row}
                      index={item.index}
                      start={item.start}
                      height={item.size}
                      columns={visibleColumns}
                      template={template}
                      compact={compact}
                      selected={selected.has(row.key)}
                      hovered={hovered === row.key}
                      editingCell={editingCell?.key === row.key ? editingCell.column : null}
                      actions={rowActions}
                    />
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* --------------------------------------------------------- footer */}
        {selectedRows.length > 0 ? (
          <BulkBar rows={selectedRows} accountId={accountId} onClear={() => setSelected(new Set())} />
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border px-3 py-2 text-xs text-muted">
            <span className="tabular">
              {rows.length.toLocaleString()} of {allRows.length.toLocaleString()} rows
            </span>
            <span className="flex items-center gap-3">
              {accountId ? (
                <span className="tabular">
                  Sum of shown{' '}
                  <Money
                    minor={total}
                    commodity={ledger.commodityByCode.get(accountCommodity)}
                    className="font-medium text-text"
                  />
                </span>
              ) : null}
              {showBalance ? null : (
                <span className="text-faint">
                  Running balance needs one account sorted by date
                </span>
              )}
            </span>
          </div>
        )}
      </div>

      <TransactionEditor
        open={editorOpen}
        onOpenChange={(open) => {
          setEditorOpen(open);
          if (!open) {
            setEditorFor(null);
            setDuplicateOf(null);
          }
        }}
        transactionId={editorFor}
        duplicateOf={duplicateOf}
        defaultAccountId={accountId}
      />
    </div>
  );
}

// ---------------------------------------------------------------------------

const SPLIT_LABEL = '—Split—';

/**
 * What the "Account" column says.
 *
 * Scoped to an account, that is the counterpart's full path — the thing you
 * actually want to read. Unscoped, a two-split transaction reads
 * "source → destination" using leaf names (the full paths would truncate to
 * nothing in a 200px column and are on the `title` instead). Anything with more
 * legs has no single other side, so it says so.
 */
function otherAccountLabel(row: RegisterRow, fullNames: ReadonlyMap<string, string>): string {
  if (row.other_account_ids.length === 0) return '';
  if (row.split_count > 2) return SPLIT_LABEL;

  if (row.account_id !== null) {
    return fullNames.get(row.other_account_ids[0] as string) ?? '';
  }

  const leaf = (id: string): string => {
    const path = fullNames.get(id) ?? '';
    return path.slice(path.lastIndexOf(':') + 1);
  };
  const [from, to] = row.other_account_ids;
  if (!from) return '';
  if (!to) return leaf(from);
  return `${leaf(from)} → ${leaf(to)}`;
}

/** Full paths for the column's tooltip, where truncation cannot hide them. */
function otherAccountTitle(row: RegisterRow, fullNames: ReadonlyMap<string, string>): string {
  return row.other_account_ids.map((id) => fullNames.get(id) ?? '').join('  →  ');
}

export interface RowActionHandlers {
  select(row: RegisterRow, event: React.MouseEvent): void;
  open(row: RegisterRow): void;
  duplicate(row: RegisterRow): void;
  remove(row: RegisterRow): void;
  cycleReconcile(row: RegisterRow): void;
  editCell(row: RegisterRow, column: ColumnKey): void;
  commitCell(row: RegisterRow, column: ColumnKey, value: string): void;
  cancelCell(): void;
  hover(key: string | null): void;
}

interface RegisterRowViewProps {
  row: RegisterRow;
  index: number;
  start: number;
  height: number;
  columns: readonly ColumnConfig[];
  template: string;
  compact: boolean;
  selected: boolean;
  hovered: boolean;
  editingCell: ColumnKey | null;
  actions: RowActionHandlers;
}

const RegisterRowView = memo(function RegisterRowView({
  row,
  index,
  start,
  height,
  columns,
  template,
  compact,
  selected,
  hovered,
  editingCell,
  actions,
}: RegisterRowViewProps) {
  const ledger = useLedger();

  const style = useMemo<CSSProperties>(
    () => ({
      position: 'absolute',
      top: 0,
      left: 0,
      width: '100%',
      height,
      transform: `translateY(${start}px)`,
      gridTemplateColumns: template,
    }),
    [height, start, template],
  );
  const commodity = ledger.commodityByCode.get(row.amount_commodity);
  const other = otherAccountLabel(row, ledger.fullNames);
  const payee = row.payee_id ? (ledger.payeeById.get(row.payee_id)?.name ?? '') : '';

  const cellContent = (key: ColumnKey): React.ReactNode => {
    switch (key) {
      case 'date':
        return (
          <span className={cn('tabular text-muted', compact && 'text-xs leading-tight')}>
            {formatDate(row.date)}
          </span>
        );
      case 'description':
        return (
          <span className="truncate text-text">
            {row.description}
            {compact && other ? (
              <span className="block truncate text-xs text-faint">{other}</span>
            ) : null}
          </span>
        );
      case 'payee':
        return <span className="truncate text-muted">{payee}</span>;
      case 'other':
        return (
          <span
            title={otherAccountTitle(row, ledger.fullNames)}
            className={cn('truncate', other === SPLIT_LABEL ? 'text-faint italic' : 'text-muted')}
          >
            {other}
          </span>
        );
      case 'memo':
        return <span className="truncate text-muted">{row.memo ?? ''}</span>;
      case 'reconcile':
        return (
          <button
            type="button"
            title={RECONCILE_LABELS[row.reconcile_state]}
            aria-label={RECONCILE_LABELS[row.reconcile_state]}
            onClick={(e) => {
              e.stopPropagation();
              actions.cycleReconcile(row);
            }}
            className={cn(
              'size-5 rounded text-[0.6875rem] font-semibold uppercase',
              'transition-colors hover:bg-surface-2',
              row.reconcile_state === 'y' && 'text-positive',
              row.reconcile_state === 'c' && 'text-accent',
              row.reconcile_state === 'f' && 'text-warning',
              row.reconcile_state === 'n' && 'text-faint',
            )}
          >
            {row.reconcile_state}
          </button>
        );
      case 'amount':
        // Scoped, the sign is the account's own direction and colour means
        // something. Unscoped the figure is a magnitude, so colouring it green
        // would claim every transaction was income.
        return (
          <Money
            minor={row.amount_minor}
            commodity={commodity}
            tone={row.account_id === null ? 'off' : 'semantic'}
            dimZero={false}
          />
        );
      case 'balance':
        return row.running_minor === null ? null : (
          <Money minor={row.running_minor} commodity={commodity} className="text-muted" />
        );
    }
  };

  const editable = (key: ColumnKey): boolean =>
    !compact && (key === 'description' || key === 'date' || (key === 'memo' && row.split_id !== null));

  return (
    <div
      role="row"
      aria-rowindex={index + 1}
      aria-selected={selected}
      tabIndex={0}
      onPointerEnter={() => actions.hover(row.key)}
      onPointerLeave={() => actions.hover(null)}
      onClick={(e) => {
        if (compact) actions.open(row);
        else actions.select(row, e);
      }}
      onDoubleClick={() => {
        if (compact) return;
        actions.open(row);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          actions.open(row);
        }
      }}
      style={style}
      className={cn(
        'grid cursor-default items-center border-b border-border/60 text-sm',
        // Shift-clicking a range would otherwise drag-select the text of every
        // row it passed over.
        'select-none',
        'transition-colors hover:bg-surface-2/60 focus-visible:bg-surface-2',
        selected && 'bg-accent-soft/60 hover:bg-accent-soft/70',
        compact && 'py-1',
      )}
    >
      {columns.map((column) => {
        const meta = COLUMN_META[column.key];
        const isEditing = editingCell === column.key;

        return (
          <div
            key={column.key}
            role="gridcell"
            onDoubleClick={(e) => {
              if (!editable(column.key)) return;
              e.stopPropagation();
              actions.editCell(row, column.key);
            }}
            className={cn(
              'flex min-w-0 items-center px-2.5',
              meta.numeric && 'justify-end',
              compact && 'items-start',
            )}
          >
            {isEditing ? (
              <InlineEditor
                column={column.key}
                initial={
                  column.key === 'date'
                    ? row.date
                    : column.key === 'memo'
                      ? (row.memo ?? '')
                      : row.description
                }
                onCommit={(value) => actions.commitCell(row, column.key, value)}
                onCancel={actions.cancelCell}
              />
            ) : column.key === 'description' && !compact ? (
              <span className="flex min-w-0 flex-1 items-center gap-2">
                {cellContent(column.key)}
                {row.split_count > 2 ? (
                  <Badge className="shrink-0 text-[0.625rem]">{row.split_count}</Badge>
                ) : null}
                {/* Mounted only under the pointer — see `hovered` in Register. */}
                {hovered ? (
                  <RowActions
                    onOpen={() => actions.open(row)}
                    onDuplicate={() => actions.duplicate(row)}
                    onDelete={() => actions.remove(row)}
                  />
                ) : (
                  <span className="ml-auto size-5 shrink-0" aria-hidden />
                )}
              </span>
            ) : (
              cellContent(column.key)
            )}
          </div>
        );
      })}
    </div>
  );
});

function InlineEditor({
  column,
  initial,
  onCommit,
  onCancel,
}: {
  column: ColumnKey;
  initial: string;
  onCommit(value: string): void;
  onCancel(): void;
}) {
  const [value, setValue] = useState(initial);

  return (
    <input
      autoFocus
      type={column === 'date' ? 'date' : 'text'}
      value={value}
      onChange={(e) => setValue(e.target.value)}
      onClick={(e) => e.stopPropagation()}
      onBlur={() => onCommit(value)}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter') onCommit(value);
        if (e.key === 'Escape') onCancel();
      }}
      className={cn(
        'h-6 w-full min-w-0 rounded border border-accent bg-surface px-1.5 text-sm text-text',
        'outline-none',
      )}
    />
  );
}

function RowActions({
  onOpen,
  onDuplicate,
  onDelete,
}: {
  onOpen(): void;
  onDuplicate(): void;
  onDelete(): void;
}) {
  return (
    <Menu>
      <MenuTrigger asChild>
        <button
          type="button"
          aria-label="Row actions"
          onClick={(e) => e.stopPropagation()}
          className={cn(
            'ml-auto flex size-5 shrink-0 items-center justify-center rounded',
            'text-muted transition-colors hover:bg-surface-2 hover:text-text',
            'focus-visible:outline-2 focus-visible:outline-accent',
          )}
        >
          <Pencil className="size-3" />
        </button>
      </MenuTrigger>
      <MenuContent>
        <MenuItem onSelect={onOpen}>
          <Pencil />
          Edit
        </MenuItem>
        <MenuItem onSelect={onDuplicate}>
          <Copy />
          Duplicate
        </MenuItem>
        <MenuSeparator />
        <MenuItem tone="danger" onSelect={onDelete}>
          <Trash2 />
          Delete
        </MenuItem>
      </MenuContent>
    </Menu>
  );
}

function ColumnResizer({
  width,
  onResize,
}: {
  width: number;
  onResize(width: number): void;
}) {
  const start = useRef<{ x: number; width: number } | null>(null);

  return (
    <span
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize column"
      onPointerDown={(e) => {
        e.preventDefault();
        e.stopPropagation();
        start.current = { x: e.clientX, width };
        (e.target as HTMLElement).setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        if (!start.current) return;
        onResize(start.current.width + (e.clientX - start.current.x));
      }}
      onPointerUp={(e) => {
        start.current = null;
        (e.target as HTMLElement).releasePointerCapture(e.pointerId);
      }}
      className="absolute top-0 right-0 h-full w-1.5 cursor-col-resize hover:bg-accent/40"
    />
  );
}

/**
 * Budgets: the grid, and what actually happened against it.
 *
 * The component renders; `domain/budget.ts` decides. Every figure on this
 * screen — roll-ups, rollover carry, variance, burn-down — comes from a pure
 * function tested without a DOM, so a wrong number here is a wrong number
 * there, and there is a test that says so.
 */

import { useCallback, useMemo, useState } from 'react';
import {
  ArrowRightLeft,
  ChevronLeft,
  ChevronRight,
  PiggyBank,
  Plus,
  Sparkles,
  Undo2,
  Wand2,
} from 'lucide-react';

import { today } from '@/domain/dates';
import {
  actualsByPeriod,
  amountsFromRows,
  applyPercentChange,
  applyReallocation,
  budgetPeriods,
  buildBudgetGrid,
  burnDown,
  copyFromActuals,
  copyPeriod,
  currentPeriod,
  fillDown,
  flattenBudgetLines,
  rolloverFromRows,
  starterBudget,
  trailingAverages,
  type BudgetLine,
  type BudgetPeriodSpan,
} from '@/domain/budget';
import type { Budget, BudgetPeriod, Minor } from '@/domain/types';
import { AmountInput } from '@/features/transactions/AmountInput';
import { usePlanning } from '@/features/planning/PlanningContext';
import {
  createBudget,
  reallocateBudget,
  saveBudgetAmounts,
  setBudgetRollover,
} from '@/features/planning/writes';
import {
  Badge,
  Button,
  Card,
  CardBody,
  CardHeader,
  Checkbox,
  Combobox,
  Dialog,
  DialogContent,
  EmptyState,
  Input,
  Money,
  PageHeader,
  Segmented,
  Select,
  Stat,
  useToast,
  cn,
} from '@/ui';

const PERIOD_OPTIONS = [
  { value: 'monthly', label: 'Monthly' },
  { value: 'quarterly', label: 'Quarterly' },
  { value: 'yearly', label: 'Yearly' },
  { value: 'custom', label: 'Custom span' },
];

export function BudgetsPage() {
  const planning = usePlanning();
  const toast = useToast();
  const { ledger } = planning;

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [view, setView] = useState<'plan' | 'actual'>('plan');
  const [periodIndex, setPeriodIndex] = useState(0);
  const [creating, setCreating] = useState(false);
  const [reallocating, setReallocating] = useState(false);
  const [busy, setBusy] = useState(false);

  const budget: Budget | null =
    planning.budgets.find((b) => b.id === selectedId) ?? planning.budgets[0] ?? null;

  const periods = useMemo(
    () => (budget ? budgetPeriods(budget) : []),
    [budget],
  );

  const rowsForBudget = useMemo(
    () => planning.budgetAmounts.filter((r) => r.budget_id === budget?.id),
    [planning.budgetAmounts, budget?.id],
  );

  const amounts = useMemo(
    () => amountsFromRows(rowsForBudget, periods.length),
    [rowsForBudget, periods.length],
  );
  const rollover = useMemo(() => rolloverFromRows(rowsForBudget), [rowsForBudget]);

  const actuals = useMemo(
    () => actualsByPeriod(planning.rows, periods, planning.amountOf),
    [planning.rows, periods, planning.amountOf],
  );

  const grid = useMemo(
    () =>
      buildBudgetGrid({
        accounts: ledger.accounts,
        periods,
        amounts,
        actuals,
        rollover,
      }),
    [ledger.accounts, periods, amounts, actuals, rollover],
  );

  const lines = useMemo(() => flattenBudgetLines(grid.lines), [grid.lines]);

  // Snap to the period the user is actually in the first time a budget loads.
  const activeIndex = useMemo(() => {
    if (periods.length === 0) return 0;
    if (periodIndex > 0 && periodIndex < periods.length) return periodIndex;
    return currentPeriod(periods, ledger.asOf)?.index ?? 0;
  }, [periods, periodIndex, ledger.asOf]);

  const period = periods[activeIndex];

  const write = useCallback(
    async (next: Map<string, Minor[]>, message: string) => {
      if (!budget) return;
      setBusy(true);
      try {
        const changed = await saveBudgetAmounts(budget.id, next, rowsForBudget, rollover);
        toast.toast({
          title: message,
          description: `${changed} cell${changed === 1 ? '' : 's'} updated.`,
          tone: 'success',
        });
      } catch (err) {
        toast.error('Could not save the budget', err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(false);
      }
    },
    [budget, rowsForBudget, rollover, toast],
  );

  if (!planning.ready) {
    return (
      <>
        <PageHeader title="Budgets" description="What you plan to spend, period by period." />
        <p className="text-sm text-muted">Loading…</p>
      </>
    );
  }

  if (!budget) {
    return (
      <>
        <PageHeader
          title="Budgets"
          description="What you plan to spend, period by period."
          actions={
            <Button onClick={() => setCreating(true)}>
              <Plus />
              New budget
            </Button>
          }
        />
        <EmptyState
          icon={<PiggyBank />}
          title="No budget yet"
          description="Start from what the last twelve months actually cost, then edit it — a budget built from real figures is one you might keep."
          action={
            <Button onClick={() => setCreating(true)}>
              <Sparkles />
              Build one from my actuals
            </Button>
          }
        />
        <NewBudgetDialog open={creating} onOpenChange={setCreating} onCreated={setSelectedId} />
      </>
    );
  }

  return (
    <>
      <PageHeader
        title="Budgets"
        description="Categories down, periods across. Figures are converted at today's rate so periods are comparable."
        actions={
          <div className="flex items-center gap-2">
            <Button variant="secondary" onClick={() => setReallocating(true)}>
              <ArrowRightLeft />
              Reallocate
            </Button>
            <Button onClick={() => setCreating(true)}>
              <Plus />
              New budget
            </Button>
          </div>
        }
      />

      <div className="mb-4 flex flex-wrap items-center gap-3">
        {planning.budgets.length > 1 ? (
          <Select
            aria-label="Budget"
            value={budget.id}
            onValueChange={setSelectedId}
            options={planning.budgets.map((b) => ({ value: b.id, label: b.name }))}
            className="min-w-48"
          />
        ) : (
          <span className="text-sm font-medium text-text">{budget.name}</span>
        )}

        <Segmented<'plan' | 'actual'>
          ariaLabel="Budget view"
          value={view}
          onChange={setView}
          options={[
            { value: 'plan', label: 'Plan' },
            { value: 'actual', label: 'Budget vs actual' },
          ]}
        />

        <div className="ml-auto flex items-center gap-1">
          <Button
            size="sm"
            variant="ghost"
            aria-label="Previous period"
            disabled={activeIndex === 0}
            onClick={() => setPeriodIndex(Math.max(0, activeIndex - 1))}
          >
            <ChevronLeft />
          </Button>
          <span className="tabular min-w-24 text-center text-sm font-medium">{period?.label}</span>
          <Button
            size="sm"
            variant="ghost"
            aria-label="Next period"
            disabled={activeIndex >= periods.length - 1}
            onClick={() => setPeriodIndex(Math.min(periods.length - 1, activeIndex + 1))}
          >
            <ChevronRight />
          </Button>
        </div>
      </div>

      {view === 'plan' ? (
        <PlanView
          budget={budget}
          periods={periods}
          lines={lines}
          grid={grid}
          amounts={amounts}
          rollover={rollover}
          busy={busy}
          onWrite={write}
          onToggleRollover={async (accountId, next) => {
            await setBudgetRollover(budget.id, accountId, next, rowsForBudget, periods.length);
          }}
        />
      ) : period ? (
        <ActualView period={period} lines={lines} grid={grid} index={activeIndex} />
      ) : null}

      <AuditTrail budgetId={budget.id} />

      <NewBudgetDialog open={creating} onOpenChange={setCreating} onCreated={setSelectedId} />
      <ReallocateDialog
        open={reallocating}
        onOpenChange={setReallocating}
        budget={budget}
        lines={lines}
        periodIndex={activeIndex}
        periodCount={periods.length}
        periodLabel={period?.label ?? ''}
        amounts={amounts}
        rollover={rollover}
      />
    </>
  );
}

// ---------------------------------------------------------------------------
// Plan view — the editable grid
// ---------------------------------------------------------------------------

interface PlanViewProps {
  budget: Budget;
  periods: BudgetPeriodSpan[];
  lines: BudgetLine[];
  grid: ReturnType<typeof buildBudgetGrid>;
  amounts: Map<string, Minor[]>;
  rollover: Set<string>;
  busy: boolean;
  onWrite(next: Map<string, Minor[]>, message: string): Promise<void>;
  onToggleRollover(accountId: string, next: boolean): Promise<void>;
}

function PlanView({
  budget,
  periods,
  lines,
  grid,
  amounts,
  rollover,
  busy,
  onWrite,
  onToggleRollover,
}: PlanViewProps) {
  const planning = usePlanning();
  const [column, setColumn] = useState(0);
  const [percent, setPercent] = useState('10');
  const unit = planning.ledger.base;

  const averages = useMemo(
    () => trailingAverages(planning.rows, planning.completeMonths, planning.amountOf),
    [planning.rows, planning.completeMonths, planning.amountOf],
  );

  const setCell = (accountId: string, index: number, value: Minor): void => {
    const next = new Map(amounts);
    const series = [...(next.get(accountId) ?? new Array<Minor>(periods.length).fill(0))];
    while (series.length < periods.length) series.push(0);
    series[index] = value;
    next.set(accountId, series);
    void onWrite(next, 'Budget updated');
  };

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader
          title="Populate"
          description="Bulk edits apply to every category. Each writes straight through — the grid has no unsaved state to lose."
        />
        <CardBody className="flex flex-wrap items-end gap-3">
          <Select
            label="Source period"
            value={String(column)}
            onValueChange={(v) => setColumn(Number(v))}
            options={periods.map((p) => ({ value: String(p.index), label: p.label }))}
            className="min-w-40"
          />
          <Button
            variant="secondary"
            disabled={busy || column === 0}
            onClick={() => void onWrite(copyPeriod(amounts, periods.length, column - 1, column), 'Copied from the previous period')}
          >
            Copy previous
          </Button>
          <Button
            variant="secondary"
            disabled={busy}
            onClick={() => void onWrite(fillDown(amounts, periods.length, column), 'Filled down')}
          >
            Fill down
          </Button>
          <Button
            variant="secondary"
            disabled={busy}
            onClick={() =>
              void onWrite(
                copyFromActuals(amounts, periods.length, averages),
                'Set from the last 12 complete months',
              )
            }
          >
            <Wand2 />
            From actuals
          </Button>
          <div className="flex items-end gap-2">
            <Input
              label="Change by"
              numeric
              value={percent}
              onChange={(e) => setPercent(e.target.value)}
              className="w-24"
              hint="%"
            />
            <Button
              variant="secondary"
              disabled={busy || !Number.isFinite(Number(percent))}
              onClick={() =>
                void onWrite(
                  applyPercentChange(amounts, periods.length, Number(percent)),
                  `Adjusted by ${percent}%`,
                )
              }
            >
              Apply
            </Button>
          </div>
        </CardBody>
      </Card>

      <div className="overflow-x-auto rounded-[calc(var(--radius-card)+2px)] border border-border bg-surface">
        <table className="w-full min-w-[42rem] text-sm">
          <thead>
            <tr className="border-b border-border text-left">
              <th scope="col" className="sticky left-0 z-10 bg-surface px-3 py-2 font-medium text-muted">
                Category
              </th>
              <th scope="col" className="px-2 py-2 text-center font-medium text-muted">
                Roll over
              </th>
              {periods.map((p) => (
                <th key={p.index} scope="col" className="px-3 py-2 text-right font-medium text-muted">
                  {p.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {lines.map((line) => {
              const parent = line.children.length > 0;
              return (
                <tr key={line.account_id} className="border-b border-border last:border-b-0">
                  <th
                    scope="row"
                    className={cn(
                      'sticky left-0 z-10 bg-surface px-3 py-1.5 text-left font-normal',
                      parent && 'font-medium',
                    )}
                    style={{ paddingLeft: `${0.75 + line.depth * 1}rem` }}
                  >
                    {line.name}
                  </th>
                  <td className="px-2 py-1.5 text-center">
                    <Checkbox
                      label=""
                      aria-label={`Roll over unspent ${line.name}`}
                      checked={rollover.has(line.account_id)}
                      onChange={(e) => void onToggleRollover(line.account_id, e.target.checked)}
                    />
                  </td>
                  {periods.map((p) => (
                    <td key={p.index} className="px-1.5 py-1">
                      {parent ? (
                        <div className="px-2 py-1 text-right">
                          <Money minor={line.budgeted[p.index] ?? 0} commodity={unit} />
                        </div>
                      ) : (
                        <AmountInput
                          value={line.own[p.index] ?? 0}
                          commodity={unit}
                          onChange={(minor) => setCell(line.account_id, p.index, minor)}
                          className="text-right"
                        />
                      )}
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
          <tfoot>
            <tr className="border-t border-border-strong">
              <th scope="row" className="sticky left-0 z-10 bg-surface px-3 py-2 text-left">
                Total
              </th>
              <td />
              {periods.map((p) => (
                <td key={p.index} className="px-3 py-2 text-right font-medium">
                  <Money minor={grid.budgeted[p.index] ?? 0} commodity={unit} dimZero={false} />
                </td>
              ))}
            </tr>
          </tfoot>
        </table>
      </div>
      <p className="text-xs text-faint">
        Parent rows show the total of their children and are not editable — budget the leaves.
        {budget.period === 'custom' ? ' A custom budget is one span, so it has one column.' : ''}
      </p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Budget vs actual
// ---------------------------------------------------------------------------

function ActualView({
  period,
  lines,
  grid,
  index,
}: {
  period: BudgetPeriodSpan;
  lines: BudgetLine[];
  grid: ReturnType<typeof buildBudgetGrid>;
  index: number;
}) {
  const planning = usePlanning();
  const unit = planning.ledger.base;
  const burn = burnDown(
    period,
    grid.available[index] ?? 0,
    grid.actual[index] ?? 0,
    planning.ledger.asOf,
  );

  return (
    <div className="space-y-4">
      <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label="Budgeted" value={<Money minor={burn.available} commodity={unit} dimZero={false} />} />
        <Stat label="Spent" value={<Money minor={burn.actual} commodity={unit} dimZero={false} />} />
        <Stat
          label={burn.remaining >= 0 ? 'Left' : 'Over budget'}
          tone={burn.remaining >= 0 ? 'positive' : 'negative'}
          value={<Money minor={Math.abs(burn.remaining)} commodity={unit} dimZero={false} />}
          hint={
            burn.dailyAllowance !== null
              ? `${(burn.dailyAllowance / unit.fraction).toFixed(2)} ${unit.code} a day for the remaining ${burn.daysRemaining}`
              : burn.remaining < 0
                ? 'No daily allowance can fix a budget already spent.'
                : 'The period is over.'
          }
        />
        <Stat
          label="Pace"
          tone={burn.pace > 0 ? 'negative' : 'default'}
          value={
            <span className="text-base">
              {burn.pace > 0 ? 'Ahead of pace' : burn.pace < 0 ? 'Behind pace' : 'On pace'}
            </span>
          }
          hint={`Day ${burn.daysElapsed} of ${burn.daysTotal}. A straight line through the period reaches ${(burn.expected / unit.fraction).toFixed(2)}.`}
        />
      </div>

      <div className="overflow-x-auto rounded-[calc(var(--radius-card)+2px)] border border-border bg-surface">
        <table className="w-full min-w-[36rem] text-sm">
          <thead>
            <tr className="border-b border-border text-left">
              <th scope="col" className="px-3 py-2 font-medium text-muted">Category</th>
              <th scope="col" className="px-3 py-2 text-right font-medium text-muted">Budgeted</th>
              <th scope="col" className="px-3 py-2 text-right font-medium text-muted">Carried</th>
              <th scope="col" className="px-3 py-2 text-right font-medium text-muted">Actual</th>
              <th scope="col" className="px-3 py-2 text-right font-medium text-muted">Variance</th>
              <th scope="col" className="px-3 py-2 text-right font-medium text-muted">Used</th>
            </tr>
          </thead>
          <tbody>
            {lines.map((line) => {
              const variance = line.variance[index] ?? 0;
              const used = line.used[index] ?? null;
              const over = variance < 0;
              const carried = line.carried[index] ?? 0;
              return (
                <tr key={line.account_id} className="border-b border-border last:border-b-0">
                  <th
                    scope="row"
                    className={cn(
                      'px-3 py-1.5 text-left font-normal',
                      line.children.length > 0 && 'font-medium',
                    )}
                    style={{ paddingLeft: `${0.75 + line.depth * 1}rem` }}
                  >
                    {line.name}
                    {line.rollover ? (
                      <Badge tone="neutral" className="ml-2 text-[0.625rem]">
                        rolls over
                      </Badge>
                    ) : null}
                  </th>
                  <td className="px-3 py-1.5 text-right">
                    <Money minor={line.budgeted[index] ?? 0} commodity={unit} />
                  </td>
                  <td className="px-3 py-1.5 text-right">
                    {carried === 0 ? (
                      <span className="text-faint">—</span>
                    ) : (
                      // Carried money is not newly budgeted money; it is marked
                      // as brought forward rather than folded into the column.
                      <span className="text-muted italic">
                        <Money minor={carried} commodity={unit} signDisplay="always" tone="off" />
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-1.5 text-right">
                    <Money minor={line.actual[index] ?? 0} commodity={unit} />
                  </td>
                  <td className={cn('px-3 py-1.5 text-right', over && 'text-negative')}>
                    {/* Never colour alone: the word says it too. */}
                    <Money minor={Math.abs(variance)} commodity={unit} />
                    <span className="ml-1.5 text-xs">{over ? 'over' : variance > 0 ? 'left' : ''}</span>
                  </td>
                  <td className="px-3 py-1.5 text-right">
                    {used === null ? (
                      <span className="text-faint">—</span>
                    ) : (
                      <UsedBar share={used} />
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** A share bar that also states the number, so colour is never the only signal. */
function UsedBar({ share }: { share: number }) {
  const pct = Math.round(share * 100);
  const over = share > 1;
  return (
    <span className="inline-flex items-center justify-end gap-2">
      <span
        aria-hidden
        className="h-1.5 w-16 overflow-hidden rounded-full bg-surface-2"
      >
        <span
          className={cn('block h-full rounded-full', over ? 'bg-negative' : 'bg-accent')}
          style={{ width: `${Math.min(Math.abs(pct), 100)}%` }}
        />
      </span>
      <span className={cn('tabular w-11 text-right text-xs', over && 'text-negative')}>{pct}%</span>
    </span>
  );
}

// ---------------------------------------------------------------------------
// Audit trail
// ---------------------------------------------------------------------------

function AuditTrail({ budgetId }: { budgetId: string }) {
  const planning = usePlanning();
  const toast = useToast();
  const entries = planning.transfers
    .filter((t) => t.budget_id === budgetId)
    .sort((a, b) => (a.id < b.id ? 1 : -1))
    .slice(0, 8);

  if (entries.length === 0) return null;

  const nameOf = (id: string | null): string =>
    id ? (planning.ledger.accountById.get(id)?.name ?? 'Unknown') : 'unallocated';

  return (
    <Card className="mt-6">
      <CardHeader
        title="Reallocations"
        description="Every mid-period move, kept so a budget that changed shape can explain itself."
      />
      <CardBody className="space-y-1.5">
        {entries.map((entry) => (
          <div key={entry.id} className="flex flex-wrap items-center gap-2 text-sm">
            <span className="tabular text-muted">Period {Number(entry.period) + 1}</span>
            <span>
              {nameOf(entry.from_id)} → {nameOf(entry.to_id)}
            </span>
            <Money minor={entry.amount_minor} commodity={planning.ledger.base} />
            {entry.note ? <span className="text-muted">“{entry.note}”</span> : null}
            {entry.reverted_at ? (
              <Badge tone="neutral">undone</Badge>
            ) : (
              <Button
                size="sm"
                variant="ghost"
                onClick={async () => {
                  const { revertTransfer } = await import('@/features/planning/writes');
                  await revertTransfer(entry, planning.allocations, planning.budgetAmounts);
                  toast.toast({ title: 'Reallocation undone', tone: 'success' });
                }}
              >
                <Undo2 />
                Undo
              </Button>
            )}
          </div>
        ))}
      </CardBody>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Dialogs
// ---------------------------------------------------------------------------

function NewBudgetDialog({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean;
  onOpenChange(open: boolean): void;
  onCreated(id: string): void;
}) {
  const planning = usePlanning();
  const toast = useToast();
  const [name, setName] = useState('Budget');
  const [period, setPeriod] = useState<BudgetPeriod>('monthly');
  const [start, setStart] = useState(() => `${today().slice(0, 7)}-01`);
  const [count, setCount] = useState('12');
  const [seed, setSeed] = useState(true);
  const [busy, setBusy] = useState(false);

  const proposal = useMemo(
    () =>
      starterBudget(
        planning.rows,
        planning.ledger.accounts,
        planning.completeMonths,
        planning.amountOf,
        { minimum: 500 },
      ),
    [planning.rows, planning.ledger.accounts, planning.completeMonths, planning.amountOf],
  );

  const total = proposal.reduce((sum, line) => sum + line.monthly, 0);

  const submit = async (): Promise<void> => {
    setBusy(true);
    try {
      const id = await createBudget(
        {
          name: name.trim() || 'Budget',
          period,
          start_date: start,
          num_periods: Math.max(1, Number(count) || 1),
          currency: planning.ledger.base.code,
        },
        seed ? new Map(proposal.map((l) => [l.account_id, l.monthly])) : new Map(),
      );
      onCreated(id);
      onOpenChange(false);
      toast.toast({
        title: 'Budget created',
        description: seed
          ? `Seeded from the last ${planning.completeMonths.length} complete months of actuals.`
          : 'Empty — fill in the grid.',
        tone: 'success',
      });
    } catch (err) {
      toast.error('Could not create the budget', err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="New budget" description="Name it, choose the shape, and decide where the numbers come from.">
        <div className="space-y-4">
          <Input label="Name" value={name} onChange={(e) => setName(e.target.value)} />
          <div className="grid gap-3 sm:grid-cols-3">
            <Select
              label="Period"
              value={period}
              onValueChange={(v) => setPeriod(v as BudgetPeriod)}
              options={PERIOD_OPTIONS}
            />
            <Input label="Starts" type="date" value={start} onChange={(e) => setStart(e.target.value)} />
            <Input
              label={period === 'custom' ? 'Length (months)' : 'Periods'}
              numeric
              value={count}
              onChange={(e) => setCount(e.target.value)}
            />
          </div>

          <div className="rounded-[var(--radius-card)] border border-border bg-surface-2 p-3">
            <Checkbox
              label={`Start from the last ${planning.completeMonths.length} complete months of actuals`}
              checked={seed}
              onChange={(e) => setSeed(e.target.checked)}
            />
            {seed ? (
              <ul className="mt-3 space-y-1 text-sm">
                {proposal.slice(0, 8).map((line) => (
                  <li key={line.account_id} className="flex items-center justify-between gap-4">
                    <span className="truncate text-muted">{line.name}</span>
                    <Money minor={line.monthly} commodity={planning.ledger.base} />
                  </li>
                ))}
                {proposal.length > 8 ? (
                  <li className="text-xs text-faint">and {proposal.length - 8} more…</li>
                ) : null}
                <li className="flex items-center justify-between gap-4 border-t border-border pt-1.5 font-medium">
                  <span>Total per month</span>
                  <Money minor={total} commodity={planning.ledger.base} dimZero={false} />
                </li>
              </ul>
            ) : null}
          </div>

          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button onClick={() => void submit()} disabled={busy}>
              Create budget
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function ReallocateDialog({
  open,
  onOpenChange,
  budget,
  lines,
  periodIndex,
  periodCount,
  periodLabel,
  amounts,
  rollover,
}: {
  open: boolean;
  onOpenChange(open: boolean): void;
  budget: Budget;
  lines: BudgetLine[];
  periodIndex: number;
  periodCount: number;
  periodLabel: string;
  amounts: Map<string, Minor[]>;
  rollover: Set<string>;
}) {
  const planning = usePlanning();
  const toast = useToast();
  const [from, setFrom] = useState<string | null>(null);
  const [to, setTo] = useState<string | null>(null);
  const [amount, setAmount] = useState<Minor>(0);
  const [note, setNote] = useState('');

  const leaves = lines.filter((l) => l.children.length === 0);
  const items = leaves.map((l) => ({ value: l.account_id, label: l.name, detail: l.path }));

  const submit = async (): Promise<void> => {
    if (!from || !to || amount <= 0) return;
    const move = {
      from_account_id: from,
      to_account_id: to,
      period_index: periodIndex,
      amount_minor: amount,
    };
    try {
      await reallocateBudget(
        budget.id,
        move,
        applyReallocation(amounts, periodCount, move),
        planning.budgetAmounts,
        rollover,
        note.trim() || undefined,
      );
      onOpenChange(false);
      setAmount(0);
      setNote('');
      toast.toast({ title: 'Budget reallocated', description: 'Recorded in the trail below.', tone: 'success' });
    } catch (err) {
      toast.error('Could not reallocate', err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title={`Reallocate within ${periodLabel}`}
        description="The period total does not change — this moves budget between categories, and the move is recorded."
      >
        <div className="space-y-4">
          <Combobox label="From" items={items} value={from} onChange={setFrom} placeholder="Category to take from" />
          <Combobox label="To" items={items} value={to} onChange={setTo} placeholder="Category to give to" />
          <AmountInput
            label="Amount"
            value={amount}
            onChange={setAmount}
            commodity={planning.ledger.base}
          />
          <Input label="Note" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Why?" />
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button onClick={() => void submit()} disabled={!from || !to || amount <= 0 || from === to}>
              Move it
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export default BudgetsPage;

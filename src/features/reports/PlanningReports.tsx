/**
 * The two planning reports: recurring spend, and the forecast.
 *
 * Both are about things that have not happened yet, which is why both are
 * unusually loud about how sure they are. The recurring report shows the
 * confidence and the evidence behind every row; the forecast draws what is
 * scheduled as a solid line and what is extrapolated as a dashed one inside a
 * band, and says in words what the band means.
 *
 * These sit outside `ReportProvider`'s filtered row set for one part of their
 * input — scheduled transactions and account balances come from the planning
 * context — but every historical figure obeys the same filter and the same
 * currency mode as every other report.
 */

import { useCallback, useMemo, useState } from 'react';
import {
  Area,
  ComposedChart,
  CartesianGrid,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { BellOff, Info, RotateCcw } from 'lucide-react';

import { formatDate, formatMonth, formatMonthShort, monthOf, today } from '@/domain/dates';
import { expandRecurrence, parseRRule } from '@/domain/recurrence';
import {
  CADENCE_LABELS,
  annualTotal,
  detectRecurring,
  exportAmount,
  forecastBalances,
  forecastHorizon,
  forecastMonths,
  trailingAverages,
  type ExportTable,
  type ForecastRun,
  type HistoryRow,
  type RecurringCandidate,
  type ScheduledMovement,
} from '@/domain/reports';
import { isLiquidAssetType } from '@/domain/accounts';
import { usePlanning } from '@/features/planning/PlanningContext';
import { PREF_KEYS, useUiPref } from '@/ui/prefs';
import { Badge, Button, Card, CardBody, CardHeader, Money, Segmented, cn } from '@/ui';
import {
  AXIS_PROPS,
  ChartEmpty,
  ChartTooltip,
  compactNumber,
  major,
  seriesColor,
} from '@/ui/charts';
import { useReports } from './ReportContext';
import { DataTable } from './PositionReports';
import { NoRows, ReportShell, ReportStat } from './ReportShell';

// ---------------------------------------------------------------------------
// Recurring spend
// ---------------------------------------------------------------------------

export function RecurringSpendReport() {
  const state = useReports();
  const { rows, amountOf, unit } = state;
  const [dismissed, setDismissed] = useUiPref<string[]>(PREF_KEYS.dismissedRecurring, []);

  const { candidates, dismissedCount } = useMemo(
    () => detectRecurring(rows, amountOf, { dismissed, today: today() }),
    [rows, amountOf, dismissed],
  );

  const dismiss = useCallback(
    (key: string) => setDismissed([...new Set([...dismissed, key])]),
    [dismissed, setDismissed],
  );
  const restoreAll = useCallback(() => setDismissed([]), [setDismissed]);

  const yearly = annualTotal(candidates);
  const overdue = candidates.filter((c) => c.overdue);

  const buildExport = (): ExportTable => ({
    name: 'Recurring spend',
    columns: [
      'Payee',
      'Category',
      'Cadence',
      'Charges',
      'Average',
      'Annual cost',
      'Last seen',
      'Next expected',
      'Confidence',
      'Easy to overlook',
    ],
    rows: candidates.map((c) => [
      c.label,
      c.account_name,
      CADENCE_LABELS[c.cadence],
      c.count,
      exportAmount(c.averageAmount, unit),
      exportAmount(c.annualised, unit),
      c.lastSeen,
      c.nextExpected,
      c.confidence.toFixed(2),
      c.overlook.toFixed(2),
    ]),
  });

  return (
    <ReportShell
      title="Recurring spend"
      description="Charges that repeat on a regular interval for a stable amount — the subscriptions it is easy to stop noticing."
      buildExport={buildExport}
      controls={
        dismissedCount > 0 ? (
          <Button size="sm" variant="ghost" onClick={restoreAll}>
            <RotateCcw aria-hidden />
            Restore {dismissedCount} dismissed
          </Button>
        ) : null
      }
    >
      {candidates.length === 0 ? (
        <NoRows what="recurring charges" />
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-3">
            <ReportStat label="Found" hint="Three or more charges, stable amount, regular gap.">
              {candidates.length}
            </ReportStat>
            <ReportStat label="A year of these costs" tone="negative">
              <Money minor={yearly} commodity={unit} />
            </ReportStat>
            <ReportStat
              label="Overdue"
              tone={overdue.length > 0 ? 'negative' : 'default'}
              hint={
                overdue.length > 0
                  ? 'Expected before today and not seen — cancelled, or not yet posted.'
                  : 'Every one is where it should be.'
              }
            >
              {overdue.length}
            </ReportStat>
          </div>

          <p className="flex items-start gap-1.5 text-xs text-faint">
            <Info className="mt-px size-3 shrink-0" aria-hidden />
            Ranked by how easy each is to overlook — small, regular and non-essential first —
            rather than by size, so the rent does not sit at the top of a list of things you have
            forgotten about.
          </p>

          <div className="space-y-2">
            {candidates.map((candidate) => (
              <RecurringCard
                key={candidate.key}
                candidate={candidate}
                unit={unit}
                onDismiss={() => dismiss(candidate.key)}
                onDrill={() =>
                  state.openDrill(
                    candidate.label,
                    rows.filter((r) =>
                      candidate.occurrences.some((o) => o.transaction_id === r.transaction_id),
                    ),
                  )
                }
              />
            ))}
          </div>
        </>
      )}
    </ReportShell>
  );
}

function RecurringCard({
  candidate,
  unit,
  onDismiss,
  onDrill,
}: {
  candidate: RecurringCandidate;
  unit: { code: string; fraction: number; symbol?: string | null };
  onDismiss(): void;
  onDrill(): void;
}) {
  return (
    <Card>
      <CardBody className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3">
        <div className="min-w-0 flex-1">
          <button
            type="button"
            onClick={onDrill}
            className="truncate text-left text-sm font-medium text-text hover:text-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          >
            {candidate.label}
          </button>
          <p className="truncate text-xs text-muted">{candidate.account_name}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Badge tone="accent">{CADENCE_LABELS[candidate.cadence]}</Badge>
          <Badge>{candidate.count}×</Badge>
          {candidate.overdue ? (
            <Badge tone="warning" dot>
              overdue
            </Badge>
          ) : null}
        </div>

        <div className="text-right">
          <p className="tabular text-sm font-semibold">
            <Money minor={candidate.averageAmount} commodity={unit} />
          </p>
          <p className="text-xs text-muted">
            <Money minor={candidate.annualised} commodity={unit} /> a year
          </p>
        </div>

        <div className="w-28">
          <ConfidenceBar value={candidate.confidence} />
          <p className="mt-1 text-[0.6875rem] text-faint">
            {Math.round(candidate.confidence * 100)}% confident
          </p>
        </div>

        <div className="text-right text-xs text-muted">
          <p>last {formatDate(candidate.lastSeen)}</p>
          <p className="text-faint">next {formatDate(candidate.nextExpected)}</p>
        </div>

        <Button
          size="sm"
          variant="ghost"
          onClick={onDismiss}
          aria-label={`Dismiss ${candidate.label}`}
          title="Stop showing this — it is a charge you know about."
        >
          <BellOff aria-hidden />
        </Button>

        <p className="w-full text-xs text-faint">{candidate.notes.join(' · ')}</p>
      </CardBody>
    </Card>
  );
}

function ConfidenceBar({ value }: { value: number }) {
  const percent = Math.round(value * 100);
  return (
    <div
      className="h-1.5 w-full overflow-hidden rounded-full bg-surface-2"
      role="meter"
      aria-valuenow={percent}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-label="Detection confidence"
    >
      <div
        className={cn(
          'h-full rounded-full',
          value > 0.8 ? 'bg-positive' : value > 0.65 ? 'bg-accent' : 'bg-warning',
        )}
        style={{ width: `${percent}%` }}
      />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Forecast
// ---------------------------------------------------------------------------

const HORIZONS = [
  { value: '3', label: '3 months' },
  { value: '6', label: '6 months' },
  { value: '12', label: '12 months' },
] as const;

export function ForecastReport() {
  const state = useReports();
  const planning = usePlanning();
  const { unit } = state;
  const [horizon, setHorizon] = useState<'3' | '6' | '12'>('6');

  const months = useMemo(
    () => forecastMonths(monthOf(planning.ledger.asOf), Number(horizon)),
    [planning.ledger.asOf, horizon],
  );

  /**
   * The opening balance: every liquid asset account, at today's rate.
   *
   * Liquid only — a forecast of cash is about what can be spent, and a house
   * in the asset tree would make the line meaningless.
   */
  const opening = useMemo(() => {
    let total = 0;
    for (const account of planning.ledger.accounts) {
      if (!isLiquidAssetType(account.type)) continue;
      total += planning.ledger.base_balances.own.get(account.id) ?? 0;
    }
    return total;
  }, [planning.ledger.accounts, planning.ledger.base_balances]);

  /** Scheduled transactions, expanded across the window. */
  const { scheduled, scheduledAccountIds } = useMemo(() => {
    const out: ScheduledMovement[] = [];
    const accountIds = new Set<string>();
    const horizonDate = forecastHorizon(months);
    const from = planning.ledger.asOf;
    if (!horizonDate) return { scheduled: out, scheduledAccountIds: accountIds };

    for (const schedule of planning.schedules) {
      let dates: string[] = [];
      try {
        dates = expandRecurrence(parseRRule(schedule.rrule), schedule.start_date, {
          from,
          to: horizonDate,
          limit: 400,
        });
      } catch {
        // A schedule with an unreadable rule contributes nothing rather than
        // taking the whole forecast down; the Scheduled page reports it.
        continue;
      }

      // The template's own legs. Only the ones touching a liquid account move
      // the balance being forecast; the category leg is the mirror image.
      let amount = 0;
      let estimated = false;
      for (const leg of schedule.template.splits) {
        const account = planning.ledger.accountById.get(leg.account_id);
        if (!account) continue;
        accountIds.add(leg.account_id);
        if (!isLiquidAssetType(account.type)) continue;
        if (leg.value_minor === null) {
          estimated = true;
          continue;
        }
        amount += leg.value_minor;
      }

      if (amount === 0 && !estimated) continue;

      for (const date of dates) {
        out.push({
          date,
          amount_minor: amount,
          schedule_id: schedule.id,
          name: schedule.name,
          estimated,
        });
      }
    }

    return { scheduled: out, scheduledAccountIds: accountIds };
  }, [months, planning.schedules, planning.ledger.asOf, planning.ledger.accountById]);

  /** Trailing averages for everything a schedule does not already cover. */
  const planningRows = planning.rows;
  const planningAmountOf = planning.amountOf;
  const completeMonths = planning.completeMonths;

  const trailing = useMemo(() => {
    const history: HistoryRow[] = [];
    for (const row of planningRows) {
      if (row.account_type !== 'EXPENSE' && row.account_type !== 'INCOME') continue;
      // The forecast tracks cash, so an expense has to *reduce* it: the stored
      // sign is a debit, positive, and the cash leg is its mirror.
      history.push({
        month: row.month,
        account_id: row.account_id,
        account_name: row.account_name,
        amount_minor: -planningAmountOf(row),
      });
    }
    return trailingAverages(history, completeMonths, scheduledAccountIds);
  }, [planningRows, planningAmountOf, completeMonths, scheduledAccountIds]);

  const run = useMemo(
    () =>
      forecastBalances({
        opening,
        months,
        scheduled,
        trailing,
        historyMonths: planning.completeMonths.length,
      }),
    [opening, months, scheduled, trailing, planning.completeMonths.length],
  );

  const chartData = useMemo(
    () =>
      run.points.map((point) => ({
        month: point.month,
        label: formatMonthShort(point.month),
        projected: major(point.projected, unit.fraction),
        scheduledBalance: major(point.scheduledBalance, unit.fraction),
        // Recharts stacks an area from a [low, high] pair, which is what draws
        // the band rather than two lines the eye has to join up.
        band: [major(point.low, unit.fraction), major(point.high, unit.fraction)] as [number, number],
      })),
    [run.points, unit],
  );

  const buildExport = (): ExportTable => ({
    name: 'Forecast',
    columns: [
      'Month',
      'Scheduled movement',
      'Extrapolated movement',
      'Balance (scheduled only)',
      'Balance (projected)',
      'Band low',
      'Band high',
    ],
    rows: run.points.map((p) => [
      p.month,
      exportAmount(p.scheduled, unit),
      exportAmount(p.extrapolated, unit),
      exportAmount(p.scheduledBalance, unit),
      exportAmount(p.projected, unit),
      exportAmount(p.low, unit),
      exportAmount(p.high, unit),
    ]),
  });

  const last = run.points[run.points.length - 1];

  return (
    <ReportShell
      title="Forecast"
      description="Where the liquid balance goes from here: what is scheduled, plus what the last year says the rest costs."
      buildExport={buildExport}
      controls={
        <Segmented
          ariaLabel="Forecast horizon"
          value={horizon}
          onChange={(value) => setHorizon(value)}
          options={HORIZONS.map((h) => ({ value: h.value, label: h.label }))}
        />
      }
    >
      <HonestyNote run={run} />

      <div className="grid gap-3 sm:grid-cols-3">
        <ReportStat label="Today" hint="Every liquid asset account, at today's rate.">
          <Money minor={opening} commodity={unit} />
        </ReportStat>
        <ReportStat
          label={`Projected ${last ? formatMonth(last.month) : ''}`}
          tone={last && last.projected < 0 ? 'negative' : 'default'}
          hint={
            last
              ? `Somewhere between ${major(last.low, unit.fraction).toFixed(0)} and ${major(last.high, unit.fraction).toFixed(0)} — this is a guess with a band, not a balance.`
              : undefined
          }
        >
          <Money minor={last?.projected ?? 0} commodity={unit} />
        </ReportStat>
        <ReportStat
          label="Known, not guessed"
          hint="Share of the movement that comes from a scheduled transaction."
        >
          {Math.round(run.knownShare * 100)}%
        </ReportStat>
      </div>

      {chartData.length === 0 ? (
        <ChartEmpty message="Nothing to project — add a scheduled transaction or import some history." />
      ) : (
        <Card>
          <CardHeader
            title="Projected balance"
            description="The solid line counts only scheduled transactions. The dashed line adds the trailing averages, and the shaded band is one standard deviation of the monthly variation, widening as a random walk."
          />
          <CardBody className="h-72 px-1">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={chartData} margin={{ top: 8, right: 8, bottom: 0, left: 8 }}>
                <CartesianGrid stroke="var(--bt-grid)" vertical={false} />
                <XAxis dataKey="label" {...AXIS_PROPS} />
                <YAxis {...AXIS_PROPS} tickFormatter={compactNumber} width={56} />
                <ReferenceLine y={0} stroke="var(--bt-negative)" strokeDasharray="3 3" />
                <Tooltip
                  cursor={{ stroke: 'var(--bt-border-strong)' }}
                  content={({ active, payload, label }) =>
                    active && payload?.length ? (
                      <ChartTooltip
                        title={String(label ?? '')}
                        unit={unit}
                        rows={payload
                          .filter((entry) => entry.dataKey !== 'band')
                          .map((entry) => ({
                            label:
                              entry.dataKey === 'projected'
                                ? 'Projected (a guess)'
                                : 'Scheduled only (known)',
                            minor: Math.round(Number(entry.value) * unit.fraction),
                            color: String(entry.color ?? ''),
                          }))}
                        footer="The shaded band is one standard deviation of past monthly variation."
                      />
                    ) : null
                  }
                />
                <Area
                  dataKey="band"
                  stroke="none"
                  fill={seriesColor(0)}
                  fillOpacity={0.14}
                  isAnimationActive={false}
                  name="Uncertainty"
                />
                <Line
                  dataKey="scheduledBalance"
                  stroke={seriesColor(0)}
                  strokeWidth={2}
                  dot={false}
                  isAnimationActive={false}
                  name="Scheduled only"
                />
                <Line
                  dataKey="projected"
                  stroke={seriesColor(1)}
                  strokeWidth={2}
                  strokeDasharray="5 4"
                  dot={false}
                  isAnimationActive={false}
                  name="Projected"
                />
              </ComposedChart>
            </ResponsiveContainer>
          </CardBody>
        </Card>
      )}

      <DataTable
        caption="Month by month"
        columns={[
          'Month',
          'Scheduled',
          'Extrapolated',
          'Balance (known)',
          'Balance (projected)',
          'Band',
        ]}
        rows={run.points.map((point) => ({
          key: point.month,
          cells: [
            formatMonth(point.month),
            <Money key="s" minor={point.scheduled} commodity={unit} />,
            <Money key="e" minor={point.extrapolated} commodity={unit} />,
            <Money key="k" minor={point.scheduledBalance} commodity={unit} />,
            <Money key="p" minor={point.projected} commodity={unit} />,
            <span key="b" className="tabular text-xs text-faint">
              ±<Money minor={Math.round((point.high - point.low) / 2)} commodity={unit} />
            </span>,
          ],
        }))}
      />

      {trailing.length > 0 ? (
        <DataTable
          caption="What the extrapolation assumes"
          columns={['Category', 'Per month', 'Monthly variation', 'Months of history']}
          rows={trailing.slice(0, 20).map((t) => ({
            key: t.account_id,
            cells: [
              t.account_name,
              <Money key="m" minor={t.monthly_minor} commodity={unit} />,
              <span key="s" className="tabular text-muted">
                ±<Money minor={t.stdev_minor} commodity={unit} />
              </span>,
              t.months,
            ],
          }))}
        />
      ) : null}

      {scheduled.length > 0 ? (
        <DataTable
          caption="Scheduled transactions in this window"
          columns={['Date', 'Name', 'Amount', 'Figure']}
          rows={scheduled.slice(0, 40).map((movement, i) => ({
            key: `${movement.schedule_id}-${movement.date}-${i}`,
            cells: [
              formatDate(movement.date),
              movement.name,
              <Money key="a" minor={movement.amount_minor} commodity={unit} />,
              movement.estimated ? (
                <Badge key="e" tone="warning">
                  estimated
                </Badge>
              ) : (
                <Badge key="e">stated</Badge>
              ),
            ],
          }))}
          numericFrom={2}
        />
      ) : null}
    </ReportShell>
  );
}

/**
 * The part that keeps this report honest.
 *
 * Rendered above everything, always, even when there is nothing to warn about —
 * a caveat that only appears sometimes teaches people to ignore it when it
 * does.
 */
function HonestyNote({ run }: { run: ForecastRun }) {
  return (
    <div className="rounded-[var(--radius-card)] border border-border bg-surface-2 px-3 py-2.5 text-sm">
      <p className="flex items-start gap-1.5">
        <Info className="mt-0.5 size-3.5 shrink-0 text-accent" aria-hidden />
        <span>
          <strong>{Math.round(run.knownShare * 100)}%</strong> of the movement below is scheduled
          and therefore known; the rest is extrapolated from{' '}
          {run.historyMonths} month{run.historyMonths === 1 ? '' : 's'} of history and is a guess.
          The band is one standard deviation of past monthly variation — roughly two months in
          three land inside it, which also means one in three does not.
        </span>
      </p>
      {run.caveats.length > 0 ? (
        <ul className="mt-2 space-y-1 ps-6 text-xs text-warning">
          {run.caveats.map((caveat) => (
            <li key={caveat}>{caveat}</li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

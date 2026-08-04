/**
 * Flow reports — what came in, what went out, where it went.
 *
 * Every figure on these screens is a positive magnitude: the domain layer flips
 * the raw credit/debit sign once, at the edge, so nothing here has to reason
 * about whether income is negative yet.
 */

import { useMemo, useState } from 'react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  Cell,
  CartesianGrid,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  Treemap,
  XAxis,
  YAxis,
} from 'recharts';

import { formatMonth, formatMonthShort } from '@/domain/dates';
import {
  cashFlowSankey,
  categoryBreakdown,
  categoryStats,
  categoryTrend,
  comparePeriods,
  exportAmount,
  flattenIncomeStatement,
  incomeExpenseByPeriod,
  incomeStatement,
  overallSavingsRate,
  periodBefore,
  savingsRate,
  topCategories,
  topPayees,
  yearEarlier,
  type CategorySlice,
  type ExportTable,
  type IncomeStatementRow,
  type ReportRow,
} from '@/domain/reports';
import { Badge, Card, CardBody, CardHeader, Money, Segmented, cn } from '@/ui';
import {
  AXIS_PROPS,
  CHART_COLORS,
  ChartEmpty,
  ChartLegend,
  ChartTooltip,
  Sankey,
  clickedDatum,
  compactNumber,
  major,
  seriesColor,
} from '@/ui/charts';
import { useReports } from './ReportContext';
import { DataTable } from './PositionReports';
import { NoRows, ReportShell, ReportStat } from './ReportShell';

/** Rows in one month, of one flow kind — the drill-down behind a bar. */
function flowRows(
  rows: readonly ReportRow[],
  month: string | null,
  kind: 'INCOME' | 'EXPENSE' | 'both',
): ReportRow[] {
  return rows.filter(
    (r) =>
      (month === null || r.month === month) &&
      (kind === 'both'
        ? r.account_type === 'INCOME' || r.account_type === 'EXPENSE'
        : r.account_type === kind),
  );
}

// ---------------------------------------------------------------------------
// Income vs expense
// ---------------------------------------------------------------------------

export function IncomeExpenseReport() {
  const state = useReports();
  const { rows, months, amountOf, unit } = state;

  const flows = useMemo(
    () => incomeExpenseByPeriod(rows, amountOf, months),
    [rows, amountOf, months],
  );

  const data = useMemo(
    () =>
      flows.map((flow) => ({
        month: flow.period,
        label: formatMonthShort(flow.period),
        Income: major(flow.income, unit.fraction),
        Expense: major(flow.expense, unit.fraction),
      })),
    [flows, unit.fraction],
  );

  const totals = useMemo(
    () =>
      flows.reduce(
        (acc, f) => ({ income: acc.income + f.income, expense: acc.expense + f.expense }),
        { income: 0, expense: 0 },
      ),
    [flows],
  );

  const buildExport = (): ExportTable => ({
    name: 'Income vs expense',
    columns: ['Month', 'Income', 'Expense', 'Net'],
    rows: flows.map((f) => [
      f.period,
      exportAmount(f.income, unit),
      exportAmount(f.expense, unit),
      exportAmount(f.net, unit),
    ]),
  });

  return (
    <ReportShell
      title="Income vs expense"
      description="What came in against what went out, month by month. Both bars are magnitudes: an expense is shown as a positive spend."
      buildExport={buildExport}
    >
      {flows.length === 0 ? (
        <NoRows what="income or expense entries" />
      ) : (
        <>
          <div className="grid gap-2.5 sm:grid-cols-3">
            <ReportStat label="Total income" tone="positive">
              <Money minor={totals.income} commodity={unit} dimZero={false} />
            </ReportStat>
            <ReportStat label="Total expense" tone="negative">
              <Money minor={totals.expense} commodity={unit} dimZero={false} />
            </ReportStat>
            <ReportStat
              label="Net"
              tone={totals.income - totals.expense >= 0 ? 'positive' : 'negative'}
            >
              <Money minor={totals.income - totals.expense} commodity={unit} dimZero={false} />
            </ReportStat>
          </div>

          <Card>
            <CardHeader title="Per month" description="Click a bar for the entries behind it." />
            <CardBody>
              <ChartLegend
                className="mb-3"
                items={[
                  { key: 'income', label: 'Income', color: CHART_COLORS.positive },
                  { key: 'expense', label: 'Expense', color: CHART_COLORS.negative },
                ]}
              />
              <ResponsiveContainer width="100%" height={280}>
                <BarChart
                  data={data}
                  margin={{ top: 4, right: 8, bottom: 0, left: -12 }}
                  barGap={2}
                  onClick={(event) => {
                    const month = clickedDatum<{ month?: string }>(event)?.month;
                    if (month) {
                      state.openDrill(formatMonth(month), flowRows(rows, month, 'both'));
                    }
                  }}
                >
                  <CartesianGrid stroke={CHART_COLORS.grid} vertical={false} />
                  <XAxis dataKey="label" {...AXIS_PROPS} />
                  <YAxis {...AXIS_PROPS} tickFormatter={compactNumber} width={52} />
                  <Tooltip
                    cursor={{ fill: 'var(--bt-surface-2)' }}
                    content={({ active, payload, label }) =>
                      active && payload?.length ? (
                        <ChartTooltip
                          title={label as string}
                          unit={unit}
                          rows={payload.map((entry) => ({
                            label: String(entry.name),
                            minor: Math.round(Number(entry.value) * unit.fraction),
                            color:
                              entry.name === 'Income'
                                ? CHART_COLORS.positive
                                : CHART_COLORS.negative,
                          }))}
                        />
                      ) : null
                    }
                  />
                  {/* 4px rounded data-ends anchored to the baseline. */}
                  <Bar
                    dataKey="Income"
                    fill={CHART_COLORS.positive}
                    radius={[4, 4, 0, 0]}
                    maxBarSize={22}
                    isAnimationActive={false}
                  />
                  <Bar
                    dataKey="Expense"
                    fill={CHART_COLORS.negative}
                    radius={[4, 4, 0, 0]}
                    maxBarSize={22}
                    isAnimationActive={false}
                  />
                </BarChart>
              </ResponsiveContainer>
            </CardBody>
          </Card>

          <DataTable
            caption="Income and expense by month"
            columns={['Month', 'Income', 'Expense', 'Net']}
            rows={flows.map((f) => ({
              key: f.period,
              cells: [
                formatMonth(f.period),
                <Money key="i" minor={f.income} commodity={unit} />,
                <Money key="e" minor={f.expense} commodity={unit} />,
                <Money key="n" minor={f.net} commodity={unit} tone="semantic" />,
              ],
              onClick: () => state.openDrill(formatMonth(f.period), flowRows(rows, f.period, 'both')),
            }))}
          />
        </>
      )}
    </ReportShell>
  );
}

// ---------------------------------------------------------------------------
// Savings rate
// ---------------------------------------------------------------------------

export function SavingsRateReport() {
  const state = useReports();
  const { rows, months, amountOf, unit } = state;

  const points = useMemo(() => savingsRate(rows, amountOf, months), [rows, amountOf, months]);
  const overall = useMemo(() => overallSavingsRate(points), [points]);

  /**
   * A month that earned almost nothing but still paid the rent has a rate of
   * -7,500%, and one such month flattens every other month into the axis. The
   * plot is therefore clamped to ±100% and the clamped months are named; the
   * tooltip and the table below carry the true figure.
   */
  const CLAMP = 100;
  const data = useMemo(
    () =>
      points.map((p) => {
        const percent = p.rate === null ? null : p.rate * 100;
        return {
          month: p.period,
          label: formatMonthShort(p.period),
          exact: percent,
          'Savings rate':
            percent === null ? null : Math.max(-CLAMP, Math.min(CLAMP, Math.round(percent * 10) / 10)),
        };
      }),
    [points],
  );

  const clamped = useMemo(
    () => data.filter((d) => d.exact !== null && Math.abs(d.exact) > CLAMP),
    [data],
  );

  const buildExport = (): ExportTable => ({
    name: 'Savings rate',
    columns: ['Month', 'Income', 'Expense', 'Saved', 'Rate %'],
    rows: points.map((p) => [
      p.period,
      exportAmount(p.income, unit),
      exportAmount(p.expense, unit),
      exportAmount(p.net, unit),
      p.rate === null ? '' : (p.rate * 100).toFixed(1),
    ]),
  });

  return (
    <ReportShell
      title="Savings rate"
      description="The share of each month's income that was not spent. A month with no income has no rate — that is undefined, not zero."
      buildExport={buildExport}
    >
      {points.length === 0 ? (
        <NoRows what="income or expense entries" />
      ) : (
        <>
          <div className="grid gap-2.5 sm:grid-cols-2">
            <ReportStat
              label="Overall savings rate"
              tone={overall !== null && overall >= 0 ? 'positive' : 'negative'}
              hint="Total saved over total income — not the mean of the monthly rates."
            >
              {overall === null ? '—' : `${(overall * 100).toFixed(1)}%`}
            </ReportStat>
            <ReportStat label="Months with income">
              {points.filter((p) => p.rate !== null).length} of {points.length}
            </ReportStat>
          </div>

          <Card>
            <CardHeader
              title="Rate over time"
              description={
                clamped.length > 0
                  ? `Clipped to ±100% so the ordinary months stay readable. ${clamped
                      .map((d) => formatMonth(d.month))
                      .join(', ')} ${clamped.length === 1 ? 'sits' : 'sit'} outside it — the table below has the true figures.`
                  : undefined
              }
            />
            <CardBody>
              <ResponsiveContainer width="100%" height={260}>
                <LineChart
                  data={data}
                  margin={{ top: 4, right: 8, bottom: 0, left: -12 }}
                  onClick={(event) => {
                    const month = clickedDatum<{ month?: string }>(event)?.month;
                    if (month) state.openDrill(formatMonth(month), flowRows(rows, month, 'both'));
                  }}
                >
                  <CartesianGrid stroke={CHART_COLORS.grid} vertical={false} />
                  <XAxis dataKey="label" {...AXIS_PROPS} />
                  <YAxis
                    {...AXIS_PROPS}
                    width={44}
                    domain={[-CLAMP, CLAMP]}
                    allowDataOverflow
                    tickFormatter={(v: number) => `${Math.round(v)}%`}
                  />
                  <Tooltip
                    cursor={{ stroke: CHART_COLORS.axis, strokeWidth: 1 }}
                    content={({ active, payload, label }) =>
                      active && payload?.length ? (
                        <ChartTooltip
                          title={label as string}
                          unit={unit}
                          rows={[
                            {
                              label: 'Savings rate',
                              minor: 0,
                              color: CHART_COLORS.accent,
                              text: (() => {
                                const exact = (payload[0]?.payload as { exact?: number | null })
                                  ?.exact;
                                if (exact === null || exact === undefined) return 'no income';
                                return `${exact.toFixed(1)}%`;
                              })(),
                            },
                          ]}
                        />
                      ) : null
                    }
                  />
                  <Line
                    type="monotone"
                    dataKey="Savings rate"
                    stroke={CHART_COLORS.accent}
                    strokeWidth={2}
                    connectNulls={false}
                    dot={{ r: 3 }}
                    activeDot={{ r: 5, strokeWidth: 2, stroke: CHART_COLORS.surface }}
                    isAnimationActive={false}
                  />
                </LineChart>
              </ResponsiveContainer>
            </CardBody>
          </Card>

          <DataTable
            caption="Savings by month"
            columns={['Month', 'Income', 'Expense', 'Saved', 'Rate']}
            rows={points.map((p) => ({
              key: p.period,
              cells: [
                formatMonth(p.period),
                <Money key="i" minor={p.income} commodity={unit} />,
                <Money key="e" minor={p.expense} commodity={unit} />,
                <Money key="s" minor={p.net} commodity={unit} tone="semantic" />,
                p.rate === null ? '—' : `${(p.rate * 100).toFixed(1)}%`,
              ],
              onClick: () => state.openDrill(formatMonth(p.period), flowRows(rows, p.period, 'both')),
            }))}
          />
        </>
      )}
    </ReportShell>
  );
}

// ---------------------------------------------------------------------------
// Cash-flow Sankey
// ---------------------------------------------------------------------------

export function CashFlowReport() {
  const state = useReports();
  const { rows, amountOf, unit, ledger } = state;

  const sankey = useMemo(
    () => cashFlowSankey(rows, ledger.accounts, amountOf),
    [rows, ledger.accounts, amountOf],
  );

  const buildExport = (): ExportTable => ({
    name: 'Cash flow',
    columns: ['From', 'To', 'Amount'],
    rows: sankey.links.map((link) => [link.source, link.target, exportAmount(link.value, unit)]),
  });

  const onSelect = (nodeId: string): void => {
    const accountId = nodeId.replace(/^(in|top|leaf):/, '').replace(/:__other__$/, '');
    const matching = rows.filter(
      (r) => r.account_id === accountId || r.account_ids.includes(accountId),
    );
    if (matching.length > 0) {
      state.openDrill(
        sankey.nodes.find((n) => n.id === nodeId)?.label ?? 'Entries',
        matching,
      );
    }
  };

  return (
    <ReportShell
      title="Cash flow"
      description="Income into one pool, then out to categories and their leaves. The pool is deliberate — money is fungible, and drawing a line from one salary to one grocery bill would claim a traceability the ledger does not have. A ribbon cannot have a negative width, so refunds and reversals are left out; the income statement counts them and is the figure to trust for a total."
      buildExport={buildExport}
    >
      {sankey.links.length === 0 ? (
        <NoRows what="income or expense entries" />
      ) : (
        <>
          <div className="grid gap-2.5 sm:grid-cols-3">
            <ReportStat label="In" tone="positive">
              <Money minor={sankey.income} commodity={unit} dimZero={false} />
            </ReportStat>
            <ReportStat label="Out" tone="negative">
              <Money minor={sankey.expense} commodity={unit} dimZero={false} />
            </ReportStat>
            <ReportStat label="Saved" tone={sankey.saved >= 0 ? 'positive' : 'negative'}>
              <Money minor={sankey.saved} commodity={unit} dimZero={false} />
            </ReportStat>
          </div>

          <Card>
            <CardHeader title="Where the money went" />
            <CardBody className="overflow-x-auto">
              <div className="min-w-[42rem]">
                <Sankey data={sankey} unit={unit} onSelect={onSelect} />
              </div>
            </CardBody>
          </Card>

          <DataTable
            caption="Flows"
            columns={['From', 'To', 'Amount']}
            numericFrom={2}
            rows={sankey.links.map((link) => ({
              key: `${link.source}->${link.target}`,
              cells: [
                sankey.nodes.find((n) => n.id === link.source)?.label ?? link.source,
                sankey.nodes.find((n) => n.id === link.target)?.label ?? link.target,
                <Money key="v" minor={link.value} commodity={unit} />,
              ],
            }))}
          />
        </>
      )}
    </ReportShell>
  );
}

// ---------------------------------------------------------------------------
// Income statement
// ---------------------------------------------------------------------------

export function IncomeStatementReport() {
  const state = useReports();
  const { rows, months, amountOf, unit } = state;

  const statement = useMemo(
    () => incomeStatement(rows, state.ledger.accounts, amountOf, months),
    [rows, state.ledger.accounts, amountOf, months],
  );

  const buildExport = (): ExportTable => ({
    name: 'Income statement',
    columns: ['Side', 'Account', 'Depth', ...statement.periods, 'Total'],
    rows: [
      ...flattenIncomeStatement(statement.income).map((r) => [
        'Income',
        r.path,
        r.depth,
        ...r.values.map((v) => exportAmount(v, unit)),
        exportAmount(r.total, unit),
      ]),
      ...flattenIncomeStatement(statement.expenses).map((r) => [
        'Expense',
        r.path,
        r.depth,
        ...r.values.map((v) => exportAmount(v, unit)),
        exportAmount(r.total, unit),
      ]),
    ],
  });

  return (
    <ReportShell
      title="Income statement"
      description="A hierarchical profit and loss: categories down, periods across, everything rolled into its parent."
      buildExport={buildExport}
    >
      {statement.periods.length === 0 ? (
        <NoRows what="income or expense entries" />
      ) : (
        <Card>
          <CardHeader title="Profit and loss" description="Click a row for its entries." />
          <CardBody className="overflow-x-auto px-0 py-0">
            <table className="w-full min-w-[40rem] text-sm">
              <thead>
                <tr className="border-b border-border">
                  <th scope="col" className="px-3 py-2 text-left text-xs font-medium tracking-wide text-muted uppercase">
                    Category
                  </th>
                  {statement.periods.map((period) => (
                    <th
                      key={period}
                      scope="col"
                      className="px-3 py-2 text-right text-xs font-medium tracking-wide text-muted uppercase"
                    >
                      {formatMonthShort(period)}
                    </th>
                  ))}
                  <th scope="col" className="px-3 py-2 text-right text-xs font-medium tracking-wide text-muted uppercase">
                    Total
                  </th>
                </tr>
              </thead>
              <tbody>
                <SideRows
                  label="Income"
                  side={statement.income}
                  totals={statement.incomeTotals}
                  total={statement.incomeTotal}
                  unit={unit}
                  rows={rows}
                  periods={statement.periods}
                  onDrill={state.openDrill}
                />
                <SideRows
                  label="Expenses"
                  side={statement.expenses}
                  totals={statement.expenseTotals}
                  total={statement.expenseTotal}
                  unit={unit}
                  rows={rows}
                  periods={statement.periods}
                  onDrill={state.openDrill}
                />
                <tr className="border-t-2 border-border-strong bg-surface-2 font-semibold">
                  <td className="px-3 py-2">Net</td>
                  {statement.netTotals.map((value, i) => (
                    <td key={i} className="tabular px-3 py-2 text-right">
                      <Money minor={value} commodity={unit} tone="semantic" />
                    </td>
                  ))}
                  <td className="tabular px-3 py-2 text-right">
                    <Money minor={statement.netTotal} commodity={unit} tone="semantic" />
                  </td>
                </tr>
              </tbody>
            </table>
          </CardBody>
        </Card>
      )}
    </ReportShell>
  );
}

function SideRows({
  label,
  side,
  totals,
  total,
  unit,
  rows,
  periods,
  onDrill,
}: {
  label: string;
  side: readonly IncomeStatementRow[];
  totals: readonly number[];
  total: number;
  unit: { code: string; fraction: number; symbol?: string | null };
  rows: readonly ReportRow[];
  periods: readonly string[];
  onDrill(title: string, drillRows: readonly ReportRow[]): void;
}) {
  const flat = useMemo(() => flattenIncomeStatement(side), [side]);

  return (
    <>
      <tr className="bg-surface-2">
        <th
          scope="colgroup"
          colSpan={periods.length + 2}
          className="px-3 py-1.5 text-left text-xs font-medium tracking-wide text-muted uppercase"
        >
          {label}
        </th>
      </tr>
      {flat.map((row) => (
        <tr
          key={row.account_id}
          onClick={() =>
            onDrill(
              row.path,
              rows.filter((r) => r.account_name === row.path || r.account_name.startsWith(`${row.path}:`)),
            )
          }
          className="cursor-pointer border-b border-border hover:bg-surface-2"
        >
          <td className="px-3 py-1.5" style={{ paddingLeft: `${0.75 + row.depth * 1.1}rem` }}>
            <span className={cn(row.depth === 0 && 'font-medium')}>{row.name}</span>
          </td>
          {row.values.map((value, i) => (
            <td key={i} className="tabular px-3 py-1.5 text-right">
              <Money minor={value} commodity={unit} />
            </td>
          ))}
          <td className="tabular px-3 py-1.5 text-right font-medium">
            <Money minor={row.total} commodity={unit} />
          </td>
        </tr>
      ))}
      <tr className="border-b border-border font-medium">
        <td className="px-3 py-1.5">Total {label.toLowerCase()}</td>
        {totals.map((value, i) => (
          <td key={i} className="tabular px-3 py-1.5 text-right">
            <Money minor={value} commodity={unit} />
          </td>
        ))}
        <td className="tabular px-3 py-1.5 text-right">
          <Money minor={total} commodity={unit} />
        </td>
      </tr>
    </>
  );
}

// ---------------------------------------------------------------------------
// Category breakdown
// ---------------------------------------------------------------------------

type BreakdownShape = 'treemap' | 'sunburst' | 'pie';

export function CategoryBreakdownReport() {
  const state = useReports();
  const { rows, amountOf, unit, ledger } = state;
  const [shape, setShape] = useState<BreakdownShape>('treemap');
  const [kind, setKind] = useState<'expense' | 'income'>('expense');

  const breakdown = useMemo(
    () => categoryBreakdown(rows, ledger.accounts, amountOf, kind),
    [rows, ledger.accounts, amountOf, kind],
  );

  const top = useMemo(() => breakdown.leaves.slice(0, 12), [breakdown.leaves]);

  const buildExport = (): ExportTable => ({
    name: `Category breakdown (${kind})`,
    columns: ['Category', 'Amount', 'Share %'],
    rows: breakdown.leaves.map((l) => [
      l.path,
      exportAmount(l.amount, unit),
      (l.share * 100).toFixed(2),
    ]),
  });

  const drill = (slice: CategorySlice): void => {
    state.openDrill(
      slice.path,
      rows.filter(
        (r) => r.account_name === slice.path || r.account_name.startsWith(`${slice.path}:`),
      ),
    );
  };

  return (
    <ReportShell
      title="Category breakdown"
      description="One set of figures, three drawings of it. Switching the shape cannot change the numbers."
      buildExport={buildExport}
      controls={
        <>
          <Segmented<'expense' | 'income'>
            ariaLabel="Flow kind"
            value={kind}
            onChange={setKind}
            options={[
              { value: 'expense', label: 'Expenses' },
              { value: 'income', label: 'Income' },
            ]}
          />
          <Segmented<BreakdownShape>
            ariaLabel="Chart shape"
            value={shape}
            onChange={setShape}
            options={[
              { value: 'treemap', label: 'Treemap' },
              { value: 'sunburst', label: 'Sunburst' },
              { value: 'pie', label: 'Pie' },
            ]}
          />
        </>
      }
    >
      {breakdown.total === 0 ? (
        <NoRows what={`${kind} entries`} />
      ) : (
        <>
          <ReportStat label={`Total ${kind}`}>
            <Money minor={breakdown.total} commodity={unit} dimZero={false} />
          </ReportStat>

          <Card>
            <CardHeader
              title={`${kind === 'expense' ? 'Spending' : 'Income'} by category`}
              description="Click a slice for its entries."
            />
            <CardBody>
              <ChartLegend
                className="mb-3"
                items={top.slice(0, 8).map((slice, i) => ({
                  key: slice.account_id,
                  label: slice.name,
                  color: seriesColor(i),
                }))}
              />
              {shape === 'pie' ? (
                <PieShape slices={top} unit={unit} onSelect={drill} />
              ) : shape === 'sunburst' ? (
                <SunburstShape breakdown={breakdown.tree} total={breakdown.total} unit={unit} onSelect={drill} />
              ) : (
                <TreemapShape slices={top} unit={unit} onSelect={drill} />
              )}
            </CardBody>
          </Card>

          <DataTable
            caption="Categories"
            columns={['Category', 'Amount', 'Share']}
            rows={breakdown.leaves.map((slice) => ({
              key: slice.account_id + slice.name,
              cells: [
                slice.path,
                <Money key="a" minor={slice.amount} commodity={unit} />,
                `${(slice.share * 100).toFixed(1)}%`,
              ],
              onClick: () => drill(slice),
            }))}
          />
        </>
      )}
    </ReportShell>
  );
}

function PieShape({
  slices,
  unit,
  onSelect,
}: {
  slices: readonly CategorySlice[];
  unit: { code: string; fraction: number; symbol?: string | null };
  onSelect(slice: CategorySlice): void;
}) {
  const data = slices.map((slice) => ({
    name: slice.name,
    value: major(slice.amount, unit.fraction),
    slice,
  }));

  return (
    <ResponsiveContainer width="100%" height={300}>
      <PieChart>
        <Pie
          data={data}
          dataKey="value"
          nameKey="name"
          innerRadius="45%"
          outerRadius="80%"
          paddingAngle={1}
          isAnimationActive={false}
          onClick={(entry: unknown) => {
            const slice = (entry as { payload?: { slice?: CategorySlice } })?.payload?.slice;
            if (slice) onSelect(slice);
          }}
        >
          {data.map((entry, i) => (
            <Cell
              key={entry.name}
              fill={seriesColor(i)}
              stroke="var(--bt-surface)"
              strokeWidth={2}
            />
          ))}
        </Pie>
        <Tooltip
          content={({ active, payload }) =>
            active && payload?.length ? (
              <ChartTooltip
                title={String(payload[0]?.name)}
                unit={unit}
                rows={[
                  {
                    label: String(payload[0]?.name),
                    minor: Math.round(Number(payload[0]?.value) * unit.fraction),
                    color: seriesColor(data.findIndex((d) => d.name === payload[0]?.name)),
                  },
                ]}
              />
            ) : null
          }
        />
      </PieChart>
    </ResponsiveContainer>
  );
}

function TreemapShape({
  slices,
  unit,
  onSelect,
}: {
  slices: readonly CategorySlice[];
  unit: { code: string; fraction: number; symbol?: string | null };
  onSelect(slice: CategorySlice): void;
}) {
  const data = slices.map((slice, i) => ({
    name: slice.name,
    size: major(Math.abs(slice.amount), unit.fraction),
    fill: seriesColor(i),
    slice,
  }));

  return (
    <ResponsiveContainer width="100%" height={320}>
      <Treemap
        data={data}
        dataKey="size"
        stroke="var(--bt-surface)"
        isAnimationActive={false}
        content={
          <TreemapCell
            unit={unit}
            onSelect={(index) => {
              const slice = data[index]?.slice;
              if (slice) onSelect(slice);
            }}
          />
        }
      />
    </ResponsiveContainer>
  );
}

/**
 * A treemap tile.
 *
 * Direct labels rather than a tooltip alone: three of the light-mode series
 * colours sit below the 3:1 contrast bar against the surface, and a visible
 * label is what makes that legal instead of merely pretty.
 */
function TreemapCell(props: {
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  index?: number;
  name?: string;
  size?: number;
  fill?: string;
  unit?: { code: string; fraction: number; symbol?: string | null };
  onSelect?(index: number): void;
}) {
  const { x = 0, y = 0, width = 0, height = 0, name = '', size = 0, fill, index = 0, onSelect } = props;
  if (width <= 0 || height <= 0) return null;
  const showLabel = width > 64 && height > 32;

  return (
    <g
      onClick={() => onSelect?.(index)}
      className={onSelect ? 'cursor-pointer' : undefined}
      role={onSelect ? 'button' : undefined}
      aria-label={`${name}: ${size.toFixed(2)}`}
    >
      {/* A 2px surface gap between fills keeps two tiles from reading as one. */}
      <rect
        x={x + 1}
        y={y + 1}
        width={Math.max(width - 2, 0)}
        height={Math.max(height - 2, 0)}
        rx={4}
        fill={fill ?? seriesColor(index)}
        stroke="var(--bt-surface)"
        strokeWidth={2}
      />
      {showLabel ? (
        <>
          <text x={x + 8} y={y + 18} className="fill-white text-[11px] font-medium">
            {name.length > Math.floor(width / 7) ? `${name.slice(0, Math.floor(width / 7))}…` : name}
          </text>
          <text x={x + 8} y={y + 32} className="fill-white/85 text-[10px] tabular-nums">
            {size.toLocaleString(undefined, { maximumFractionDigits: 0 })}
          </text>
        </>
      ) : null}
    </g>
  );
}

/**
 * A sunburst, drawn as plain SVG.
 *
 * Recharts has no sunburst; two nested pies would not share a centre angle
 * between a parent and its children, which is the whole point of the form.
 */
function SunburstShape({
  breakdown,
  total,
  unit,
  onSelect,
}: {
  breakdown: readonly CategorySlice[];
  total: number;
  unit: { code: string; fraction: number; symbol?: string | null };
  onSelect(slice: CategorySlice): void;
}) {
  const SIZE = 320;
  const centre = SIZE / 2;
  const rings = [
    { inner: 52, outer: 96 },
    { inner: 99, outer: 138 },
  ];

  const arcs: Array<{ path: string; color: string; slice: CategorySlice; ring: number }> = [];

  const arc = (startAngle: number, endAngle: number, inner: number, outer: number): string => {
    const large = endAngle - startAngle > Math.PI ? 1 : 0;
    const p = (angle: number, radius: number): [number, number] => [
      centre + radius * Math.cos(angle - Math.PI / 2),
      centre + radius * Math.sin(angle - Math.PI / 2),
    ];
    const [x0, y0] = p(startAngle, outer);
    const [x1, y1] = p(endAngle, outer);
    const [x2, y2] = p(endAngle, inner);
    const [x3, y3] = p(startAngle, inner);
    return `M${x0},${y0} A${outer},${outer} 0 ${large} 1 ${x1},${y1} L${x2},${y2} A${inner},${inner} 0 ${large} 0 ${x3},${y3} Z`;
  };

  let angle = 0;
  breakdown.forEach((node, i) => {
    if (total === 0) return;
    const span = (node.amount / total) * Math.PI * 2;
    const ring0 = rings[0] as { inner: number; outer: number };
    arcs.push({ path: arc(angle, angle + span, ring0.inner, ring0.outer), color: seriesColor(i), slice: node, ring: 0 });

    let childAngle = angle;
    for (const child of node.children) {
      const childSpan = node.amount === 0 ? 0 : (child.amount / node.amount) * span;
      const ring1 = rings[1] as { inner: number; outer: number };
      arcs.push({
        path: arc(childAngle, childAngle + childSpan, ring1.inner, ring1.outer),
        color: seriesColor(i),
        slice: child,
        ring: 1,
      });
      childAngle += childSpan;
    }
    angle += span;
  });

  if (arcs.length === 0) return <ChartEmpty message="Nothing to break down." />;

  return (
    <figure className="m-0 flex justify-center">
      <svg viewBox={`0 0 ${SIZE} ${SIZE}`} width="100%" height={320} role="img" aria-label="Category sunburst">
        {arcs.map((a, i) => (
          <path
            key={`${a.slice.account_id}-${a.ring}-${i}`}
            d={a.path}
            fill={a.color}
            fillOpacity={a.ring === 0 ? 1 : 0.55}
            stroke="var(--bt-surface)"
            strokeWidth={2}
            onClick={() => onSelect(a.slice)}
            className="cursor-pointer"
          >
            <title>{`${a.slice.path}: ${(a.slice.amount / unit.fraction).toFixed(2)} ${unit.code}`}</title>
          </path>
        ))}
        <text
          x={centre}
          y={centre - 4}
          textAnchor="middle"
          className="fill-[var(--bt-muted)] text-[10px]"
        >
          Total
        </text>
        <text
          x={centre}
          y={centre + 12}
          textAnchor="middle"
          className="fill-[var(--bt-text)] text-[13px] font-semibold tabular-nums"
        >
          {(total / unit.fraction).toLocaleString(undefined, { maximumFractionDigits: 0 })}
        </text>
      </svg>
    </figure>
  );
}

// ---------------------------------------------------------------------------
// Category trend
// ---------------------------------------------------------------------------

export function CategoryTrendReport() {
  const state = useReports();
  const { rows, months, amountOf, unit } = state;

  const trend = useMemo(
    () => categoryTrend(rows, amountOf, { months, limit: 8 }),
    [rows, amountOf, months],
  );

  const series = useMemo(
    () => (trend.other ? [...trend.series, trend.other] : trend.series),
    [trend],
  );

  const data = useMemo(
    () =>
      trend.months.map((month, i) => {
        const row: Record<string, string | number> = {
          label: formatMonthShort(month),
          month,
        };
        for (const s of series) row[s.name] = major(s.values[i] ?? 0, unit.fraction);
        return row;
      }),
    [trend.months, series, unit.fraction],
  );

  const buildExport = (): ExportTable => ({
    name: 'Category trend',
    columns: ['Month', ...series.map((s) => s.name)],
    rows: trend.months.map((month, i) => [
      month,
      ...series.map((s) => exportAmount(s.values[i] ?? 0, unit)),
    ]),
  });

  return (
    <ReportShell
      title="Category trend"
      description="Monthly spend per category, stacked. The eight largest get their own band; everything else folds into Other rather than becoming a ninth colour."
      buildExport={buildExport}
    >
      {series.length === 0 ? (
        <NoRows what="expense entries" />
      ) : (
        <Card>
          <CardHeader title="Spend by category" />
          <CardBody>
            <ChartLegend
              className="mb-3"
              items={series.map((s, i) => ({
                key: s.account_id,
                label: s.name.split(':').pop() ?? s.name,
                color: seriesColor(i),
              }))}
            />
            <ResponsiveContainer width="100%" height={320}>
              <AreaChart
                data={data}
                margin={{ top: 4, right: 8, bottom: 0, left: -12 }}
                onClick={(event) => {
                  const month = clickedDatum<{ month?: string }>(event)?.month;
                  if (month) state.openDrill(formatMonth(month), flowRows(rows, month, 'EXPENSE'));
                }}
              >
                <CartesianGrid stroke={CHART_COLORS.grid} vertical={false} />
                <XAxis dataKey="label" {...AXIS_PROPS} />
                <YAxis {...AXIS_PROPS} tickFormatter={compactNumber} width={52} />
                <Tooltip
                  cursor={{ stroke: CHART_COLORS.axis, strokeWidth: 1 }}
                  content={({ active, payload, label }) =>
                    active && payload?.length ? (
                      <ChartTooltip
                        title={label as string}
                        unit={unit}
                        rows={[...payload]
                          .reverse()
                          .filter((entry) => Number(entry.value) !== 0)
                          .map((entry) => ({
                            label: String(entry.name).split(':').pop() ?? String(entry.name),
                            minor: Math.round(Number(entry.value) * unit.fraction),
                            color: seriesColor(series.findIndex((s) => s.name === entry.name)),
                          }))}
                      />
                    ) : null
                  }
                />
                {series.map((s, i) => (
                  <Area
                    key={s.account_id}
                    type="monotone"
                    dataKey={s.name}
                    stackId="categories"
                    stroke={seriesColor(i)}
                    strokeWidth={1.5}
                    fill={seriesColor(i)}
                    fillOpacity={0.55}
                    isAnimationActive={false}
                  />
                ))}
              </AreaChart>
            </ResponsiveContainer>
          </CardBody>
        </Card>
      )}
    </ReportShell>
  );
}

// ---------------------------------------------------------------------------
// Rankings
// ---------------------------------------------------------------------------

export function RankingsReport() {
  const state = useReports();
  const { rows, amountOf, unit } = state;
  const [dimension, setDimension] = useState<'payees' | 'categories'>('payees');

  const entries = useMemo(
    () =>
      dimension === 'payees' ? topPayees(rows, amountOf, 15) : topCategories(rows, amountOf, 15),
    [dimension, rows, amountOf],
  );

  const data = useMemo(
    () =>
      entries.map((entry) => ({
        label: entry.label.length > 22 ? `${entry.label.slice(0, 21)}…` : entry.label,
        key: entry.key,
        Amount: major(entry.amount, unit.fraction),
      })),
    [entries, unit.fraction],
  );

  const buildExport = (): ExportTable => ({
    name: `Top ${dimension}`,
    columns: [dimension === 'payees' ? 'Payee' : 'Category', 'Amount', 'Entries', 'Share %'],
    rows: entries.map((e) => [
      e.label,
      exportAmount(e.amount, unit),
      e.count,
      (e.share * 100).toFixed(2),
    ]),
  });

  const drill = (key: string, label: string): void => {
    state.openDrill(
      label,
      rows.filter((r) =>
        dimension === 'payees'
          ? (r.payee_id ?? `desc:${r.payee}`) === key
          : r.account_id === key,
      ),
    );
  };

  return (
    <ReportShell
      title={`Top ${dimension}`}
      description="Where the largest share of spending goes, ranked."
      buildExport={buildExport}
      controls={
        <Segmented<'payees' | 'categories'>
          ariaLabel="Ranking dimension"
          value={dimension}
          onChange={setDimension}
          options={[
            { value: 'payees', label: 'Payees' },
            { value: 'categories', label: 'Categories' },
          ]}
        />
      }
    >
      {entries.length === 0 ? (
        <NoRows what="expense entries" />
      ) : (
        <>
          <Card>
            <CardHeader title={`Biggest ${dimension} by spend`} />
            <CardBody>
              <ResponsiveContainer width="100%" height={Math.max(entries.length * 26, 200)}>
                <BarChart
                  data={data}
                  layout="vertical"
                  margin={{ top: 4, right: 16, bottom: 0, left: 8 }}
                  onClick={(event) => {
                    const payload = clickedDatum<{ key?: string; label?: string }>(event);
                    if (payload?.key) drill(payload.key, payload.label ?? '');
                  }}
                >
                  <CartesianGrid stroke={CHART_COLORS.grid} horizontal={false} />
                  <XAxis type="number" {...AXIS_PROPS} tickFormatter={compactNumber} />
                  <YAxis
                    type="category"
                    dataKey="label"
                    {...AXIS_PROPS}
                    width={150}
                    interval={0}
                  />
                  <Tooltip
                    cursor={{ fill: 'var(--bt-surface-2)' }}
                    content={({ active, payload, label }) =>
                      active && payload?.length ? (
                        <ChartTooltip
                          title={label as string}
                          unit={unit}
                          rows={[
                            {
                              label: 'Spend',
                              minor: Math.round(Number(payload[0]?.value) * unit.fraction),
                              color: seriesColor(0),
                            },
                          ]}
                        />
                      ) : null
                    }
                  />
                  <Bar
                    dataKey="Amount"
                    fill={seriesColor(0)}
                    radius={[0, 4, 4, 0]}
                    maxBarSize={16}
                    isAnimationActive={false}
                  />
                </BarChart>
              </ResponsiveContainer>
            </CardBody>
          </Card>

          <DataTable
            caption={`Top ${dimension}`}
            columns={[dimension === 'payees' ? 'Payee' : 'Category', 'Spend', 'Entries', 'Share']}
            rows={entries.map((entry) => ({
              key: entry.key,
              cells: [
                entry.label,
                <Money key="a" minor={entry.amount} commodity={unit} />,
                entry.count,
                `${(entry.share * 100).toFixed(1)}%`,
              ],
              onClick: () => drill(entry.key, entry.label),
            }))}
          />
        </>
      )}
    </ReportShell>
  );
}

// ---------------------------------------------------------------------------
// Comparison
// ---------------------------------------------------------------------------

export function ComparisonReport() {
  const state = useReports();
  const { months, amountOf, unit } = state;
  const [basis, setBasis] = useState<'previous' | 'year'>('previous');

  const previousPeriods = useMemo(
    () => (basis === 'year' ? yearEarlier(months) : periodBefore(months)),
    [basis, months],
  );

  // The comparison needs rows outside the filter's own date window: the point
  // is to hold two windows side by side, and the second one is by definition
  // outside the first.
  const scope = useMemo(() => {
    const wanted = new Set([...months, ...previousPeriods]);
    return state.allRows.filter((r) => wanted.has(r.month));
  }, [state.allRows, months, previousPeriods]);

  const comparison = useMemo(
    () => comparePeriods(scope, amountOf, months, previousPeriods),
    [scope, amountOf, months, previousPeriods],
  );

  const buildExport = (): ExportTable => ({
    name: 'Period comparison',
    columns: ['Category', 'Current', 'Previous', 'Delta', 'Change %'],
    rows: comparison.entries.map((e) => [
      e.name,
      exportAmount(e.current, unit),
      exportAmount(e.previous, unit),
      exportAmount(e.delta, unit),
      e.percent === null ? '' : (e.percent * 100).toFixed(1),
    ]),
  });

  return (
    <ReportShell
      title="Period comparison"
      description={
        basis === 'year'
          ? 'This window against the same months a year earlier.'
          : 'This window against the window immediately before it, of the same length.'
      }
      buildExport={buildExport}
      controls={
        <Segmented<'previous' | 'year'>
          ariaLabel="Comparison basis"
          value={basis}
          onChange={setBasis}
          options={[
            { value: 'previous', label: 'Month over month' },
            { value: 'year', label: 'Year over year' },
          ]}
        />
      }
    >
      {comparison.entries.length === 0 ? (
        <NoRows what="expense entries" />
      ) : (
        <>
          <div className="grid gap-2.5 sm:grid-cols-3">
            <ReportStat label="This period" hint={months.join(', ') || '—'}>
              <Money minor={comparison.currentTotal} commodity={unit} dimZero={false} />
            </ReportStat>
            <ReportStat label="Comparison period" hint={previousPeriods.join(', ') || '—'}>
              <Money minor={comparison.previousTotal} commodity={unit} dimZero={false} />
            </ReportStat>
            <ReportStat label="Change" tone={comparison.delta <= 0 ? 'positive' : 'negative'}>
              <span className="flex items-baseline gap-2">
                <Money minor={comparison.delta} commodity={unit} dimZero={false} signDisplay="always" />
                {comparison.percent !== null ? (
                  <Badge tone={comparison.delta <= 0 ? 'positive' : 'negative'}>
                    {comparison.percent >= 0 ? '+' : ''}
                    {(comparison.percent * 100).toFixed(1)}%
                  </Badge>
                ) : null}
              </span>
            </ReportStat>
          </div>

          {comparison.previousTotal === 0 ? (
            <div className="rounded-[var(--radius-card)] border border-border bg-surface-2 px-3 py-2 text-sm text-muted">
              The comparison window has nothing in it, so every category reads as new. Narrow the
              date filter to a range the ledger actually covers — comparing all time against the
              years before it has nothing to compare against.
            </div>
          ) : null}

          <DataTable
            caption="By category"
            columns={['Category', 'This period', 'Comparison', 'Delta', 'Change']}
            rows={comparison.entries.map((entry) => ({
              key: entry.account_id,
              cells: [
                entry.name,
                <Money key="c" minor={entry.current} commodity={unit} />,
                <Money key="p" minor={entry.previous} commodity={unit} />,
                <Money key="d" minor={entry.delta} commodity={unit} tone="semantic" signDisplay="always" />,
                entry.percent === null ? (
                  'new'
                ) : (
                  <span className={entry.delta <= 0 ? 'text-positive' : 'text-negative'}>
                    {entry.percent >= 0 ? '+' : ''}
                    {(entry.percent * 100).toFixed(1)}%
                  </span>
                ),
              ],
              onClick: () =>
                state.openDrill(
                  entry.name,
                  scope.filter((r) => r.account_id === entry.account_id),
                ),
            }))}
          />
        </>
      )}
    </ReportShell>
  );
}

// ---------------------------------------------------------------------------
// Average spend and outliers
// ---------------------------------------------------------------------------

export function CategoryStatsReport() {
  const state = useReports();
  const { rows, months, amountOf, unit } = state;

  const stats = useMemo(
    () => categoryStats(rows, amountOf, { months, threshold: 2 }),
    [rows, amountOf, months],
  );

  const outlierCount = useMemo(
    () => stats.reduce((sum, s) => sum + s.outliers.length, 0),
    [stats],
  );

  const buildExport = (): ExportTable => ({
    name: 'Average spend per category',
    columns: ['Category', 'Total', 'Mean/month', 'Median', 'Std dev', 'Min', 'Max', 'Outlier months'],
    rows: stats.map((s) => [
      s.name,
      exportAmount(s.total, unit),
      exportAmount(s.mean, unit),
      exportAmount(s.median, unit),
      exportAmount(s.stdev, unit),
      exportAmount(s.min, unit),
      exportAmount(s.max, unit),
      s.outliers.map((o) => o.month).join(' '),
    ]),
  });

  return (
    <ReportShell
      title="Average spend per category"
      description="Mean, median and standard deviation of monthly spend, with months more than two deviations from the mean flagged. The mean divides by every month in the window, not only the months with activity."
      buildExport={buildExport}
    >
      {stats.length === 0 ? (
        <NoRows what="expense entries" />
      ) : (
        <>
          <div className="grid gap-2.5 sm:grid-cols-2">
            <ReportStat label="Categories" hint={`over ${months.length} months`}>
              {stats.length}
            </ReportStat>
            <ReportStat
              label="Outlier months"
              tone={outlierCount > 0 ? 'negative' : 'default'}
              hint="More than 2σ from that category's own mean"
            >
              {outlierCount}
            </ReportStat>
          </div>

          <DataTable
            caption="Monthly statistics"
            columns={['Category', 'Total', 'Mean', 'Median', 'σ', 'Max', 'Outliers']}
            rows={stats.map((s) => ({
              key: s.account_id,
              cells: [
                s.name,
                <Money key="t" minor={s.total} commodity={unit} />,
                <Money key="m" minor={s.mean} commodity={unit} />,
                <Money key="md" minor={s.median} commodity={unit} />,
                <Money key="sd" minor={s.stdev} commodity={unit} />,
                <Money key="mx" minor={s.max} commodity={unit} />,
                s.outliers.length === 0 ? (
                  <span className="text-faint">—</span>
                ) : (
                  <span className="flex flex-wrap justify-end gap-1">
                    {s.outliers.map((o) => (
                      <Badge key={o.month} tone={o.z > 0 ? 'negative' : 'positive'}>
                        {formatMonthShort(o.month)} {o.z > 0 ? '+' : ''}
                        {o.z.toFixed(1)}σ
                      </Badge>
                    ))}
                  </span>
                ),
              ],
              onClick: () =>
                state.openDrill(
                  s.name,
                  rows.filter((r) => r.account_id === s.account_id),
                ),
            }))}
          />
        </>
      )}
    </ReportShell>
  );
}

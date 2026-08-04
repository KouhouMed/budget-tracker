/**
 * Position reports — what is held, and what it was worth.
 *
 * Every component here only renders: the arithmetic lives in
 * `domain/reports/position.ts` and is tested without a DOM. If a figure looks
 * wrong, it is wrong in the domain layer, and there is a test that says so.
 */

import { useMemo, useState } from 'react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { ChevronRight } from 'lucide-react';

import { formatMonth, formatMonthShort } from '@/domain/dates';
import {
  accountBalanceHistory,
  balanceSheet,
  currencyExposure,
  flattenBalanceSheet,
  netWorthSeries,
  type BalanceSheetNode,
  type ExportTable,
  type ReportRow,
} from '@/domain/reports';
import { exportAmount } from '@/domain/reports';
import { Card, CardBody, CardHeader, Money, cn } from '@/ui';
import {
  AXIS_PROPS,
  CHART_COLORS,
  ChartEmpty,
  ChartLegend,
  ChartTooltip,
  clickedDatum,
  compactNumber,
  major,
  seriesColor,
} from '@/ui/charts';
import { MultiSelect } from '@/features/filters/MultiSelect';
import { useReports } from './ReportContext';
import { NoRows, ReportShell, ReportStat } from './ReportShell';

/** Rows dated on or before the end of `month`, for a drill-down on a balance. */
function upTo(rows: readonly ReportRow[], month: string): ReportRow[] {
  return rows.filter((r) => r.month <= month);
}

// ---------------------------------------------------------------------------
// Net worth
// ---------------------------------------------------------------------------

export function NetWorthReport() {
  const state = useReports();
  const { rows, months, amountOf, unit } = state;

  const series = useMemo(
    () => netWorthSeries(rows, amountOf, months),
    [rows, amountOf, months],
  );

  const data = useMemo(
    () =>
      series.map((point) => ({
        month: point.month,
        label: formatMonthShort(point.month),
        Assets: major(point.assets, unit.fraction),
        Liabilities: major(point.liabilities, unit.fraction),
        'Net worth': major(point.net, unit.fraction),
      })),
    [series, unit.fraction],
  );

  const last = series.at(-1);
  const first = series[0];
  const change = last && first ? last.net - first.net : 0;

  const buildExport = (): ExportTable => ({
    name: 'Net worth',
    columns: ['Month', 'Assets', 'Liabilities', 'Net worth'],
    rows: series.map((p) => [
      p.month,
      exportAmount(p.assets, unit),
      exportAmount(p.liabilities, unit),
      exportAmount(p.net, unit),
    ]),
  });

  return (
    <ReportShell
      title="Net worth over time"
      description="Assets against liabilities at the end of each month, accumulated from the beginning of the ledger."
      buildExport={buildExport}
    >
      {series.length === 0 ? (
        <NoRows what="balance-sheet entries" />
      ) : (
        <>
          <div className="grid gap-2.5 sm:grid-cols-3">
            <ReportStat label="Net worth now">
              <Money minor={last?.net ?? 0} commodity={unit} dimZero={false} />
            </ReportStat>
            <ReportStat label="Assets">
              <Money minor={last?.assets ?? 0} commodity={unit} dimZero={false} />
            </ReportStat>
            <ReportStat label="Liabilities" tone={last && last.liabilities > 0 ? 'negative' : 'default'}>
              <Money minor={last?.liabilities ?? 0} commodity={unit} dimZero={false} />
            </ReportStat>
          </div>

          <Card>
            <CardHeader
              title="Assets and liabilities"
              description={`Change over the period: ${change >= 0 ? '+' : ''}${(change / unit.fraction).toFixed(2)} ${unit.code}`}
            />
            <CardBody>
              <ChartLegend
                className="mb-3"
                items={[
                  { key: 'assets', label: 'Assets', color: seriesColor(0) },
                  { key: 'liabilities', label: 'Liabilities', color: seriesColor(1) },
                  { key: 'net', label: 'Net worth', color: CHART_COLORS.accent },
                ]}
              />
              <ResponsiveContainer width="100%" height={280}>
                <AreaChart
                  data={data}
                  margin={{ top: 4, right: 8, bottom: 0, left: -12 }}
                  onClick={(event) => {
                    const month = clickedDatum<{ month?: string }>(event)?.month;
                    if (month) {
                      state.openDrill(
                        `Balance-sheet entries to ${formatMonth(month)}`,
                        upTo(rows, month).filter(
                          (r) => r.account_type !== 'INCOME' && r.account_type !== 'EXPENSE',
                        ),
                      );
                    }
                  }}
                >
                  <defs>
                    <linearGradient id="assetsFill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor={seriesColor(0)} stopOpacity={0.3} />
                      <stop offset="100%" stopColor={seriesColor(0)} stopOpacity={0.02} />
                    </linearGradient>
                  </defs>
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
                          rows={payload.map((entry, i) => ({
                            label: String(entry.name),
                            minor: Math.round(Number(entry.value) * unit.fraction),
                            color: i === 2 ? CHART_COLORS.accent : seriesColor(i),
                          }))}
                          footer="Click to see the entries behind it"
                        />
                      ) : null
                    }
                  />
                  <Area
                    type="monotone"
                    dataKey="Assets"
                    stroke={seriesColor(0)}
                    strokeWidth={2}
                    fill="url(#assetsFill)"
                    dot={false}
                    isAnimationActive={false}
                  />
                  <Area
                    type="monotone"
                    dataKey="Liabilities"
                    stroke={seriesColor(1)}
                    strokeWidth={2}
                    fill={seriesColor(1)}
                    fillOpacity={0.14}
                    dot={false}
                    isAnimationActive={false}
                  />
                  <Line
                    type="monotone"
                    dataKey="Net worth"
                    stroke={CHART_COLORS.accent}
                    strokeWidth={2}
                    dot={false}
                    isAnimationActive={false}
                  />
                </AreaChart>
              </ResponsiveContainer>
            </CardBody>
          </Card>

          <DataTable
            caption="Net worth by month"
            columns={['Month', 'Assets', 'Liabilities', 'Net worth']}
            rows={series.map((p) => ({
              key: p.month,
              cells: [
                formatMonth(p.month),
                <Money key="a" minor={p.assets} commodity={unit} />,
                <Money key="l" minor={p.liabilities} commodity={unit} />,
                <Money key="n" minor={p.net} commodity={unit} />,
              ],
              onClick: () =>
                state.openDrill(
                  `Balance-sheet entries to ${formatMonth(p.month)}`,
                  upTo(rows, p.month).filter(
                    (r) => r.account_type !== 'INCOME' && r.account_type !== 'EXPENSE',
                  ),
                ),
            }))}
          />
        </>
      )}
    </ReportShell>
  );
}

// ---------------------------------------------------------------------------
// Balance sheet
// ---------------------------------------------------------------------------

export function BalanceSheetReport() {
  const state = useReports();
  const { allRows, amountOf, unit, ledger, compiled } = state;
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());

  // A balance sheet is a point in time, not a window: it needs every row from
  // the beginning of the ledger up to its date, whatever the filter's range.
  const asOf = compiled.range.to ?? state.asOf;

  const sheet = useMemo(
    () => balanceSheet(allRows, ledger.accounts, amountOf, asOf),
    [allRows, ledger.accounts, amountOf, asOf],
  );

  const toggle = (id: string): void => {
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const buildExport = (): ExportTable => ({
    name: 'Balance sheet',
    columns: ['Section', 'Account', 'Depth', 'Own', 'Total'],
    rows: sheet.sections.flatMap((section) =>
      flattenBalanceSheet(section.nodes).map((node) => [
        section.label,
        node.path,
        node.depth,
        exportAmount(node.own, unit),
        exportAmount(node.total, unit),
      ]),
    ),
  });

  return (
    <ReportShell
      title="Balance sheet"
      description={`Everything held and everything owed, as at ${asOf}. Independent of the filter's start date — a balance is the sum of every entry before it.`}
      buildExport={buildExport}
    >
      <div className="grid gap-2.5 sm:grid-cols-3">
        <ReportStat label="Assets">
          <Money minor={sheet.assets} commodity={unit} dimZero={false} />
        </ReportStat>
        <ReportStat label="Liabilities" tone={sheet.liabilities > 0 ? 'negative' : 'default'}>
          <Money minor={sheet.liabilities} commodity={unit} dimZero={false} />
        </ReportStat>
        <ReportStat label="Net worth">
          <Money minor={sheet.net} commodity={unit} dimZero={false} />
        </ReportStat>
      </div>

      {sheet.sections.every((s) => s.nodes.length === 0) ? (
        <NoRows what="balance-sheet accounts" />
      ) : (
        sheet.sections.map((section) =>
          section.nodes.length === 0 ? null : (
            <Card key={section.key}>
              <CardHeader
                title={section.label}
                actions={
                  <Money
                    minor={section.total}
                    commodity={unit}
                    dimZero={false}
                    className="text-sm font-semibold"
                  />
                }
              />
              <CardBody className="px-0 py-1">
                <ul>
                  {section.nodes.map((node) => (
                    <SheetRow
                      key={node.account_id}
                      node={node}
                      unit={unit}
                      collapsed={collapsed}
                      onToggle={toggle}
                      onDrill={(target) =>
                        state.openDrill(
                          target.path,
                          allRows.filter((r) => r.account_id === target.account_id && r.date <= asOf),
                        )
                      }
                    />
                  ))}
                </ul>
              </CardBody>
            </Card>
          ),
        )
      )}
    </ReportShell>
  );
}

function SheetRow({
  node,
  unit,
  collapsed,
  onToggle,
  onDrill,
}: {
  node: BalanceSheetNode;
  unit: { code: string; fraction: number; symbol?: string | null };
  collapsed: ReadonlySet<string>;
  onToggle(id: string): void;
  onDrill(node: BalanceSheetNode): void;
}) {
  const hasChildren = node.children.length > 0;
  const isOpen = !collapsed.has(node.account_id);

  return (
    <li>
      <div
        className="flex items-center gap-1 px-3 py-1.5 hover:bg-surface-2"
        style={{ paddingLeft: `${0.75 + node.depth * 1.1}rem` }}
      >
        {hasChildren ? (
          <button
            type="button"
            aria-expanded={isOpen}
            aria-label={`${isOpen ? 'Collapse' : 'Expand'} ${node.name}`}
            onClick={() => onToggle(node.account_id)}
            className="rounded p-0.5 text-muted hover:text-text"
          >
            <ChevronRight
              className={cn(
                'size-3.5 transition-transform motion-reduce:transition-none',
                isOpen && 'rotate-90',
              )}
            />
          </button>
        ) : (
          <span className="w-[1.375rem]" aria-hidden />
        )}

        <button
          type="button"
          onClick={() => onDrill(node)}
          className="min-w-0 flex-1 truncate text-left text-sm hover:text-accent"
        >
          {node.name}
        </button>

        <Money minor={node.total} commodity={unit} className="text-sm" />
      </div>

      {hasChildren && isOpen ? (
        <ul>
          {node.children.map((child) => (
            <SheetRow
              key={child.account_id}
              node={child}
              unit={unit}
              collapsed={collapsed}
              onToggle={onToggle}
              onDrill={onDrill}
            />
          ))}
        </ul>
      ) : null}
    </li>
  );
}

// ---------------------------------------------------------------------------
// Account balance history
// ---------------------------------------------------------------------------

export function AccountHistoryReport() {
  const state = useReports();
  const { allRows, months, amountOf, unit, ledger } = state;
  const [selected, setSelected] = useState<string[]>([]);

  // Default to the busiest balance-sheet accounts — an empty multi-line chart
  // is a worse first impression than a reasonable guess.
  const defaults = useMemo(() => {
    const counts = new Map<string, number>();
    for (const row of allRows) {
      if (row.account_type === 'INCOME' || row.account_type === 'EXPENSE') continue;
      counts.set(row.account_id, (counts.get(row.account_id) ?? 0) + 1);
    }
    return [...counts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 4)
      .map(([id]) => id);
  }, [allRows]);

  const accountIds = selected.length > 0 ? selected : defaults;

  const history = useMemo(
    () => accountBalanceHistory(allRows, accountIds, amountOf, months),
    [allRows, accountIds, amountOf, months],
  );

  const items = useMemo(
    () =>
      ledger.accounts
        .filter((a) => a.type !== 'INCOME' && a.type !== 'EXPENSE' && a.type !== 'ROOT')
        .map((a) => ({
          value: a.id,
          label: a.name,
          detail: ledger.fullNames.get(a.id) ?? '',
        })),
    [ledger.accounts, ledger.fullNames],
  );

  const nameOf = (id: string): string => ledger.accountById.get(id)?.name ?? id;

  const data = useMemo(
    () =>
      history.points.map((point) => {
        const row: Record<string, string | number> = { label: formatMonthShort(point.month), month: point.month };
        for (const id of accountIds) {
          row[nameOf(id)] = major(point.balances.get(id) ?? 0, unit.fraction);
        }
        return row;
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [history, accountIds, unit.fraction, ledger.accountById],
  );

  const buildExport = (): ExportTable => ({
    name: 'Account balance history',
    columns: ['Month', ...accountIds.map(nameOf)],
    rows: history.points.map((point) => [
      point.month,
      ...accountIds.map((id) => exportAmount(point.balances.get(id) ?? 0, unit)),
    ]),
  });

  return (
    <ReportShell
      title="Account balance history"
      description="End-of-month balance for each selected account, sign-corrected so a debt reads as a positive amount owed."
      buildExport={buildExport}
      controls={
        <div className="w-56">
          <MultiSelect
            items={items}
            value={selected}
            onChange={setSelected}
            placeholder={`${defaults.length} busiest accounts`}
            label="Accounts to plot"
          />
        </div>
      }
    >
      {accountIds.length === 0 || months.length === 0 ? (
        <NoRows what="account balances" />
      ) : (
        <Card>
          <CardHeader title="Balances" />
          <CardBody>
            <ChartLegend
              className="mb-3"
              items={accountIds.map((id, i) => ({
                key: id,
                label: nameOf(id),
                color: seriesColor(i),
              }))}
            />
            <ResponsiveContainer width="100%" height={300}>
              <LineChart
                data={data}
                margin={{ top: 4, right: 8, bottom: 0, left: -12 }}
                onClick={(event) => {
                  const month = clickedDatum<{ month?: string }>(event)?.month;
                  if (month) {
                    state.openDrill(
                      `Entries to ${formatMonth(month)}`,
                      upTo(allRows, month).filter((r) => accountIds.includes(r.account_id)),
                    );
                  }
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
                        rows={payload.map((entry, i) => ({
                          label: String(entry.name),
                          minor: Math.round(Number(entry.value) * unit.fraction),
                          color: seriesColor(i),
                        }))}
                      />
                    ) : null
                  }
                />
                {accountIds.map((id, i) => (
                  <Line
                    key={id}
                    type="monotone"
                    dataKey={nameOf(id)}
                    stroke={seriesColor(i)}
                    strokeWidth={2}
                    dot={false}
                    activeDot={{ r: 4, strokeWidth: 2, stroke: CHART_COLORS.surface }}
                    isAnimationActive={false}
                  />
                ))}
              </LineChart>
            </ResponsiveContainer>
          </CardBody>
        </Card>
      )}
    </ReportShell>
  );
}

// ---------------------------------------------------------------------------
// Currency exposure
// ---------------------------------------------------------------------------

export function CurrencyExposureReport() {
  const state = useReports();
  const { allRows, months, amountOf, unit, fxMode } = state;

  const exposure = useMemo(
    () => currencyExposure(allRows, amountOf, months),
    [allRows, amountOf, months],
  );

  const data = useMemo(
    () =>
      exposure.points.map((point) => {
        const row: Record<string, string | number> = {
          label: formatMonthShort(point.month),
          month: point.month,
        };
        for (const code of exposure.commodities) {
          row[code] = major(point.byCommodity.get(code) ?? 0, unit.fraction);
        }
        return row;
      }),
    [exposure, unit.fraction],
  );

  const last = exposure.points.at(-1);

  const buildExport = (): ExportTable => ({
    name: 'Currency exposure',
    columns: ['Month', ...exposure.commodities, 'Total'],
    rows: exposure.points.map((point) => [
      point.month,
      ...exposure.commodities.map((code) => exportAmount(point.byCommodity.get(code) ?? 0, unit)),
      exportAmount(point.total, unit),
    ]),
  });

  return (
    <ReportShell
      title="Currency exposure"
      description="How much of the balance sheet sits in each currency, stated in the base currency because that is the only way the question can be answered."
      buildExport={buildExport}
    >
      {fxMode === 'native' ? (
        <div className="rounded-[var(--radius-card)] border border-border bg-surface-2 px-3 py-2 text-sm text-muted">
          Currency exposure only means something in one unit. Switch the toggle to a EUR view.
        </div>
      ) : null}

      {exposure.commodities.length === 0 ? (
        <NoRows what="balance-sheet entries" />
      ) : (
        <>
          <div className="grid gap-2.5 sm:grid-cols-3">
            {exposure.commodities.map((code, i) => {
              const amount = last?.byCommodity.get(code) ?? 0;
              const share = last && last.total !== 0 ? amount / last.total : 0;
              return (
                <ReportStat
                  key={code}
                  label={code}
                  hint={`${(share * 100).toFixed(1)}% of net worth`}
                >
                  <span className="flex items-center gap-2">
                    <span
                      className="size-2.5 rounded-full"
                      style={{ backgroundColor: seriesColor(i) }}
                      aria-hidden
                    />
                    <Money minor={amount} commodity={unit} dimZero={false} />
                  </span>
                </ReportStat>
              );
            })}
          </div>

          <Card>
            <CardHeader title="Exposure over time" />
            <CardBody>
              <ChartLegend
                className="mb-3"
                items={exposure.commodities.map((code, i) => ({
                  key: code,
                  label: code,
                  color: seriesColor(i),
                }))}
              />
              {data.length === 0 ? (
                <ChartEmpty message="No balance-sheet activity in this range." />
              ) : (
                <ResponsiveContainer width="100%" height={280}>
                  <AreaChart
                    data={data}
                    margin={{ top: 4, right: 8, bottom: 0, left: -12 }}
                    onClick={(event) => {
                      const month = clickedDatum<{ month?: string }>(event)?.month;
                      if (month) {
                        state.openDrill(
                          `Holdings to ${formatMonth(month)}`,
                          upTo(allRows, month).filter(
                            (r) => r.account_type !== 'INCOME' && r.account_type !== 'EXPENSE',
                          ),
                        );
                      }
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
                            rows={payload.map((entry, i) => ({
                              label: String(entry.name),
                              minor: Math.round(Number(entry.value) * unit.fraction),
                              color: seriesColor(i),
                            }))}
                          />
                        ) : null
                      }
                    />
                    {exposure.commodities.map((code, i) => (
                      <Area
                        key={code}
                        type="monotone"
                        dataKey={code}
                        stackId="exposure"
                        stroke={seriesColor(i)}
                        strokeWidth={2}
                        fill={seriesColor(i)}
                        fillOpacity={0.2}
                        isAnimationActive={false}
                      />
                    ))}
                  </AreaChart>
                </ResponsiveContainer>
              )}
            </CardBody>
          </Card>
        </>
      )}
    </ReportShell>
  );
}

// ---------------------------------------------------------------------------
// Shared table
// ---------------------------------------------------------------------------

export interface DataTableRow {
  key: string;
  cells: React.ReactNode[];
  onClick?: () => void;
}

/**
 * The table under every chart.
 *
 * Not an afterthought: it is the accessible reading of the same numbers, and
 * it is where an exact figure is available when the chart rounded one.
 */
export function DataTable({
  caption,
  columns,
  rows,
  numericFrom = 1,
}: {
  caption: string;
  columns: string[];
  rows: DataTableRow[];
  /** Column index from which cells are right-aligned figures. */
  numericFrom?: number;
}) {
  if (rows.length === 0) return null;
  return (
    <Card>
      <CardHeader title={caption} description="The same figures, exactly." />
      <CardBody className="overflow-x-auto px-0 py-0">
        <table className="w-full text-sm">
          <caption className="sr-only">{caption}</caption>
          <thead>
            <tr className="border-b border-border">
              {columns.map((column, i) => (
                <th
                  key={column}
                  scope="col"
                  className={cn(
                    'px-3 py-2 text-xs font-medium tracking-wide text-muted uppercase',
                    i >= numericFrom ? 'text-right' : 'text-left',
                  )}
                >
                  {column}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr
                key={row.key}
                onClick={row.onClick}
                className={cn(
                  'border-b border-border last:border-0',
                  row.onClick && 'cursor-pointer hover:bg-surface-2',
                )}
              >
                {row.cells.map((cell, i) => (
                  <td
                    key={i}
                    className={cn(
                      'px-3 py-1.5',
                      i >= numericFrom ? 'tabular text-right' : 'text-left',
                    )}
                  >
                    {cell}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </CardBody>
    </Card>
  );
}

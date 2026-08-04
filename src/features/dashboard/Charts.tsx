/**
 * The dashboard's two charts.
 *
 * Loaded lazily and rendered behind a `<Suspense>` boundary: Recharts is the
 * single largest dependency in the app, and the numbers above it — net worth,
 * this month's flows, the health panel — are what the dashboard is actually
 * for. They must not wait on a charting library to paint.
 *
 * Colours come from the theme's CSS variables rather than hard-coded hexes, so
 * both charts re-theme with the rest of the app and stay legible in dark mode.
 */

import { useMemo } from 'react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';

import { formatMonthShort, type MonthKey } from '@/domain/dates';
import type { CommodityUnit, Minor } from '@/domain/types';
import type { MonthFlow } from './summary';

const AXIS = 'var(--bt-faint)';
const GRID = 'var(--bt-border)';
const POSITIVE = 'var(--bt-positive)';
const NEGATIVE = 'var(--bt-negative)';
const ACCENT = 'var(--bt-accent)';

function major(minor: Minor, fraction: number): number {
  return minor / fraction;
}

function compact(value: number): string {
  const abs = Math.abs(value);
  if (abs >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (abs >= 1000) return `${Math.round(value / 1000)}k`;
  return String(Math.round(value));
}

interface TooltipEntry {
  name?: string | number;
  value?: number | string;
  color?: string;
}

function ChartTooltip({
  active,
  payload,
  label,
  unit,
}: {
  active?: boolean;
  payload?: TooltipEntry[];
  label?: string | number;
  unit: CommodityUnit & { symbol?: string | null };
}) {
  if (!active || !payload || payload.length === 0) return null;
  return (
    <div className="rounded-[var(--radius-card)] border border-border bg-surface px-3 py-2 shadow-[var(--shadow-card)]">
      <p className="mb-1 text-xs font-medium text-muted">{label}</p>
      {payload.map((entry) => (
        <p key={String(entry.name)} className="tabular flex items-center gap-2 text-sm">
          <span className="size-2 rounded-full" style={{ backgroundColor: entry.color }} aria-hidden />
          <span className="text-muted">{entry.name}</span>
          <span className="ml-auto font-medium text-text">
            {unit.symbol ?? unit.code}
            {' '}
            {Number(entry.value).toLocaleString(undefined, { maximumFractionDigits: 0 })}
          </span>
        </p>
      ))}
    </div>
  );
}

export function IncomeExpenseChart({
  months,
  unit,
}: {
  months: readonly MonthFlow[];
  unit: CommodityUnit & { symbol?: string | null };
}) {
  const data = useMemo(
    () =>
      months.map((flow) => ({
        month: formatMonthShort(flow.month),
        key: flow.month,
        Income: major(flow.income, unit.fraction),
        Expense: major(flow.expense, unit.fraction),
      })),
    [months, unit.fraction],
  );

  return (
    <ResponsiveContainer width="100%" height={220}>
      <BarChart data={data} margin={{ top: 4, right: 4, bottom: 0, left: -16 }} barGap={2}>
        <CartesianGrid stroke={GRID} vertical={false} />
        <XAxis dataKey="month" stroke={AXIS} fontSize={11} tickLine={false} axisLine={false} />
        <YAxis
          stroke={AXIS}
          fontSize={11}
          tickLine={false}
          axisLine={false}
          tickFormatter={compact}
          width={48}
        />
        <Tooltip
          cursor={{ fill: 'var(--bt-surface-2)' }}
          content={<ChartTooltip unit={unit} />}
        />
        <Legend
          iconType="circle"
          iconSize={7}
          wrapperStyle={{ fontSize: 12, color: 'var(--bt-muted)' }}
        />
        {/* No entry animation: a dashboard that re-grows its bars on every
            render is noise, and it would have to be suppressed under
            prefers-reduced-motion anyway. */}
        <Bar dataKey="Income" fill={POSITIVE} radius={[3, 3, 0, 0]} maxBarSize={18} isAnimationActive={false} />
        <Bar dataKey="Expense" fill={NEGATIVE} radius={[3, 3, 0, 0]} maxBarSize={18} isAnimationActive={false} />
      </BarChart>
    </ResponsiveContainer>
  );
}

export function NetWorthSparkline({
  series,
  unit,
}: {
  series: ReadonlyArray<{ month: MonthKey; minor: Minor }>;
  unit: CommodityUnit & { symbol?: string | null };
}) {
  const data = useMemo(
    () =>
      series.map((point) => ({
        month: formatMonthShort(point.month),
        'Net worth': major(point.minor, unit.fraction),
      })),
    [series, unit.fraction],
  );

  return (
    <ResponsiveContainer width="100%" height={160}>
      <AreaChart data={data} margin={{ top: 4, right: 4, bottom: 0, left: -16 }}>
        <defs>
          <linearGradient id="netWorthFill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={ACCENT} stopOpacity={0.28} />
            <stop offset="100%" stopColor={ACCENT} stopOpacity={0} />
          </linearGradient>
        </defs>
        <CartesianGrid stroke={GRID} vertical={false} />
        <XAxis dataKey="month" stroke={AXIS} fontSize={11} tickLine={false} axisLine={false} />
        <YAxis
          stroke={AXIS}
          fontSize={11}
          tickLine={false}
          axisLine={false}
          tickFormatter={compact}
          width={48}
        />
        <Tooltip content={<ChartTooltip unit={unit} />} />
        <Area
          type="monotone"
          dataKey="Net worth"
          stroke={ACCENT}
          strokeWidth={2}
          fill="url(#netWorthFill)"
          dot={false}
          activeDot={{ r: 3 }}
          isAnimationActive={false}
        />
      </AreaChart>
    </ResponsiveContainer>
  );
}


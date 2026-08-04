/**
 * The dashboard.
 *
 * Designed phone-first and top-down by decreasing certainty: net worth (a fact),
 * this month's flows (a fact with a comparison), where the money went (a
 * summary), then the charts (a trend), then the health panel (a caveat on
 * everything above it).
 *
 * The charts are lazy — see Charts.tsx. Everything before them renders from
 * data already in memory, so the numbers are on screen before a charting
 * library is even requested.
 */

import { Suspense, lazy, useMemo, useState } from 'react';
import { Link } from 'react-router';
import {
  ArrowDownRight,
  ArrowUpRight,
  LayoutDashboard,
  Minus,
  Plus,
  Wallet,
} from 'lucide-react';

import { formatDate, formatMonth } from '@/domain/dates';
import type { CommodityUnit, Minor } from '@/domain/types';
import { useLedger } from '@/features/ledger/LedgerContext';
import { TransactionEditor } from '@/features/transactions/TransactionEditor';
import {
  Badge,
  Button,
  Card,
  CardBody,
  CardHeader,
  Defer,
  EmptyState,
  Money,
  PageHeader,
} from '@/ui';
import { cn } from '@/ui/cn';
import { accountIcon } from '@/features/accounts/icons';
import { CategoryBreakdown } from './CategoryBreakdown';
import { DataHealthPanel } from './DataHealthPanel';
import { buildSummary, percentChange } from './summary';

const IncomeExpenseChart = lazy(() =>
  import('./Charts').then((m) => ({ default: m.IncomeExpenseChart })),
);
const NetWorthSparkline = lazy(() =>
  import('./Charts').then((m) => ({ default: m.NetWorthSparkline })),
);

export function Dashboard() {
  const ledger = useLedger();
  const [entryOpen, setEntryOpen] = useState(false);

  const summary = useMemo(() => buildSummary(ledger), [ledger]);

  const recent = useMemo(() => ledger.transactions.slice(0, 8), [ledger.transactions]);

  if (ledger.ready && ledger.transactions.length === 0) {
    return (
      <>
        <PageHeader title="Dashboard" />
        <EmptyState
          icon={<LayoutDashboard />}
          title="Nothing to show yet"
          description="Import your GnuCash files, or add the first transaction by hand. Everything stays on this device unless you turn on sync."
          action={
            <div className="flex gap-2">
              <Button asChild variant="secondary">
                <Link to="/settings">Import data</Link>
              </Button>
              <Button onClick={() => setEntryOpen(true)}>
                <Plus />
                New transaction
              </Button>
            </div>
          }
        />
        <TransactionEditor open={entryOpen} onOpenChange={setEntryOpen} transactionId={null} />
      </>
    );
  }

  const netWorthChange = summary.netWorth - summary.netWorthPrevious;

  return (
    <>
      <PageHeader
        title="Dashboard"
        description={formatMonth(summary.month)}
        actions={
          // Wrapped rather than given `hidden md:inline-flex` directly: the
          // button's own `inline-flex` is the same specificity, so which one
          // wins would depend on stylesheet order, not intent. On a phone the
          // floating action button is the primary action instead.
          <span className="hidden md:block">
            <Button onClick={() => setEntryOpen(true)}>
              <Plus />
              New transaction
            </Button>
          </span>
        }
      />

      {summary.missingRates.length > 0 ? (
        <p className="mb-4 rounded-[var(--radius-card)] border border-warning bg-warning-soft px-3 py-2 text-sm text-text">
          No rate for {summary.missingRates.join(', ')} — totals below exclude those balances.
        </p>
      ) : null}

      {/* ------------------------------------------------------- net worth */}
      <section className="mb-4 grid gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
        <Card>
          <CardBody className="flex h-full flex-col justify-between gap-4">
            <div>
              <p className="text-xs font-medium tracking-wide text-muted uppercase">Net worth</p>
              <p className="tabular mt-1 text-4xl font-semibold tracking-tight">
                <Money minor={summary.netWorth} commodity={summary.base} dimZero={false} />
              </p>
              <Delta
                value={netWorthChange}
                base={summary.base}
                caption={`vs ${formatMonth(summary.months[summary.months.length - 2]?.month ?? summary.month)}`}
              />
            </div>

            <dl className="grid grid-cols-2 gap-3 border-t border-border pt-3">
              <div>
                <dt className="text-xs text-muted">Assets</dt>
                <dd className="tabular text-base font-medium">
                  <Money minor={summary.assets} commodity={summary.base} />
                </dd>
              </div>
              <div>
                <dt className="text-xs text-muted">Liabilities</dt>
                <dd className="tabular text-base font-medium">
                  <Money minor={-summary.liabilities} commodity={summary.base} />
                </dd>
              </div>
            </dl>
          </CardBody>
        </Card>

        <Card>
          <CardHeader title="Net worth, last 12 months" />
          <CardBody className="px-2 py-3">
            <Defer fallback={<ChartSkeleton height={160} />}>
              <Suspense fallback={<ChartSkeleton height={160} />}>
                <NetWorthSparkline series={summary.netWorthSeries} unit={summary.base} />
              </Suspense>
            </Defer>
          </CardBody>
        </Card>
      </section>

      {/* ----------------------------------------------------- month flows */}
      <section className="mb-4 grid gap-3 sm:grid-cols-3">
        <FlowStat
          label="Income"
          value={summary.thisMonth.income}
          previous={summary.lastMonth.income}
          average={summary.trailingAverage.income}
          base={summary.base}
          good="up"
        />
        <FlowStat
          label="Expenses"
          value={summary.thisMonth.expense}
          previous={summary.lastMonth.expense}
          average={summary.trailingAverage.expense}
          base={summary.base}
          good="down"
        />
        <FlowStat
          label="Net"
          value={summary.thisMonth.net}
          previous={summary.lastMonth.net}
          average={summary.trailingAverage.net}
          base={summary.base}
          good="up"
        />
      </section>

      <section className="mb-4 grid gap-3 lg:grid-cols-2">
        <Card>
          <CardHeader
            title="Income vs expense"
            description="Last 12 months, converted to EUR at today's rate."
          />
          <CardBody className="px-2 py-3">
            <Defer fallback={<ChartSkeleton height={220} />}>
              <Suspense fallback={<ChartSkeleton height={220} />}>
                <IncomeExpenseChart months={summary.months} unit={summary.base} />
              </Suspense>
            </Defer>
          </CardBody>
        </Card>

        <Card>
          <CardHeader
            title="Where it went"
            description={`Top-level categories, ${formatMonth(summary.month)}.`}
          />
          <CardBody className="px-2 py-3">
            <CategoryBreakdown categories={summary.topCategories} unit={summary.base} />
          </CardBody>
        </Card>
      </section>

      {/* --------------------------------------------------- account cards */}
      {summary.liquidAccounts.size > 0 ? (
        <section className="mb-4 space-y-3">
          {[...summary.liquidAccounts.entries()].map(([commodity, accounts]) => (
            <div key={commodity}>
              <h2 className="mb-1.5 px-1 text-xs font-semibold tracking-wider text-muted uppercase">
                {commodity} accounts
              </h2>
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {accounts.map((card) => {
                  const Icon = accountIcon(card.icon) ?? Wallet;
                  return (
                    <Link
                      key={card.accountId}
                      to={`/accounts/${card.accountId}`}
                      className={cn(
                        'flex items-center gap-3 rounded-[calc(var(--radius-card)+2px)] border border-border',
                        'bg-surface px-3.5 py-3 transition-colors hover:border-border-strong',
                      )}
                    >
                      <span
                        className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-surface-2"
                        style={card.color ? { backgroundColor: `${card.color}22` } : undefined}
                      >
                        <Icon
                          className="size-4"
                          style={card.color ? { color: card.color } : undefined}
                          aria-hidden
                        />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium text-text">
                          {card.name}
                        </span>
                        <span className="block truncate text-xs text-faint">{card.path}</span>
                      </span>
                      <span className="flex shrink-0 flex-col items-end leading-tight">
                        <Money
                          minor={card.minor}
                          commodity={ledger.commodityByCode.get(card.commodity)}
                          className="text-sm font-medium"
                        />
                        {card.commodity === summary.base.code || card.baseMinor === null ? null : (
                          <Money
                            minor={card.baseMinor}
                            commodity={summary.base}
                            className="text-xs text-faint"
                          />
                        )}
                      </span>
                    </Link>
                  );
                })}
              </div>
            </div>
          ))}
        </section>
      ) : null}

      {/* ------------------------------------------------------- recent + health */}
      <section className="grid gap-3 lg:grid-cols-2">
        <Card>
          <CardHeader
            title="Recent transactions"
            actions={
              <Button asChild size="sm" variant="ghost">
                <Link to="/transactions">See all</Link>
              </Button>
            }
          />
          <CardBody className="px-2 py-2">
            <ul className="divide-y divide-border">
              {recent.map((transaction) => {
                const splits = ledger.splitsByTransaction.get(transaction.id) ?? [];
                const magnitude = splits.reduce(
                  (sum, s) => (s.value_minor > 0 ? sum + s.value_minor : sum),
                  0,
                );
                const category = splits
                  .map((s) => ledger.accountById.get(s.account_id))
                  .find((a) => a?.type === 'EXPENSE' || a?.type === 'INCOME');
                const isIncome = category?.type === 'INCOME';

                return (
                  <li key={transaction.id}>
                    <Link
                      to="/transactions"
                      className="flex items-center gap-3 rounded-md px-2 py-2 hover:bg-surface-2/60"
                    >
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm text-text">
                          {transaction.description}
                        </span>
                        <span className="block truncate text-xs text-faint">
                          {formatDate(transaction.date_posted)}
                          {category ? ` · ${category.name}` : ''}
                        </span>
                      </span>
                      <Money
                        minor={isIncome ? magnitude : -magnitude}
                        commodity={ledger.commodityByCode.get(transaction.currency)}
                        tone="semantic"
                        className="shrink-0 text-sm"
                      />
                    </Link>
                  </li>
                );
              })}
            </ul>
          </CardBody>
        </Card>

        <DataHealthPanel />
      </section>

      {/* Thumb-reachable primary action; the desktop header button covers laptops. */}
      <button
        type="button"
        onClick={() => setEntryOpen(true)}
        aria-label="New transaction"
        className={cn(
          'fixed right-4 bottom-20 z-30 flex size-14 items-center justify-center rounded-full',
          'bg-accent text-accent-fg shadow-[var(--shadow-card)] transition-transform',
          'active:scale-95 md:hidden',
          'mb-[env(safe-area-inset-bottom)]',
        )}
      >
        <Plus className="size-6" />
      </button>

      <TransactionEditor open={entryOpen} onOpenChange={setEntryOpen} transactionId={null} />
    </>
  );
}

// ---------------------------------------------------------------------------

function ChartSkeleton({ height }: { height: number }) {
  return (
    <div
      className="animate-pulse rounded-[var(--radius-card)] bg-surface-2"
      style={{ height }}
      aria-hidden
    />
  );
}

type MoneyUnit = CommodityUnit & { symbol?: string | null };

function Delta({
  value,
  base,
  caption,
}: {
  value: Minor;
  base: MoneyUnit;
  caption: string;
}) {
  const Icon = value > 0 ? ArrowUpRight : value < 0 ? ArrowDownRight : Minus;
  return (
    <p className="mt-1.5 flex items-center gap-1.5 text-sm">
      <Icon
        className={cn(
          'size-3.5',
          value > 0 ? 'text-positive' : value < 0 ? 'text-negative' : 'text-faint',
        )}
        aria-hidden
      />
      <Money minor={value} commodity={base} tone="semantic" signDisplay="always" />
      <span className="text-muted">{caption}</span>
    </p>
  );
}

function FlowStat({
  label,
  value,
  previous,
  average,
  base,
  good,
}: {
  label: string;
  value: Minor;
  previous: Minor;
  average: Minor;
  base: MoneyUnit;
  good: 'up' | 'down';
}) {
  const change = percentChange(value, previous);
  const better = change === null ? null : good === 'up' ? change > 0 : change < 0;

  return (
    <Card>
      <CardBody>
        <p className="text-xs font-medium tracking-wide text-muted uppercase">{label}</p>
        <p className="tabular mt-1 text-2xl font-semibold tracking-tight">
          <Money minor={value} commodity={base} dimZero={false} />
        </p>

        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
          {change === null ? (
            <span className="text-faint">no comparison last month</span>
          ) : (
            <Badge tone={better ? 'positive' : 'negative'}>
              {change > 0 ? '+' : ''}
              {Math.round(change * 100)}% vs last month
            </Badge>
          )}
          <span className="tabular text-faint">
            12-mo avg <Money minor={average} commodity={base} unit="none" />
          </span>
        </div>
      </CardBody>
    </Card>
  );
}

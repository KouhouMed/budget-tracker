/**
 * `/reports` and `/reports/:slug`.
 *
 * The route owns two things and nothing else: which report is showing, and the
 * `<ReportProvider>` that gives every one of them the same filter, the same
 * currency mode and the same row set.
 *
 * Recharts is behind its own `<Suspense>` boundary inside the report
 * components, exactly as the dashboard does it — the picker and the filter bar
 * must paint before a charting library has finished downloading.
 */

import { Suspense, lazy, useMemo } from 'react';
import { Link, useParams } from 'react-router';
import { Loader2 } from 'lucide-react';

import { useLedger } from '@/features/ledger/LedgerContext';
import { PlanningProvider } from '@/features/planning/PlanningContext';
import { ReportProvider } from '@/features/reports/ReportContext';
import {
  DEFAULT_REPORT,
  REPORTS,
  REPORT_GROUPS,
  findReport,
} from '@/features/reports/registry';
import { EmptyState, PageHeader, cn } from '@/ui';

const PositionReports = {
  'net-worth': lazy(() =>
    import('@/features/reports/PositionReports').then((m) => ({ default: m.NetWorthReport })),
  ),
  'balance-sheet': lazy(() =>
    import('@/features/reports/PositionReports').then((m) => ({ default: m.BalanceSheetReport })),
  ),
  'account-history': lazy(() =>
    import('@/features/reports/PositionReports').then((m) => ({ default: m.AccountHistoryReport })),
  ),
  'currency-exposure': lazy(() =>
    import('@/features/reports/PositionReports').then((m) => ({
      default: m.CurrencyExposureReport,
    })),
  ),
};

const FlowReports = {
  'income-expense': lazy(() =>
    import('@/features/reports/FlowReports').then((m) => ({ default: m.IncomeExpenseReport })),
  ),
  'cash-flow': lazy(() =>
    import('@/features/reports/FlowReports').then((m) => ({ default: m.CashFlowReport })),
  ),
  'income-statement': lazy(() =>
    import('@/features/reports/FlowReports').then((m) => ({ default: m.IncomeStatementReport })),
  ),
  'savings-rate': lazy(() =>
    import('@/features/reports/FlowReports').then((m) => ({ default: m.SavingsRateReport })),
  ),
  categories: lazy(() =>
    import('@/features/reports/FlowReports').then((m) => ({ default: m.CategoryBreakdownReport })),
  ),
  'category-trend': lazy(() =>
    import('@/features/reports/FlowReports').then((m) => ({ default: m.CategoryTrendReport })),
  ),
  rankings: lazy(() =>
    import('@/features/reports/FlowReports').then((m) => ({ default: m.RankingsReport })),
  ),
  comparison: lazy(() =>
    import('@/features/reports/FlowReports').then((m) => ({ default: m.ComparisonReport })),
  ),
  'category-stats': lazy(() =>
    import('@/features/reports/FlowReports').then((m) => ({ default: m.CategoryStatsReport })),
  ),
};

const AccountingReports = {
  'general-ledger': lazy(() =>
    import('@/features/reports/AccountingReports').then((m) => ({
      default: m.GeneralLedgerReport,
    })),
  ),
  'trial-balance': lazy(() =>
    import('@/features/reports/AccountingReports').then((m) => ({ default: m.TrialBalanceReport })),
  ),
  reconciliation: lazy(() =>
    import('@/features/reports/AccountingReports').then((m) => ({
      default: m.ReconciliationReport,
    })),
  ),
};

/**
 * The two planning reports need the planning tables (schedules, and the
 * balances a forecast starts from), so they are the only reports wrapped in a
 * second provider — and it is loaded with them rather than on every route.
 */
const PlanningReports = {
  recurring: lazy(() =>
    import('@/features/reports/PlanningReports').then((m) => ({ default: m.RecurringSpendReport })),
  ),
  forecast: lazy(() =>
    import('@/features/reports/PlanningReports').then((m) => ({ default: m.ForecastReport })),
  ),
};

const COMPONENTS: Record<string, React.ComponentType> = {
  ...PositionReports,
  ...FlowReports,
  ...AccountingReports,
  ...PlanningReports,
};

const NEEDS_PLANNING = new Set(Object.keys(PlanningReports));

export function Reports() {
  const { slug } = useParams();
  const ledger = useLedger();
  const active = findReport(slug ?? DEFAULT_REPORT);

  const grouped = useMemo(
    () =>
      REPORT_GROUPS.map((group) => ({
        ...group,
        reports: REPORTS.filter((r) => r.group === group.key),
      })),
    [],
  );

  if (!ledger.ready) {
    return (
      <div className="flex min-h-[50dvh] items-center justify-center">
        <Loader2 className="size-5 animate-spin text-muted" aria-label="Loading the ledger" />
      </div>
    );
  }

  if (ledger.transactions.length === 0) {
    return (
      <>
        <PageHeader
          title="Reports"
          description="Net worth, cash flow, category breakdowns and the accounting reports."
        />
        <EmptyState
          title="No transactions yet"
          description="Import a GnuCash file from Settings and every report here fills in."
          action={
            <Link to="/settings" className="text-sm text-accent hover:underline">
              Go to Settings
            </Link>
          }
        />
      </>
    );
  }

  const Component = active ? COMPONENTS[active.slug] : undefined;

  return (
    <>
      <PageHeader
        title="Reports"
        description={`${ledger.transactions.length.toLocaleString()} transactions across ${ledger.accounts.length} accounts. Every report obeys the filter and drills down to the entries behind it.`}
      />

      <div className="grid gap-5 lg:grid-cols-[15rem_minmax(0,1fr)]">
        {/* One nav, two shapes. On a phone sixteen stacked links would push the
            report itself off the first screen entirely, so the list becomes a
            single scrollable row of chips; from `lg` up it is the sidebar. */}
        <nav
          aria-label="Reports"
          className={cn(
            'lg:sticky lg:top-4 lg:self-start',
            '-mx-4 overflow-x-auto px-4 pb-1 lg:mx-0 lg:overflow-visible lg:px-0 lg:pb-0',
          )}
        >
          <div className="flex gap-1.5 lg:flex-col lg:gap-4">
            {grouped.map((group) => (
              <div key={group.key} className="flex shrink-0 gap-1.5 lg:flex-col lg:gap-0">
                <p className="hidden text-xs font-medium tracking-wide text-faint uppercase lg:mb-1.5 lg:block">
                  {group.label}
                </p>
                <ul className="flex gap-1.5 lg:flex-col lg:gap-0.5">
                  {group.reports.map((report) => {
                    const Icon = report.icon;
                    const isActive = active?.slug === report.slug;
                    return (
                      <li key={report.slug} className="shrink-0">
                        <Link
                          to={`/reports/${report.slug}${window.location.search}`}
                          aria-current={isActive ? 'page' : undefined}
                          className={cn(
                            'flex items-center gap-2 rounded-full border px-3 py-1.5 text-sm whitespace-nowrap',
                            'lg:rounded-[var(--radius-card)] lg:border-transparent lg:px-2.5',
                            isActive
                              ? 'border-accent bg-accent-soft font-medium text-accent'
                              : 'border-border text-muted hover:bg-surface-2 hover:text-text',
                          )}
                        >
                          <Icon className="size-3.5 shrink-0" aria-hidden />
                          <span className="min-w-0 truncate">{report.title}</span>
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
          </div>
        </nav>

        <ReportProvider>
          <div className="min-w-0">
            {Component ? (
              <Suspense
                fallback={
                  <div className="flex min-h-[40dvh] items-center justify-center">
                    <Loader2 className="size-5 animate-spin text-muted" aria-label="Loading report" />
                  </div>
                }
              >
                {active && NEEDS_PLANNING.has(active.slug) ? (
                  <PlanningProvider>
                    <Component />
                  </PlanningProvider>
                ) : (
                  <Component />
                )}
              </Suspense>
            ) : (
              <EmptyState
                title="No such report"
                description="Pick one from the list."
              />
            )}
          </div>
        </ReportProvider>
      </div>
    </>
  );
}

export default Reports;

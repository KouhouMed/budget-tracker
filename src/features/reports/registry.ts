/**
 * The report catalogue.
 *
 * The slug is part of the URL and therefore part of a bookmark, so it must not
 * change once shipped. Grouping is presentational only.
 */

import type { LucideIcon } from 'lucide-react';
import {
  ArrowLeftRight,
  CalendarClock,
  BookOpen,
  Coins,
  GitCompareArrows,
  LayoutList,
  LineChart,
  PieChart,
  PiggyBank,
  Repeat,
  Scale,
  ScrollText,
  Sigma,
  Split,
  TrendingUp,
  Trophy,
  Wallet,
} from 'lucide-react';

export type ReportGroup = 'position' | 'flow' | 'accounting' | 'planning';

export interface ReportMeta {
  slug: string;
  title: string;
  blurb: string;
  group: ReportGroup;
  icon: LucideIcon;
}

export const REPORT_GROUPS: Array<{ key: ReportGroup; label: string; description: string }> = [
  {
    key: 'position',
    label: 'Position',
    description: 'What is held, and what it was worth.',
  },
  {
    key: 'flow',
    label: 'Flow',
    description: 'What came in, what went out, and where it went.',
  },
  {
    key: 'accounting',
    label: 'Accounting',
    description: 'The reports that have to be right for the rest to be trusted.',
  },
  {
    key: 'planning',
    label: 'Planning',
    description: 'What has not happened yet, and how sure that is.',
  },
];

export const REPORTS: ReportMeta[] = [
  {
    slug: 'net-worth',
    title: 'Net worth',
    blurb: 'Assets against liabilities, month by month.',
    group: 'position',
    icon: TrendingUp,
  },
  {
    slug: 'balance-sheet',
    title: 'Balance sheet',
    blurb: 'A point in time, hierarchical, expandable.',
    group: 'position',
    icon: Scale,
  },
  {
    slug: 'account-history',
    title: 'Account balances',
    blurb: 'Several accounts on one timeline.',
    group: 'position',
    icon: Wallet,
  },
  {
    slug: 'currency-exposure',
    title: 'Currency exposure',
    blurb: 'How much sits in EUR and how much in MAD.',
    group: 'position',
    icon: Coins,
  },
  {
    slug: 'income-expense',
    title: 'Income vs expense',
    blurb: 'The two bars, per month.',
    group: 'flow',
    icon: ArrowLeftRight,
  },
  {
    slug: 'cash-flow',
    title: 'Cash flow',
    blurb: 'Income into a pool, out to categories and their leaves.',
    group: 'flow',
    icon: Split,
  },
  {
    slug: 'income-statement',
    title: 'Income statement',
    blurb: 'A hierarchical P&L with a column per period.',
    group: 'flow',
    icon: LayoutList,
  },
  {
    slug: 'savings-rate',
    title: 'Savings rate',
    blurb: 'The share of income that stayed.',
    group: 'flow',
    icon: PiggyBank,
  },
  {
    slug: 'categories',
    title: 'Category breakdown',
    blurb: 'Treemap, sunburst or pie — same numbers.',
    group: 'flow',
    icon: PieChart,
  },
  {
    slug: 'category-trend',
    title: 'Category trend',
    blurb: 'Stacked monthly spend per category.',
    group: 'flow',
    icon: LineChart,
  },
  {
    slug: 'rankings',
    title: 'Top payees and categories',
    blurb: 'Where the largest share goes.',
    group: 'flow',
    icon: Trophy,
  },
  {
    slug: 'comparison',
    title: 'Period comparison',
    blurb: 'Month over month and year over year, with deltas.',
    group: 'flow',
    icon: GitCompareArrows,
  },
  {
    slug: 'category-stats',
    title: 'Average spend',
    blurb: 'Mean, deviation and outlier months per category.',
    group: 'flow',
    icon: Sigma,
  },
  {
    slug: 'general-ledger',
    title: 'General ledger',
    blurb: 'Every account, every entry, running balance.',
    group: 'accounting',
    icon: BookOpen,
  },
  {
    slug: 'trial-balance',
    title: 'Trial balance',
    blurb: 'Debits against credits, and whether they agree.',
    group: 'accounting',
    icon: ScrollText,
  },
  {
    slug: 'reconciliation',
    title: 'Reconciliation',
    blurb: 'What is unreconciled, and for how long.',
    group: 'accounting',
    icon: LayoutList,
  },
  {
    slug: 'recurring',
    title: 'Recurring spend',
    blurb: 'The subscriptions it is easy to forget you pay.',
    group: 'planning',
    icon: Repeat,
  },
  {
    slug: 'forecast',
    title: 'Forecast',
    blurb: 'Scheduled, plus what the averages say — with a band.',
    group: 'planning',
    icon: CalendarClock,
  },
];

export const DEFAULT_REPORT = 'net-worth';

export function findReport(slug: string | undefined): ReportMeta | undefined {
  return REPORTS.find((r) => r.slug === slug);
}

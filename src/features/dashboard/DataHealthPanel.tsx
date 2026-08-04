/**
 * Data health.
 *
 * A double-entry ledger can be wrong in ways that never show up on a chart:
 * money parked in `Imbalance-EUR`, a transaction that no longer sums to zero, a
 * split pointing at a deleted account, an FX pair with no rate, a month with no
 * income at all. Each of those is checked here and, where possible, linked
 * straight to the row that caused it.
 *
 * A clean ledger says so explicitly. "No warnings" and "warnings not checked"
 * must never look the same.
 */

import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronRight,
  CircleSlash,
  Coins,
  Scale,
  TrendingUp,
  Unlink,
} from 'lucide-react';
import { Link } from 'react-router';

import { formatMonth } from '@/domain/dates';
import { analyseHealth, type HealthReport } from '@/domain/health';
import { useLedger } from '@/features/ledger/LedgerContext';
import { pricesRepo } from '@/db/repositories/prices';
import { Badge, Button, Card, CardBody, CardHeader, Money, useToast } from '@/ui';
import { cn } from '@/ui/cn';

export function DataHealthPanel() {
  const ledger = useLedger();
  const [open, setOpen] = useState<string | null>(null);
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);

  const report: HealthReport = useMemo(
    () =>
      analyseHealth({
        accounts: ledger.accounts.map((a) => ({
          id: a.id,
          name: a.name,
          type: a.type,
          commodity: a.commodity,
        })),
        transactions: ledger.transactions.map((t) => ({
          id: t.id,
          date_posted: t.date_posted,
          currency: t.currency,
        })),
        splits: ledger.splits.map((s) => ({
          id: s.id,
          transaction_id: s.transaction_id,
          account_id: s.account_id,
          value_minor: s.value_minor,
          quantity_minor: s.quantity_minor,
        })),
        prices: ledger.prices,
        ownBalances: ledger.own,
        baseCurrency: ledger.base.code,
      }),
    [
      ledger.accounts,
      ledger.transactions,
      ledger.splits,
      ledger.prices,
      ledger.own,
      ledger.base.code,
    ],
  );

  const clean = report.issueCount === 0;

  /**
   * Soft-delete the price row. Deletes are tombstones, so the undo is a
   * re-save of the same row rather than a resurrection — which is what makes
   * offering it back honest.
   */
  const deleteRate = async (priceId: string): Promise<void> => {
    setBusy(priceId);
    try {
      const before = await pricesRepo.get(priceId);
      await pricesRepo.remove(priceId);
      toast.undoable('Rate deleted', 'It no longer affects any conversion.', () => {
        if (before) void pricesRepo.put({ ...before, deleted_at: null });
      });
    } catch (err) {
      toast.error('Could not delete the rate', err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  /** Clear the flag so rate lookup uses this quote again. */
  const keepRate = async (priceId: string): Promise<void> => {
    setBusy(priceId);
    try {
      await pricesRepo.update(priceId, { implausible: false });
      toast.undoable('Rate kept', 'Conversions will use it again.', () => {
        void pricesRepo.update(priceId, { implausible: true });
      });
    } catch (err) {
      toast.error('Could not keep the rate', err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Card>
      <CardHeader
        title="Data health"
        description={
          clean
            ? 'Every check passed on the whole ledger.'
            : 'Problems that would quietly distort the numbers above.'
        }
        actions={
          clean ? (
            <Badge tone="positive" dot>
              Clean
            </Badge>
          ) : (
            <Badge tone="warning" dot>
              {report.issueCount} to look at
            </Badge>
          )
        }
      />
      <CardBody className="space-y-2 px-3 py-3">
        {clean ? (
          <div className="flex items-center gap-2 px-2 py-3 text-sm text-muted">
            <CheckCircle2 className="size-4 text-positive" aria-hidden />
            No imbalances, no orphan splits, no missing rates, income in every month.
          </div>
        ) : null}

        <HealthSection
          id="imbalance"
          open={open}
          setOpen={setOpen}
          icon={<Scale />}
          tone="negative"
          title="Money in Imbalance / Orphan accounts"
          count={report.imbalanceAccounts.length}
          explanation="GnuCash parks a remainder it could not place here. A non-zero balance means a transaction is missing a leg."
        >
          <ul className="space-y-1">
            {report.imbalanceAccounts.map((issue) => (
              <li key={issue.account_id} className="flex items-center justify-between gap-3 text-sm">
                <Link to={`/accounts/${issue.account_id}`} className="truncate hover:text-accent">
                  {issue.name}
                </Link>
                <Money
                  minor={issue.balance_minor}
                  commodity={ledger.commodityByCode.get(issue.commodity)}
                  tone="semantic"
                />
              </li>
            ))}
          </ul>
        </HealthSection>

        <HealthSection
          id="unbalanced"
          open={open}
          setOpen={setOpen}
          icon={<AlertTriangle />}
          tone="negative"
          title="Unbalanced transactions"
          count={report.unbalancedTransactions.length}
          explanation="Their splits do not sum to zero. The importer refuses these, so they can only come from a corrupted merge."
        >
          <ul className="space-y-1">
            {report.unbalancedTransactions.slice(0, 25).map((issue) => (
              <li
                key={issue.transaction_id}
                className="flex items-center justify-between gap-3 text-sm"
              >
                <span className="tabular truncate text-muted">{issue.date}</span>
                <Money
                  minor={issue.imbalance_minor}
                  commodity={ledger.commodityByCode.get(issue.currency)}
                  tone="semantic"
                />
              </li>
            ))}
          </ul>
        </HealthSection>

        <HealthSection
          id="orphans"
          open={open}
          setOpen={setOpen}
          icon={<Unlink />}
          tone="negative"
          title="Orphan splits"
          count={report.orphanSplits.length}
          explanation="A split pointing at an account or a transaction that is not there any more."
        >
          <ul className="space-y-1 text-sm text-muted">
            {report.orphanSplits.slice(0, 25).map((issue) => (
              <li key={issue.split_id} className="truncate">
                <code className="font-mono text-xs">{issue.split_id.slice(0, 8)}</code> —{' '}
                {issue.reason === 'missing-account' ? 'account is gone' : 'transaction is gone'}
              </li>
            ))}
          </ul>
        </HealthSection>

        <HealthSection
          id="rates"
          open={open}
          setOpen={setOpen}
          icon={<Coins />}
          tone="warning"
          title="Missing exchange rates"
          count={report.missingRates.length}
          explanation="Balances in these commodities cannot be converted, so every base-currency total above understates by them."
        >
          <ul className="space-y-1 text-sm">
            {report.missingRates.map((issue) => (
              <li key={`${issue.from}-${issue.to}`} className="flex justify-between gap-3">
                <span className="text-muted">
                  {issue.from} → {issue.to}
                </span>
                <span className="tabular text-faint">
                  needed from {issue.date} · {issue.count} splits
                </span>
              </li>
            ))}
          </ul>
        </HealthSection>

        <HealthSection
          id="implausible-rates"
          open={open}
          setOpen={setOpen}
          icon={<TrendingUp />}
          tone="warning"
          title="Implausible exchange rates"
          count={report.implausibleRates.length}
          explanation="Each of these is more than 4× away from the median of its own currency pair. GnuCash's transfer dialog writes a rate of 1/1 when an amount is typed into the rate field, and a MAD→EUR rate of 1 is 10× the truth. Flagged rates are kept but skipped when converting; delete one to remove it for good, or keep it if it really is the rate."
        >
          <ul className="space-y-2">
            {report.implausibleRates.map((issue) => (
              <li
                key={issue.price_id}
                className="flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-[var(--radius-card)] bg-surface-2 px-2.5 py-2 text-sm"
              >
                <span className="font-medium text-text">
                  {issue.commodity} → {issue.currency}
                </span>
                <span className="tabular text-muted">{issue.date}</span>
                <span className="tabular text-negative" title={`stored as ${issue.value}`}>
                  {formatRate(issue.value_approx)}
                </span>
                <span className="text-faint">vs median</span>
                <span className="tabular text-muted" title={`median ${issue.median}`}>
                  {formatRate(issue.median_approx)}
                </span>
                <Badge tone="warning">{issue.deviation.toFixed(1)}× off</Badge>
                {issue.flagged ? null : <Badge tone="neutral">kept by you</Badge>}
                <span className="ml-auto flex items-center gap-1.5">
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy === issue.price_id}
                    onClick={() => {
                      void deleteRate(issue.price_id);
                    }}
                  >
                    Delete rate
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy === issue.price_id || !issue.flagged}
                    onClick={() => {
                      void keepRate(issue.price_id);
                    }}
                  >
                    {issue.flagged ? 'Keep it anyway' : 'Kept'}
                  </Button>
                </span>
              </li>
            ))}
          </ul>
        </HealthSection>

        <HealthSection
          id="zero-income"
          open={open}
          setOpen={setOpen}
          icon={<CircleSlash />}
          tone="warning"
          title="Months with little or no income"
          count={report.zeroIncomeMonths.length}
          explanation="Either nothing was posted, or so little that it stands out against every other month. Sometimes that is the truth; more often an import stopped part-way."
        >
          <ul className="space-y-1">
            {report.zeroIncomeMonths.map((issue) => (
              <li key={issue.month} className="flex items-center justify-between gap-3 text-sm">
                <Badge tone="warning">{formatMonth(issue.month)}</Badge>
                <span className="text-muted">
                  {issue.kind === 'none' ? (
                    'no income at all'
                  ) : (
                    <>
                      only <Money minor={issue.income_minor} commodity={ledger.base} />
                    </>
                  )}
                </span>
              </li>
            ))}
          </ul>
        </HealthSection>
      </CardBody>
    </Card>
  );
}

/**
 * A rate as a reader thinks of it. Rates span orders of magnitude (0.094 and
 * 10.6 are the same pair inverted), so significant digits beat fixed decimals.
 */
function formatRate(value: number): string {
  if (!Number.isFinite(value)) return '—';
  const abs = Math.abs(value);
  const digits = abs >= 100 ? 2 : abs >= 1 ? 4 : 6;
  return value.toFixed(digits).replace(/0+$/, '').replace(/\.$/, '');
}

function HealthSection({
  id,
  open,
  setOpen,
  icon,
  title,
  count,
  tone,
  explanation,
  children,
}: {
  id: string;
  open: string | null;
  setOpen(id: string | null): void;
  icon: React.ReactNode;
  title: string;
  count: number;
  tone: 'negative' | 'warning';
  explanation: string;
  children: React.ReactNode;
}) {
  if (count === 0) return null;
  const expanded = open === id;

  return (
    <div className="rounded-[var(--radius-card)] border border-border">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setOpen(expanded ? null : id)}
        className="flex w-full items-center gap-2.5 px-3 py-2.5 text-left"
      >
        <span className={cn('[&_svg]:size-4', tone === 'negative' ? 'text-negative' : 'text-warning')}>
          {icon}
        </span>
        <span className="min-w-0 flex-1 truncate text-sm font-medium text-text">{title}</span>
        <Badge tone={tone === 'negative' ? 'negative' : 'warning'}>{count}</Badge>
        <ChevronRight
          className={cn('size-3.5 text-muted transition-transform', expanded && 'rotate-90')}
          aria-hidden
        />
      </button>

      {expanded ? (
        <div className="space-y-2 border-t border-border px-3 py-2.5">
          <p className="text-xs text-muted">{explanation}</p>
          {children}
        </div>
      ) : null}
    </div>
  );
}

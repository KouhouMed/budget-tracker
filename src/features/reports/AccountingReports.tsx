/**
 * Accounting reports.
 *
 * These show **raw double-entry signs**, not the display signs the charts use.
 * A trial balance whose expenses had been flipped to read nicely would not
 * balance, and a general ledger that flipped income would disagree with the
 * register it exists to explain.
 */

import { useMemo, useState } from 'react';
import { CheckCircle2, ChevronRight, TriangleAlert } from 'lucide-react';

import { formatDate } from '@/domain/dates';
import {
  exportAmount,
  generalLedger,
  reconciliationReport,
  trialBalance,
  valueSelector,
  type ExportTable,
} from '@/domain/reports';
import { Badge, Card, CardBody, CardHeader, Money, cn } from '@/ui';
import { useReports } from './ReportContext';
import { DataTable } from './PositionReports';
import { NoRows, ReportShell, ReportStat } from './ReportShell';

// ---------------------------------------------------------------------------
// General ledger
// ---------------------------------------------------------------------------

export function GeneralLedgerReport() {
  const state = useReports();
  const { rows, amountOf, unit, ledger } = state;
  const [open, setOpen] = useState<string | null>(null);

  const report = useMemo(
    () => generalLedger(rows, amountOf, { nameOf: (row) => row.account_name }),
    [rows, amountOf],
  );

  const buildExport = (): ExportTable => ({
    name: 'General ledger',
    columns: ['Account', 'Date', 'Description', 'Memo', 'Debit', 'Credit', 'Balance'],
    rows: report.sections.flatMap((section) =>
      section.entries.map((entry) => [
        section.name,
        entry.date,
        entry.description,
        entry.memo ?? '',
        exportAmount(entry.debit, unit),
        exportAmount(entry.credit, unit),
        exportAmount(entry.balance, unit),
      ]),
    ),
  });

  return (
    <ReportShell
      title="General ledger"
      description="Every account, every entry, in date order, with a running balance. Raw double-entry signs — debits positive."
      buildExport={buildExport}
    >
      {report.sections.length === 0 ? (
        <NoRows what="ledger entries" />
      ) : (
        <>
          <div className="grid gap-2.5 sm:grid-cols-3">
            <ReportStat label="Accounts">{report.sections.length}</ReportStat>
            <ReportStat label="Total debits">
              <Money minor={report.debits} commodity={unit} dimZero={false} />
            </ReportStat>
            <ReportStat label="Total credits">
              <Money minor={report.credits} commodity={unit} dimZero={false} />
            </ReportStat>
          </div>

          <div className="space-y-2">
            {report.sections.map((section) => {
              const expanded = open === section.account_id;
              return (
                <Card key={section.account_id}>
                  <button
                    type="button"
                    aria-expanded={expanded}
                    onClick={() => setOpen(expanded ? null : section.account_id)}
                    className="flex w-full items-center gap-2.5 px-4 py-3 text-left"
                  >
                    <ChevronRight
                      className={cn(
                        'size-3.5 shrink-0 text-muted transition-transform motion-reduce:transition-none',
                        expanded && 'rotate-90',
                      )}
                      aria-hidden
                    />
                    <span className="min-w-0 flex-1 truncate text-sm font-medium">
                      {section.name}
                    </span>
                    <Badge>{section.entries.length}</Badge>
                    <Money
                      minor={section.closing}
                      commodity={unit}
                      className="text-sm font-semibold"
                    />
                  </button>

                  {expanded ? (
                    <CardBody className="overflow-x-auto border-t border-border px-0 py-0">
                      <table className="w-full min-w-[36rem] text-sm">
                        <thead>
                          <tr className="border-b border-border">
                            <th scope="col" className="px-3 py-2 text-left text-xs font-medium tracking-wide text-muted uppercase">Date</th>
                            <th scope="col" className="px-3 py-2 text-left text-xs font-medium tracking-wide text-muted uppercase">Description</th>
                            <th scope="col" className="px-3 py-2 text-left text-xs font-medium tracking-wide text-muted uppercase">Counterpart</th>
                            <th scope="col" className="px-3 py-2 text-right text-xs font-medium tracking-wide text-muted uppercase">Debit</th>
                            <th scope="col" className="px-3 py-2 text-right text-xs font-medium tracking-wide text-muted uppercase">Credit</th>
                            <th scope="col" className="px-3 py-2 text-right text-xs font-medium tracking-wide text-muted uppercase">Balance</th>
                          </tr>
                        </thead>
                        <tbody>
                          {section.entries.map((entry) => (
                            <tr key={entry.split_id} className="border-b border-border last:border-0">
                              <td className="tabular px-3 py-1.5 whitespace-nowrap text-muted">
                                {formatDate(entry.date)}
                              </td>
                              <td className="max-w-[15rem] truncate px-3 py-1.5">
                                {entry.description}
                              </td>
                              <td className="max-w-[13rem] truncate px-3 py-1.5 text-muted">
                                {entry.counterparts
                                  .map((id) => ledger.accountById.get(id)?.name ?? '—')
                                  .join(', ')}
                              </td>
                              <td className="tabular px-3 py-1.5 text-right">
                                {entry.debit === 0 ? (
                                  <span className="text-faint">—</span>
                                ) : (
                                  <Money minor={entry.debit} commodity={unit} />
                                )}
                              </td>
                              <td className="tabular px-3 py-1.5 text-right">
                                {entry.credit === 0 ? (
                                  <span className="text-faint">—</span>
                                ) : (
                                  <Money minor={entry.credit} commodity={unit} />
                                )}
                              </td>
                              <td className="tabular px-3 py-1.5 text-right font-medium">
                                <Money minor={entry.balance} commodity={unit} />
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </CardBody>
                  ) : null}
                </Card>
              );
            })}
          </div>
        </>
      )}
    </ReportShell>
  );
}

// ---------------------------------------------------------------------------
// Trial balance
// ---------------------------------------------------------------------------

export function TrialBalanceReport() {
  const state = useReports();
  const { rows, amountOf, unit, compiled } = state;

  const asOf = compiled.range.to ?? state.asOf;
  const trial = useMemo(() => trialBalance(rows, amountOf, asOf), [rows, amountOf, asOf]);
  const book = useMemo(() => trialBalance(rows, valueSelector, asOf), [rows, asOf]);

  const buildExport = (): ExportTable => ({
    name: 'Trial balance',
    columns: ['Account', 'Type', 'Debit', 'Credit'],
    rows: trial.rows.map((r) => [
      r.name,
      r.type,
      exportAmount(r.debit, unit),
      exportAmount(r.credit, unit),
    ]),
  });

  return (
    <ReportShell
      title="Trial balance"
      description={`Net balance per account at ${asOf}, split into debit and credit columns.`}
      buildExport={buildExport}
    >
      {trial.rows.length === 0 ? (
        <NoRows what="ledger entries" />
      ) : (
        <>
          <div
            className={cn(
              'flex items-start gap-2 rounded-[var(--radius-card)] border px-3 py-2.5 text-sm',
              trial.balanced
                ? 'border-positive bg-positive-soft'
                : 'border-negative bg-negative-soft',
            )}
          >
            {trial.balanced ? (
              <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-positive" aria-hidden />
            ) : (
              <TriangleAlert className="mt-0.5 size-4 shrink-0 text-negative" aria-hidden />
            )}
            <p>
              {trial.balanced ? (
                <>
                  The books balance. Every transaction&apos;s values sum to zero, so the ledger
                  itself is sound.
                </>
              ) : (
                <>
                  The books do <strong>not</strong> balance: transaction values are out by{' '}
                  <Money minor={book.difference} commodity={unit} dimZero={false} />. Something
                  wrote an unbalanced transaction.
                </>
              )}
            </p>
          </div>

          <div className="grid gap-2.5 sm:grid-cols-3">
            <ReportStat label="Total debits">
              <Money minor={trial.debits} commodity={unit} dimZero={false} />
            </ReportStat>
            <ReportStat label="Total credits">
              <Money minor={trial.credits} commodity={unit} dimZero={false} />
            </ReportStat>
            <ReportStat
              label="Column difference"
              tone={trial.difference === 0 ? 'default' : 'negative'}
              hint={
                trial.difference === 0
                  ? undefined
                  : 'Two commodities added together, or conversions rounding independently — not a broken ledger.'
              }
            >
              <Money minor={trial.difference} commodity={unit} dimZero={false} />
            </ReportStat>
          </div>

          <DataTable
            caption="Trial balance"
            columns={['Account', 'Debit', 'Credit']}
            rows={[
              ...trial.rows.map((row) => ({
                key: row.account_id,
                cells: [
                  row.name,
                  row.debit === 0 ? (
                    <span key="d" className="text-faint">
                      —
                    </span>
                  ) : (
                    <Money key="d" minor={row.debit} commodity={unit} />
                  ),
                  row.credit === 0 ? (
                    <span key="c" className="text-faint">
                      —
                    </span>
                  ) : (
                    <Money key="c" minor={row.credit} commodity={unit} />
                  ),
                ],
                onClick: () =>
                  state.openDrill(
                    row.name,
                    rows.filter((r) => r.account_id === row.account_id && r.date <= asOf),
                  ),
              })),
              {
                key: '__total__',
                cells: [
                  <strong key="t">Total</strong>,
                  <Money key="d" minor={trial.debits} commodity={unit} className="font-semibold" />,
                  <Money key="c" minor={trial.credits} commodity={unit} className="font-semibold" />,
                ],
              },
            ]}
          />
        </>
      )}
    </ReportShell>
  );
}

// ---------------------------------------------------------------------------
// Reconciliation
// ---------------------------------------------------------------------------

export function ReconciliationReport() {
  const state = useReports();
  const { rows, amountOf, unit, compiled } = state;

  const asOf = compiled.range.to ?? state.asOf;
  const report = useMemo(
    () => reconciliationReport(rows, amountOf, asOf),
    [rows, amountOf, asOf],
  );

  const buildExport = (): ExportTable => ({
    name: 'Reconciliation',
    columns: ['Account', 'Balance', 'Reconciled', 'Cleared', 'Unreconciled', 'Entries', 'Oldest'],
    rows: report.accounts.map((a) => [
      a.name,
      exportAmount(a.balance, unit),
      exportAmount(a.reconciled, unit),
      exportAmount(a.cleared, unit),
      exportAmount(a.unreconciled, unit),
      a.unreconciledCount,
      a.oldest ?? '',
    ]),
  });

  return (
    <ReportShell
      title="Reconciliation"
      description={`What has been checked against a statement and what has not, as at ${asOf}, with the unreconciled entries aged.`}
      buildExport={buildExport}
    >
      {report.accounts.length === 0 ? (
        <NoRows what="reconcilable account entries" />
      ) : (
        <>
          <div className="grid gap-2.5 sm:grid-cols-2">
            <ReportStat
              label="Unreconciled balance"
              tone={report.unreconciledCount > 0 ? 'negative' : 'positive'}
              hint={`Net of ${report.unreconciledCount.toLocaleString()} entries — the gap a statement still has to explain.`}
            >
              <Money minor={report.unreconciled} commodity={unit} dimZero={false} />
            </ReportStat>
            <ReportStat label="Accounts">{report.accounts.length}</ReportStat>
          </div>

          <Card>
            <CardHeader
              title="Unreconciled aging"
              description="How long each unreconciled entry has been sitting there. These are magnitudes — money in and money out both add to a bucket — so they total to more than the net balance above, which is the point: an old payment in and an old payment out are two things to check, not nothing."
            />
            <CardBody className="grid gap-2 sm:grid-cols-4">
              {report.buckets.map((bucket) => (
                <div
                  key={bucket.key}
                  className="rounded-[var(--radius-card)] border border-border px-3 py-2"
                >
                  <p className="text-xs text-muted">{bucket.label}</p>
                  <p className="tabular mt-0.5 text-sm font-semibold">
                    <Money minor={bucket.amount} commodity={unit} dimZero={false} />
                  </p>
                  <p className="text-xs text-faint">
                    {bucket.count} {bucket.count === 1 ? 'entry' : 'entries'}
                  </p>
                </div>
              ))}
            </CardBody>
          </Card>

          <DataTable
            caption="By account"
            columns={['Account', 'Balance', 'Reconciled', 'Cleared', 'Unreconciled', 'Oldest']}
            rows={report.accounts.map((account) => ({
              key: account.account_id,
              cells: [
                account.name,
                <Money key="b" minor={account.balance} commodity={unit} />,
                <Money key="r" minor={account.reconciled} commodity={unit} />,
                <Money key="c" minor={account.cleared} commodity={unit} />,
                <Money key="u" minor={account.unreconciled} commodity={unit} tone="semantic" />,
                account.oldest ? formatDate(account.oldest) : '—',
              ],
              onClick: () =>
                state.openDrill(
                  `${account.name} — unreconciled`,
                  rows.filter(
                    (r) =>
                      r.account_id === account.account_id &&
                      r.reconcile_state === 'n' &&
                      r.date <= asOf,
                  ),
                ),
            }))}
          />
        </>
      )}
    </ReportShell>
  );
}

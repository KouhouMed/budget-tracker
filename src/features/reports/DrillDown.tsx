/**
 * The drill-down panel.
 *
 * Every figure in every report is clickable, and every click lands here: the
 * exact rows that produced the number, with a link into the register. A report
 * you cannot get behind is a report you have to take on faith, and this ledger
 * has already proved it can be quietly wrong.
 */

import { useMemo } from 'react';
import { ArrowUpRight } from 'lucide-react';
import { Link } from 'react-router';

import { formatDate } from '@/domain/dates';
import type { ReportRow } from '@/domain/reports';
import { Money, Sheet, SheetContent, Table, TBody, TD, TH, THead, TR } from '@/ui';
import { useReports } from './ReportContext';

export function DrillDownPanel() {
  const { drill, closeDrill, ledger, amountOf, unit, fxMode } = useReports();

  const rows = useMemo(() => {
    if (!drill) return [];
    return [...drill.rows].sort(
      (a, b) => b.date.localeCompare(a.date) || a.account_name.localeCompare(b.account_name),
    );
  }, [drill]);

  const total = useMemo(() => rows.reduce((sum, row) => sum + amountOf(row), 0), [rows, amountOf]);

  if (!drill) return null;

  return (
    <Sheet open onOpenChange={(open) => !open && closeDrill()}>
      <SheetContent
        size="lg"
        title={drill.title}
        description={`${rows.length.toLocaleString()} ${rows.length === 1 ? 'entry' : 'entries'} behind this figure.`}
      >
        {/* Raw double-entry signs, matching the register these rows link into
            — income is a credit and so reads negative here, even where the
            report above showed it as a positive magnitude. Saying which
            convention is on screen costs one word and prevents the reading that
            the two figures disagree. */}
        <div className="mb-3 flex items-center justify-between gap-3 rounded-[var(--radius-card)] bg-surface-2 px-3 py-2">
          <span className="text-sm text-muted">
            Total <span className="text-faint">(ledger signs — debits positive)</span>
          </span>
          <Money minor={total} commodity={unit} dimZero={false} className="text-sm font-semibold" />
        </div>

        {rows.length === 0 ? (
          <p className="py-8 text-center text-sm text-muted">Nothing behind this figure.</p>
        ) : (
          <div className="overflow-x-auto">
            <Table>
              <THead>
                <TR>
                  <TH>Date</TH>
                  <TH>Description</TH>
                  <TH>Account</TH>
                  <TH numeric>Amount</TH>
                  <TH>
                    <span className="sr-only">Open</span>
                  </TH>
                </TR>
              </THead>
              <TBody>
                {rows.slice(0, 500).map((row) => (
                  <DrillRow key={row.split_id} row={row} amount={amountOf(row)} unit={unit} />
                ))}
              </TBody>
            </Table>
            {rows.length > 500 ? (
              <p className="px-3 py-2 text-xs text-faint">
                Showing the 500 most recent of {rows.length.toLocaleString()}. Narrow the filter to
                see the rest.
              </p>
            ) : null}
          </div>
        )}

        {fxMode !== 'native' ? (
          <p className="mt-3 text-xs text-faint">
            Amounts are converted to {ledger.base.code}. The register shows them in each
            account&apos;s own currency.
          </p>
        ) : null}
      </SheetContent>
    </Sheet>
  );
}

function DrillRow({
  row,
  amount,
  unit,
}: {
  row: ReportRow;
  amount: number;
  unit: { code: string; fraction: number; symbol?: string | null };
}) {
  return (
    <TR>
      <TD className="tabular whitespace-nowrap text-muted">{formatDate(row.date)}</TD>
      <TD className="max-w-[16rem] truncate">{row.description}</TD>
      <TD className="max-w-[14rem] truncate text-muted">{row.account_name}</TD>
      <TD numeric>
        <Money minor={amount} commodity={unit} tone="semantic" />
      </TD>
      <TD>
        <Link
          to={`/accounts/${row.account_id}`}
          className="inline-flex items-center text-muted hover:text-accent"
          aria-label={`Open ${row.account_name} in the register`}
        >
          <ArrowUpRight className="size-3.5" />
        </Link>
      </TD>
    </TR>
  );
}

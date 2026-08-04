/**
 * The frame every report sits in.
 *
 * One shell means the filter bar, the currency toggle, the export menu and the
 * drill-down panel behave identically on eighteen screens. It also means the
 * two warnings that make a figure untrustworthy — a mixed-currency total and a
 * missing rate — are shown by the shell rather than remembered by each report.
 */

import { useMemo, useState, type ReactNode } from 'react';
import { Download, Info, TriangleAlert } from 'lucide-react';

import { accountOptions } from '@/features/ledger/groups';
import {
  exportFileName,
  toCsv,
  toJson,
  FX_MODES,
  FX_MODE_HINTS,
  FX_MODE_LABELS,
  type ExportTable,
} from '@/domain/reports';
import { FilterBar } from '@/features/filters/FilterBar';
import {
  Badge,
  Button,
  Menu,
  MenuContent,
  MenuItem,
  MenuLabel,
  MenuSeparator,
  MenuTrigger,
  Segmented,
  useToast,
} from '@/ui';
import { useReports } from './ReportContext';
import { DrillDownPanel } from './DrillDown';
import { downloadNodeAsPng, downloadText } from './download';
import {
  accountsTable,
  describeExport,
  downloadWorkbook,
  printReport,
  splitsTable,
  transactionsTable,
  withProvenance,
  type LedgerExportInput,
} from './exports';

export interface ReportShellProps {
  title: string;
  description: string;
  /** Builds the CSV/JSON payload on demand — never on every render. */
  buildExport?: () => ExportTable;
  /** Extra controls, e.g. a chart-type switch. */
  controls?: ReactNode;
  children: ReactNode;
}

export function ReportShell({
  title,
  description,
  buildExport,
  controls,
  children,
}: ReportShellProps) {
  const state = useReports();
  const toast = useToast();
  const [captureRef, setCaptureRef] = useState<HTMLDivElement | null>(null);

  const { ledger } = state;

  const accountItems = useMemo(
    () =>
      accountOptions(ledger.accounts, ledger.fullNames, {
        types: ['ASSET', 'BANK', 'CASH', 'CREDIT', 'LIABILITY', 'EQUITY', 'STOCK', 'MUTUAL', 'RECEIVABLE', 'PAYABLE'],
      }),
    [ledger.accounts, ledger.fullNames],
  );
  const categoryItems = useMemo(
    () => accountOptions(ledger.accounts, ledger.fullNames, { types: ['INCOME', 'EXPENSE'] }),
    [ledger.accounts, ledger.fullNames],
  );
  const currencies = useMemo(() => ledger.commodities.map((c) => c.code), [ledger.commodities]);
  const tags = useMemo(() => {
    const set = new Set<string>();
    for (const t of ledger.transactions) for (const tag of t.tags) set.add(tag);
    return [...set].sort();
  }, [ledger.transactions]);

  /** Everything an export needs to state where its numbers came from. */
  const provenance = useMemo(
    () =>
      describeExport({
        title,
        asOf: state.asOf,
        fxMode: FX_MODE_LABELS[state.fxMode],
        chips: state.chips,
        matched: state.rows.length,
        total: state.allRows.length,
      }),
    [title, state.asOf, state.fxMode, state.chips, state.rows.length, state.allRows.length],
  );

  const ledgerInput = (): LedgerExportInput => ({
    rows: state.rows,
    accounts: ledger.accounts,
    unit: state.unit,
    amountOf: state.amountOf,
  });

  const exportAs = (
    kind: 'csv' | 'json' | 'png' | 'xlsx' | 'print' | 'transactions' | 'splits' | 'accounts',
  ): void => {
    try {
      if (kind === 'print') {
        printReport(title, provenance[1] ?? '');
        return;
      }

      if (kind === 'png') {
        if (!captureRef) throw new Error('nothing on screen to capture yet');
        void downloadNodeAsPng(captureRef, exportFileName(title, 'png', state.asOf)).catch(
          (err: unknown) => {
            toast.error('Could not export the image', err instanceof Error ? err.message : String(err));
          },
        );
        return;
      }

      if (kind === 'transactions' || kind === 'splits' || kind === 'accounts') {
        const input = ledgerInput();
        const table =
          kind === 'transactions'
            ? transactionsTable(input)
            : kind === 'splits'
              ? splitsTable(input)
              : accountsTable(input);
        downloadText(
          withProvenance(toCsv(table), provenance),
          exportFileName(table.name, 'csv', state.asOf),
          'text/csv',
        );
        return;
      }

      if (kind === 'xlsx') {
        const input = ledgerInput();
        const tables = [transactionsTable(input), accountsTable(input)];
        if (buildExport) tables.push(buildExport());
        void downloadWorkbook(
          exportFileName(title, 'xlsx', state.asOf),
          provenance,
          tables,
        ).catch((err: unknown) => {
          toast.error('Could not build the workbook', err instanceof Error ? err.message : String(err));
        });
        return;
      }

      if (!buildExport) throw new Error('this report has no tabular form');
      const table = buildExport();
      if (kind === 'csv') {
        downloadText(
          withProvenance(toCsv(table), provenance),
          exportFileName(title, 'csv', state.asOf),
          'text/csv',
        );
      } else {
        downloadText(
          toJson({
            report: title,
            asOf: state.asOf,
            currency: state.fxMode,
            filter: provenance,
            table,
          }),
          exportFileName(title, 'json', state.asOf),
          'application/json',
        );
      }
    } catch (err) {
      toast.error('Export failed', err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="space-y-4">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-xl font-semibold tracking-tight text-text">{title}</h2>
          <p className="mt-0.5 max-w-2xl text-sm text-muted">{description}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {controls}
          <Segmented
            ariaLabel="Currency"
            value={state.fxMode}
            onChange={state.setFxMode}
            options={FX_MODES.map((mode) => ({
              value: mode,
              label: FX_MODE_LABELS[mode],
              title: FX_MODE_HINTS[mode],
            }))}
          />
          <Menu>
            <MenuTrigger asChild>
              <Button variant="outline" size="sm">
                <Download className="size-3.5" />
                Export
              </Button>
            </MenuTrigger>
            <MenuContent>
              <MenuLabel>This report</MenuLabel>
              <MenuItem disabled={!buildExport} onSelect={() => exportAs('csv')}>
                CSV
              </MenuItem>
              <MenuItem disabled={!buildExport} onSelect={() => exportAs('json')}>
                JSON
              </MenuItem>
              <MenuItem onSelect={() => exportAs('png')}>PNG image</MenuItem>
              <MenuItem onSelect={() => exportAs('print')}>Print / save as PDF</MenuItem>
              <MenuSeparator />
              <MenuLabel>The filtered ledger</MenuLabel>
              <MenuItem onSelect={() => exportAs('transactions')}>Transactions (CSV)</MenuItem>
              <MenuItem onSelect={() => exportAs('splits')}>Splits (CSV)</MenuItem>
              <MenuItem onSelect={() => exportAs('accounts')}>Accounts (CSV)</MenuItem>
              <MenuItem onSelect={() => exportAs('xlsx')}>Workbook (XLSX)</MenuItem>
            </MenuContent>
          </Menu>
        </div>
      </header>

      <FilterBar
        filter={state.filter}
        onChange={state.setFilter}
        chips={state.chips}
        accountItems={accountItems}
        categoryItems={categoryItems}
        currencies={currencies}
        tags={tags}
        unit={ledger.base}
        matchCount={state.rows.length}
        totalCount={state.allRows.length}
      />

      <p className="flex items-start gap-1.5 text-xs text-faint">
        <Info className="mt-px size-3 shrink-0" aria-hidden />
        {FX_MODE_HINTS[state.fxMode]}
      </p>

      {state.mixed ? (
        <Warning>
          These figures add {state.commodities.join(' and ')} together as if they were the same
          unit. Switch to a EUR view to compare them.
        </Warning>
      ) : null}

      {state.missing.length > 0 ? (
        <Warning>
          {state.missing.length.toLocaleString()} entries have no exchange rate on their date and
          count as zero here, so every total below is understated. Check Data health on the
          dashboard.
        </Warning>
      ) : null}

      {/*
        The printed page needs a title and the filter that produced it — on
        screen both are already in the header and the chips above, and neither
        survives `@media print`, which hides the app chrome.
      */}
      <div className="print-only">
        <h1>{title}</h1>
        <ul>
          {provenance.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      </div>

      <div
        ref={setCaptureRef}
        data-print-region=""
        className="space-y-4 rounded-[var(--radius-card)]"
      >
        {children}
      </div>

      <DrillDownPanel />
    </div>
  );
}

function Warning({ children }: { children: ReactNode }) {
  return (
    <div className="flex items-start gap-2 rounded-[var(--radius-card)] border border-warning bg-warning-soft px-3 py-2 text-sm text-text">
      <TriangleAlert className="mt-0.5 size-3.5 shrink-0 text-warning" aria-hidden />
      <p>{children}</p>
    </div>
  );
}

/** A headline figure above a chart. */
export function ReportStat({
  label,
  children,
  tone = 'default',
  hint,
}: {
  label: string;
  children: ReactNode;
  tone?: 'default' | 'positive' | 'negative';
  hint?: ReactNode;
}) {
  return (
    <div className="rounded-[var(--radius-card)] border border-border bg-surface px-3.5 py-3">
      <p className="text-xs font-medium tracking-wide text-muted uppercase">{label}</p>
      <p
        className={
          tone === 'positive'
            ? 'tabular mt-1 text-lg font-semibold text-positive'
            : tone === 'negative'
              ? 'tabular mt-1 text-lg font-semibold text-negative'
              : 'tabular mt-1 text-lg font-semibold text-text'
        }
      >
        {children}
      </p>
      {hint ? <p className="mt-0.5 text-xs text-faint">{hint}</p> : null}
    </div>
  );
}

/** Marks a report that has nothing to show, distinctly from one showing zeros. */
export function NoRows({ what }: { what: string }) {
  return (
    <div className="rounded-[var(--radius-card)] border border-dashed border-border-strong px-6 py-12 text-center">
      <p className="text-sm text-muted">No {what} match the current filter.</p>
      <Badge className="mt-2">Widen the date range or clear a chip</Badge>
    </div>
  );
}

/**
 * Settings → Import. A working file picker that runs the GnuCash importer and
 * shows the structured report.
 */

import { useCallback, useRef, useState } from 'react';
import { FileUp, Upload } from 'lucide-react';
import {
  importGnuCashFileList,
  type ImportReport,
} from '@/features/import/gnucash';
import {
  Badge,
  Button,
  Card,
  CardBody,
  CardHeader,
  Table,
  TBody,
  TD,
  TH,
  THead,
  TR,
  useToast,
} from '@/ui';

const ACCEPT = '.gnucash,.xac,.gnc,.xml,application/x-gnucash,application/gzip';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function ImportPanel() {
  const inputRef = useRef<HTMLInputElement>(null);
  const toast = useToast();

  const [busy, setBusy] = useState(false);
  const [stage, setStage] = useState<string>('');
  const [progress, setProgress] = useState(0);
  const [report, setReport] = useState<ImportReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);

  const run = useCallback(
    async (files: File[]) => {
      if (files.length === 0) return;

      setBusy(true);
      setError(null);
      setReport(null);
      setProgress(0);

      try {
        const result = await importGnuCashFileList(files, {
          onProgress: (fraction, currentStage) => {
            setProgress(fraction);
            setStage(currentStage);
          },
        });
        setReport(result);
        toast.success(
          'Import complete',
          `${result.transactions.imported} transactions, ${result.accounts.created + result.accounts.matched} accounts.`,
        );
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        setError(message);
        // Import failures are never rounded over — the message says exactly
        // which record refused to convert.
        toast.error('Import failed', message);
      } finally {
        setBusy(false);
        setStage('');
        setProgress(0);
      }
    },
    [toast],
  );

  return (
    <Card>
      <CardHeader
        title="Import from GnuCash"
        description="Select one or more .gnucash / .xac files — gzipped or plain. Both files merge into a single ledger, and re-importing matches what is already there instead of duplicating it."
      />

      <CardBody className="space-y-4">
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            void run(Array.from(e.dataTransfer.files));
          }}
          className={[
            'flex flex-col items-center justify-center rounded-[var(--radius-card)]',
            'border border-dashed px-6 py-10 text-center transition-colors',
            dragging ? 'border-accent bg-accent-soft/40' : 'border-border-strong',
          ].join(' ')}
        >
          <FileUp className="mb-3 size-6 text-faint" />
          <p className="text-sm font-medium text-text">Drop your GnuCash files here</p>
          <p className="mt-1 text-sm text-muted">Nothing leaves this device.</p>

          <input
            ref={inputRef}
            type="file"
            multiple
            accept={ACCEPT}
            className="sr-only"
            onChange={(e) => {
              void run(Array.from(e.target.files ?? []));
              // Reset so picking the same file twice fires a change event.
              e.target.value = '';
            }}
          />

          <Button className="mt-5" onClick={() => inputRef.current?.click()} loading={busy}>
            <Upload />
            {busy ? 'Importing…' : 'Choose files'}
          </Button>
        </div>

        {busy ? (
          <div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-2">
              <div
                className="h-full rounded-full bg-accent transition-[width] duration-200"
                style={{ width: `${Math.round(progress * 100)}%` }}
              />
            </div>
            <p className="mt-2 text-xs text-muted">
              {stage ? `${stage}…` : 'Working…'} {Math.round(progress * 100)}%
            </p>
          </div>
        ) : null}

        {error ? (
          <div className="rounded-[var(--radius-card)] border border-negative bg-negative-soft px-4 py-3">
            <p className="text-sm font-medium text-negative">Import failed</p>
            <p className="mt-1 text-sm break-words text-text">{error}</p>
          </div>
        ) : null}

        {report ? <ImportReportView report={report} /> : null}
      </CardBody>
    </Card>
  );
}

function ImportReportView({ report }: { report: ImportReport }) {
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone="positive" dot>
          {report.transactions.imported} transactions imported
        </Badge>
        <Badge tone="accent">{report.accounts.created} accounts created</Badge>
        {report.accounts.matched > 0 ? (
          <Badge>{report.accounts.matched} accounts matched</Badge>
        ) : null}
        {report.transactions.duplicatesSkipped > 0 ? (
          <Badge>{report.transactions.duplicatesSkipped} duplicates skipped</Badge>
        ) : null}
        {report.unbalanced.length > 0 ? (
          <Badge tone="negative" dot>
            {report.unbalanced.length} unbalanced
          </Badge>
        ) : null}
        {report.missingPrices.length > 0 ? (
          <Badge tone="warning" dot>
            {report.missingPrices.length} missing rates
          </Badge>
        ) : null}
        <span className="text-xs text-faint">in {(report.durationMs / 1000).toFixed(1)}s</span>
      </div>

      <section>
        <h3 className="mb-2 text-xs font-medium tracking-wide text-muted uppercase">Files</h3>
        <Table>
          <THead>
            <TR>
              <TH>File</TH>
              <TH>Size</TH>
              <TH>Format</TH>
              <TH numeric>Accounts</TH>
              <TH numeric>Transactions</TH>
              <TH numeric>Prices</TH>
            </TR>
          </THead>
          <TBody>
            {report.files.map((file) => (
              <TR key={file.name}>
                <TD className="font-medium">{file.name}</TD>
                <TD>{formatBytes(file.bytes)}</TD>
                <TD>{file.gzipped ? 'gzipped XML' : 'plain XML'}</TD>
                <TD numeric>{file.accounts}</TD>
                <TD numeric>{file.transactions}</TD>
                <TD numeric>{file.prices}</TD>
              </TR>
            ))}
          </TBody>
        </Table>
      </section>

      <section>
        <h3 className="mb-2 text-xs font-medium tracking-wide text-muted uppercase">Result</h3>
        <Table>
          <THead>
            <TR>
              <TH>Record</TH>
              <TH numeric>Created</TH>
              <TH numeric>Matched / skipped</TH>
            </TR>
          </THead>
          <TBody>
            <TR>
              <TD>Commodities</TD>
              <TD numeric>{report.commodities.created}</TD>
              <TD numeric>{report.commodities.matched}</TD>
            </TR>
            <TR>
              <TD>Accounts</TD>
              <TD numeric>{report.accounts.created}</TD>
              <TD numeric>{report.accounts.matched}</TD>
            </TR>
            <TR>
              <TD>Prices</TD>
              <TD numeric>{report.prices.created}</TD>
              <TD numeric>{report.prices.skipped}</TD>
            </TR>
            <TR>
              <TD>Transactions</TD>
              <TD numeric>{report.transactions.imported}</TD>
              <TD numeric>{report.transactions.duplicatesSkipped}</TD>
            </TR>
            <TR>
              <TD>Splits</TD>
              <TD numeric>{report.transactions.splitsImported}</TD>
              <TD numeric>—</TD>
            </TR>
          </TBody>
        </Table>
      </section>

      {report.unbalanced.length > 0 ? (
        <section>
          <h3 className="mb-2 text-xs font-medium tracking-wide text-negative uppercase">
            Unbalanced transactions — not imported
          </h3>
          <Table>
            <THead>
              <TR>
                <TH>Date</TH>
                <TH>Description</TH>
                <TH numeric>Imbalance</TH>
              </TR>
            </THead>
            <TBody>
              {report.unbalanced.slice(0, 25).map((t) => (
                <TR key={t.legacy_id}>
                  <TD>{t.date_posted}</TD>
                  <TD>{t.description}</TD>
                  <TD numeric className="text-negative">
                    {t.imbalance_minor} ({t.currency})
                  </TD>
                </TR>
              ))}
            </TBody>
          </Table>
        </section>
      ) : null}

      {report.missingPrices.length > 0 ? (
        <section>
          <h3 className="mb-2 text-xs font-medium tracking-wide text-warning uppercase">
            Missing exchange rates
          </h3>
          <Table>
            <THead>
              <TR>
                <TH>Pair</TH>
                <TH>Date</TH>
              </TR>
            </THead>
            <TBody>
              {report.missingPrices.slice(0, 25).map((p) => (
                <TR key={`${p.from}-${p.to}-${p.date}`}>
                  <TD>
                    {p.from} → {p.to}
                  </TD>
                  <TD>{p.date}</TD>
                </TR>
              ))}
            </TBody>
          </Table>
        </section>
      ) : null}

      {report.implausiblePrices.length > 0 ? (
        <section>
          <h3 className="mb-2 text-xs font-medium tracking-wide text-warning uppercase">
            Implausible exchange rates
          </h3>
          <p className="mb-2 text-sm text-muted">
            Imported, but excluded from conversion until you decide. Each is more than 4× away
            from its own pair&apos;s median — GnuCash writes these when an amount is typed into
            the transfer dialog&apos;s rate field. Review them under Data health.
          </p>
          <Table>
            <THead>
              <TR>
                <TH>Pair</TH>
                <TH>Date</TH>
                <TH numeric>Stored</TH>
                <TH numeric>Median</TH>
                <TH numeric>Off by</TH>
              </TR>
            </THead>
            <TBody>
              {report.implausiblePrices.slice(0, 25).map((p) => (
                <TR key={`${p.commodity}-${p.currency}-${p.date}`}>
                  <TD>
                    {p.commodity} → {p.currency}
                  </TD>
                  <TD>{p.date}</TD>
                  <TD numeric>{p.value}</TD>
                  <TD numeric>{p.median}</TD>
                  <TD numeric>{p.deviation.toFixed(1)}×</TD>
                </TR>
              ))}
            </TBody>
          </Table>
        </section>
      ) : null}

      {report.warnings.length > 0 ? (
        <details className="rounded-[var(--radius-card)] border border-border bg-surface-2 px-4 py-3">
          <summary className="cursor-pointer text-sm font-medium text-text">
            {report.warnings.length} warnings
          </summary>
          <ul className="mt-2 space-y-1 text-sm text-muted">
            {report.warnings.slice(0, 50).map((w, i) => (
              <li key={i}>{w}</li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}

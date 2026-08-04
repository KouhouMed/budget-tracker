/**
 * The GnuCash importer's structured report.
 *
 * Split out of `ImportPanel` when the panel grew to cover four formats: a
 * GnuCash file produces accounts, prices, commodities and exchange-rate
 * warnings that no statement format has, and that report has nothing to say
 * about a CSV.
 */

import type { ImportReport } from '@/features/import/gnucash';
import { Badge, Table, TBody, TD, TH, THead, TR } from '@/ui';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function GnuCashReportView({ report }: { report: ImportReport }) {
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

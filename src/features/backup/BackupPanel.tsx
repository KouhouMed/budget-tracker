/**
 * Export and restore a full-ledger backup.
 *
 * Distinct from the report exports on the Reports pages: those are a filtered
 * view in CSV, useful for a spreadsheet and useless for reconstruction. This
 * writes every row of every synced table and reads it back exactly.
 */

import { useCallback, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Download, Upload, ShieldAlert } from 'lucide-react';

import { db } from '@/db/db';
import { exportBackup, restoreBackup, type RestoreMode } from '@/db/backup';
import {
  BackupError,
  backupFileName,
  parseBackup,
  serializeBackup,
  summarizeBackup,
  type Backup,
} from '@/domain/backup';
import { isSyncConfigured } from '@/sync/supabase';
import { useUiPref, PREF_KEYS } from '@/ui/prefs';
import {
  Button,
  Card,
  CardBody,
  CardHeader,
  Segmented,
  Table,
  TBody,
  TD,
  TH,
  THead,
  TR,
  useToast,
  type SegmentOption,
} from '@/ui';

const MODE_OPTIONS: ReadonlyArray<SegmentOption<RestoreMode>> = [
  { value: 'replace', label: 'Replace' },
  { value: 'merge', label: 'Merge' },
];

export function BackupPanel() {
  const toast = useToast();
  const inputRef = useRef<HTMLInputElement>(null);

  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<Backup | null>(null);
  const [mode, setMode] = useState<RestoreMode>('replace');
  const [error, setError] = useState<string | null>(null);
  const [lastExport, setLastExport] = useUiPref<string | null>(PREF_KEYS.lastBackupAt, null);

  const rowCount = useLiveQuery(
    async () => (await db.transactions.filter((t) => t.deleted_at === null).count()) ?? 0,
    [],
  );

  const handleExport = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const backup = await exportBackup(db);
      const blob = new Blob([serializeBackup(backup)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = backupFileName(backup.exported_at);
      a.click();
      URL.revokeObjectURL(url);

      const total = summarizeBackup(backup).total;
      setLastExport(backup.exported_at);
      toast.success('Backup downloaded', `${total.toLocaleString()} rows written.`);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      setError(message);
      toast.error('Export failed', message);
    } finally {
      setBusy(false);
    }
  }, [setLastExport, toast]);

  const handleFile = useCallback(async (file: File) => {
    setError(null);
    setPending(null);
    try {
      const backup = parseBackup(await file.text(), db.verno);
      setPending(backup);
    } catch (e) {
      const message = e instanceof BackupError || e instanceof Error ? e.message : String(e);
      setError(message);
    }
  }, []);

  const handleRestore = useCallback(async () => {
    if (!pending) return;
    setBusy(true);
    try {
      const report = await restoreBackup(pending, mode, db);
      setPending(null);
      toast.success(
        'Backup restored',
        `${report.written.toLocaleString()} rows written` +
          (report.skipped > 0 ? `, ${report.skipped.toLocaleString()} kept as newer` : '') +
          '. Reload to see it everywhere.',
      );
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      setError(message);
      toast.error('Restore failed', message);
    } finally {
      setBusy(false);
    }
  }, [mode, pending, toast]);

  const atRisk = !isSyncConfigured() && !lastExport && (rowCount ?? 0) > 0;
  const summary = pending ? summarizeBackup(pending) : null;

  return (
    <Card>
      <CardHeader
        title="Backup"
        description="Every row of every table, in one file that restores exactly."
      />
      <CardBody className="space-y-5">
        {atRisk ? (
          <div
            role="status"
            className="flex gap-3 rounded-lg border border-warning/40 bg-warning/10 p-3 text-sm"
          >
            <ShieldAlert className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
            <p>
              This ledger exists only in this browser. Sync is not configured and you have never
              exported a backup — clearing site data would lose all{' '}
              {(rowCount ?? 0).toLocaleString()} transactions.
            </p>
          </div>
        ) : null}

        <div className="flex flex-wrap gap-3">
          <Button onClick={() => void handleExport()} loading={busy}>
            <Download className="size-4" aria-hidden />
            Download backup
          </Button>
          <Button
            variant="secondary"
            onClick={() => inputRef.current?.click()}
            disabled={busy}
          >
            <Upload className="size-4" aria-hidden />
            Restore from file…
          </Button>
          <input
            ref={inputRef}
            type="file"
            accept="application/json,.json"
            className="sr-only"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void handleFile(file);
              e.target.value = '';
            }}
          />
        </div>

        {lastExport ? (
          <p className="text-xs text-faint">
            Last backup {new Date(lastExport).toLocaleString()}.
          </p>
        ) : null}

        {error ? (
          <pre className="overflow-x-auto rounded-lg border border-danger/40 bg-danger/10 p-3 text-xs whitespace-pre-wrap text-danger">
            {error}
          </pre>
        ) : null}

        {summary ? (
          <div className="space-y-3 rounded-lg border border-subtle p-3">
            <p className="text-sm">
              Backup from{' '}
              <strong>
                {summary.exported_at ? new Date(summary.exported_at).toLocaleString() : 'unknown date'}
              </strong>{' '}
              — {summary.total.toLocaleString()} rows.
            </p>

            <Segmented<RestoreMode>
              ariaLabel="How to apply the backup"
              value={mode}
              onChange={setMode}
              options={MODE_OPTIONS}
            />
            <p className="text-xs text-muted">
              {mode === 'replace'
                ? 'Erases everything currently in this database, then writes the backup. Use when restoring onto a new device.'
                : 'Keeps rows that are newer than the backup’s copy. Use when merging an old backup into a live ledger.'}
            </p>

            <div className="max-h-56 overflow-y-auto">
              <Table>
                <THead>
                  <TR>
                    <TH>Table</TH>
                    <TH numeric>Rows</TH>
                  </TR>
                </THead>
                <TBody>
                  {summary.perTable
                    .filter((t) => t.rows > 0)
                    .map((t) => (
                      <TR key={t.table}>
                        <TD>{t.table}</TD>
                        <TD numeric>{t.rows.toLocaleString()}</TD>
                      </TR>
                    ))}
                </TBody>
              </Table>
            </div>

            <div className="flex gap-3">
              <Button
                onClick={() => void handleRestore()}
                loading={busy}
                variant={mode === 'replace' ? 'danger' : 'primary'}
              >
                {mode === 'replace' ? 'Erase and restore' : 'Merge into ledger'}
              </Button>
              <Button variant="ghost" onClick={() => setPending(null)} disabled={busy}>
                Cancel
              </Button>
            </div>
          </div>
        ) : null}
      </CardBody>
    </Card>
  );
}

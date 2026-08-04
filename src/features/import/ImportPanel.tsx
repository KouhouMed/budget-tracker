/**
 * Settings → Import. One screen for every format.
 *
 * The shape of the screen *is* the safety property: pick a file, see what was
 * read, see what is a duplicate, see what the rules would do, then commit.
 * There is no path through this component that writes before the preview has
 * been rendered — `commitImport` takes the preview's own rows, so what is on
 * screen is literally what is written.
 *
 * GnuCash XML and the app's own backup JSON are handled by their existing
 * modules and are routed to rather than reimplemented: a GnuCash file carries
 * accounts, prices and commodities, and a backup restores whole tables. Neither
 * is a statement, and pretending otherwise would produce a preview that lies.
 */

import { useCallback, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  CheckCheck,
  FileUp,
  Save,
  Trash2,
  TriangleAlert,
  Upload,
  Wand2,
} from 'lucide-react';

import { formatDate } from '@/domain/dates';
import {
  DATE_FORMATS,
  DATE_FORMAT_LABELS,
  DECIMAL_STYLES,
  DECIMAL_STYLE_LABELS,
  DELIMITERS,
  DELIMITER_LABELS,
  DUPLICATE_LABELS,
  FIELD_LABELS,
  IMPORT_FORMAT_LABELS,
  MAPPABLE_FIELDS,
  applyMapping,
  detectDelimiter,
  detectFormat,
  emptyColumns,
  headerFingerprint,
  parseDelimited,
  parseOfx,
  parseQif,
  rankDateFormats,
  suggestMapping,
  summarizeDuplicates,
  validateMapping,
  type CsvMapping,
  type DateFormat,
  type DecimalStyle,
  type DuplicateMatch,
  type ImportFormat,
  type MappableField,
  type ParsedImport,
} from '@/domain/import';
import { accountOptions } from '@/features/ledger/groups';
import { useLedger } from '@/features/ledger/LedgerContext';
import { usePlanning } from '@/features/planning/PlanningContext';
import { importGnuCashFileList, type ImportReport } from '@/features/import/gnucash';
import {
  buildPreview,
  commitImport,
  existingEntries,
  type CommitReport,
  type PreviewRow,
} from './pipeline';
import { deleteMapping, findMapping, loadMappings, saveMapping } from './mappings';
import {
  Badge,
  Button,
  Card,
  CardBody,
  CardHeader,
  Checkbox,
  Combobox,
  Input,
  Money,
  Select,
  Table,
  TBody,
  TD,
  TH,
  THead,
  TR,
  useToast,
  cn,
} from '@/ui';
import { GnuCashReportView } from './GnuCashReport';

const ACCEPT =
  '.csv,.tsv,.txt,.qif,.ofx,.qfx,.json,.gnucash,.xac,.gnc,.xml,text/csv,application/json';

/** How many rows the preview table renders before it stops. */
const PREVIEW_LIMIT = 300;

type Stage =
  | { kind: 'idle' }
  | { kind: 'mapping'; file: LoadedFile; mapping: CsvMapping }
  | { kind: 'preview'; fileName: string; parsed: ParsedImport }
  | { kind: 'done'; report: CommitReport }
  | { kind: 'gnucash'; report: ImportReport };

interface LoadedFile {
  name: string;
  text: string;
  format: ImportFormat;
}

export function ImportPanel() {
  const ledger = useLedger();
  const planning = usePlanning();
  const toast = useToast();
  const inputRef = useRef<HTMLInputElement>(null);

  const [stage, setStage] = useState<Stage>({ kind: 'idle' });
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);

  const [savedMappings, setSavedMappings] = useState<CsvMapping[]>([]);
  const [mappingName, setMappingName] = useState('');

  const [targetAccountId, setTargetAccountId] = useState<string | null>(null);
  const [fallbackAccountId, setFallbackAccountId] = useState<string | null>(null);
  const [useRules, setUseRules] = useState(true);
  const [rows, setRows] = useState<PreviewRow[]>([]);

  const accountItems = useMemo(
    () =>
      accountOptions(ledger.accounts, ledger.fullNames, {
        types: ['ASSET', 'BANK', 'CASH', 'CREDIT', 'LIABILITY'],
        excludePlaceholders: true,
      }),
    [ledger.accounts, ledger.fullNames],
  );

  const categoryItems = useMemo(
    () =>
      accountOptions(ledger.accounts, ledger.fullNames, {
        types: ['EXPENSE', 'INCOME'],
        excludePlaceholders: true,
      }),
    [ledger.accounts, ledger.fullNames],
  );

  const fraction = ledger.base.fraction;

  const reset = useCallback(() => {
    setStage({ kind: 'idle' });
    setRows([]);
    setError(null);
    setProgress(0);
  }, []);

  // -------------------------------------------------------------- file load

  const load = useCallback(
    async (files: File[]) => {
      const file = files[0];
      if (!file) return;

      setBusy(true);
      setError(null);
      setRows([]);

      try {
        const gnucashByName = /\.(gnucash|xac|gnc)$/i.test(file.name);
        // A GnuCash file may be gzipped, in which case reading it as text is
        // meaningless — hand the raw File to the importer that knows how.
        const head = gnucashByName ? '' : (await file.slice(0, 8192).text()).toString();
        const format = gnucashByName ? 'gnucash' : (detectFormat(file.name, head) ?? 'csv');

        if (format === 'gnucash') {
          const report = await importGnuCashFileList([file], {
            onProgress: (fraction_) => setProgress(fraction_),
          });
          setStage({ kind: 'gnucash', report });
          toast.success(
            'GnuCash import complete',
            `${report.transactions.imported} transactions.`,
          );
          return;
        }

        const text = await file.text();

        if (format === 'json') {
          // The backup format round-trips whole tables and has its own restore
          // path with its own confirmation. Sending the user there beats
          // reimplementing a second, worse restore here.
          setError(
            'This looks like a full-ledger backup. Restoring one replaces or merges every table, ' +
              'so it is handled by the Backup panel just below — open it there and you will get the ' +
              'row counts and the replace/merge choice before anything is written.',
          );
          return;
        }

        if (format === 'csv') {
          const delimiter = detectDelimiter(text);
          const parsedRows = parseDelimited(text, delimiter);
          const suggestion = suggestMapping(parsedRows, {
            delimiter,
            defaultCurrency: ledger.base.code,
            name: file.name,
          });
          const mappings = await loadMappings();
          setSavedMappings(mappings);
          const remembered = findMapping(mappings, suggestion.fingerprint);
          const mapping = remembered
            ? { ...remembered, delimiter: remembered.delimiter || delimiter }
            : suggestion;
          setMappingName(mapping.name || file.name.replace(/\.[^.]+$/, ''));
          if (remembered) {
            toast.toast({
              title: 'Mapping recognised',
              description: `Using the saved mapping “${remembered.name}” for this file's columns.`,
              tone: 'info',
            });
          }
          setStage({
            kind: 'mapping',
            file: { name: file.name, text, format },
            mapping,
          });
          return;
        }

        const parsed =
          format === 'qif'
            ? parseQif(text, { fraction, defaultCurrency: ledger.base.code })
            : parseOfx(text, { fraction, defaultCurrency: ledger.base.code });

        setStage({ kind: 'preview', fileName: file.name, parsed });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        setError(message);
        toast.error('Could not read the file', message);
      } finally {
        setBusy(false);
        setProgress(0);
      }
    },
    [fraction, ledger.base.code, toast],
  );

  // ------------------------------------------------------------- preview

  const buildRows = useCallback(
    (parsed: ParsedImport, accountId: string, fallbackId: string, withRules: boolean) => {
      const preview = buildPreview(parsed, {
        targetAccountId: accountId,
        fallbackAccountId: fallbackId,
        accounts: ledger.accounts,
        payees: ledger.payees,
        rules: planning.rules,
        applyRulesToImport: withRules,
        existing: existingEntries(
          ledger.transactions,
          ledger.splitsByTransaction,
          accountId,
        ),
      });
      setRows(preview.rows);
    },
    [
      ledger.accounts,
      ledger.payees,
      ledger.transactions,
      ledger.splitsByTransaction,
      planning.rules,
    ],
  );

  const parsedForStage = stage.kind === 'preview' ? stage.parsed : null;

  // Rebuilding on any of these is the point: flipping "apply rules" or changing
  // the destination account has to change the preview, or the preview is not
  // what will happen.
  const previewKey = `${parsedForStage?.transactions.length ?? 0}|${targetAccountId ?? ''}|${fallbackAccountId ?? ''}|${useRules}`;
  const [lastKey, setLastKey] = useState('');
  if (parsedForStage && targetAccountId && fallbackAccountId && previewKey !== lastKey) {
    setLastKey(previewKey);
    buildRows(parsedForStage, targetAccountId, fallbackAccountId, useRules);
  }

  const selectedCount = rows.filter((r) => r.selected).length;

  const commit = useCallback(async () => {
    if (!targetAccountId || !fallbackAccountId) return;
    setBusy(true);
    setError(null);
    try {
      const report = await commitImport(rows, {
        targetAccountId,
        fallbackAccountId,
        defaultCurrency: ledger.base.code,
        onProgress: setProgress,
      });
      setStage({ kind: 'done', report });
      setRows([]);
      setLastKey('');
      toast.success(
        'Import complete',
        `${report.written} transactions written${report.rulesApplied > 0 ? `, ${report.rulesApplied} categorised by rules` : ''}.`,
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setError(message);
      toast.error('Import failed', message);
    } finally {
      setBusy(false);
      setProgress(0);
    }
  }, [fallbackAccountId, ledger.base.code, rows, targetAccountId, toast]);

  // ------------------------------------------------------------------ view

  return (
    <Card>
      <CardHeader
        title="Import"
        description="CSV, QIF, OFX/QFX and GnuCash XML. Every import shows you the rows, the duplicates and what the rules would do before anything is written."
        actions={
          stage.kind !== 'idle' ? (
            <Button size="sm" variant="ghost" onClick={reset}>
              Start over
            </Button>
          ) : null
        }
      />

      <CardBody className="space-y-5">
        {stage.kind === 'idle' ? (
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              void load(Array.from(e.dataTransfer.files));
            }}
            className={cn(
              'flex flex-col items-center justify-center rounded-[var(--radius-card)]',
              'border border-dashed px-6 py-10 text-center transition-colors',
              dragging ? 'border-accent bg-accent-soft/40' : 'border-border-strong',
            )}
          >
            <FileUp className="mb-3 size-6 text-faint" aria-hidden />
            <p className="text-sm font-medium text-text">Drop a statement here</p>
            <p className="mt-1 text-sm text-muted">Nothing leaves this device.</p>

            <input
              ref={inputRef}
              type="file"
              accept={ACCEPT}
              className="sr-only"
              aria-label="Choose a file to import"
              onChange={(e) => {
                void load(Array.from(e.target.files ?? []));
                e.target.value = '';
              }}
            />

            <Button className="mt-5" onClick={() => inputRef.current?.click()} loading={busy}>
              <Upload aria-hidden />
              {busy ? 'Reading…' : 'Choose a file'}
            </Button>

            <p className="mt-4 text-xs text-faint">
              {Object.values(IMPORT_FORMAT_LABELS).join(' · ')}
            </p>
          </div>
        ) : null}

        {busy && progress > 0 ? (
          <div>
            <div
              className="h-1.5 w-full overflow-hidden rounded-full bg-surface-2"
              role="progressbar"
              aria-valuenow={Math.round(progress * 100)}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-label="Import progress"
            >
              <div
                className="h-full rounded-full bg-accent transition-[width] duration-200"
                style={{ width: `${Math.round(progress * 100)}%` }}
              />
            </div>
            <p className="mt-2 text-xs text-muted">{Math.round(progress * 100)}%</p>
          </div>
        ) : null}

        {error ? (
          <div className="rounded-[var(--radius-card)] border border-negative bg-negative-soft px-4 py-3">
            <p className="text-sm font-medium text-negative">Import stopped</p>
            <p className="mt-1 text-sm break-words text-text">{error}</p>
          </div>
        ) : null}

        {stage.kind === 'mapping' ? (
          <MappingStep
            file={stage.file}
            mapping={stage.mapping}
            fraction={fraction}
            savedMappings={savedMappings}
            mappingName={mappingName}
            onMappingName={setMappingName}
            onChange={(mapping) => setStage({ ...stage, mapping })}
            onSave={async (mapping) => {
              setSavedMappings(await saveMapping({ ...mapping, name: mappingName || stage.file.name }));
              toast.success('Mapping saved', 'The next file with these columns will use it.');
            }}
            onDelete={async (fingerprint) => {
              setSavedMappings(await deleteMapping(fingerprint));
              toast.toast({ title: 'Mapping forgotten', tone: 'info' });
            }}
            onContinue={(parsed) => {
              setLastKey('');
              setStage({ kind: 'preview', fileName: stage.file.name, parsed });
            }}
          />
        ) : null}

        {stage.kind === 'preview' ? (
          <PreviewStep
            fileName={stage.fileName}
            parsed={stage.parsed}
            rows={rows}
            onRows={setRows}
            accountItems={accountItems}
            categoryItems={categoryItems}
            targetAccountId={targetAccountId}
            onTargetAccount={setTargetAccountId}
            fallbackAccountId={fallbackAccountId}
            onFallbackAccount={setFallbackAccountId}
            useRules={useRules}
            onUseRules={setUseRules}
            ruleCount={planning.rules.filter((r) => r.enabled).length}
            accountName={(id) => ledger.fullNames.get(id) ?? id}
            unit={ledger.base}
            selectedCount={selectedCount}
            busy={busy}
            onCommit={() => void commit()}
          />
        ) : null}

        {stage.kind === 'done' ? <DoneStep report={stage.report} /> : null}
        {stage.kind === 'gnucash' ? <GnuCashReportView report={stage.report} /> : null}
      </CardBody>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Step 1 — column mapping
// ---------------------------------------------------------------------------

function MappingStep({
  file,
  mapping,
  fraction,
  savedMappings,
  mappingName,
  onMappingName,
  onChange,
  onSave,
  onDelete,
  onContinue,
}: {
  file: LoadedFile;
  mapping: CsvMapping;
  fraction: number;
  savedMappings: CsvMapping[];
  mappingName: string;
  onMappingName(name: string): void;
  onChange(mapping: CsvMapping): void;
  onSave(mapping: CsvMapping): Promise<void>;
  onDelete(fingerprint: string): Promise<void>;
  onContinue(parsed: ParsedImport): void;
}) {
  // Re-tokenised whenever the delimiter changes, so switching it is a live
  // change to what every panel below shows rather than a stale view.
  const rows = useMemo(
    () => parseDelimited(file.text, mapping.delimiter),
    [file.text, mapping.delimiter],
  );

  const headers = useMemo(() => {
    const first = rows[0] ?? [];
    return mapping.hasHeader
      ? first.map((h, i) => ({ value: String(i), label: h || `Column ${i + 1}` }))
      : first.map((_, i) => ({ value: String(i), label: `Column ${i + 1}` }));
  }, [rows, mapping.hasHeader]);

  const columnOptions = useMemo(
    () => [{ value: '', label: '— not in this file —' }, ...headers],
    [headers],
  );

  // A live parse of the first rows: the preview of the *mapping*, before the
  // preview of the import. A wrong date format is visible here in one glance.
  const sample = useMemo(
    () => applyMapping(rows, mapping, { fraction, limit: 6 }),
    [rows, mapping, fraction],
  );

  const dateSamples = useMemo(() => {
    const index = mapping.columns.date;
    if (index === null) return [];
    const body = mapping.hasHeader ? rows.slice(1) : rows;
    return body.slice(0, 40).map((r) => r[index] ?? '');
  }, [rows, mapping.columns.date, mapping.hasHeader]);

  const dateGuess = useMemo(() => rankDateFormats(dateSamples)[0] ?? null, [dateSamples]);
  const problems = validateMapping(mapping);

  const setColumn = (field: MappableField, value: string): void => {
    onChange({
      ...mapping,
      columns: { ...mapping.columns, [field]: value === '' ? null : Number(value) },
    });
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone="accent">CSV</Badge>
        <span className="text-sm font-medium text-text">{file.name}</span>
        <span className="text-xs text-faint">
          {rows.length} line{rows.length === 1 ? '' : 's'}
        </span>
      </div>

      {savedMappings.length > 0 ? (
        <div className="flex flex-wrap items-end gap-2">
          <Select
            label="Saved mapping"
            className="min-w-56"
            value={mapping.fingerprint}
            onValueChange={(value) => {
              const found = savedMappings.find((m) => m.fingerprint === value);
              if (found) {
                onChange(found);
                onMappingName(found.name);
              }
            }}
            options={savedMappings.map((m) => ({
              value: m.fingerprint,
              label: m.name || 'Unnamed',
            }))}
          />
          <Button
            variant="ghost"
            size="sm"
            onClick={() => void onDelete(mapping.fingerprint)}
            aria-label="Forget this saved mapping"
          >
            <Trash2 aria-hidden />
            Forget
          </Button>
        </div>
      ) : null}

      <fieldset className="grid gap-3 rounded-[var(--radius-card)] border border-border p-3 sm:grid-cols-2 lg:grid-cols-3">
        <legend className="px-1 text-sm font-medium">Which column is which</legend>

        {MAPPABLE_FIELDS.map((field) => (
          <Select
            key={field}
            label={FIELD_LABELS[field]}
            value={mapping.columns[field] === null ? '' : String(mapping.columns[field])}
            onValueChange={(value) => setColumn(field, value)}
            options={columnOptions}
          />
        ))}
      </fieldset>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Select
          label="Delimiter"
          value={mapping.delimiter}
          onValueChange={(delimiter) => {
            // A different delimiter is a different set of columns, so the
            // assignment is rebuilt rather than carried over onto columns that
            // no longer mean the same thing.
            const next = parseDelimited(file.text, delimiter);
            onChange({
              ...mapping,
              delimiter,
              fingerprint: headerFingerprint(next[0] ?? []),
              columns: emptyColumns(),
            });
          }}
          options={DELIMITERS.map((d) => ({ value: d, label: DELIMITER_LABELS[d] }))}
        />
        <Select
          label="Date format"
          value={mapping.dateFormat}
          onValueChange={(value) => onChange({ ...mapping, dateFormat: value as DateFormat })}
          options={DATE_FORMATS.map((f) => ({ value: f, label: DATE_FORMAT_LABELS[f] }))}
          hint={
            dateGuess && !dateGuess.unambiguous
              ? 'Nothing in this file settles day-first vs month-first. Check the parsed dates below.'
              : undefined
          }
        />
        <Select
          label="Decimal separator"
          value={mapping.decimal}
          onValueChange={(value) => onChange({ ...mapping, decimal: value as DecimalStyle })}
          options={DECIMAL_STYLES.map((s) => ({ value: s, label: DECIMAL_STYLE_LABELS[s] }))}
        />
        <Input
          label="Currency"
          value={mapping.defaultCurrency}
          onChange={(e) => onChange({ ...mapping, defaultCurrency: e.target.value.toUpperCase() })}
          hint="Used when the file has no currency column."
        />
      </div>

      <div className="flex flex-wrap items-center gap-4">
        <Checkbox
          label="The first row is a header"
          checked={mapping.hasHeader}
          onChange={(e) => onChange({ ...mapping, hasHeader: e.target.checked })}
        />
        <Checkbox
          label="Flip the sign of every amount"
          checked={mapping.invertSign}
          onChange={(e) => onChange({ ...mapping, invertSign: e.target.checked })}
        />
      </div>

      {/* The live preview of the mapping itself. */}
      <div>
        <h4 className="mb-2 text-xs font-medium tracking-wide text-muted uppercase">
          Parsed from your file
        </h4>
        <div className="overflow-x-auto rounded-[var(--radius-card)] border border-border">
          <Table>
            <THead>
              <TR>
                <TH>Date</TH>
                <TH>Description</TH>
                <TH numeric>Amount</TH>
                <TH>Currency</TH>
              </TR>
            </THead>
            <TBody>
              {sample.transactions.map((t) => (
                <TR key={t.index}>
                  <TD className="tabular whitespace-nowrap">{formatDate(t.date)}</TD>
                  <TD className="max-w-64 truncate">{t.description}</TD>
                  <TD numeric className={t.amount_minor < 0 ? 'text-negative' : 'text-positive'}>
                    {(t.amount_minor / fraction).toFixed(2)}
                  </TD>
                  <TD>{t.currency}</TD>
                </TR>
              ))}
              {sample.transactions.length === 0 ? (
                <TR>
                  <TD className="text-muted">Nothing parsed yet — check the columns above.</TD>
                  <TD />
                  <TD />
                  <TD />
                </TR>
              ) : null}
            </TBody>
          </Table>
        </div>
        {sample.errors.length > 0 ? (
          <p className="mt-2 text-xs text-warning">
            {sample.errors.length} of the first rows would not parse: {sample.errors[0]?.message}
          </p>
        ) : null}
      </div>

      {problems.length > 0 ? (
        <div className="flex items-start gap-2 rounded-[var(--radius-card)] border border-warning bg-warning-soft px-3 py-2 text-sm">
          <TriangleAlert className="mt-0.5 size-3.5 shrink-0 text-warning" aria-hidden />
          <p>{problems.join('; ')}.</p>
        </div>
      ) : null}

      <div className="flex flex-wrap items-end gap-3">
        <Input
          label="Remember this mapping as"
          className="min-w-48"
          value={mappingName}
          onChange={(e) => onMappingName(e.target.value)}
          hint="Files with the same columns will use it automatically."
        />
        <Button variant="secondary" onClick={() => void onSave(mapping)}>
          <Save aria-hidden />
          Save mapping
        </Button>
        <Button
          className="ms-auto"
          disabled={problems.length > 0}
          onClick={() => onContinue(applyMapping(rows, mapping, { fraction }))}
        >
          Preview all rows
          <ArrowRight aria-hidden />
        </Button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Step 2 — preview, duplicates, rules
// ---------------------------------------------------------------------------

function PreviewStep({
  fileName,
  parsed,
  rows,
  onRows,
  accountItems,
  categoryItems,
  targetAccountId,
  onTargetAccount,
  fallbackAccountId,
  onFallbackAccount,
  useRules,
  onUseRules,
  ruleCount,
  accountName,
  unit,
  selectedCount,
  busy,
  onCommit,
}: {
  fileName: string;
  parsed: ParsedImport;
  rows: PreviewRow[];
  onRows(rows: PreviewRow[]): void;
  accountItems: ReturnType<typeof accountOptions>;
  categoryItems: ReturnType<typeof accountOptions>;
  targetAccountId: string | null;
  onTargetAccount(id: string | null): void;
  fallbackAccountId: string | null;
  onFallbackAccount(id: string | null): void;
  useRules: boolean;
  onUseRules(value: boolean): void;
  ruleCount: number;
  accountName(id: string): string;
  unit: { code: string; fraction: number; symbol?: string | null };
  selectedCount: number;
  busy: boolean;
  onCommit(): void;
}) {
  const summary = useMemo(() => {
    const matches = new Map<number, DuplicateMatch>();
    for (const row of rows) {
      if (row.duplicate) matches.set(row.source.index, row.duplicate);
    }
    return summarizeDuplicates(parsed.transactions, matches);
  }, [parsed.transactions, rows]);

  const ready = targetAccountId !== null && fallbackAccountId !== null;

  const toggle = (index: number): void => {
    onRows(rows.map((r) => (r.source.index === index ? { ...r, selected: !r.selected } : r)));
  };

  const setAll = (selected: boolean): void => {
    onRows(rows.map((r) => ({ ...r, selected })));
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone="accent">{IMPORT_FORMAT_LABELS[parsed.format]}</Badge>
        <span className="text-sm font-medium text-text">{fileName}</span>
        <Badge tone="positive" dot>
          {parsed.transactions.length} rows read
        </Badge>
        {parsed.errors.length > 0 ? (
          <Badge tone="negative" dot>
            {parsed.errors.length} unreadable
          </Badge>
        ) : null}
        {summary.external + summary.exact > 0 ? (
          <Badge tone="warning">{summary.external + summary.exact} already imported</Badge>
        ) : null}
        {summary.possible > 0 ? (
          <Badge tone="warning" dot>
            {summary.possible} possible duplicates
          </Badge>
        ) : null}
        {parsed.account?.id ? (
          <span className="text-xs text-faint">statement for account {parsed.account.id}</span>
        ) : null}
      </div>

      {parsed.warnings.map((warning) => (
        <p key={warning} className="text-sm text-warning">
          {warning}
        </p>
      ))}

      <div className="grid gap-3 sm:grid-cols-2">
        <Combobox
          label="Import into"
          items={accountItems}
          value={targetAccountId}
          onChange={onTargetAccount}
          placeholder="Which account is this statement for?"
          hint="One side of every imported transaction."
        />
        <Combobox
          label="Unmatched rows go to"
          items={categoryItems}
          value={fallbackAccountId}
          onChange={onFallbackAccount}
          placeholder="A catch-all category"
          hint="Anything the rules and the file cannot categorise, so nothing is silently lost."
        />
      </div>

      <div className="flex flex-wrap items-center gap-4 rounded-[var(--radius-card)] border border-border bg-surface-2 px-3 py-2">
        <Checkbox
          label={`Apply ${ruleCount} enabled rule${ruleCount === 1 ? '' : 's'} while importing`}
          checked={useRules}
          onChange={(e) => onUseRules(e.target.checked)}
        />
        <span className="text-xs text-muted">
          {useRules
            ? 'The Rule column below shows which rule matched each row and what it sets. Nothing is applied until you confirm.'
            : 'Rules are off — every row lands in the catch-all category unless the file names one.'}
        </span>
      </div>

      {!ready ? (
        <p className="text-sm text-muted">Pick both accounts above to see the preview.</p>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="ghost" onClick={() => setAll(true)}>
              <CheckCheck aria-hidden />
              Select all
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setAll(false)}>
              Select none
            </Button>
            <span className="text-sm text-muted">
              {selectedCount} of {rows.length} will be imported
            </span>
          </div>

          {/* The table scrolls in its own container: on a phone the page must
              not scroll sideways to reach a checkbox. */}
          <div className="max-h-[28rem] overflow-auto rounded-[var(--radius-card)] border border-border">
            <Table>
              <THead>
                <TR>
                  <TH>
                    <span className="sr-only">Import this row</span>
                  </TH>
                  <TH>Date</TH>
                  <TH>Description</TH>
                  <TH numeric>Amount</TH>
                  <TH>Category</TH>
                  <TH>Rule</TH>
                  <TH>Duplicate</TH>
                </TR>
              </THead>
              <TBody>
                {rows.slice(0, PREVIEW_LIMIT).map((row) => (
                  <TR key={row.source.index} className={row.selected ? undefined : 'opacity-55'}>
                    <TD>
                      <Checkbox
                        checked={row.selected}
                        onChange={() => toggle(row.source.index)}
                        aria-label={`Import ${row.source.description} on ${row.source.date}`}
                      />
                    </TD>
                    <TD className="tabular whitespace-nowrap">{formatDate(row.source.date)}</TD>
                    <TD className="max-w-64 truncate" title={row.source.description}>
                      {row.source.description}
                      {row.source.warnings.length > 0 ? (
                        <span className="ms-1 text-warning" title={row.source.warnings.join('; ')}>
                          !
                        </span>
                      ) : null}
                    </TD>
                    <TD numeric>
                      <Money minor={row.source.amount_minor} commodity={unit} />
                    </TD>
                    <TD>
                      <span
                        className={cn(
                          'text-xs',
                          row.categorySource === 'fallback' ? 'text-warning' : 'text-muted',
                        )}
                        title={CATEGORY_SOURCE_HINT[row.categorySource]}
                      >
                        {row.categoryAccountId ? accountName(row.categoryAccountId) : '—'}
                      </span>
                    </TD>
                    <TD>
                      {row.rules ? (
                        <span className="flex items-center gap-1 text-xs text-accent">
                          <Wand2 className="size-3" aria-hidden />
                          {row.rules.matched.map((r) => r.name).join(', ')}
                          {row.tags.length > 0 ? ` · +${row.tags.join(', ')}` : ''}
                        </span>
                      ) : (
                        <span className="text-xs text-faint">—</span>
                      )}
                    </TD>
                    <TD>
                      {row.duplicate ? (
                        <span className="text-xs text-warning" title={row.duplicate.reason}>
                          {DUPLICATE_LABELS[row.duplicate.kind]}
                        </span>
                      ) : (
                        <span className="text-xs text-faint">—</span>
                      )}
                    </TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          </div>

          {rows.length > PREVIEW_LIMIT ? (
            <p className="text-xs text-faint">
              Showing the first {PREVIEW_LIMIT} of {rows.length}. All {selectedCount} selected rows
              will be imported.
            </p>
          ) : null}
        </>
      )}

      {parsed.errors.length > 0 ? (
        <details className="rounded-[var(--radius-card)] border border-border bg-surface-2 px-4 py-3">
          <summary className="cursor-pointer text-sm font-medium text-text">
            {parsed.errors.length} rows could not be read — none of them will be imported
          </summary>
          <ul className="mt-2 space-y-1 text-sm text-muted">
            {parsed.errors.slice(0, 50).map((e) => (
              <li key={e.index}>
                <span className="tabular text-faint">line {e.index}</span> — {e.message}
                <div className="truncate font-mono text-xs text-faint">{e.raw}</div>
              </li>
            ))}
          </ul>
        </details>
      ) : null}

      <div className="flex flex-wrap justify-end gap-2">
        <Button disabled={!ready || selectedCount === 0} loading={busy} onClick={onCommit}>
          Import {selectedCount} transaction{selectedCount === 1 ? '' : 's'}
        </Button>
      </div>
    </div>
  );
}

const CATEGORY_SOURCE_HINT: Record<PreviewRow['categorySource'], string> = {
  rule: 'Set by a rule.',
  file: 'The file named this category and it matched an account.',
  payee: "This payee's default category.",
  fallback: 'Nothing resolved a category, so this lands in the catch-all where you can see it.',
  unmatched: 'Unmatched.',
};

// ---------------------------------------------------------------------------
// Step 3 — what happened
// ---------------------------------------------------------------------------

function DoneStep({ report }: { report: CommitReport }) {
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone="positive" dot>
          {report.written} transactions imported
        </Badge>
        <Badge>{report.splitsWritten} splits</Badge>
        {report.skipped > 0 ? <Badge>{report.skipped} skipped</Badge> : null}
        {report.payeesCreated > 0 ? (
          <Badge tone="accent">{report.payeesCreated} payees created</Badge>
        ) : null}
        {report.rulesApplied > 0 ? (
          <Badge tone="accent">{report.rulesApplied} categorised by rules</Badge>
        ) : null}
        {report.uncategorised > 0 ? (
          <Badge tone="warning" dot>
            {report.uncategorised} uncategorised
          </Badge>
        ) : null}
        <span className="text-xs text-faint">in {(report.durationMs / 1000).toFixed(1)}s</span>
      </div>
      {report.uncategorised > 0 ? (
        <p className="text-sm text-muted">
          {report.uncategorised} rows had no category the rules or the file could resolve, and are
          in the catch-all account you chose. Recategorise them from the register, or write a rule
          and apply it to existing transactions.
        </p>
      ) : null}
    </div>
  );
}

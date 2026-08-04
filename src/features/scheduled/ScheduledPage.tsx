/**
 * Scheduled transactions.
 *
 * Two rules this screen exists to keep:
 *
 * 1. **Nothing is created without being shown first.** The catch-up flow lists
 *    every occurrence it is about to write, with dates and amounts, before it
 *    writes any of them. An app that quietly posts six months of rent while you
 *    were away is an app you stop trusting.
 * 2. **The recurrence is not this file's business.** `domain/recurrence.ts`
 *    decides what is due; this renders it and writes what the user confirms.
 */

import { useMemo, useState } from 'react';
import { AlertCircle, CalendarClock, Check, Play, Plus, SkipForward, Trash2 } from 'lucide-react';

import { scheduledTransactionsRepo } from '@/db/repositories/planning';
import { transactionsRepo } from '@/db/repositories/ledger';
import { addDays, formatDate, today as todayOf, trailingMonths } from '@/domain/dates';
import {
  DEFAULT_RECURRENCE,
  describeRecurrence,
  dueOccurrences,
  expandRecurrence,
  formatRRule,
  parseRRule,
  WEEKDAYS,
  type Frequency,
  type Recurrence,
  type Weekday,
} from '@/domain/recurrence';
import type { IsoDate, Minor, ScheduledTransaction, TransactionTemplate } from '@/domain/types';
import { accountOptions } from '@/features/ledger/groups';
import { usePlanning } from '@/features/planning/PlanningContext';
import { AmountInput } from '@/features/transactions/AmountInput';
import {
  Badge,
  Button,
  Card,
  CardBody,
  CardHeader,
  Checkbox,
  Combobox,
  Dialog,
  DialogContent,
  EmptyState,
  Input,
  Money,
  PageHeader,
  Select,
  useToast,
  cn,
} from '@/ui';

const FREQ_OPTIONS = [
  { value: 'DAILY', label: 'Daily' },
  { value: 'WEEKLY', label: 'Weekly' },
  { value: 'MONTHLY', label: 'Monthly' },
  { value: 'YEARLY', label: 'Yearly' },
];

interface Occurrence {
  schedule: ScheduledTransaction;
  date: IsoDate;
  amount: Minor;
  /** Where the amount came from, so the preview can say. */
  amountSource: 'template' | 'history' | 'blank';
}

export function ScheduledPage() {
  const planning = usePlanning();
  const toast = useToast();
  const today = planning.ledger.asOf;

  const [editing, setEditing] = useState<ScheduledTransaction | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [catchUp, setCatchUp] = useState(false);

  const { schedules, rows, amountOf, month } = planning;

  /** Trailing average per schedule, for `estimate_from_history`. */
  const estimates = useMemo(() => {
    const months = new Set(trailingMonths(month, 6));
    const out = new Map<string, Minor>();
    for (const schedule of schedules) {
      if (!schedule.estimate_from_history) continue;
      const needle = schedule.template.description.trim().toLowerCase();
      if (needle === '') continue;
      let total = 0;
      let count = 0;
      const seen = new Set<string>();
      for (const row of rows) {
        if (!months.has(row.month)) continue;
        if (row.description.trim().toLowerCase() !== needle) continue;
        if (seen.has(row.transaction_id)) continue;
        seen.add(row.transaction_id);
        total += Math.abs(amountOf(row));
        count += 1;
      }
      if (count > 0) out.set(schedule.id, Math.round(total / count));
    }
    return out;
  }, [schedules, rows, amountOf, month]);

  const amountFor = (schedule: ScheduledTransaction): { amount: Minor; source: Occurrence['amountSource'] } => {
    const stated = schedule.template.splits.find((s) => s.value_minor !== null)?.value_minor ?? null;
    if (stated !== null && stated !== 0) return { amount: Math.abs(stated), source: 'template' };
    const estimate = estimates.get(schedule.id);
    if (estimate !== undefined) return { amount: estimate, source: 'history' };
    return { amount: 0, source: 'blank' };
  };

  /** What is due now (or within the lead time) and has not been created. */
  const due = useMemo<Occurrence[]>(() => {
    const out: Occurrence[] = [];
    for (const schedule of schedules) {
      let rule: Recurrence;
      try {
        rule = parseRRule(schedule.rrule);
      } catch {
        continue;
      }
      const dates = dueOccurrences(rule, schedule.start_date, {
        lastCreated: schedule.last_created,
        today,
        advanceDays: schedule.advance_days,
      });
      const { amount, source } = amountFor(schedule);
      for (const date of dates) {
        if (schedule.end_date && date > schedule.end_date) continue;
        out.push({ schedule, date, amount, amountSource: source });
      }
    }
    return out.sort((a, b) => (a.date < b.date ? -1 : 1));
    // `amountFor` is a plain closure over `estimates`, which is already a
    // dependency; listing it would rebuild this on every render for nothing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [schedules, today, estimates]);

  const overdue = due.filter((o) => o.date < today);

  const create = async (occurrence: Occurrence): Promise<void> => {
    const { schedule, date, amount } = occurrence;
    const splits = schedule.template.splits;
    if (splits.length < 2) {
      toast.error('Nothing to create', 'The template needs at least two splits.');
      return;
    }
    // A template with blank amounts takes the amount decided above, applied to
    // the first split and mirrored onto the rest, so the transaction balances.
    const resolved = splits.map((split, index) => {
      const value = split.value_minor ?? (index === 0 ? amount : -amount);
      return {
        transaction_id: '',
        account_id: split.account_id,
        value_minor: value,
        quantity_minor: split.quantity_minor ?? value,
        memo: split.memo ?? null,
        action: null,
        reconcile_state: 'n' as const,
        reconcile_date: null,
      };
    });

    await transactionsRepo.save(
      {
        date_posted: date,
        date_entered: new Date().toISOString(),
        description: schedule.template.description,
        num: schedule.template.num ?? null,
        currency: schedule.template.currency,
        notes: schedule.template.notes ?? null,
        payee_id: schedule.template.payee_id ?? null,
        tags: schedule.template.tags ?? [],
        legacy_id: null,
      },
      resolved,
    );
    await scheduledTransactionsRepo.update(schedule.id, { last_created: date });
  };

  const skip = async (occurrence: Occurrence): Promise<void> => {
    await scheduledTransactionsRepo.update(occurrence.schedule.id, { last_created: occurrence.date });
    toast.toast({
      title: 'Skipped',
      description: `${occurrence.schedule.name} on ${formatDate(occurrence.date)} was not created.`,
      tone: 'info',
    });
  };

  if (!planning.ready) {
    return (
      <>
        <PageHeader title="Scheduled" description="Transactions that repeat." />
        <p className="text-sm text-muted">Loading…</p>
      </>
    );
  }

  return (
    <>
      <PageHeader
        title="Scheduled"
        description="Templates that repeat. Nothing is written until you have seen exactly what it would write."
        actions={
          <div className="flex items-center gap-2">
            {due.length > 0 ? (
              <Button variant="secondary" onClick={() => setCatchUp(true)}>
                <Play />
                Catch up ({due.length})
              </Button>
            ) : null}
            <Button
              onClick={() => {
                setEditing(null);
                setFormOpen(true);
              }}
            >
              <Plus />
              New schedule
            </Button>
          </div>
        }
      />

      {overdue.length > 0 ? (
        <div
          role="status"
          className="mb-5 flex items-start gap-2 rounded-[var(--radius-card)] border border-warning bg-warning-soft p-3 text-sm"
        >
          <AlertCircle className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
          <p>
            <strong className="font-semibold">
              {overdue.length} occurrence{overdue.length === 1 ? '' : 's'} overdue.
            </strong>{' '}
            Since you were away, these fell due and were not created. Review them before they are.
          </p>
        </div>
      ) : null}

      {due.length > 0 ? (
        <Card className="mb-5">
          <CardHeader
            title="Due now"
            description="Create, skip, or open the schedule to change this occurrence before creating it."
          />
          <CardBody className="space-y-2">
            {due.map((occurrence) => (
              <div
                key={`${occurrence.schedule.id}|${occurrence.date}`}
                className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-border pb-2 text-sm last:border-b-0 last:pb-0"
              >
                <span className={cn('tabular w-24', occurrence.date < today && 'text-warning')}>
                  {formatDate(occurrence.date)}
                </span>
                <span className="font-medium">{occurrence.schedule.name}</span>
                <span className="text-muted">{occurrence.schedule.template.description}</span>
                <Money minor={occurrence.amount} commodity={planning.ledger.base} />
                {occurrence.amountSource === 'history' ? (
                  <Badge tone="neutral">estimated</Badge>
                ) : occurrence.amountSource === 'blank' ? (
                  <Badge tone="warning">no amount</Badge>
                ) : null}
                {occurrence.date < today ? <Badge tone="warning">overdue</Badge> : <Badge tone="neutral">due</Badge>}
                <span className="ml-auto flex items-center gap-1">
                  <Button
                    size="sm"
                    onClick={async () => {
                      await create(occurrence);
                      toast.toast({ title: 'Created', description: occurrence.schedule.name, tone: 'success' });
                    }}
                  >
                    <Check />
                    Create
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => void skip(occurrence)}>
                    <SkipForward />
                    Skip
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      setEditing(occurrence.schedule);
                      setFormOpen(true);
                    }}
                  >
                    Edit
                  </Button>
                </span>
              </div>
            ))}
          </CardBody>
        </Card>
      ) : null}

      {planning.schedules.length === 0 ? (
        <EmptyState
          icon={<CalendarClock />}
          title="Nothing scheduled"
          description="Rent, salary, subscriptions — anything that repeats. The amount can be left blank and estimated from what it has actually cost."
          action={
            <Button
              onClick={() => {
                setEditing(null);
                setFormOpen(true);
              }}
            >
              <Plus />
              New schedule
            </Button>
          }
        />
      ) : (
        <div className="space-y-3">
          {planning.schedules.map((schedule) => (
            <ScheduleRow
              key={schedule.id}
              schedule={schedule}
              today={today}
              onEdit={() => {
                setEditing(schedule);
                setFormOpen(true);
              }}
            />
          ))}
        </div>
      )}

      <ScheduleForm open={formOpen} onOpenChange={setFormOpen} schedule={editing} />
      <CatchUpDialog
        open={catchUp}
        onOpenChange={setCatchUp}
        occurrences={due}
        onCreate={create}
      />
    </>
  );
}

function ScheduleRow({
  schedule,
  today,
  onEdit,
}: {
  schedule: ScheduledTransaction;
  today: IsoDate;
  onEdit(): void;
}) {
  const toast = useToast();
  let description = schedule.rrule;
  let upcoming: IsoDate[] = [];
  try {
    const rule = parseRRule(schedule.rrule);
    description = describeRecurrence(rule, schedule.start_date);
    upcoming = expandRecurrence(rule, schedule.start_date, {
      from: addDays(today, 1),
      limit: 3,
    });
  } catch {
    description = `Unreadable rule: ${schedule.rrule}`;
  }

  return (
    <Card>
      <CardHeader
        title={schedule.name}
        description={`${description}. ${schedule.template.description}`}
        actions={
          <div className="flex items-center gap-1">
            {schedule.auto_create ? <Badge tone="neutral">auto</Badge> : <Badge tone="neutral">prompts</Badge>}
            <Button size="sm" variant="ghost" onClick={onEdit}>
              Edit
            </Button>
            <Button
              size="sm"
              variant="ghost"
              aria-label={`Delete ${schedule.name}`}
              onClick={async () => {
                await scheduledTransactionsRepo.remove(schedule.id);
                toast.toast({ title: 'Schedule deleted', tone: 'success' });
              }}
            >
              <Trash2 />
            </Button>
          </div>
        }
      />
      <CardBody className="text-sm text-muted">
        {upcoming.length > 0 ? (
          <>Next: {upcoming.map(formatDate).join(' · ')}</>
        ) : (
          <>No further occurrences — the series has ended.</>
        )}
        {schedule.advance_days > 0 ? ` · offered ${schedule.advance_days} days early` : null}
        {schedule.last_created ? ` · last created ${formatDate(schedule.last_created)}` : ' · never created'}
      </CardBody>
    </Card>
  );
}

/**
 * The catch-up sheet.
 *
 * Everything it will write is on screen before the button that writes it, with
 * a running total. "Create all" is not a shortcut past the review — it is the
 * confirmation of it.
 */
function CatchUpDialog({
  open,
  onOpenChange,
  occurrences,
  onCreate,
}: {
  open: boolean;
  onOpenChange(open: boolean): void;
  occurrences: Occurrence[];
  onCreate(occurrence: Occurrence): Promise<void>;
}) {
  const planning = usePlanning();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const total = occurrences.reduce((sum, o) => sum + o.amount, 0);
  const blanks = occurrences.filter((o) => o.amountSource === 'blank').length;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title="Since you were away"
        description="Exactly what will be created, before anything is. Nothing here has been written yet."
      >
        <div className="space-y-4">
          <div className="max-h-72 space-y-1.5 overflow-y-auto rounded-[var(--radius-card)] border border-border p-3">
            {occurrences.map((o) => (
              <div key={`${o.schedule.id}|${o.date}`} className="flex items-center gap-3 text-sm">
                <span className="tabular w-24 shrink-0">{formatDate(o.date)}</span>
                <span className="min-w-0 flex-1 truncate">{o.schedule.template.description}</span>
                <Money minor={o.amount} commodity={planning.ledger.base} />
                {o.amountSource === 'history' ? <Badge tone="neutral">est.</Badge> : null}
              </div>
            ))}
          </div>

          <p className="text-sm text-muted">
            {occurrences.length} transaction{occurrences.length === 1 ? '' : 's'}, totalling{' '}
            <Money minor={total} commodity={planning.ledger.base} dimZero={false} />.
            {blanks > 0
              ? ` ${blanks} of them have no amount and would be created at zero — edit the schedule first, or skip them.`
              : ''}
          </p>

          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => onOpenChange(false)}>
              Not now
            </Button>
            <Button
              disabled={busy || occurrences.length === 0}
              onClick={async () => {
                setBusy(true);
                try {
                  for (const occurrence of occurrences) await onCreate(occurrence);
                  onOpenChange(false);
                  toast.toast({
                    title: `Created ${occurrences.length} transaction${occurrences.length === 1 ? '' : 's'}`,
                    tone: 'success',
                  });
                } catch (err) {
                  toast.error('Could not create them all', err instanceof Error ? err.message : String(err));
                } finally {
                  setBusy(false);
                }
              }}
            >
              Create all {occurrences.length}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// The editor
// ---------------------------------------------------------------------------

function ScheduleForm({
  open,
  onOpenChange,
  schedule,
}: {
  open: boolean;
  onOpenChange(open: boolean): void;
  schedule: ScheduledTransaction | null;
}) {
  const planning = usePlanning();
  const toast = useToast();

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [fromId, setFromId] = useState<string | null>(null);
  const [toId, setToId] = useState<string | null>(null);
  const [amount, setAmount] = useState<Minor>(0);
  const [rule, setRule] = useState<Recurrence>(DEFAULT_RECURRENCE);
  const [start, setStart] = useState(todayOf());
  const [end, setEnd] = useState('');
  const [autoCreate, setAutoCreate] = useState(false);
  const [advance, setAdvance] = useState('0');
  const [estimate, setEstimate] = useState(false);
  const [key, setKey] = useState('');

  const identity = `${schedule?.id ?? 'new'}|${open}`;
  if (identity !== key) {
    setKey(identity);
    setName(schedule?.name ?? '');
    setDescription(schedule?.template.description ?? '');
    const splits = schedule?.template.splits ?? [];
    setFromId(splits[1]?.account_id ?? null);
    setToId(splits[0]?.account_id ?? null);
    setAmount(Math.abs(splits[0]?.value_minor ?? 0));
    setStart(schedule?.start_date ?? todayOf());
    setEnd(schedule?.end_date ?? '');
    setAutoCreate(schedule?.auto_create ?? false);
    setAdvance(String(schedule?.advance_days ?? 0));
    setEstimate(schedule?.estimate_from_history ?? false);
    try {
      setRule(schedule ? parseRRule(schedule.rrule) : DEFAULT_RECURRENCE);
    } catch {
      setRule(DEFAULT_RECURRENCE);
    }
  }

  const options = accountOptions(planning.ledger.accounts, planning.ledger.fullNames, {
    excludePlaceholders: true,
    excludeHidden: true,
  });

  const preview = useMemo(() => {
    try {
      return expandRecurrence(rule, start, { limit: 5 });
    } catch {
      return [];
    }
  }, [rule, start]);

  const submit = async (): Promise<void> => {
    if (!fromId || !toId) return;
    const template: TransactionTemplate = {
      description: description.trim() || name.trim(),
      currency: planning.ledger.base.code,
      splits: [
        { account_id: toId, value_minor: amount === 0 ? null : amount, quantity_minor: amount === 0 ? null : amount },
        { account_id: fromId, value_minor: amount === 0 ? null : -amount, quantity_minor: amount === 0 ? null : -amount },
      ],
    };
    const draft = {
      name: name.trim() || 'Schedule',
      template,
      rrule: formatRRule(rule),
      start_date: start,
      end_date: end === '' ? null : end,
      last_created: schedule?.last_created ?? null,
      auto_create: autoCreate,
      advance_days: Number(advance) || 0,
      estimate_from_history: estimate,
    };
    if (schedule) await scheduledTransactionsRepo.update(schedule.id, draft);
    else await scheduledTransactionsRepo.put(draft);
    onOpenChange(false);
    toast.toast({ title: schedule ? 'Schedule updated' : 'Schedule created', tone: 'success' });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title={schedule ? 'Edit schedule' : 'New schedule'}
        description="A template transaction and the rule that repeats it."
      >
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <Input label="Name" value={name} onChange={(e) => setName(e.target.value)} autoFocus />
            <Input
              label="Description"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              hint="What appears in the register"
            />
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <Combobox label="From" items={options} value={fromId} onChange={setFromId} />
            <Combobox label="To" items={options} value={toId} onChange={setToId} />
          </div>

          <AmountInput
            label="Amount"
            value={amount}
            onChange={setAmount}
            commodity={planning.ledger.base}
            hint="Leave at zero to fill it in each time, or estimate it from history below."
          />

          <fieldset className="space-y-3 rounded-[var(--radius-card)] border border-border p-3">
            <legend className="px-1 text-sm font-medium">Repeats</legend>
            <div className="grid gap-3 sm:grid-cols-3">
              <Select
                label="Frequency"
                value={rule.freq}
                onValueChange={(v) => setRule({ ...rule, freq: v as Frequency })}
                options={FREQ_OPTIONS}
              />
              <Input
                label="Every"
                numeric
                value={String(rule.interval)}
                onChange={(e) => setRule({ ...rule, interval: Math.max(1, Number(e.target.value) || 1) })}
              />
              <Input
                label="Stop after (times)"
                numeric
                value={rule.count === null ? '' : String(rule.count)}
                onChange={(e) =>
                  setRule({ ...rule, count: e.target.value === '' ? null : Number(e.target.value) })
                }
                hint="Optional"
              />
            </div>

            {rule.freq === 'WEEKLY' ? (
              <div className="flex flex-wrap gap-3">
                {WEEKDAYS.map((day) => (
                  <Checkbox
                    key={day}
                    label={day}
                    checked={rule.byWeekday.includes(day)}
                    onChange={(e) =>
                      setRule({
                        ...rule,
                        byWeekday: e.target.checked
                          ? [...rule.byWeekday, day]
                          : rule.byWeekday.filter((d: Weekday) => d !== day),
                      })
                    }
                  />
                ))}
              </div>
            ) : null}

            {rule.freq === 'MONTHLY' || rule.freq === 'YEARLY' ? (
              <Input
                label="Day of the month"
                value={rule.byMonthDay.join(',')}
                onChange={(e) =>
                  setRule({
                    ...rule,
                    byMonthDay: e.target.value
                      .split(',')
                      .map((v) => Number(v.trim()))
                      .filter((n) => Number.isInteger(n) && n !== 0 && n >= -31 && n <= 31),
                  })
                }
                hint="Blank follows the start date and clamps to short months. −1 means the last day."
              />
            ) : null}

            <div className="grid gap-3 sm:grid-cols-2">
              <Input label="Starts" type="date" value={start} onChange={(e) => setStart(e.target.value)} />
              <Input label="Ends" type="date" value={end} onChange={(e) => setEnd(e.target.value)} hint="Optional" />
            </div>

            <p className="text-sm text-muted">
              {/* The first occurrences, not the next ones: a schedule can start
                  in the past, and calling a date in April "next" would be a lie
                  the user has to notice for themselves. */}
              {describeRecurrence(rule, start)}. First:{' '}
              {preview.length > 0 ? preview.map(formatDate).join(' · ') : 'never'}
            </p>
          </fieldset>

          <div className="grid gap-3 sm:grid-cols-2">
            <Input
              label="Offer this many days early"
              numeric
              value={advance}
              onChange={(e) => setAdvance(e.target.value)}
            />
            <div className="flex flex-col justify-end gap-2 pb-1">
              <Checkbox
                label="Create automatically, without asking"
                checked={autoCreate}
                onChange={(e) => setAutoCreate(e.target.checked)}
              />
              <Checkbox
                label="Estimate the amount from past transactions"
                checked={estimate}
                onChange={(e) => setEstimate(e.target.checked)}
              />
            </div>
          </div>

          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button onClick={() => void submit()} disabled={!fromId || !toId || fromId === toId}>
              {schedule ? 'Save' : 'Create'}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export default ScheduledPage;

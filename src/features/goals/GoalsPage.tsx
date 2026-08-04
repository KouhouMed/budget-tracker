/**
 * Savings goals.
 *
 * Progress is read from the linked account every render, so a goal cannot drift
 * from the money it is about. The projections come from `domain/goal.ts`, which
 * is willing to answer "there is no answer" — a goal with no target date has no
 * required monthly figure, and one nothing has been paid into has no completion
 * date. The card prints that sentence rather than a number that would be a lie.
 */

import { useMemo, useState } from 'react';
import { Plus, Target, Trash2 } from 'lucide-react';

import { goalsRepo } from '@/db/repositories/planning';
import { monthOf, formatMonthShort, type MonthKey } from '@/domain/dates';
import { describeProjection, goalProgress, GOAL_OUTLOOK_LABELS, type GoalProgress } from '@/domain/goal';
import type { Goal, Minor } from '@/domain/types';
import { accountOptions } from '@/features/ledger/groups';
import { usePlanning } from '@/features/planning/PlanningContext';
import { AmountInput } from '@/features/transactions/AmountInput';
import {
  Badge,
  Button,
  Card,
  CardBody,
  CardHeader,
  Combobox,
  Dialog,
  DialogContent,
  EmptyState,
  Input,
  Money,
  PageHeader,
  useToast,
  cn,
} from '@/ui';

/** Tone per outlook. Always paired with the label — colour is never the signal. */
const OUTLOOK_TONE: Record<GoalProgress['outlook'], 'positive' | 'warning' | 'neutral'> = {
  met: 'positive',
  'on-track': 'positive',
  behind: 'warning',
  stalled: 'warning',
  'no-deadline': 'neutral',
};

export function GoalsPage() {
  const planning = usePlanning();
  const { ledger } = planning;
  const [editing, setEditing] = useState<Goal | null>(null);
  const [open, setOpen] = useState(false);

  const { rows, amountOf } = planning;

  /** Net movement per (account, month), in the base currency. */
  const monthlyByAccount = useMemo(() => {
    const out = new Map<string, Map<MonthKey, Minor>>();
    for (const row of rows) {
      const amount = amountOf(row);
      if (amount === 0) continue;
      let byMonth = out.get(row.account_id);
      if (!byMonth) {
        byMonth = new Map<MonthKey, Minor>();
        out.set(row.account_id, byMonth);
      }
      byMonth.set(row.month, (byMonth.get(row.month) ?? 0) + amount);
    }
    return out;
  }, [rows, amountOf]);

  const progress = useMemo(
    () =>
      planning.goals.map((goal) =>
        goalProgress({
          goal,
          // The account's own balance, converted once — the same figure the
          // account tree shows for it.
          balance: ledger.base_balances.own.get(goal.account_id) ?? 0,
          monthly: monthlyByAccount.get(goal.account_id) ?? new Map(),
          today: ledger.asOf,
        }),
      ),
    [planning.goals, ledger.base_balances, ledger.asOf, monthlyByAccount],
  );

  if (!planning.ready) {
    return (
      <>
        <PageHeader title="Goals" description="What you are saving for." />
        <p className="text-sm text-muted">Loading…</p>
      </>
    );
  }

  return (
    <>
      <PageHeader
        title="Goals"
        description="Progress is read from the linked account, so it cannot drift from what is actually there."
        actions={
          <Button
            onClick={() => {
              setEditing(null);
              setOpen(true);
            }}
          >
            <Plus />
            New goal
          </Button>
        }
      />

      {progress.length === 0 ? (
        <EmptyState
          icon={<Target />}
          title="No goals yet"
          description="Link a goal to the account the savings actually sit in. Progress then follows the balance, and the projection follows what you have really been putting in."
          action={
            <Button
              onClick={() => {
                setEditing(null);
                setOpen(true);
              }}
            >
              <Plus />
              New goal
            </Button>
          }
        />
      ) : (
        <div className="grid gap-3 lg:grid-cols-2">
          {progress.map((p) => (
            <GoalCard
              key={p.goal.id}
              progress={p}
              onEdit={() => {
                setEditing(planning.goals.find((g) => g.id === p.goal.id) ?? null);
                setOpen(true);
              }}
            />
          ))}
        </div>
      )}

      <GoalForm open={open} onOpenChange={setOpen} goal={editing} />
    </>
  );
}

function GoalCard({ progress, onEdit }: { progress: GoalProgress; onEdit(): void }) {
  const planning = usePlanning();
  const toast = useToast();
  const unit = planning.ledger.base;
  const { goal } = progress;
  const account = planning.ledger.accountById.get(goal.account_id);

  return (
    <Card>
      <CardHeader
        title={goal.name}
        description={account ? (planning.ledger.fullNames.get(account.id) ?? account.name) : 'No linked account'}
        actions={
          <div className="flex items-center gap-1">
            <Badge tone={OUTLOOK_TONE[progress.outlook]}>{GOAL_OUTLOOK_LABELS[progress.outlook]}</Badge>
            <Button size="sm" variant="ghost" onClick={onEdit}>
              Edit
            </Button>
            <Button
              size="sm"
              variant="ghost"
              aria-label={`Delete ${goal.name}`}
              onClick={async () => {
                await goalsRepo.remove(goal.id);
                toast.toast({ title: 'Goal deleted', tone: 'success' });
              }}
            >
              <Trash2 />
            </Button>
          </div>
        }
      />
      <CardBody>
        <div className="flex flex-wrap items-center gap-5">
          <ProgressRing
            share={progress.progress}
            label={`${Math.round(progress.rawProgress * 100)}%`}
            color={goal.color}
          />
          <dl className="grid min-w-0 flex-1 grid-cols-2 gap-x-5 gap-y-2 text-sm">
            <div>
              <dt className="text-xs text-muted">Saved</dt>
              <dd className="tabular mt-0.5 font-medium">
                <Money minor={progress.saved} commodity={unit} dimZero={false} />
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted">Target</dt>
              <dd className="tabular mt-0.5">
                <Money minor={progress.target} commodity={unit} dimZero={false} />
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted">Left</dt>
              <dd className="tabular mt-0.5">
                <Money minor={progress.remaining} commodity={unit} dimZero={false} />
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted">Needed per month</dt>
              <dd className="tabular mt-0.5">
                {progress.requiredMonthly === null ? (
                  <span className="text-muted">
                    {progress.complete ? 'nothing more' : 'no target date'}
                  </span>
                ) : (
                  <Money minor={progress.requiredMonthly} commodity={unit} dimZero={false} />
                )}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted">Recent rate</dt>
              <dd className="tabular mt-0.5">
                <Money minor={progress.recentRate} commodity={unit} signDisplay="always" />
                <span className="ml-1 text-xs text-faint">/mo</span>
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted">Projected</dt>
              <dd className="tabular mt-0.5">
                {progress.projectedDate ?? <span className="text-muted">not projectable</span>}
              </dd>
            </div>
          </dl>
        </div>

        <p className="mt-4 text-sm text-muted">{describeProjection(progress)}</p>

        <ContributionChart progress={progress} />
      </CardBody>
    </Card>
  );
}

/** A progress ring that also prints the number inside it. */
function ProgressRing({
  share,
  label,
  color,
}: {
  share: number;
  label: string;
  color: string | null;
}) {
  const radius = 34;
  const circumference = 2 * Math.PI * radius;
  const filled = circumference * Math.min(Math.max(share, 0), 1);

  return (
    <svg width="88" height="88" viewBox="0 0 88 88" role="img" aria-label={`${label} of target`}>
      <circle cx="44" cy="44" r={radius} fill="none" strokeWidth="8" className="stroke-surface-2" />
      <circle
        cx="44"
        cy="44"
        r={radius}
        fill="none"
        strokeWidth="8"
        strokeLinecap="round"
        stroke={color ?? 'var(--color-accent)'}
        strokeDasharray={`${filled} ${circumference}`}
        transform="rotate(-90 44 44)"
      />
      <text
        x="44"
        y="44"
        textAnchor="middle"
        dominantBaseline="central"
        className="fill-text text-sm font-semibold"
      >
        {label}
      </text>
    </svg>
  );
}

/** Twelve months of contributions. Bars, because a contribution is an event. */
function ContributionChart({ progress }: { progress: GoalProgress }) {
  const planning = usePlanning();
  const unit = planning.ledger.base;
  const points = progress.contributions;
  const peak = Math.max(1, ...points.map((p) => Math.abs(p.minor)));

  return (
    <figure className="mt-4">
      <figcaption className="mb-2 text-xs text-muted">Contributions, last 12 months</figcaption>
      <div className="flex h-20 items-end gap-1">
        {points.map((point) => {
          const height = (Math.abs(point.minor) / peak) * 100;
          const negative = point.minor < 0;
          return (
            <div key={point.month} className="flex min-w-0 flex-1 flex-col items-center gap-1">
              <span
                title={`${point.month}: ${(point.minor / unit.fraction).toFixed(2)} ${unit.code}`}
                className={cn(
                  'w-full rounded-t-sm',
                  negative ? 'bg-negative' : point.minor === 0 ? 'bg-surface-2' : 'bg-accent',
                )}
                style={{ height: `${Math.max(height, point.minor === 0 ? 2 : 4)}%` }}
              />
              <span className="truncate text-[0.625rem] text-faint">
                {formatMonthShort(point.month)}
              </span>
            </div>
          );
        })}
      </div>
    </figure>
  );
}

function GoalForm({
  open,
  onOpenChange,
  goal,
}: {
  open: boolean;
  onOpenChange(open: boolean): void;
  goal: Goal | null;
}) {
  const planning = usePlanning();
  const toast = useToast();

  const [name, setName] = useState('');
  const [accountId, setAccountId] = useState<string | null>(null);
  const [target, setTarget] = useState<Minor>(0);
  const [start, setStart] = useState<Minor>(0);
  const [date, setDate] = useState('');
  const [priority, setPriority] = useState('1');
  const [color, setColor] = useState('#4f8cff');
  const [key, setKey] = useState('');

  const identity = `${goal?.id ?? 'new'}|${open}`;
  if (identity !== key) {
    setKey(identity);
    setName(goal?.name ?? '');
    setAccountId(goal?.account_id ?? null);
    setTarget(goal?.target_minor ?? 0);
    setStart(goal?.start_minor ?? 0);
    setDate(goal?.target_date ?? '');
    setPriority(String(goal?.priority ?? planning.goals.length + 1));
    setColor(goal?.color ?? '#4f8cff');
  }

  const options = accountOptions(planning.ledger.accounts, planning.ledger.fullNames, {
    types: ['ASSET', 'BANK', 'CASH', 'STOCK', 'MUTUAL'],
    excludePlaceholders: true,
    excludeHidden: true,
  });

  const submit = async (): Promise<void> => {
    if (!accountId) return;
    const draft = {
      name: name.trim() || 'Goal',
      target_minor: target,
      target_date: date === '' ? null : date,
      account_id: accountId,
      start_minor: start,
      priority: Number(priority) || 1,
      color,
    };
    if (goal) await goalsRepo.update(goal.id, draft);
    else await goalsRepo.put(draft);
    onOpenChange(false);
    toast.toast({ title: goal ? 'Goal updated' : 'Goal created', tone: 'success' });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title={goal ? 'Edit goal' : 'New goal'}
        description="The linked account is the source of truth. The starting balance is the point progress counts from."
      >
        <div className="space-y-4">
          <Input label="Name" value={name} onChange={(e) => setName(e.target.value)} autoFocus />
          <Combobox
            label="Linked account"
            items={options}
            value={accountId}
            onChange={setAccountId}
            placeholder="Where the savings sit"
          />
          <div className="grid gap-3 sm:grid-cols-2">
            <AmountInput label="Target" value={target} onChange={setTarget} commodity={planning.ledger.base} />
            <AmountInput
              label="Starting balance"
              value={start}
              onChange={setStart}
              commodity={planning.ledger.base}
              hint="Savings that predate the goal, and do not count towards it."
            />
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <Input
              label="Target date"
              type="date"
              value={date}
              onChange={(e) => setDate(e.target.value)}
              hint="Optional"
            />
            <Input label="Priority" numeric value={priority} onChange={(e) => setPriority(e.target.value)} />
            <Input label="Colour" type="color" value={color} onChange={(e) => setColor(e.target.value)} />
          </div>
          {date !== '' && accountId ? (
            <p className="text-xs text-muted">
              Progress will be measured from {monthOf(planning.ledger.asOf)} onwards against the
              account balance.
            </p>
          ) : null}
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button onClick={() => void submit()} disabled={!accountId}>
              {goal ? 'Save' : 'Create'}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export default GoalsPage;

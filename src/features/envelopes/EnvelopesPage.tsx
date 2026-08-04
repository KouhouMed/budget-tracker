/**
 * The envelope board.
 *
 * Envelopes divide up money that already exists; budgets forecast money that
 * will be spent. The screen keeps saying so, because the two are easy to
 * conflate and the consequences are opposite: a budget can be exceeded without
 * anything being wrong, and an envelope cannot.
 *
 * Every balance here is recomputed from the ledger by `domain/envelope.ts`.
 * Nothing on this screen is a stored number that could have drifted.
 */

import { useMemo, useState } from 'react';
import { AlertTriangle, ArrowRightLeft, Plus, Undo2, Wallet } from 'lucide-react';

import { envelopesRepo } from '@/db/repositories/planning';
import { isLiquidAssetType } from '@/domain/accounts';
import { monthOf, monthStart } from '@/domain/dates';
import { timestampOf } from '@/domain/id';
import {
  coverOverspend,
  envelopeBoard,
  fundEnvelope,
  moveBetweenEnvelopes,
  toBeBudgeted,
  type EnvelopeState,
} from '@/domain/envelope';
import type { Envelope, Minor, RolloverPolicy } from '@/domain/types';
import { usePlanning } from '@/features/planning/PlanningContext';
import { applyEnvelopeMove, revertTransfer } from '@/features/planning/writes';
import { AmountInput } from '@/features/transactions/AmountInput';
import { accountOptions } from '@/features/ledger/groups';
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
  Select,
  Stat,
  useToast,
  cn,
} from '@/ui';

const POLICY_OPTIONS = [
  { value: 'accumulate', label: 'Accumulate — keep whatever is left' },
  { value: 'reset', label: 'Reset — hand the remainder back' },
  { value: 'cap', label: 'Cap — keep up to a limit' },
];

export function EnvelopesPage() {
  const planning = usePlanning();
  const toast = useToast();
  const { ledger } = planning;

  const [editing, setEditing] = useState<Envelope | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [funding, setFunding] = useState<EnvelopeState | null>(null);
  const [moving, setMoving] = useState(false);

  const period = monthStart(planning.month);

  const board = useMemo(
    () =>
      envelopeBoard({
        // UUID v7 is time-sortable, so the id says when the envelope was
        // created — and an envelope cannot have been overspent before it
        // existed.
        envelopes: planning.envelopes.map((e) => ({
          ...e,
          since: monthOf(new Date(timestampOf(e.id)).toISOString().slice(0, 10)),
        })),
        allocations: planning.allocations,
        rows: planning.rows,
        amountOf: planning.amountOf,
        months: planning.months,
      }),
    [planning.envelopes, planning.allocations, planning.rows, planning.amountOf, planning.months],
  );

  // Liquid assets, converted once per account by the ledger — the same figure
  // the account tree and the dashboard show, so "to be budgeted" is anchored to
  // money the rest of the app agrees exists.
  const liquid = useMemo(() => {
    let total = 0;
    for (const account of ledger.accounts) {
      if (!isLiquidAssetType(account.type) || account.placeholder) continue;
      total += ledger.base_balances.own.get(account.id) ?? 0;
    }
    return total;
  }, [ledger.accounts, ledger.base_balances]);

  const tbb = useMemo(() => toBeBudgeted(liquid, board), [liquid, board]);
  const unit = ledger.base;

  const fund = async (envelope: EnvelopeState, amount: Minor): Promise<void> => {
    const changes = fundEnvelope(planning.allocations, envelope.envelope.id, period, amount);
    await applyEnvelopeMove(changes, planning.allocations, {
      kind: 'envelope_fund',
      period,
      from_id: null,
      to_id: envelope.envelope.id,
      amount_minor: amount,
    });
    toast.toast({ title: `Funded ${envelope.envelope.name}`, tone: 'success' });
  };

  const cover = async (source: EnvelopeState, target: EnvelopeState): Promise<void> => {
    const changes = coverOverspend(planning.allocations, source, target, period);
    if (changes.length === 0) {
      toast.error('Nothing to move', `${source.envelope.name} has nothing spare.`);
      return;
    }
    const amount = Math.min(-target.available, source.available);
    await applyEnvelopeMove(changes, planning.allocations, {
      kind: 'envelope_move',
      period,
      from_id: source.envelope.id,
      to_id: target.envelope.id,
      amount_minor: amount,
      note: 'covering an overspend',
    });
    toast.toast({
      title: 'Overspend covered',
      description: `${source.envelope.name} → ${target.envelope.name}`,
      tone: 'success',
    });
  };

  if (!planning.ready) {
    return (
      <>
        <PageHeader title="Envelopes" description="Money you already have, spoken for." />
        <p className="text-sm text-muted">Loading…</p>
      </>
    );
  }

  return (
    <>
      <PageHeader
        title="Envelopes"
        description="Envelopes divide up the money you already hold. Budgets forecast what you will spend — these do not."
        actions={
          <div className="flex items-center gap-2">
            {planning.envelopes.length > 1 ? (
              <Button variant="secondary" onClick={() => setMoving(true)}>
                <ArrowRightLeft />
                Move money
              </Button>
            ) : null}
            <Button
              onClick={() => {
                setEditing(null);
                setFormOpen(true);
              }}
            >
              <Plus />
              New envelope
            </Button>
          </div>
        }
      />

      <div className="mb-5 grid gap-2.5 sm:grid-cols-3">
        <Stat
          label="To be budgeted"
          tone={tbb.overcommitted ? 'negative' : 'positive'}
          value={<Money minor={tbb.unallocated} commodity={unit} dimZero={false} />}
          hint={
            tbb.overcommitted
              ? 'Envelopes claim more than the accounts hold. Move something back.'
              : 'Liquid balances, less everything the envelopes have claimed.'
          }
        />
        <Stat label="In liquid accounts" value={<Money minor={tbb.liquid} commodity={unit} dimZero={false} />} />
        <Stat label="Claimed by envelopes" value={<Money minor={tbb.claimed} commodity={unit} dimZero={false} />} />
      </div>

      {tbb.overcommitted ? (
        <div
          role="status"
          className="mb-5 flex items-start gap-2 rounded-[var(--radius-card)] border border-negative bg-negative-soft p-3 text-sm"
        >
          <AlertTriangle className="mt-0.5 size-4 shrink-0 text-negative" aria-hidden />
          <p>
            <strong className="font-semibold">Over-committed.</strong> The envelopes claim{' '}
            <Money minor={tbb.claimed} commodity={unit} /> but only{' '}
            <Money minor={tbb.liquid} commodity={unit} /> is in the accounts. This is shown rather
            than rounded up to zero — the gap is real money.
          </p>
        </div>
      ) : null}

      {board.sharedAccounts.length > 0 ? (
        <div role="status" className="mb-5 rounded-[var(--radius-card)] border border-warning bg-warning-soft p-3 text-sm">
          <strong className="font-semibold">Two envelopes share a category.</strong> Spend on{' '}
          {board.sharedAccounts
            .map((s) => ledger.accountById.get(s.account_id)?.name ?? s.account_id)
            .join(', ')}{' '}
          is counted against each of them, so the totals here overstate what was spent.
        </div>
      ) : null}

      {tbb.overspent.length > 0 ? (
        <Card className="mb-5 border-negative">
          <CardHeader
            title={`${tbb.overspent.length} envelope${tbb.overspent.length === 1 ? '' : 's'} overspent`}
            description="Cover it from an envelope with room, or the shortfall carries into next month."
          />
          <CardBody className="space-y-2">
            {tbb.overspent.map((state) => {
              const donors = board.envelopes.filter(
                (e) => e.available > 0 && e.envelope.id !== state.envelope.id,
              );
              return (
                <div key={state.envelope.id} className="flex flex-wrap items-center gap-2 text-sm">
                  <span className="font-medium">{state.envelope.name}</span>
                  <span className="text-negative">
                    over by <Money minor={state.overspent} commodity={unit} className="text-negative" />
                  </span>
                  {donors.slice(0, 3).map((donor) => (
                    <Button
                      key={donor.envelope.id}
                      size="sm"
                      variant="secondary"
                      onClick={() => void cover(donor, state)}
                    >
                      Cover from {donor.envelope.name}
                    </Button>
                  ))}
                  {donors.length === 0 ? (
                    <span className="text-muted">No envelope has anything spare.</span>
                  ) : null}
                </div>
              );
            })}
          </CardBody>
        </Card>
      ) : null}

      {board.envelopes.length === 0 ? (
        <EmptyState
          icon={<Wallet />}
          title="No envelopes yet"
          description="An envelope names a job for money you already have — groceries, gifts, the car. Fund it from what is unallocated and watch it draw down as you spend."
          action={
            <Button
              onClick={() => {
                setEditing(null);
                setFormOpen(true);
              }}
            >
              <Plus />
              New envelope
            </Button>
          }
        />
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {board.envelopes.map((state) => (
            <EnvelopeCard
              key={state.envelope.id}
              state={state}
              onEdit={() => {
                setEditing(planning.envelopes.find((e) => e.id === state.envelope.id) ?? null);
                setFormOpen(true);
              }}
              onFund={() => setFunding(state)}
            />
          ))}
        </div>
      )}

      <EnvelopeAudit />

      <EnvelopeForm open={formOpen} onOpenChange={setFormOpen} envelope={editing} />
      <FundDialog
        open={funding !== null}
        onOpenChange={(open) => !open && setFunding(null)}
        state={funding}
        available={tbb.unallocated}
        onFund={fund}
      />
      <MoveDialog open={moving} onOpenChange={setMoving} board={board.envelopes} period={period} />
    </>
  );
}

function EnvelopeCard({
  state,
  onEdit,
  onFund,
}: {
  state: EnvelopeState;
  onEdit(): void;
  onFund(): void;
}) {
  const planning = usePlanning();
  const unit = planning.ledger.base;
  const { envelope } = state;

  const total = state.carriedIn + state.allocated;
  const share = total > 0 ? Math.min(state.spent / total, 1) : 0;
  const over = state.available < 0;

  return (
    <Card className={cn(over && 'border-negative')}>
      <CardHeader
        title={envelope.name}
        description={
          envelope.account_ids
            .map((id) => planning.ledger.accountById.get(id)?.name ?? id)
            .join(', ') || 'No categories linked yet'
        }
      />
      <CardBody className="space-y-3">
        <div className="flex items-baseline justify-between gap-3">
          <span className="text-xs tracking-wide text-muted uppercase">Available</span>
          <span className={cn('tabular text-xl font-semibold', over && 'text-negative')}>
            <Money minor={state.available} commodity={unit} dimZero={false} />
          </span>
        </div>

        <div>
          <span aria-hidden className="block h-2 overflow-hidden rounded-full bg-surface-2">
            <span
              className={cn('block h-full rounded-full', over ? 'bg-negative' : 'bg-accent')}
              style={{ width: `${Math.round((over ? 1 : share) * 100)}%` }}
            />
          </span>
          <p className="mt-1.5 text-xs text-muted">
            {over ? (
              <span className="text-negative">
                Overspent by <Money minor={state.overspent} commodity={unit} className="text-negative" />
              </span>
            ) : (
              <>
                <Money minor={state.spent} commodity={unit} /> spent of{' '}
                <Money minor={total} commodity={unit} />
              </>
            )}
          </p>
        </div>

        <dl className="grid grid-cols-3 gap-2 text-xs">
          <div>
            <dt className="text-muted">Carried in</dt>
            <dd className="tabular mt-0.5">
              <Money minor={state.carriedIn} commodity={unit} />
            </dd>
          </div>
          <div>
            <dt className="text-muted">Allocated</dt>
            <dd className="tabular mt-0.5">
              <Money minor={state.allocated} commodity={unit} />
            </dd>
          </div>
          <div>
            <dt className="text-muted">Target</dt>
            <dd className="tabular mt-0.5">
              <Money minor={envelope.target_minor} commodity={unit} />
              {state.funded !== null ? (
                <span className="ml-1 text-faint">{Math.round(state.funded * 100)}%</span>
              ) : null}
            </dd>
          </div>
        </dl>

        <div className="flex items-center gap-2">
          <Button size="sm" onClick={onFund}>
            Fund
          </Button>
          <Button size="sm" variant="ghost" onClick={onEdit}>
            Edit
          </Button>
          <Badge tone="neutral" className="ml-auto">
            {envelope.rollover_policy}
          </Badge>
        </div>
      </CardBody>
    </Card>
  );
}

function FundDialog({
  open,
  onOpenChange,
  state,
  available,
  onFund,
}: {
  open: boolean;
  onOpenChange(open: boolean): void;
  state: EnvelopeState | null;
  available: Minor;
  onFund(state: EnvelopeState, amount: Minor): Promise<void>;
}) {
  const planning = usePlanning();
  const [amount, setAmount] = useState<Minor>(0);
  const unit = planning.ledger.base;
  const gap = state ? Math.max(state.envelope.target_minor - state.allocated, 0) : 0;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title={state ? `Fund ${state.envelope.name}` : 'Fund'}
        description="This moves no money in the ledger — it claims cash you already hold."
      >
        <div className="space-y-4">
          <p className="text-sm text-muted">
            Unallocated right now: <Money minor={available} commodity={unit} dimZero={false} />
          </p>
          <AmountInput label="Amount" value={amount} onChange={setAmount} commodity={unit} autoFocus />
          {gap > 0 ? (
            <Button size="sm" variant="ghost" onClick={() => setAmount(gap)}>
              Fill to target ({(gap / unit.fraction).toFixed(2)})
            </Button>
          ) : null}
          {amount > available ? (
            <p className="text-sm text-warning">
              That is more than is unallocated. It is allowed — but “to be budgeted” will go
              negative and say so.
            </p>
          ) : null}
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button
              disabled={!state || amount <= 0}
              onClick={async () => {
                if (!state) return;
                await onFund(state, amount);
                setAmount(0);
                onOpenChange(false);
              }}
            >
              Fund it
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function MoveDialog({
  open,
  onOpenChange,
  board,
  period,
}: {
  open: boolean;
  onOpenChange(open: boolean): void;
  board: EnvelopeState[];
  period: string;
}) {
  const planning = usePlanning();
  const toast = useToast();
  const [from, setFrom] = useState<string | null>(null);
  const [to, setTo] = useState<string | null>(null);
  const [amount, setAmount] = useState<Minor>(0);

  const items = board.map((s) => ({
    value: s.envelope.id,
    label: s.envelope.name,
    detail: `${(s.available / planning.ledger.base.fraction).toFixed(2)} available`,
  }));

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="Move money between envelopes" description="The total claimed does not change. The move is recorded and can be undone.">
        <div className="space-y-4">
          <Combobox label="From" items={items} value={from} onChange={setFrom} />
          <Combobox label="To" items={items} value={to} onChange={setTo} />
          <AmountInput label="Amount" value={amount} onChange={setAmount} commodity={planning.ledger.base} />
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button
              disabled={!from || !to || from === to || amount <= 0}
              onClick={async () => {
                if (!from || !to) return;
                const changes = moveBetweenEnvelopes(planning.allocations, from, to, period, amount);
                await applyEnvelopeMove(changes, planning.allocations, {
                  kind: 'envelope_move',
                  period,
                  from_id: from,
                  to_id: to,
                  amount_minor: amount,
                });
                setAmount(0);
                onOpenChange(false);
                toast.toast({ title: 'Money moved', tone: 'success' });
              }}
            >
              Move it
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function EnvelopeForm({
  open,
  onOpenChange,
  envelope,
}: {
  open: boolean;
  onOpenChange(open: boolean): void;
  envelope: Envelope | null;
}) {
  const planning = usePlanning();
  const toast = useToast();
  const [name, setName] = useState('');
  const [accounts, setAccounts] = useState<string[]>([]);
  const [target, setTarget] = useState<Minor>(0);
  const [policy, setPolicy] = useState<RolloverPolicy>('accumulate');
  const [cap, setCap] = useState<Minor>(0);
  const [key, setKey] = useState('');

  // Adopt the envelope being edited exactly once per open.
  const identity = `${envelope?.id ?? 'new'}|${open}`;
  if (identity !== key) {
    setKey(identity);
    setName(envelope?.name ?? '');
    setAccounts(envelope?.account_ids ?? []);
    setTarget(envelope?.target_minor ?? 0);
    setPolicy(envelope?.rollover_policy ?? 'accumulate');
    setCap(envelope?.cap_minor ?? 0);
  }

  const options = accountOptions(planning.ledger.accounts, planning.ledger.fullNames, {
    types: ['EXPENSE'],
    excludePlaceholders: true,
    excludeHidden: true,
  });

  const submit = async (): Promise<void> => {
    const draft = {
      name: name.trim() || 'Envelope',
      account_ids: accounts,
      funding_account_id: envelope?.funding_account_id ?? null,
      target_minor: target,
      rollover_policy: policy,
      cap_minor: policy === 'cap' ? cap : null,
      sort_order: envelope?.sort_order ?? planning.envelopes.length,
    };
    if (envelope) await envelopesRepo.update(envelope.id, draft);
    else await envelopesRepo.put(draft);
    onOpenChange(false);
    toast.toast({ title: envelope ? 'Envelope updated' : 'Envelope created', tone: 'success' });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title={envelope ? 'Edit envelope' : 'New envelope'}
        description="Pick the categories whose spend draws it down. The balance is computed from those, never typed."
      >
        <div className="space-y-4">
          <Input label="Name" value={name} onChange={(e) => setName(e.target.value)} autoFocus />

          <div>
            <span className="mb-1.5 block text-sm font-medium">Categories</span>
            <div className="max-h-44 space-y-1 overflow-y-auto rounded-[var(--radius-card)] border border-border p-2">
              {options.map((option) => (
                <label key={option.value} className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={accounts.includes(option.value)}
                    onChange={(e) =>
                      setAccounts((prev) =>
                        e.target.checked
                          ? [...prev, option.value]
                          : prev.filter((id) => id !== option.value),
                      )
                    }
                  />
                  <span className="truncate">{option.detail}</span>
                </label>
              ))}
            </div>
          </div>

          <AmountInput
            label="Monthly target"
            value={target}
            onChange={setTarget}
            commodity={planning.ledger.base}
          />

          <Select
            label="At the end of the month"
            value={policy}
            onValueChange={(v) => setPolicy(v as RolloverPolicy)}
            options={POLICY_OPTIONS}
            hint="An overspend always carries, whichever you choose — the money really was spent."
          />
          {policy === 'cap' ? (
            <AmountInput label="Cap" value={cap} onChange={setCap} commodity={planning.ledger.base} />
          ) : null}

          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button onClick={() => void submit()}>{envelope ? 'Save' : 'Create'}</Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function EnvelopeAudit() {
  const planning = usePlanning();
  const toast = useToast();
  const entries = planning.transfers
    .filter((t) => t.kind !== 'budget_reallocation')
    .sort((a, b) => (a.id < b.id ? 1 : -1))
    .slice(0, 8);

  if (entries.length === 0) return null;

  const nameOf = (id: string | null): string =>
    id ? (planning.envelopes.find((e) => e.id === id)?.name ?? 'a deleted envelope') : 'unallocated cash';

  return (
    <Card className="mt-6">
      <CardHeader title="Recent moves" description="Funding and transfers, newest first. Undo writes the inverse and keeps the record." />
      <CardBody className="space-y-1.5">
        {entries.map((entry) => (
          <div key={entry.id} className="flex flex-wrap items-center gap-2 text-sm">
            <span className="tabular text-muted">{entry.period.slice(0, 7)}</span>
            <span>
              {nameOf(entry.from_id)} → {nameOf(entry.to_id)}
            </span>
            <Money minor={entry.amount_minor} commodity={planning.ledger.base} />
            {entry.note ? <span className="text-muted">({entry.note})</span> : null}
            {entry.reverted_at ? (
              <Badge tone="neutral">undone</Badge>
            ) : (
              <Button
                size="sm"
                variant="ghost"
                onClick={async () => {
                  await revertTransfer(entry, planning.allocations, planning.budgetAmounts);
                  toast.toast({ title: 'Move undone', tone: 'success' });
                }}
              >
                <Undo2 />
                Undo
              </Button>
            )}
          </div>
        ))}
      </CardBody>
    </Card>
  );
}

export default EnvelopesPage;

/**
 * The rules engine's screen.
 *
 * The tester is the point. A rule is a piece of automation that will touch
 * transactions the user is not looking at, so this screen refuses to let one be
 * saved without first showing what it matches — and refuses to apply one to
 * existing transactions without a preview and an undo.
 */

import { useMemo, useState } from 'react';
import { FlaskConical, Lightbulb, Plus, Trash2, Undo2 } from 'lucide-react';

import { rulesRepo } from '@/db/repositories/planning';
import { formatDate } from '@/domain/dates';
import {
  matchesRule,
  normalise,
  OPS_FOR_FIELD,
  RULE_FIELD_LABELS,
  RULE_OP_LABELS,
  ruleFromSuggestion,
  suggestRules,
  type RuleSuggestion,
} from '@/domain/rules';
import { RULE_FIELDS } from '@/domain/types';
import type { Rule, RuleCondition, RuleField, RuleOp } from '@/domain/types';
import { accountOptions } from '@/features/ledger/groups';
import { usePlanning } from '@/features/planning/PlanningContext';
import {
  applyPlan,
  planRuleRun,
  toRuleSubject,
  undoPlan,
  type ApplicableTransaction,
  type PlannedChange,
} from './apply';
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
  Select,
  useToast,
  cn,
} from '@/ui';

export function RulesPanel() {
  const planning = usePlanning();
  const toast = useToast();
  const [editing, setEditing] = useState<Rule | null>(null);
  const [open, setOpen] = useState(false);
  const [lastPlan, setLastPlan] = useState<PlannedChange[] | null>(null);
  const [preview, setPreview] = useState<PlannedChange[] | null>(null);

  const items = useTransactions();

  const isCategory = (accountId: string): boolean => {
    const type = planning.ledger.accountById.get(accountId)?.type;
    return type === 'EXPENSE' || type === 'INCOME';
  };

  const runAll = (): void => {
    const plan = planRuleRun(planning.rules, items, isCategory);
    setPreview(plan.changes);
    if (plan.changes.length === 0) {
      toast.toast({
        title: 'Nothing to change',
        description:
          plan.alreadyCorrect > 0
            ? `${plan.alreadyCorrect} transactions already match what the rules would set.`
            : 'No rule matched any transaction.',
        tone: 'info',
      });
    }
  };

  return (
    <Card>
      <CardHeader
        title="Rules"
        description="Auto-categorisation, in priority order. A rule is never saved or applied without showing what it matches first."
        actions={
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              variant="secondary"
              disabled={planning.rules.length === 0}
              onClick={runAll}
            >
              <FlaskConical />
              Apply to existing
            </Button>
            <Button
              size="sm"
              onClick={() => {
                setEditing(null);
                setOpen(true);
              }}
            >
              <Plus />
              New rule
            </Button>
          </div>
        }
      />
      <CardBody className="space-y-4">
        {planning.rules.length === 0 ? (
          <EmptyState
            title="No rules yet"
            description="A rule watches for something in a transaction and sets a category, a payee, tags or a memo. Start from a suggestion below, or write one."
          />
        ) : (
          <ul className="divide-y divide-border">
            {planning.rules.map((rule) => (
              <li key={rule.id} className="flex flex-wrap items-center gap-3 py-2 text-sm">
                <span className="tabular w-8 text-muted">{rule.priority}</span>
                <span className={cn('font-medium', !rule.enabled && 'text-muted line-through')}>
                  {rule.name}
                </span>
                <span className="text-muted">
                  {rule.conditions
                    .map(
                      (c) =>
                        `${RULE_FIELD_LABELS[c.field]} ${RULE_OP_LABELS[c.op]} “${String(c.value)}”`,
                    )
                    .join(' and ')}
                </span>
                <MatchCount rule={rule} items={items} />
                <span className="ml-auto flex items-center gap-1">
                  <Checkbox
                    label="Enabled"
                    checked={rule.enabled}
                    onChange={(e) => void rulesRepo.update(rule.id, { enabled: e.target.checked })}
                  />
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      setEditing(rule);
                      setOpen(true);
                    }}
                  >
                    Edit
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={`Delete ${rule.name}`}
                    onClick={async () => {
                      await rulesRepo.remove(rule.id);
                      toast.toast({ title: 'Rule deleted', tone: 'success' });
                    }}
                  >
                    <Trash2 />
                  </Button>
                </span>
              </li>
            ))}
          </ul>
        )}

        {lastPlan && lastPlan.length > 0 ? (
          <div className="flex items-center gap-3 rounded-[var(--radius-card)] border border-border bg-surface-2 p-3 text-sm">
            <span>
              {lastPlan.length} transaction{lastPlan.length === 1 ? '' : 's'} recategorised by rules.
            </span>
            <Button
              size="sm"
              variant="secondary"
              onClick={async () => {
                await undoPlan(lastPlan);
                setLastPlan(null);
                toast.toast({ title: 'Reverted', tone: 'success' });
              }}
            >
              <Undo2 />
              Undo
            </Button>
          </div>
        ) : null}

        <Suggestions />
      </CardBody>

      <RuleEditor open={open} onOpenChange={setOpen} rule={editing} items={items} />

      <PreviewDialog
        open={preview !== null && preview.length > 0}
        onOpenChange={(next) => !next && setPreview(null)}
        changes={preview ?? []}
        onConfirm={async () => {
          const plan = preview ?? [];
          await applyPlan(plan);
          setPreview(null);
          setLastPlan(plan);
          toast.toast({
            title: `Applied to ${plan.length} transaction${plan.length === 1 ? '' : 's'}`,
            description: 'Undo is available below.',
            tone: 'success',
          });
        }}
      />
    </Card>
  );
}

/** Transactions with their splits, as the rule engine wants them. */
function useTransactions(): ApplicableTransaction[] {
  const planning = usePlanning();
  return useMemo(
    () =>
      planning.ledger.transactions.map((transaction) => ({
        transaction,
        splits: planning.ledger.splitsByTransaction.get(transaction.id) ?? [],
      })),
    [planning.ledger.transactions, planning.ledger.splitsByTransaction],
  );
}

function MatchCount({ rule, items }: { rule: Rule; items: ApplicableTransaction[] }) {
  const count = useMemo(
    () => items.reduce((n, item) => n + (matchesRule(rule, toRuleSubject(item)) ? 1 : 0), 0),
    [rule, items],
  );
  return (
    <Badge tone={count === 0 ? 'warning' : 'neutral'}>
      {count} match{count === 1 ? '' : 'es'}
    </Badge>
  );
}

// ---------------------------------------------------------------------------
// Editor, with the tester built in
// ---------------------------------------------------------------------------

function RuleEditor({
  open,
  onOpenChange,
  rule,
  items,
}: {
  open: boolean;
  onOpenChange(open: boolean): void;
  rule: Rule | null;
  items: ApplicableTransaction[];
}) {
  const planning = usePlanning();
  const toast = useToast();

  const [name, setName] = useState('');
  const [priority, setPriority] = useState('10');
  const [conditions, setConditions] = useState<RuleCondition[]>([]);
  const [accountId, setAccountId] = useState<string | null>(null);
  const [tags, setTags] = useState('');
  const [key, setKey] = useState('');

  const identity = `${rule?.id ?? 'new'}|${open}`;
  if (identity !== key) {
    setKey(identity);
    setName(rule?.name ?? '');
    setPriority(String(rule?.priority ?? (planning.rules.length + 1) * 10));
    setConditions(
      rule?.conditions ?? [{ field: 'description', op: 'contains', value: '' }],
    );
    setAccountId(rule?.actions.account_id ?? null);
    setTags((rule?.actions.tags ?? []).join(', '));
  }

  const draft: Rule = {
    id: rule?.id ?? 'draft',
    user_id: '',
    updated_at: '',
    deleted_at: null,
    name: name || 'Untitled rule',
    priority: Number(priority) || 0,
    conditions,
    actions: {
      ...(accountId ? { account_id: accountId } : {}),
      ...(tags.trim()
        ? { tags: tags.split(',').map((t) => t.trim()).filter(Boolean) }
        : {}),
    },
    enabled: true,
  };

  const matches = useMemo(
    () => items.filter((item) => matchesRule(draft, toRuleSubject(item))).slice(0, 200),
    // The draft is rebuilt on every render; its contents are what matters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [items, conditions, name, accountId, tags],
  );

  const options = accountOptions(planning.ledger.accounts, planning.ledger.fullNames, {
    types: ['EXPENSE', 'INCOME'],
    excludePlaceholders: true,
  });

  const submit = async (): Promise<void> => {
    const payload = {
      name: name.trim() || 'Untitled rule',
      priority: Number(priority) || 0,
      conditions: conditions.filter((c) => String(c.value).trim() !== ''),
      actions: draft.actions,
      enabled: rule?.enabled ?? true,
    };
    if (rule) await rulesRepo.update(rule.id, payload);
    else await rulesRepo.put(payload);
    onOpenChange(false);
    toast.toast({ title: rule ? 'Rule updated' : 'Rule created', tone: 'success' });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title={rule ? 'Edit rule' : 'New rule'}
        description="The tester below runs against your real transactions as you type, before anything is saved."
      >
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-[1fr_6rem]">
            <Input label="Name" value={name} onChange={(e) => setName(e.target.value)} autoFocus />
            <Input
              label="Priority"
              numeric
              value={priority}
              onChange={(e) => setPriority(e.target.value)}
              hint="Lower runs first"
            />
          </div>

          <fieldset className="space-y-2 rounded-[var(--radius-card)] border border-border p-3">
            <legend className="px-1 text-sm font-medium">When all of these hold</legend>
            {conditions.map((condition, index) => (
              <div key={index} className="grid gap-2 sm:grid-cols-[8rem_9rem_1fr_2rem]">
                <Select
                  aria-label="Field"
                  value={condition.field}
                  onValueChange={(v) => {
                    const field = v as RuleField;
                    const op = (OPS_FOR_FIELD[field][0] ?? 'contains') as RuleOp;
                    setConditions((prev) =>
                      prev.map((c, i) => (i === index ? { ...c, field, op } : c)),
                    );
                  }}
                  options={RULE_FIELDS.map((f) => ({ value: f, label: RULE_FIELD_LABELS[f] }))}
                />
                <Select
                  aria-label="Operator"
                  value={condition.op}
                  onValueChange={(v) =>
                    setConditions((prev) =>
                      prev.map((c, i) => (i === index ? { ...c, op: v as RuleOp } : c)),
                    )
                  }
                  options={OPS_FOR_FIELD[condition.field].map((op) => ({
                    value: op,
                    label: RULE_OP_LABELS[op],
                  }))}
                />
                <Input
                  aria-label="Value"
                  value={String(condition.value ?? '')}
                  onChange={(e) =>
                    setConditions((prev) =>
                      prev.map((c, i) => (i === index ? { ...c, value: e.target.value } : c)),
                    )
                  }
                  placeholder={
                    condition.field === 'amount'
                      ? 'minor units, e.g. 5000 for 50.00'
                      : condition.op === 'between'
                        ? 'from..to'
                        : ''
                  }
                />
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label="Remove condition"
                  onClick={() => setConditions((prev) => prev.filter((_, i) => i !== index))}
                >
                  <Trash2 />
                </Button>
              </div>
            ))}
            <Button
              size="sm"
              variant="ghost"
              onClick={() =>
                setConditions((prev) => [...prev, { field: 'description', op: 'contains', value: '' }])
              }
            >
              <Plus />
              Add condition
            </Button>
          </fieldset>

          <fieldset className="space-y-3 rounded-[var(--radius-card)] border border-border p-3">
            <legend className="px-1 text-sm font-medium">Then set</legend>
            <Combobox label="Category" items={options} value={accountId} onChange={setAccountId} allowClear />
            <Input
              label="Tags"
              value={tags}
              onChange={(e) => setTags(e.target.value)}
              hint="Comma separated. Tags accumulate across rules rather than replacing each other."
            />
          </fieldset>

          <div className="rounded-[var(--radius-card)] border border-border bg-surface-2 p-3">
            <p className="mb-2 text-sm font-medium">
              Matches {matches.length}
              {matches.length === 200 ? '+' : ''} transaction{matches.length === 1 ? '' : 's'}
            </p>
            {matches.length === 0 ? (
              <p className="text-sm text-muted">
                Nothing matches yet — a rule that matches nothing will do nothing.
              </p>
            ) : (
              <ul className="max-h-40 space-y-1 overflow-y-auto text-sm">
                {matches.slice(0, 12).map((item) => (
                  <li key={item.transaction.id} className="flex items-center gap-3">
                    <span className="tabular w-24 shrink-0 text-muted">
                      {formatDate(item.transaction.date_posted)}
                    </span>
                    <span className="min-w-0 flex-1 truncate">{item.transaction.description}</span>
                    <Money
                      minor={toRuleSubject(item).amount_minor}
                      commodity={planning.ledger.commodityByCode.get(item.transaction.currency)}
                    />
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button onClick={() => void submit()}>{rule ? 'Save' : 'Create'}</Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Preview
// ---------------------------------------------------------------------------

function PreviewDialog({
  open,
  onOpenChange,
  changes,
  onConfirm,
}: {
  open: boolean;
  onOpenChange(open: boolean): void;
  changes: PlannedChange[];
  onConfirm(): Promise<void>;
}) {
  const planning = usePlanning();
  const nameOf = (id: string | null): string =>
    id ? (planning.ledger.accountById.get(id)?.name ?? id) : '—';

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title={`Apply rules to ${changes.length} transaction${changes.length === 1 ? '' : 's'}?`}
        description="Nothing has changed yet. Everything below is undoable in one click afterwards."
      >
        <div className="space-y-4">
          <div className="max-h-72 space-y-1 overflow-y-auto rounded-[var(--radius-card)] border border-border p-3 text-sm">
            {changes.slice(0, 200).map((change) => (
              <div key={change.transaction_id} className="flex flex-wrap items-center gap-2">
                <span className="tabular w-24 shrink-0 text-muted">{formatDate(change.date)}</span>
                <span className="min-w-0 flex-1 truncate">{change.description}</span>
                {change.to_account_id ? (
                  <span className="text-muted">
                    {nameOf(change.from_account_id)} → <strong>{nameOf(change.to_account_id)}</strong>
                  </span>
                ) : null}
                {change.addedTags.length > 0 ? (
                  <Badge tone="neutral">+{change.addedTags.join(', ')}</Badge>
                ) : null}
              </div>
            ))}
            {changes.length > 200 ? (
              <p className="text-xs text-faint">and {changes.length - 200} more…</p>
            ) : null}
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button onClick={() => void onConfirm()}>Apply</Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Suggestions
// ---------------------------------------------------------------------------

function Suggestions() {
  const planning = usePlanning();
  const toast = useToast();

  const suggestions = useMemo<RuleSuggestion[]>(() => {
    const history = planning.rows
      .filter((row) => row.account_type === 'EXPENSE' || row.account_type === 'INCOME')
      .map((row) => ({
        description: row.description,
        account_id: row.account_id,
        account_name: row.account_name.split(':').pop() ?? row.account_name,
      }));
    const existing = new Set(
      planning.rules.flatMap((rule) =>
        rule.conditions.map((c) => normalise(String(c.value ?? ''))),
      ),
    );
    return suggestRules(history, { limit: 6 }).filter((s) => !existing.has(s.needle));
  }, [planning.rows, planning.rules]);

  if (suggestions.length === 0) return null;

  return (
    <div className="rounded-[var(--radius-card)] border border-border bg-surface-2 p-3">
      <p className="mb-2 flex items-center gap-1.5 text-sm font-medium">
        <Lightbulb className="size-4 text-warning" aria-hidden />
        Rules you are already applying by hand
      </p>
      <ul className="space-y-1.5">
        {suggestions.map((suggestion) => (
          <li key={suggestion.needle} className="flex flex-wrap items-center gap-2 text-sm">
            <span className="text-muted">“{suggestion.needle}”</span>
            <span>→ {suggestion.account_name}</span>
            <Badge tone="neutral">
              {suggestion.count}× · {Math.round(suggestion.confidence * 100)}%
            </Badge>
            <Button
              size="sm"
              variant="ghost"
              onClick={async () => {
                await rulesRepo.put(
                  ruleFromSuggestion(suggestion, (planning.rules.length + 1) * 10),
                );
                toast.toast({
                  title: 'Rule created',
                  description: 'Disabled nothing — test it before applying it to old transactions.',
                  tone: 'success',
                });
              }}
            >
              Create rule
            </Button>
          </li>
        ))}
      </ul>
    </div>
  );
}

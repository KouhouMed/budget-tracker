/**
 * Transaction entry and editing.
 *
 * Two faces of one form. **Quick entry** is the default and is deliberately
 * four fields — date, amount, from, to — because that is what almost every
 * transaction is. The **split editor** unfolds in place when a transaction
 * genuinely has more than two legs, and it will not let you save until the
 * splits sum to exactly zero.
 *
 * Cross-currency entry asks for the rate *or* the other side's amount and
 * derives the third number. What gets stored is the integer `value`/`quantity`
 * pair; the rate is re-derived from that pair and written back to `prices`, so
 * the price history can never disagree with the transaction that produced it.
 */

import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { ArrowRightLeft, Copy, Plus, Scale, Trash2, Undo2, X } from 'lucide-react';

import { payeesRepo } from '@/db/repositories/payees';
import { pricesRepo } from '@/db/repositories/prices';
import { transactionsRepo } from '@/db/repositories/ledger';
import { isBalanceSheetType } from '@/domain/accounts';
import { today } from '@/domain/dates';
import {
  autoBalanceDraft,
  deriveCrossCurrency,
  draftImbalance,
  emptySplitDraft,
  formatRate,
  parseRate,
  validateDraft,
  type SplitDraft,
} from '@/domain/entry';
import { findRate, tryConvert } from '@/domain/fx';
import { uuidv7 } from '@/domain/id';
import * as R from '@/domain/rational';
import type { CommodityUnit, IsoDate, Minor, Split, Transaction } from '@/domain/types';
import { useLedger } from '@/features/ledger/LedgerContext';
import { accountOptions } from '@/features/ledger/groups';
import {
  Badge,
  Button,
  Combobox,
  Input,
  Money,
  Segmented,
  Sheet,
  SheetContent,
  useToast,
  useUiPref,
} from '@/ui';
import { cn } from '@/ui/cn';
import { PREF_KEYS, touchRecent } from '@/ui/prefs';
import { AmountInput } from './AmountInput';
import { SuggestInput } from './SuggestInput';
import { recentDescriptions, suggestFrom } from './suggestions';

/** Tag applied to transfers so reporting can exclude them from income/expense. */
export const TRANSFER_TAG = 'transfer';

export interface TransactionEditorProps {
  open: boolean;
  onOpenChange(open: boolean): void;
  /** Existing transaction to edit, or `null` to create. */
  transactionId: string | null;
  /** Seed a new transaction from the account whose register is on screen. */
  defaultAccountId?: string | null;
  /** Start from a copy of this transaction rather than an empty form. */
  duplicateOf?: string | null;
}

type Mode = 'quick' | 'split';

interface EditorState {
  date: IsoDate;
  description: string;
  payeeName: string;
  currency: string;
  num: string;
  notes: string;
  tagText: string;
  transfer: boolean;
  splits: SplitDraft[];
  mode: Mode;
}

const FROM = 0;
const TO = 1;

function blankState(currency: string, accountId: string | null): EditorState {
  return {
    date: today(),
    description: '',
    payeeName: '',
    currency,
    num: '',
    notes: '',
    tagText: '',
    transfer: false,
    splits: [
      { ...emptySplitDraft('from'), account_id: accountId },
      { ...emptySplitDraft('to') },
    ],
    mode: 'quick',
  };
}

export function TransactionEditor({
  open,
  onOpenChange,
  transactionId,
  defaultAccountId = null,
  duplicateOf = null,
}: TransactionEditorProps) {
  const ledger = useLedger();
  const toast = useToast();

  const [state, setState] = useState<EditorState>(() => blankState(ledger.base.code, defaultAccountId));
  const [rateText, setRateText] = useState('');
  const [saving, setSaving] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);
  const [balanceTarget, setBalanceTarget] = useState<string | null>(null);
  const [recent, setRecent] = useUiPref<string[]>(PREF_KEYS.recentAccounts, []);

  const source = transactionId ?? duplicateOf;
  const editing = transactionId !== null;

  // ------------------------------------------------------------------- load
  useEffect(() => {
    if (!open) return;

    if (!source) {
      setState(blankState(ledger.base.code, defaultAccountId));
      setProblems([]);
      return;
    }

    const transaction = ledger.transactionById.get(source);
    const splits = ledger.splitsByTransaction.get(source) ?? [];
    if (!transaction) return;

    const payee = transaction.payee_id ? ledger.payeeById.get(transaction.payee_id) : null;
    const drafts: SplitDraft[] = splits.map((s) => ({
      key: s.id,
      // A duplicate reuses the values but none of the identities.
      id: editing ? s.id : null,
      account_id: s.account_id,
      value_minor: s.value_minor,
      quantity_minor: s.quantity_minor,
      memo: s.memo,
      reconcile_state: editing ? s.reconcile_state : 'n',
    }));

    // Quick entry expects [source, destination]; put the credit leg first so
    // "from" and "to" mean what they say.
    if (drafts.length === 2) drafts.sort((a, b) => a.value_minor - b.value_minor);

    setState({
      date: editing ? transaction.date_posted : today(),
      description: transaction.description,
      payeeName: payee?.name ?? '',
      currency: transaction.currency,
      num: transaction.num ?? '',
      notes: transaction.notes ?? '',
      tagText: transaction.tags.filter((t) => t !== TRANSFER_TAG).join(', '),
      transfer: transaction.tags.includes(TRANSFER_TAG),
      splits: drafts.length >= 2 ? drafts : [...drafts, emptySplitDraft('to')],
      mode: drafts.length > 2 ? 'split' : 'quick',
    });
    setProblems([]);
  }, [
    open,
    source,
    editing,
    defaultAccountId,
    ledger.base.code,
    ledger.transactionById,
    ledger.splitsByTransaction,
    ledger.payeeById,
  ]);

  // -------------------------------------------------------------- derived
  const unitOf = useCallback(
    (code: string): CommodityUnit =>
      ledger.units.get(code) ?? { code, fraction: 100 },
    [ledger.units],
  );

  const txUnit = unitOf(state.currency);
  const fromAccount = state.splits[FROM]?.account_id
    ? ledger.accountById.get(state.splits[FROM]?.account_id as string)
    : undefined;
  const toAccount = state.splits[TO]?.account_id
    ? ledger.accountById.get(state.splits[TO]?.account_id as string)
    : undefined;

  const crossCurrency =
    state.mode === 'quick' && Boolean(toAccount) && toAccount?.commodity !== state.currency;
  const toUnit = unitOf(toAccount?.commodity ?? state.currency);

  const accountItems = useMemo(
    () =>
      accountOptions(ledger.accounts, ledger.fullNames, {
        excludePlaceholders: true,
        excludeHidden: true,
      }),
    [ledger.accounts, ledger.fullNames],
  );

  const transferItems = useMemo(
    () => accountItems.filter((item) => {
      const account = ledger.accountById.get(item.value);
      return account ? isBalanceSheetType(account.type) : false;
    }),
    [accountItems, ledger.accountById],
  );

  const descriptions = useMemo(() => recentDescriptions(ledger), [ledger]);
  const payeeNames = useMemo(() => ledger.payees.map((p) => p.name).sort(), [ledger.payees]);

  const imbalance = draftImbalance(state.splits);

  // The transaction currency follows the "from" account: that is the account the
  // money actually left, so its commodity is the one the transaction is stated in.
  useEffect(() => {
    if (state.mode !== 'quick' || !fromAccount) return;
    if (fromAccount.commodity === state.currency) return;
    setState((s) => ({
      ...s,
      currency: fromAccount.commodity,
      splits: s.splits.map((split, i) =>
        i === FROM ? { ...split, quantity_minor: split.value_minor } : split,
      ),
    }));
  }, [fromAccount, state.mode, state.currency]);

  /**
   * Seed the rate from the latest known price whenever the currency pair
   * changes — and immediately restate the other side with it.
   *
   * Seeding the rate without applying it is the subtle failure: the box would
   * read "10.63" while the MAD amount still showed the EUR figure, and saving
   * would store a 1:1 pair that silently contradicts the rate on screen.
   */
  useEffect(() => {
    if (!crossCurrency) {
      setRateText('');
      return;
    }
    const found = findRate(state.currency, toUnit.code, state.date, ledger.prices);
    if (!found) {
      setRateText('');
      return;
    }
    setRateText(formatRate(found.rate));
    setState((s) => {
      const destination = s.splits[TO];
      if (!destination) return s;
      const quantity = deriveCrossCurrency({
        value_minor: destination.value_minor,
        valueUnit: txUnit,
        quantityUnit: toUnit,
        known: 'rate',
        rate: found.rate,
      }).quantity_minor;
      if (quantity === destination.quantity_minor) return s;
      return {
        ...s,
        splits: s.splits.map((split, i) =>
          i === TO ? { ...split, quantity_minor: quantity } : split,
        ),
      };
    });
    // `txUnit` is derived from `state.currency`, which is already a dependency.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [crossCurrency, state.currency, toUnit.code, toUnit.fraction, state.date, ledger.prices]);

  // ------------------------------------------------------------- mutations
  const patchSplit = (index: number, patch: Partial<SplitDraft>): void => {
    setState((s) => ({
      ...s,
      splits: s.splits.map((split, i) => (i === index ? { ...split, ...patch } : split)),
    }));
  };

  const setQuickAmount = (minor: Minor): void => {
    setState((s) => {
      const rate = parseRate(rateText);
      const destination = crossCurrency && rate
        ? deriveCrossCurrency({
            value_minor: minor,
            valueUnit: txUnit,
            quantityUnit: toUnit,
            known: 'rate',
            rate,
          }).quantity_minor
        : minor;

      return {
        ...s,
        splits: s.splits.map((split, i) => {
          if (i === FROM) return { ...split, value_minor: -minor, quantity_minor: -minor };
          if (i === TO) return { ...split, value_minor: minor, quantity_minor: destination };
          return split;
        }),
      };
    });
  };

  const setDestinationQuantity = (quantity: Minor): void => {
    patchSplit(TO, { quantity_minor: quantity });
    const derived = deriveCrossCurrency({
      value_minor: state.splits[TO]?.value_minor ?? 0,
      valueUnit: txUnit,
      quantityUnit: toUnit,
      known: 'quantity',
      quantity_minor: quantity,
    });
    if (derived.rate) setRateText(formatRate(derived.rate));
  };

  const setRate = (text: string): void => {
    setRateText(text);
    const rate = parseRate(text);
    if (!rate) return;
    const derived = deriveCrossCurrency({
      value_minor: state.splits[TO]?.value_minor ?? 0,
      valueUnit: txUnit,
      quantityUnit: toUnit,
      known: 'rate',
      rate,
    });
    patchSplit(TO, { quantity_minor: derived.quantity_minor });
  };

  const addSplitRow = (): void => {
    setState((s) => ({
      ...s,
      mode: 'split',
      splits: [...s.splits, emptySplitDraft(`row-${s.splits.length}-${Date.now()}`)],
    }));
  };

  const removeSplitRow = (key: string): void => {
    setState((s) => ({ ...s, splits: s.splits.filter((split) => split.key !== key) }));
  };

  const autoBalance = (): void => {
    if (!balanceTarget) return;
    const account = ledger.accountById.get(balanceTarget);

    // A balancing line in another commodity still needs a quantity. Today's rate
    // is a starting point, not an assertion — the field stays editable, and the
    // stored pair is what the rate is ultimately read back from.
    let quantity: Minor | undefined;
    if (account && account.commodity !== state.currency) {
      const converted = tryConvert(
        -draftImbalance(state.splits),
        txUnit,
        unitOf(account.commodity),
        state.date,
        ledger.prices,
      );
      if (converted !== null) quantity = converted;
    }

    setState((s) => ({
      ...s,
      splits: autoBalanceDraft(
        s.splits,
        {
          account_id: balanceTarget,
          ...(quantity !== undefined ? { quantity_minor: quantity } : {}),
        },
        `balance-${Date.now()}`,
      ),
    }));
  };

  const applySuggestion = (match: { payeeName?: string; description?: string }): void => {
    const payee = match.payeeName
      ? ledger.payees.find((p) => p.name.toLowerCase() === match.payeeName?.toLowerCase())
      : undefined;

    const suggestion = suggestFrom(ledger, {
      payeeId: payee?.id ?? null,
      description: match.description ?? null,
    });
    if (!suggestion) return;

    setState((s) => {
      const destination = s.splits[TO];
      const keepAccount = destination?.account_id ?? null;
      const keepAmount = destination?.value_minor ?? 0;

      // Only fill blanks: a suggestion must never overwrite something typed.
      const accountId = keepAccount ?? suggestion.accountId;
      const amount = keepAmount !== 0 ? keepAmount : (suggestion.amountMinor ?? 0);

      return {
        ...s,
        splits: s.splits.map((split, i) => {
          if (i === FROM) {
            return {
              ...split,
              account_id: split.account_id ?? suggestion.sourceAccountId,
              value_minor: -amount,
              quantity_minor: -amount,
            };
          }
          if (i !== TO) return split;
          return {
            ...split,
            account_id: accountId,
            value_minor: amount,
            quantity_minor: amount,
          };
        }),
      };
    });
  };

  // ------------------------------------------------------------------ save
  const resolvePayeeId = async (): Promise<string | null> => {
    const name = state.payeeName.trim();
    if (!name) return null;
    const existing = ledger.payees.find((p) => p.name.toLowerCase() === name.toLowerCase());
    if (existing) return existing.id;
    const created = await payeesRepo.put({ name, default_account_id: null, notes: null });
    return created.id;
  };

  const writeBackRate = async (): Promise<void> => {
    if (!crossCurrency) return;
    const to = state.splits[TO];
    if (!to || to.value_minor === 0) return;

    const rate = R.divide(
      R.fromMinor(to.quantity_minor, toUnit.fraction),
      R.fromMinor(to.value_minor, txUnit.fraction),
    );
    if (R.isZero(rate)) return;

    const existing = await pricesRepo.findExact(state.currency, toUnit.code, state.date);
    await pricesRepo.put({
      ...(existing ? { id: existing.id } : {}),
      commodity: state.currency,
      currency: toUnit.code,
      date: state.date,
      value_num: rate.num.toString(),
      value_denom: rate.denom.toString(),
      source: 'transaction',
      // Derived from the two amounts the user actually entered, so it is the
      // rate by construction — not a guess the plausibility guard should
      // second-guess. Data health still re-checks it against the pair.
      implausible: false,
    });
  };

  const save = async (thenNew: boolean): Promise<void> => {
    const found = validateDraft(state.splits);
    if (found.length > 0) {
      setProblems(found);
      return;
    }

    setSaving(true);
    setProblems([]);
    try {
      const payee_id = await resolvePayeeId();
      const tags = [
        ...state.tagText
          .split(',')
          .map((t) => t.trim())
          .filter(Boolean),
        ...(state.transfer ? [TRANSFER_TAG] : []),
      ];

      const id = transactionId ?? uuidv7();
      const usable = state.splits.filter((s) => s.account_id !== null);

      await transactionsRepo.save(
        {
          id,
          date_posted: state.date,
          date_entered: new Date().toISOString(),
          description: state.description.trim() || '(no description)',
          num: state.num.trim() || null,
          currency: state.currency,
          notes: state.notes.trim() || null,
          payee_id,
          tags,
          legacy_id: null,
        },
        usable.map((s) => ({
          ...(s.id ? { id: s.id } : {}),
          transaction_id: id,
          account_id: s.account_id as string,
          value_minor: s.value_minor,
          quantity_minor: s.quantity_minor,
          memo: s.memo,
          action: null,
          reconcile_state: s.reconcile_state,
          reconcile_date: null,
        })),
      );

      await writeBackRate();

      for (const split of usable) {
        if (split.account_id) setRecent(touchRecent(recent, split.account_id));
      }

      toast.success(editing ? 'Transaction updated' : 'Transaction saved', state.description);

      if (thenNew && !editing) {
        // Keep the date and the account money keeps coming out of; clear the rest.
        setState((s) => ({
          ...blankState(s.currency, s.splits[FROM]?.account_id ?? null),
          date: s.date,
        }));
      } else {
        onOpenChange(false);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setProblems([message]);
      toast.error('Could not save the transaction', message);
    } finally {
      setSaving(false);
    }
  };

  const onSubmit = (event: FormEvent): void => {
    event.preventDefault();
    void save(!editing);
  };

  // --------------------------------------------------------------- actions
  const duplicate = (): void => {
    setState((s) => ({
      ...s,
      date: today(),
      splits: s.splits.map((split) => ({ ...split, id: null, reconcile_state: 'n' as const })),
    }));
    toast.toast({
      title: 'Duplicated',
      description: 'Saving now creates a second transaction dated today.',
    });
  };

  const reverse = (): void => {
    setState((s) => ({
      ...s,
      date: today(),
      description: s.description.startsWith('Reversal of ')
        ? s.description
        : `Reversal of ${s.description}`,
      splits: s.splits.map((split) => ({
        ...split,
        id: null,
        reconcile_state: 'n' as const,
        value_minor: -split.value_minor,
        quantity_minor: -split.quantity_minor,
      })),
    }));
    toast.toast({
      title: 'Reversed',
      description: 'Every amount is negated. Saving posts the reversing entry.',
    });
  };

  const remove = async (): Promise<void> => {
    if (!transactionId) return;
    const transaction = ledger.transactionById.get(transactionId);
    const splits = ledger.splitsByTransaction.get(transactionId) ?? [];
    if (!transaction) return;

    setSaving(true);
    try {
      await transactionsRepo.removeWithSplits(transactionId);
      onOpenChange(false);
      toast.undoable('Transaction deleted', transaction.description, () => {
        void restore(transaction, splits);
      });
    } catch (err) {
      toast.error('Could not delete', err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const restore = async (transaction: Transaction, splits: Split[]): Promise<void> => {
    try {
      await transactionsRepo.save(
        { ...transaction, deleted_at: null },
        splits.map((s) => ({ ...s, deleted_at: null })),
      );
      toast.success('Restored', transaction.description);
    } catch (err) {
      toast.error('Could not restore', err instanceof Error ? err.message : String(err));
    }
  };

  // ---------------------------------------------------------------- render
  const quickAmount = state.splits[TO]?.value_minor ?? 0;

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        size={state.mode === 'split' ? 'lg' : 'md'}
        title={editing ? 'Edit transaction' : duplicateOf ? 'Duplicate transaction' : 'New transaction'}
        description={
          state.mode === 'split'
            ? 'Every line is stated in the transaction currency. Save unlocks at zero.'
            : undefined
        }
        footer={
          <div className="flex w-full items-center justify-between gap-2">
            <div className="flex items-center gap-1">
              {editing ? (
                <>
                  <Button size="sm" variant="ghost" type="button" onClick={duplicate} title="Duplicate">
                    <Copy />
                    <span className="hidden sm:inline">Duplicate</span>
                  </Button>
                  <Button size="sm" variant="ghost" type="button" onClick={reverse} title="Reverse">
                    <Undo2 />
                    <span className="hidden sm:inline">Reverse</span>
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    type="button"
                    className="text-negative"
                    onClick={() => void remove()}
                    title="Delete"
                  >
                    <Trash2 />
                    <span className="hidden sm:inline">Delete</span>
                  </Button>
                </>
              ) : null}
            </div>

            <div className="flex items-center gap-2">
              {editing ? null : (
                <Button variant="ghost" type="button" onClick={() => void save(false)} disabled={saving}>
                  Save &amp; close
                </Button>
              )}
              <Button type="submit" form="transaction-form" loading={saving}>
                {editing ? 'Save changes' : 'Save & new'}
              </Button>
            </div>
          </div>
        }
      >
        <form id="transaction-form" onSubmit={onSubmit} className="space-y-4">
          <div className="flex items-center justify-between gap-3">
            <Segmented
              ariaLabel="Entry mode"
              value={state.mode}
              onChange={(mode) => setState((s) => ({ ...s, mode }))}
              options={[
                { value: 'quick', label: 'Quick', title: 'Two accounts, one amount' },
                { value: 'split', label: `Splits (${state.splits.length})` },
              ]}
            />
            {state.mode === 'quick' ? (
              <label className="flex items-center gap-2 text-sm text-muted">
                <input
                  type="checkbox"
                  checked={state.transfer}
                  onChange={(e) => setState((s) => ({ ...s, transfer: e.target.checked }))}
                  className="size-4 accent-[var(--bt-accent)]"
                />
                <span className="inline-flex items-center gap-1">
                  <ArrowRightLeft className="size-3.5" aria-hidden />
                  Transfer
                </span>
              </label>
            ) : null}
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <Input
              type="date"
              label="Date"
              value={state.date}
              onChange={(e) => setState((s) => ({ ...s, date: e.target.value }))}
            />
            {state.mode === 'quick' ? (
              <AmountInput
                label={`Amount (${state.currency})`}
                value={quickAmount}
                onChange={setQuickAmount}
                commodity={txUnit}
                autoFocus
              />
            ) : (
              <Input
                label="Reference"
                value={state.num}
                placeholder="Cheque or reference"
                onChange={(e) => setState((s) => ({ ...s, num: e.target.value }))}
              />
            )}
          </div>

          {state.mode === 'quick' ? (
            <QuickFields
              state={state}
              accountItems={state.transfer ? transferItems : accountItems}
              recent={recent}
              onFrom={(id) => patchSplit(FROM, { account_id: id })}
              onTo={(id) => patchSplit(TO, { account_id: id })}
            />
          ) : (
            <SplitRows
              splits={state.splits}
              currency={state.currency}
              txUnit={txUnit}
              accountItems={accountItems}
              recent={recent}
              onPatch={patchSplit}
              onRemove={removeSplitRow}
              unitOf={unitOf}
            />
          )}

          {crossCurrency ? (
            <div className="grid gap-4 rounded-[var(--radius-card)] border border-border bg-surface-2/50 p-3 sm:grid-cols-2">
              <div className="sm:col-span-2">
                <p className="text-xs font-medium tracking-wide text-muted uppercase">
                  {state.currency} → {toUnit.code}
                </p>
                <p className="mt-0.5 text-xs text-faint">
                  Type either the rate or the {toUnit.code} amount — the other follows. The stored
                  pair is what defines the rate.
                </p>
              </div>
              <Input
                label={`Rate (${toUnit.code} per ${state.currency})`}
                inputMode="decimal"
                numeric
                value={rateText}
                onChange={(e) => setRate(e.target.value)}
              />
              <AmountInput
                label={`Amount (${toUnit.code})`}
                value={state.splits[TO]?.quantity_minor ?? 0}
                onChange={setDestinationQuantity}
                commodity={toUnit}
              />
            </div>
          ) : null}

          <SuggestInput
            label="Description"
            value={state.description}
            suggestions={descriptions}
            placeholder="What was it?"
            onChange={(value) => setState((s) => ({ ...s, description: value }))}
            onPick={(value) => applySuggestion({ description: value })}
          />

          <div className="grid gap-4 sm:grid-cols-2">
            <SuggestInput
              label="Payee"
              value={state.payeeName}
              suggestions={payeeNames}
              placeholder="Optional"
              onChange={(value) => setState((s) => ({ ...s, payeeName: value }))}
              onPick={(value) => applySuggestion({ payeeName: value })}
            />
            <Input
              label="Tags"
              value={state.tagText}
              placeholder="comma, separated"
              onChange={(e) => setState((s) => ({ ...s, tagText: e.target.value }))}
            />
          </div>

          {state.mode === 'split' ? (
            <ImbalanceBar
              imbalance={imbalance}
              unit={txUnit}
              items={accountItems}
              target={balanceTarget}
              onTarget={setBalanceTarget}
              onBalance={autoBalance}
              onAddRow={addSplitRow}
            />
          ) : (
            <button
              type="button"
              onClick={addSplitRow}
              className="inline-flex items-center gap-1.5 text-sm text-accent hover:underline"
            >
              <Plus className="size-3.5" />
              Split into more than two accounts
            </button>
          )}

          {problems.length > 0 ? (
            <ul className="space-y-1 rounded-[var(--radius-card)] border border-negative bg-negative-soft px-3 py-2 text-sm text-negative">
              {problems.map((problem) => (
                <li key={problem}>{problem}</li>
              ))}
            </ul>
          ) : null}
        </form>
      </SheetContent>
    </Sheet>
  );
}

// ---------------------------------------------------------------------------

function QuickFields({
  state,
  accountItems,
  recent,
  onFrom,
  onTo,
}: {
  state: EditorState;
  accountItems: ReturnType<typeof accountOptions>;
  recent: string[];
  onFrom(id: string | null): void;
  onTo(id: string | null): void;
}) {
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <Combobox
        label="From"
        items={accountItems}
        recent={recent}
        value={state.splits[FROM]?.account_id ?? null}
        onChange={onFrom}
        placeholder="Which account paid?"
        searchPlaceholder="Search accounts…"
      />
      <Combobox
        label={state.transfer ? 'To account' : 'Category'}
        items={accountItems}
        recent={recent}
        value={state.splits[TO]?.account_id ?? null}
        onChange={onTo}
        placeholder={state.transfer ? 'Which account received?' : 'Where did it go?'}
        searchPlaceholder="Search categories…"
      />
    </div>
  );
}

function SplitRows({
  splits,
  currency,
  txUnit,
  accountItems,
  recent,
  onPatch,
  onRemove,
  unitOf,
}: {
  splits: SplitDraft[];
  currency: string;
  txUnit: CommodityUnit;
  accountItems: ReturnType<typeof accountOptions>;
  recent: string[];
  onPatch(index: number, patch: Partial<SplitDraft>): void;
  onRemove(key: string): void;
  unitOf(code: string): CommodityUnit;
}) {
  const ledger = useLedger();

  return (
    <div className="space-y-2">
      {splits.map((split, index) => {
        const account = split.account_id ? ledger.accountById.get(split.account_id) : undefined;
        const differs = Boolean(account) && account?.commodity !== currency;
        const unit = unitOf(account?.commodity ?? currency);

        return (
          <div
            key={split.key}
            className="grid items-start gap-2 rounded-[var(--radius-card)] border border-border p-2 md:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)_9rem_9rem_2rem]"
          >
            <Combobox
              items={accountItems}
              recent={recent}
              value={split.account_id}
              onChange={(id) =>
                onPatch(index, {
                  account_id: id,
                  ...(id && ledger.accountById.get(id)?.commodity === currency
                    ? { quantity_minor: split.value_minor }
                    : {}),
                })
              }
              placeholder="Account"
              searchPlaceholder="Search accounts…"
            />
            <Input
              value={split.memo ?? ''}
              placeholder="Memo"
              aria-label={`Memo for line ${index + 1}`}
              onChange={(e) => onPatch(index, { memo: e.target.value || null })}
            />
            <AmountInput
              value={split.value_minor}
              commodity={txUnit}
              onChange={(minor) =>
                onPatch(index, {
                  value_minor: minor,
                  ...(differs ? {} : { quantity_minor: minor }),
                })
              }
              placeholder={currency}
            />
            {differs ? (
              <AmountInput
                value={split.quantity_minor}
                commodity={unit}
                onChange={(minor) => onPatch(index, { quantity_minor: minor })}
                placeholder={unit.code}
              />
            ) : (
              <span className="hidden items-center px-2 text-xs text-faint md:flex">
                {account ? account.commodity : ''}
              </span>
            )}
            <button
              type="button"
              aria-label={`Remove line ${index + 1}`}
              onClick={() => onRemove(split.key)}
              disabled={splits.length <= 2}
              className={cn(
                'mt-1 flex size-8 items-center justify-center rounded-md text-muted',
                'transition-colors hover:bg-surface-2 hover:text-negative disabled:opacity-30',
              )}
            >
              <X className="size-4" />
            </button>
          </div>
        );
      })}
    </div>
  );
}

function ImbalanceBar({
  imbalance,
  unit,
  items,
  target,
  onTarget,
  onBalance,
  onAddRow,
}: {
  imbalance: Minor;
  unit: CommodityUnit;
  items: ReturnType<typeof accountOptions>;
  target: string | null;
  onTarget(id: string | null): void;
  onBalance(): void;
  onAddRow(): void;
}) {
  const balanced = imbalance === 0;

  return (
    <div
      className={cn(
        'space-y-3 rounded-[var(--radius-card)] border p-3',
        balanced ? 'border-border bg-surface-2/50' : 'border-warning bg-warning-soft',
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Scale className={cn('size-4', balanced ? 'text-positive' : 'text-warning')} aria-hidden />
          <span className="text-sm font-medium text-text">
            {balanced ? 'Balanced' : 'Out of balance by'}
          </span>
          {balanced ? (
            <Badge tone="positive">sum = 0</Badge>
          ) : (
            <Money minor={imbalance} commodity={unit} tone="semantic" className="text-sm font-semibold" />
          )}
        </div>
        <Button size="sm" variant="ghost" type="button" onClick={onAddRow}>
          <Plus />
          Add line
        </Button>
      </div>

      {balanced ? null : (
        <div className="flex flex-wrap items-end gap-2">
          <Combobox
            className="min-w-52 flex-1"
            label="Auto-balance to"
            items={items}
            value={target}
            onChange={onTarget}
            placeholder="Choose an account"
            searchPlaceholder="Search accounts…"
          />
          <Button size="md" variant="secondary" type="button" disabled={!target} onClick={onBalance}>
            Balance
          </Button>
        </div>
      )}
    </div>
  );
}

/**
 * The bar that appears when rows are selected.
 *
 * Every bulk action goes through `transactionsRepo.save`, one transaction at a
 * time, with its complete split set — so a bulk recategorise cannot leave half
 * a transaction pointing at the old account, and a failure part-way through
 * stops rather than corrupting the rest.
 */

import { useMemo, useState } from 'react';
import { CheckCheck, FolderInput, Tag, Trash2, X } from 'lucide-react';

import { transactionsRepo } from '@/db/repositories/ledger';
import { isIncomeStatementType } from '@/domain/accounts';
import type { RegisterRow } from '@/domain/register';
import type { ReconcileState, Split, Transaction } from '@/domain/types';
import { useLedger } from '@/features/ledger/LedgerContext';
import { accountOptions } from '@/features/ledger/groups';
import {
  Button,
  Combobox,
  Dialog,
  DialogContent,
  Input,
  Menu,
  MenuContent,
  MenuItem,
  MenuLabel,
  MenuTrigger,
  useToast,
} from '@/ui';
import { RECONCILE_LABELS } from './columns';

export interface BulkBarProps {
  rows: readonly RegisterRow[];
  /** The account the register is scoped to, if any. */
  accountId: string | null;
  onClear(): void;
}

type Pending = { transaction: Transaction; splits: Split[] };

export function BulkBar({ rows, accountId, onClear }: BulkBarProps) {
  const ledger = useLedger();
  const toast = useToast();

  const [busy, setBusy] = useState(false);
  const [recategorising, setRecategorising] = useState(false);
  const [tagging, setTagging] = useState(false);
  const [target, setTarget] = useState<string | null>(null);
  const [tagText, setTagText] = useState('');

  const transactionIds = useMemo(
    () => [...new Set(rows.map((r) => r.transaction_id))],
    [rows],
  );

  const categoryItems = useMemo(
    () =>
      accountOptions(ledger.accounts, ledger.fullNames, {
        excludePlaceholders: true,
        excludeHidden: true,
      }),
    [ledger.accounts, ledger.fullNames],
  );

  const snapshot = (): Pending[] =>
    transactionIds
      .map((id) => {
        const transaction = ledger.transactionById.get(id);
        const splits = ledger.splitsByTransaction.get(id);
        return transaction && splits ? { transaction, splits } : null;
      })
      .filter((v): v is Pending => v !== null);

  const runOverTransactions = async (
    label: string,
    change: (entry: Pending) => { transaction: Transaction; splits: Split[] } | null,
  ): Promise<void> => {
    setBusy(true);
    const before = snapshot();
    let changed = 0;
    let skipped = 0;

    try {
      for (const entry of before) {
        const next = change(entry);
        if (!next) {
          skipped += 1;
          continue;
        }
        await transactionsRepo.save(next.transaction, next.splits);
        changed += 1;
      }

      toast.undoable(
        label,
        skipped > 0
          ? `${changed} transactions changed, ${skipped} skipped.`
          : `${changed} transactions changed.`,
        () => void undo(before),
      );
      onClear();
    } catch (err) {
      toast.error('Bulk change failed', err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const undo = async (before: Pending[]): Promise<void> => {
    try {
      for (const entry of before) {
        await transactionsRepo.save(
          { ...entry.transaction, deleted_at: null },
          entry.splits.map((s) => ({ ...s, deleted_at: null })),
        );
      }
      toast.success('Reverted', `${before.length} transactions restored.`);
    } catch (err) {
      toast.error('Could not undo', err instanceof Error ? err.message : String(err));
    }
  };

  /**
   * Recategorise: move the counterpart leg to a new account.
   *
   * Only defined for a two-split transaction — with three legs there is no one
   * "other side", so those are skipped and reported rather than guessed at.
   */
  const recategorise = async (): Promise<void> => {
    if (!target) return;
    setRecategorising(false);
    await runOverTransactions('Recategorised', ({ transaction, splits }) => {
      if (splits.length !== 2) return null;
      const other = accountId
        ? splits.find((s) => s.account_id !== accountId)
        : splits.find((s) => {
            const account = ledger.accountById.get(s.account_id);
            return account ? isIncomeStatementType(account.type) : false;
          }) ?? splits.find((s) => s.value_minor > 0);
      if (!other || other.account_id === target) return null;
      return {
        transaction,
        splits: splits.map((s) => (s.id === other.id ? { ...s, account_id: target } : s)),
      };
    });
  };

  const applyTags = async (): Promise<void> => {
    const tags = tagText
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean);
    if (tags.length === 0) return;
    setTagging(false);
    await runOverTransactions('Tagged', ({ transaction, splits }) => ({
      transaction: { ...transaction, tags: [...new Set([...transaction.tags, ...tags])] },
      splits,
    }));
  };

  const setReconcile = async (stateValue: ReconcileState): Promise<void> => {
    await runOverTransactions(`Marked ${RECONCILE_LABELS[stateValue]?.toLowerCase()}`, ({ transaction, splits }) => ({
      transaction,
      splits: splits.map((s) =>
        // Scoped: only the leg in this account is being reconciled.
        !accountId || s.account_id === accountId ? { ...s, reconcile_state: stateValue } : s,
      ),
    }));
  };

  const removeSelected = async (): Promise<void> => {
    setBusy(true);
    const before = snapshot();
    try {
      for (const entry of before) {
        await transactionsRepo.removeWithSplits(entry.transaction.id);
      }
      toast.undoable(
        `${before.length} transactions deleted`,
        'They are tombstoned, not shredded.',
        () => void undo(before),
      );
      onClear();
    } catch (err) {
      toast.error('Could not delete', err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div
        role="toolbar"
        aria-label="Bulk actions"
        className={[
          'sticky bottom-0 z-20 flex flex-wrap items-center gap-2 border-t border-border',
          'bg-surface/95 px-3 py-2.5 backdrop-blur',
        ].join(' ')}
      >
        <span className="tabular text-sm font-medium text-text">
          {rows.length} selected
        </span>

        <div className="ml-auto flex flex-wrap items-center gap-1.5">
          <Button size="sm" variant="secondary" disabled={busy} onClick={() => setRecategorising(true)}>
            <FolderInput />
            Recategorise
          </Button>
          <Button size="sm" variant="secondary" disabled={busy} onClick={() => setTagging(true)}>
            <Tag />
            Tag
          </Button>

          <Menu>
            <MenuTrigger asChild>
              <Button size="sm" variant="secondary" disabled={busy}>
                <CheckCheck />
                Reconcile
              </Button>
            </MenuTrigger>
            <MenuContent>
              <MenuLabel>Set state</MenuLabel>
              {(['n', 'c', 'y', 'f'] as ReconcileState[]).map((s) => (
                <MenuItem key={s} onSelect={() => void setReconcile(s)}>
                  {RECONCILE_LABELS[s]}
                </MenuItem>
              ))}
            </MenuContent>
          </Menu>

          <Button size="sm" variant="ghost" className="text-negative" disabled={busy} onClick={() => void removeSelected()}>
            <Trash2 />
            Delete
          </Button>
          <Button size="sm" variant="ghost" onClick={onClear} aria-label="Clear selection">
            <X />
          </Button>
        </div>
      </div>

      <Dialog open={recategorising} onOpenChange={setRecategorising}>
        <DialogContent
          title={`Recategorise ${transactionIds.length} transactions`}
          description="The counterpart leg moves to the account you choose. Transactions with more than two splits are skipped — there is no single other side to move."
          footer={
            <>
              <Button variant="ghost" onClick={() => setRecategorising(false)}>
                Cancel
              </Button>
              <Button disabled={!target} onClick={() => void recategorise()}>
                Recategorise
              </Button>
            </>
          }
        >
          <Combobox
            label="New category or account"
            items={categoryItems}
            value={target}
            onChange={setTarget}
            searchPlaceholder="Search accounts…"
          />
        </DialogContent>
      </Dialog>

      <Dialog open={tagging} onOpenChange={setTagging}>
        <DialogContent
          title={`Tag ${transactionIds.length} transactions`}
          description="Tags are added, never replaced."
          footer={
            <>
              <Button variant="ghost" onClick={() => setTagging(false)}>
                Cancel
              </Button>
              <Button disabled={!tagText.trim()} onClick={() => void applyTags()}>
                Add tags
              </Button>
            </>
          }
        >
          <Input
            label="Tags"
            autoFocus
            value={tagText}
            placeholder="comma, separated"
            onChange={(e) => setTagText(e.target.value)}
          />
        </DialogContent>
      </Dialog>
    </>
  );
}

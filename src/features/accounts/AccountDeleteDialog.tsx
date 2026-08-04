/**
 * Deleting an account.
 *
 * An account holding splits is never deleted: doing so would leave orphaned
 * splits and silently unbalance the transactions that own them. Instead the
 * dialog says exactly how many splits are in the way and offers to move them to
 * another account first — and the move re-saves each affected transaction as a
 * whole unit, so the balancing invariant holds at every step.
 */

import { useMemo, useState } from 'react';
import { AlertTriangle, ArrowRightLeft } from 'lucide-react';
import { accountsRepo } from '@/db/repositories/accounts';
import { transactionsRepo } from '@/db/repositories/ledger';
import { descendantIds } from '@/domain/accounts';
import type { Account } from '@/domain/types';
import { useLedger } from '@/features/ledger/LedgerContext';
import { accountOptions } from '@/features/ledger/groups';
import { Button, Combobox, Dialog, DialogContent, useToast } from '@/ui';

export interface AccountDeleteDialogProps {
  open: boolean;
  onOpenChange(open: boolean): void;
  account: Account | null;
}

export function AccountDeleteDialog({ open, onOpenChange, account }: AccountDeleteDialogProps) {
  const ledger = useLedger();
  const toast = useToast();

  const [target, setTarget] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const splitCount = account ? (ledger.splitsByAccount.get(account.id)?.length ?? 0) : 0;
  const childCount = account
    ? ledger.accounts.filter((a) => a.parent_id === account.id).length
    : 0;

  const excluded = useMemo(() => {
    if (!account) return new Set<string>();
    return new Set([account.id, ...descendantIds(account.id, ledger.accounts)]);
  }, [account, ledger.accounts]);

  const targets = useMemo(
    () =>
      accountOptions(ledger.accounts, ledger.fullNames, {
        exclude: excluded,
        excludePlaceholders: true,
      }),
    [ledger.accounts, ledger.fullNames, excluded],
  );

  const reassign = async (): Promise<void> => {
    if (!account || !target) return;
    setBusy(true);
    try {
      const affected = ledger.splitsByAccount.get(account.id) ?? [];
      const transactionIds = [...new Set(affected.map((s) => s.transaction_id))];

      for (const transactionId of transactionIds) {
        const transaction = ledger.transactionById.get(transactionId);
        const splits = ledger.splitsByTransaction.get(transactionId);
        if (!transaction || !splits) continue;

        await transactionsRepo.save(
          transaction,
          splits.map((s) => (s.account_id === account.id ? { ...s, account_id: target } : s)),
        );
      }

      toast.success(
        'Splits moved',
        `${affected.length} splits across ${transactionIds.length} transactions.`,
      );
      setTarget(null);
    } catch (err) {
      toast.error('Could not move the splits', err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (): Promise<void> => {
    if (!account) return;
    setBusy(true);
    try {
      await accountsRepo.remove(account.id);
      toast.success('Account deleted', account.name);
      onOpenChange(false);
    } catch (err) {
      toast.error('Could not delete the account', err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const blocked = splitCount > 0 || childCount > 0;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title={account ? `Delete ${account.name}?` : 'Delete account'}
        description={
          blocked
            ? 'This account is still in use, so deleting it would break the ledger.'
            : 'Nothing points at this account, so it can be removed safely.'
        }
        footer={
          <>
            <Button variant="ghost" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button variant="danger" disabled={blocked || busy} loading={busy} onClick={() => void remove()}>
              Delete account
            </Button>
          </>
        }
      >
        {blocked ? (
          <div className="space-y-4">
            <div className="flex gap-3 rounded-[var(--radius-card)] border border-warning bg-warning-soft px-4 py-3">
              <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
              <div className="min-w-0 text-sm">
                <p className="font-medium text-text">
                  {splitCount > 0
                    ? `${splitCount} splits are posted to this account.`
                    : `${childCount} sub-accounts sit under this account.`}
                </p>
                <p className="mt-1 text-muted">
                  {splitCount > 0
                    ? 'Deleting it would leave those splits pointing at nothing and unbalance their transactions. Move them somewhere else first.'
                    : 'Move or delete the sub-accounts first — deleting a parent would strand them at the top of the tree.'}
                </p>
              </div>
            </div>

            {splitCount > 0 ? (
              <div className="space-y-3">
                <Combobox
                  label="Move the splits to"
                  items={targets}
                  value={target}
                  onChange={setTarget}
                  placeholder="Choose an account"
                  searchPlaceholder="Search accounts…"
                />
                <Button
                  variant="secondary"
                  disabled={!target || busy}
                  loading={busy}
                  onClick={() => void reassign()}
                >
                  <ArrowRightLeft />
                  Move {splitCount} splits
                </Button>
                <p className="text-xs text-muted">
                  Each affected transaction is re-saved with its complete split set, so none of them
                  can end up half-moved.
                </p>
              </div>
            ) : null}
          </div>
        ) : (
          <p className="text-sm text-muted">
            The account is soft-deleted: it becomes a tombstone locally and on the server, so the
            delete reaches your other devices rather than reappearing on the next sync.
          </p>
        )}
      </DialogContent>
    </Dialog>
  );
}

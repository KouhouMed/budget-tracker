/**
 * "Move to…" — the touch equivalent of dragging a row onto a new parent.
 *
 * Same guard as the drag path: the account's own subtree is removed from the
 * list, so a cycle cannot be chosen in the first place.
 */

import { useEffect, useMemo, useState } from 'react';
import { accountsRepo } from '@/db/repositories/accounts';
import { subtreeIds } from '@/domain/accounts';
import type { Account } from '@/domain/types';
import { useLedger } from '@/features/ledger/LedgerContext';
import { accountOptions } from '@/features/ledger/groups';
import { Button, Combobox, Dialog, DialogContent, useToast } from '@/ui';

export function AccountMoveDialog({
  open,
  onOpenChange,
  account,
}: {
  open: boolean;
  onOpenChange(open: boolean): void;
  account: Account | null;
}) {
  const ledger = useLedger();
  const toast = useToast();
  const [target, setTarget] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) setTarget(account?.parent_id ?? null);
  }, [open, account]);

  const items = useMemo(() => {
    if (!account) return [];
    return accountOptions(ledger.accounts, ledger.fullNames, {
      exclude: new Set(subtreeIds(account.id, ledger.accounts)),
    });
  }, [account, ledger.accounts, ledger.fullNames]);

  const move = async (): Promise<void> => {
    if (!account) return;
    setBusy(true);
    try {
      await accountsRepo.update(account.id, { parent_id: target });
      toast.success(
        'Account moved',
        target ? (ledger.fullNames.get(target) ?? 'New parent') : 'Now at the top level',
      );
      onOpenChange(false);
    } catch (err) {
      toast.error('Could not move the account', err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title={account ? `Move ${account.name}` : 'Move account'}
        description="Choose the new parent. Balances follow the account, so every ancestor re-totals."
        footer={
          <>
            <Button variant="ghost" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button loading={busy} onClick={() => void move()}>
              Move
            </Button>
          </>
        }
      >
        <Combobox
          label="New parent"
          items={items}
          value={target}
          onChange={setTarget}
          placeholder="Top level"
          searchPlaceholder="Search accounts…"
          allowClear
        />
      </DialogContent>
    </Dialog>
  );
}

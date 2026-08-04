/**
 * Create or edit an account.
 *
 * The parent picker refuses any account that would create a cycle — the account
 * itself and everything under it are removed from the list rather than accepted
 * and rejected on save, so the impossible choice is never offered.
 */

import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { accountsRepo } from '@/db/repositories/accounts';
import { subtreeIds } from '@/domain/accounts';
import { LEDGER_ACCOUNT_TYPES, type Account, type AccountType } from '@/domain/types';
import { useLedger } from '@/features/ledger/LedgerContext';
import { ACCOUNT_TYPE_LABELS, accountOptions } from '@/features/ledger/groups';
import { Button, Checkbox, Combobox, Input, Select, Sheet, SheetContent, useToast } from '@/ui';
import { cn } from '@/ui/cn';
import { ACCOUNT_COLORS, ACCOUNT_ICONS, ACCOUNT_ICON_NAMES } from './icons';

export interface AccountFormProps {
  open: boolean;
  onOpenChange(open: boolean): void;
  /** The account being edited, or `null` to create. */
  account: Account | null;
  /** Pre-selected parent when creating a child from a row action. */
  defaultParentId?: string | null;
  defaultType?: AccountType;
}

interface FormState {
  name: string;
  type: AccountType;
  parent_id: string | null;
  commodity: string;
  code: string;
  description: string;
  notes: string;
  color: string | null;
  icon: string | null;
  placeholder: boolean;
  hidden: boolean;
  closed: boolean;
}

function initialState(
  account: Account | null,
  defaults: { parent_id?: string | null; type?: AccountType; commodity: string },
): FormState {
  return {
    name: account?.name ?? '',
    type: account?.type && account.type !== 'ROOT' ? account.type : (defaults.type ?? 'EXPENSE'),
    parent_id: account?.parent_id ?? defaults.parent_id ?? null,
    commodity: account?.commodity ?? defaults.commodity,
    code: account?.code ?? '',
    description: account?.description ?? '',
    notes: account?.notes ?? '',
    color: account?.color ?? null,
    icon: account?.icon ?? null,
    placeholder: account?.placeholder ?? false,
    hidden: account?.hidden ?? false,
    closed: account?.closed ?? false,
  };
}

export function AccountForm({
  open,
  onOpenChange,
  account,
  defaultParentId = null,
  defaultType,
}: AccountFormProps) {
  const ledger = useLedger();
  const toast = useToast();

  const [state, setState] = useState<FormState>(() =>
    initialState(account, {
      parent_id: defaultParentId,
      type: defaultType,
      commodity: ledger.base.code,
    }),
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Re-seed whenever the sheet opens on a different account.
  useEffect(() => {
    if (!open) return;
    setState(
      initialState(account, {
        parent_id: defaultParentId,
        type: defaultType,
        commodity: ledger.base.code,
      }),
    );
    setError(null);
  }, [open, account, defaultParentId, defaultType, ledger.base.code]);

  const excluded = useMemo(() => {
    if (!account) return new Set<string>();
    return new Set(subtreeIds(account.id, ledger.accounts));
  }, [account, ledger.accounts]);

  const parentItems = useMemo(
    () => accountOptions(ledger.accounts, ledger.fullNames, { exclude: excluded }),
    [ledger.accounts, ledger.fullNames, excluded],
  );

  const commodityOptions = useMemo(
    () => ledger.commodities.map((c) => ({ value: c.code, label: `${c.code} — ${c.name}` })),
    [ledger.commodities],
  );

  const typeOptions = useMemo(
    () => LEDGER_ACCOUNT_TYPES.map((t) => ({ value: t, label: ACCOUNT_TYPE_LABELS[t] })),
    [],
  );

  const siblingClash = useMemo(() => {
    const name = state.name.trim().toLowerCase();
    if (!name) return false;
    return ledger.accounts.some(
      (a) =>
        a.id !== account?.id &&
        a.parent_id === state.parent_id &&
        a.name.trim().toLowerCase() === name,
    );
  }, [ledger.accounts, state.name, state.parent_id, account?.id]);

  const onSubmit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    const name = state.name.trim();
    if (!name) {
      setError('An account needs a name.');
      return;
    }
    if (siblingClash) {
      setError('Another account with this name already sits under the same parent.');
      return;
    }

    setSaving(true);
    setError(null);
    try {
      const draft = {
        parent_id: state.parent_id,
        name,
        type: state.type,
        commodity: state.commodity,
        code: state.code.trim() || null,
        description: state.description.trim() || null,
        notes: state.notes.trim() || null,
        placeholder: state.placeholder,
        hidden: state.hidden,
        color: state.color,
        icon: state.icon,
        sort_order: account?.sort_order ?? 0,
        closed: state.closed,
        legacy_id: account?.legacy_id ?? null,
      };

      if (account) await accountsRepo.update(account.id, draft);
      else await accountsRepo.put(draft);

      toast.success(account ? 'Account updated' : 'Account created', name);
      onOpenChange(false);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setError(message);
      toast.error('Could not save the account', message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        title={account ? `Edit ${account.name}` : 'New account'}
        description={
          account
            ? 'Renaming is safe — the full path is derived, never stored.'
            : 'Accounts nest without limit. The parent decides where it appears in the tree.'
        }
        footer={
          <>
            <Button variant="ghost" type="button" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" form="account-form" loading={saving}>
              {account ? 'Save changes' : 'Create account'}
            </Button>
          </>
        }
      >
        <form id="account-form" onSubmit={(e) => void onSubmit(e)} className="space-y-4">
          <Input
            label="Name"
            value={state.name}
            autoFocus
            onChange={(e) => setState((s) => ({ ...s, name: e.target.value }))}
            error={siblingClash ? 'A sibling already uses this name.' : undefined}
          />

          <div className="grid gap-4 sm:grid-cols-2">
            <Select
              label="Type"
              value={state.type}
              onValueChange={(value) => setState((s) => ({ ...s, type: value as AccountType }))}
              options={typeOptions}
            />
            <Select
              label="Commodity"
              value={state.commodity}
              onValueChange={(value) => setState((s) => ({ ...s, commodity: value }))}
              options={commodityOptions}
              hint={account ? 'Changing this does not re-denominate existing splits.' : undefined}
            />
          </div>

          <Combobox
            label="Parent"
            items={parentItems}
            value={state.parent_id}
            onChange={(value) => setState((s) => ({ ...s, parent_id: value }))}
            placeholder="Top level"
            allowClear
            hint={
              account
                ? 'This account and everything under it are excluded — a tree cannot contain itself.'
                : undefined
            }
          />

          <div className="grid gap-4 sm:grid-cols-2">
            <Input
              label="Code"
              value={state.code}
              placeholder="Optional account number"
              onChange={(e) => setState((s) => ({ ...s, code: e.target.value }))}
            />
            <Input
              label="Description"
              value={state.description}
              onChange={(e) => setState((s) => ({ ...s, description: e.target.value }))}
            />
          </div>

          <fieldset>
            <legend className="mb-2 text-sm font-medium text-text">Colour</legend>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                aria-label="No colour"
                aria-pressed={state.color === null}
                onClick={() => setState((s) => ({ ...s, color: null }))}
                className={cn(
                  'size-7 rounded-full border border-border-strong bg-surface-2',
                  state.color === null && 'ring-2 ring-accent ring-offset-2 ring-offset-surface',
                )}
              />
              {ACCOUNT_COLORS.map((color) => (
                <button
                  key={color}
                  type="button"
                  aria-label={`Colour ${color}`}
                  aria-pressed={state.color === color}
                  onClick={() => setState((s) => ({ ...s, color }))}
                  style={{ backgroundColor: color }}
                  className={cn(
                    'size-7 rounded-full',
                    state.color === color && 'ring-2 ring-accent ring-offset-2 ring-offset-surface',
                  )}
                />
              ))}
            </div>
          </fieldset>

          <fieldset>
            <legend className="mb-2 text-sm font-medium text-text">Icon</legend>
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                aria-label="No icon"
                aria-pressed={state.icon === null}
                onClick={() => setState((s) => ({ ...s, icon: null }))}
                className={cn(
                  'flex size-8 items-center justify-center rounded-md border border-border text-xs text-muted',
                  state.icon === null && 'border-accent bg-accent-soft text-accent',
                )}
              >
                —
              </button>
              {ACCOUNT_ICON_NAMES.map((name) => {
                const Icon = ACCOUNT_ICONS[name];
                if (!Icon) return null;
                return (
                  <button
                    key={name}
                    type="button"
                    aria-label={name}
                    aria-pressed={state.icon === name}
                    onClick={() => setState((s) => ({ ...s, icon: name }))}
                    className={cn(
                      'flex size-8 items-center justify-center rounded-md border border-border text-muted',
                      'transition-colors hover:bg-surface-2',
                      state.icon === name && 'border-accent bg-accent-soft text-accent',
                    )}
                  >
                    <Icon className="size-4" />
                  </button>
                );
              })}
            </div>
          </fieldset>

          <div className="flex flex-col gap-2.5 border-t border-border pt-4">
            <Checkbox
              label="Placeholder — grouping only, cannot hold transactions"
              checked={state.placeholder}
              onChange={(e) => setState((s) => ({ ...s, placeholder: e.target.checked }))}
            />
            <Checkbox
              label="Hidden from the default tree"
              checked={state.hidden}
              onChange={(e) => setState((s) => ({ ...s, hidden: e.target.checked }))}
            />
            <Checkbox
              label="Closed — archived, kept for history"
              checked={state.closed}
              onChange={(e) => setState((s) => ({ ...s, closed: e.target.checked }))}
            />
          </div>

          {error ? (
            <p className="rounded-[var(--radius-card)] border border-negative bg-negative-soft px-3 py-2 text-sm text-negative">
              {error}
            </p>
          ) : null}
        </form>
      </SheetContent>
    </Sheet>
  );
}

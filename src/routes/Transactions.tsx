import { Link, useParams } from 'react-router';
import { ArrowLeft } from 'lucide-react';

import { convertTotals } from '@/domain/ledger';
import { displaySign } from '@/domain/accounts';
import { useLedger } from '@/features/ledger/LedgerContext';
import { ACCOUNT_TYPE_LABELS } from '@/features/ledger/groups';
import { Register } from '@/features/transactions/Register';
import { Badge, Money, PageHeader } from '@/ui';

/** `/transactions` — every account, one row per transaction. */
export function Transactions() {
  const ledger = useLedger();

  return (
    <>
      <PageHeader
        title="Transactions"
        description={`${ledger.transactions.length.toLocaleString()} transactions across ${ledger.accounts.length} accounts. Open an account to see a running balance.`}
      />
      <Register />
    </>
  );
}

/** `/accounts/:accountId` — one account, with a running balance. */
export function AccountRegister() {
  const { accountId } = useParams();
  const ledger = useLedger();

  const account = accountId ? ledger.accountById.get(accountId) : undefined;

  if (!ledger.ready) return null;

  if (!account) {
    return (
      <PageHeader
        title="Account not found"
        description="It may have been deleted on another device."
      />
    );
  }

  const balance = ledger.balances.get(account.id);
  const commodity = ledger.commodityByCode.get(account.commodity);
  const converted = balance
    ? convertTotals(balance.subtree, ledger.base, ledger.units, ledger.asOf, ledger.prices)
    : null;
  const showBase = account.commodity !== ledger.base.code || balance?.mixed;

  return (
    <>
      <Link
        to="/accounts"
        className="mb-3 inline-flex items-center gap-1.5 text-sm text-muted hover:text-text"
      >
        <ArrowLeft className="size-3.5" />
        All accounts
      </Link>

      <PageHeader
        title={account.name}
        description={ledger.fullNames.get(account.id)}
        actions={
          <div className="text-right">
            <p className="text-xs font-medium tracking-wide text-muted uppercase">Balance</p>
            <p className="tabular text-2xl font-semibold tracking-tight">
              <Money
                minor={displaySign(account.type, balance?.subtreeOwn ?? 0)}
                commodity={commodity}
                dimZero={false}
              />
            </p>
            {showBase && converted ? (
              <p className="tabular text-sm text-faint">
                ≈{' '}
                <Money
                  minor={displaySign(account.type, converted.minor)}
                  commodity={ledger.base}
                  dimZero={false}
                />{' '}
                at today&apos;s rate
              </p>
            ) : null}
          </div>
        }
      />

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Badge>{ACCOUNT_TYPE_LABELS[account.type]}</Badge>
        <Badge tone="accent">{account.commodity}</Badge>
        {account.placeholder ? <Badge tone="warning">Placeholder</Badge> : null}
        {account.hidden ? <Badge>Hidden</Badge> : null}
        {account.closed ? <Badge>Closed</Badge> : null}
        {account.code ? <Badge>Code {account.code}</Badge> : null}
      </div>

      <Register accountId={account.id} />
    </>
  );
}

export default Transactions;

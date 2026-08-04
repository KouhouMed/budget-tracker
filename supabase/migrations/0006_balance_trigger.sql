-- 0006_balance_trigger.sql
-- The ledger's central invariant, enforced by the database:
--
--     for every transaction, sum(value_minor) = 0
--
-- The trigger is DEFERRABLE INITIALLY DEFERRED, so it runs once at commit
-- rather than after each statement. That matters: replacing a split set is
-- necessarily unbalanced part-way through (the old splits are gone, the new
-- ones are not all in yet), and an immediate check would reject a perfectly
-- valid edit.
--
-- The client enforces the same rule before writing (domain/balance.ts). This is
-- the backstop for anything that reaches Postgres another way.

create or replace function public.assert_split_balance()
returns trigger
language plpgsql
as $$
declare
  tx_id        uuid;
  tx_deleted   timestamptz;
  tx_found     boolean;
  total        bigint;
begin
  if tg_op = 'DELETE' then
    tx_id := old.transaction_id;
  else
    tx_id := new.transaction_id;
  end if;

  if tx_id is null then
    return null;
  end if;

  select t.deleted_at, true
    into tx_deleted, tx_found
    from public.transactions t
   where t.id = tx_id;

  -- The transaction was deleted in the same commit, or is soft-deleted. Its
  -- splits are dead weight; nothing to assert.
  if not coalesce(tx_found, false) or tx_deleted is not null then
    return null;
  end if;

  select coalesce(sum(s.value_minor), 0)
    into total
    from public.splits s
   where s.transaction_id = tx_id
     and s.deleted_at is null;

  if total <> 0 then
    raise exception
      'transaction % does not balance: sum(value_minor) = %, expected 0',
      tx_id, total
      using errcode = 'check_violation';
  end if;

  return null;
end;
$$;

drop trigger if exists splits_balance_check on public.splits;

create constraint trigger splits_balance_check
  after insert or update or delete on public.splits
  deferrable initially deferred
  for each row
  execute function public.assert_split_balance();

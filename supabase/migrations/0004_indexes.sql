-- 0004_indexes.sql
-- Indexes, per docs/DATA-MODEL.md "Postgres specifics".

-- ---------------------------------------------------------------------------
-- (user_id, updated_at) on every synced table — this is the pull cursor.
-- ---------------------------------------------------------------------------
--
-- Every pull is `where user_id = auth.uid() and updated_at > $cursor
-- order by updated_at`. Without this index that is a sequential scan on every
-- sync, on every table, forever.
do $$
declare
  t text;
begin
  foreach t in array array[
    'commodities', 'prices', 'accounts', 'payees', 'transactions', 'splits',
    'budgets', 'budget_amounts', 'envelopes', 'envelope_allocations',
    'goals', 'scheduled_transactions', 'rules'
  ]
  loop
    execute format(
      'create index if not exists %I on public.%I (user_id, updated_at)',
      t || '_user_updated_idx', t
    );
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------
-- Ledger read paths
-- ---------------------------------------------------------------------------
create index if not exists splits_account_idx      on public.splits (account_id);
create index if not exists splits_transaction_idx  on public.splits (transaction_id);
create index if not exists transactions_date_idx   on public.transactions (date_posted);

-- Register and report queries are almost always scoped to one user and a date
-- range, so lead with the user.
create index if not exists transactions_user_date_idx
  on public.transactions (user_id, date_posted);
create index if not exists splits_user_account_idx
  on public.splits (user_id, account_id);

create index if not exists accounts_parent_idx   on public.accounts (parent_id);
create index if not exists accounts_user_type_idx on public.accounts (user_id, type);
create index if not exists prices_pair_date_idx  on public.prices (user_id, commodity, currency, date);
create index if not exists payees_user_name_idx  on public.payees (user_id, name);
create index if not exists transactions_tags_idx on public.transactions using gin (tags);

-- ---------------------------------------------------------------------------
-- Planning read paths
-- ---------------------------------------------------------------------------
create index if not exists budget_amounts_budget_idx
  on public.budget_amounts (budget_id, account_id, period_index);
create index if not exists envelope_allocations_envelope_idx
  on public.envelope_allocations (envelope_id, period);
create index if not exists goals_account_idx on public.goals (account_id);
create index if not exists rules_user_priority_idx on public.rules (user_id, priority) where enabled;

-- ---------------------------------------------------------------------------
-- Uniqueness
-- ---------------------------------------------------------------------------
--
-- Partial on `deleted_at is null`: a tombstone must not block re-creating a
-- record with the same natural key.
create unique index if not exists commodities_user_code_uniq
  on public.commodities (user_id, code) where deleted_at is null;

create unique index if not exists payees_user_name_uniq
  on public.payees (user_id, name) where deleted_at is null;

create unique index if not exists prices_user_pair_date_uniq
  on public.prices (user_id, commodity, currency, date) where deleted_at is null;

-- Imported GUIDs must stay unique per user, or a re-import would fork the row
-- it was supposed to match.
create unique index if not exists accounts_user_legacy_uniq
  on public.accounts (user_id, legacy_id) where legacy_id is not null and deleted_at is null;

create unique index if not exists transactions_user_legacy_uniq
  on public.transactions (user_id, legacy_id) where legacy_id is not null and deleted_at is null;

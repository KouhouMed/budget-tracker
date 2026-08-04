-- 0002_core_ledger.sql
-- Core ledger: commodities, prices, accounts, payees, transactions, splits.
--
-- Every table carries the sync envelope: id, user_id, updated_at, deleted_at.
-- Deletes are soft (`deleted_at`), because a hard delete cannot be replicated
-- to a device that is offline at the time.

-- ---------------------------------------------------------------------------
-- commodities
-- ---------------------------------------------------------------------------
create table if not exists public.commodities (
  id          uuid primary key,
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  updated_at  text not null,
  deleted_at  timestamptz,

  code          text not null,
  name          text not null default '',
  kind          text not null default 'currency'
                  check (kind in ('currency', 'crypto', 'security')),
  -- Smallest-unit divisor: 100 for EUR/MAD, 1e8 for BTC.
  fraction      integer not null default 100 check (fraction > 0),
  symbol        text not null default '',
  quote_source  text
);

-- ---------------------------------------------------------------------------
-- prices
-- ---------------------------------------------------------------------------
--
-- Rates are exact rationals, matching GnuCash: 3125/294 is stored as 3125 and
-- 294, never as 10.6292517. Collapsing a rate to a float would make historical
-- conversions irreproducible.
create table if not exists public.prices (
  id          uuid primary key,
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  updated_at  text not null,
  deleted_at  timestamptz,

  commodity    text not null,   -- what is being priced, e.g. "EUR"
  currency     text not null,   -- priced in, e.g. "MAD"
  date         date not null,
  value_num    bigint not null,
  value_denom  bigint not null check (value_denom > 0),
  source       text not null default 'import'
                 check (source in ('user', 'import', 'api', 'transaction'))
);

-- ---------------------------------------------------------------------------
-- accounts
-- ---------------------------------------------------------------------------
--
-- Hierarchical, unlimited depth. `full_name` ("Expenses:Food:Groceries") is
-- derived in the client, never stored: a stored copy would go stale on rename.
--
-- `ROOT` is GnuCash's structural tree root, preserved so imported GUIDs map 1:1
-- and re-import stays idempotent.
create table if not exists public.accounts (
  id          uuid primary key,
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  updated_at  text not null,
  deleted_at  timestamptz,

  parent_id    uuid references public.accounts (id) on delete set null,
  name         text not null,
  type         text not null check (type in (
                 'ASSET', 'BANK', 'CASH', 'CREDIT', 'LIABILITY', 'EQUITY',
                 'INCOME', 'EXPENSE', 'STOCK', 'MUTUAL', 'RECEIVABLE',
                 'PAYABLE', 'ROOT')),
  commodity    text not null default 'EUR',
  code         text,
  description  text,
  notes        text,
  placeholder  boolean not null default false,
  hidden       boolean not null default false,
  color        text,
  icon         text,
  sort_order   integer not null default 0,
  closed       boolean not null default false,

  -- Source-system GUID (GnuCash), so a re-import matches instead of duplicating.
  legacy_id    text
);

-- ---------------------------------------------------------------------------
-- payees
-- ---------------------------------------------------------------------------
create table if not exists public.payees (
  id          uuid primary key,
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  updated_at  text not null,
  deleted_at  timestamptz,

  name                text not null,
  default_account_id  uuid references public.accounts (id) on delete set null,
  notes               text
);

-- ---------------------------------------------------------------------------
-- transactions
-- ---------------------------------------------------------------------------
create table if not exists public.transactions (
  id          uuid primary key,
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  updated_at  text not null,
  deleted_at  timestamptz,

  -- The economic date; drives all reporting.
  date_posted   date not null,
  -- Audit only.
  date_entered  timestamptz not null default now(),
  description   text not null default '',
  num           text,
  currency      text not null default 'EUR',
  notes         text,
  payee_id      uuid references public.payees (id) on delete set null,
  tags          text[] not null default '{}',

  legacy_id     text
);

-- ---------------------------------------------------------------------------
-- splits
-- ---------------------------------------------------------------------------
--
-- Two amounts per split, exactly as GnuCash does:
--   value_minor    — in the transaction's currency; **sums to 0 per transaction**
--   quantity_minor — in the account's commodity
--
-- For same-currency splits they are equal. When they differ, their ratio *is*
-- the exchange rate actually used, so historical FX is never recomputed.
create table if not exists public.splits (
  id          uuid primary key,
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  updated_at  text not null,
  deleted_at  timestamptz,

  transaction_id   uuid not null references public.transactions (id) on delete cascade,
  account_id       uuid not null references public.accounts (id) on delete restrict,
  value_minor      bigint not null,
  quantity_minor   bigint not null,
  memo             text,
  action           text,
  reconcile_state  text not null default 'n' check (reconcile_state in ('n', 'c', 'y', 'f')),
  reconcile_date   date
);

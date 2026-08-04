-- 0003_planning.sql
-- Planning: budgets, budget amounts, envelopes, envelope allocations, goals,
-- scheduled transactions and rules.
--
-- Phase 1 creates the tables so they sync from day one; the planning logic
-- lands in Phase 4.

-- ---------------------------------------------------------------------------
-- budgets — forecasts of spend
-- ---------------------------------------------------------------------------
create table if not exists public.budgets (
  id          uuid primary key,
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  updated_at  text not null,
  deleted_at  timestamptz,

  name         text not null,
  period       text not null default 'monthly'
                 check (period in ('monthly', 'quarterly', 'yearly', 'custom')),
  start_date   date not null,
  num_periods  integer not null default 12 check (num_periods > 0),
  currency     text not null default 'EUR'
);

create table if not exists public.budget_amounts (
  id          uuid primary key,
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  updated_at  text not null,
  deleted_at  timestamptz,

  budget_id     uuid not null references public.budgets (id) on delete cascade,
  account_id    uuid not null references public.accounts (id) on delete cascade,
  -- 0-based.
  period_index  integer not null check (period_index >= 0),
  amount_minor  bigint not null default 0,
  -- Unspent carries to the next period.
  rollover      boolean not null default false
);

-- ---------------------------------------------------------------------------
-- envelopes — allocations of money you already have
-- ---------------------------------------------------------------------------
--
-- Distinct from budgets: a budget forecasts spend, an envelope earmarks cash
-- that is already in an account.
create table if not exists public.envelopes (
  id          uuid primary key,
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  updated_at  text not null,
  deleted_at  timestamptz,

  name                text not null,
  -- Expense accounts this envelope funds.
  account_ids         uuid[] not null default '{}',
  -- Asset account the money comes from.
  funding_account_id  uuid references public.accounts (id) on delete set null,
  -- Monthly fill target.
  target_minor        bigint not null default 0,
  rollover_policy     text not null default 'accumulate'
                        check (rollover_policy in ('accumulate', 'reset', 'cap')),
  cap_minor           bigint,
  sort_order          integer not null default 0
);

create table if not exists public.envelope_allocations (
  id          uuid primary key,
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  updated_at  text not null,
  deleted_at  timestamptz,

  envelope_id      uuid not null references public.envelopes (id) on delete cascade,
  -- First day of the period.
  period           date not null,
  allocated_minor  bigint not null default 0
);

-- ---------------------------------------------------------------------------
-- goals
-- ---------------------------------------------------------------------------
--
-- Progress is computed live from the linked account's balance, so a goal can
-- never drift from reality. Nothing about progress is stored here.
create table if not exists public.goals (
  id          uuid primary key,
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  updated_at  text not null,
  deleted_at  timestamptz,

  name          text not null,
  target_minor  bigint not null default 0,
  target_date   date,
  account_id    uuid not null references public.accounts (id) on delete cascade,
  -- Balance treated as the zero point.
  start_minor   bigint not null default 0,
  priority      integer not null default 0,
  color         text
);

-- ---------------------------------------------------------------------------
-- scheduled_transactions
-- ---------------------------------------------------------------------------
create table if not exists public.scheduled_transactions (
  id          uuid primary key,
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  updated_at  text not null,
  deleted_at  timestamptz,

  name                   text not null,
  -- Transaction + splits; amounts may be null.
  template               jsonb not null default '{}'::jsonb,
  -- RFC 5545 recurrence.
  rrule                  text not null default '',
  start_date             date not null,
  end_date               date,
  last_created           date,
  -- Create silently vs. prompt.
  auto_create            boolean not null default false,
  -- How early to create/notify.
  advance_days           integer not null default 0,
  -- Fill the amount from a trailing average.
  estimate_from_history  boolean not null default false
);

-- ---------------------------------------------------------------------------
-- rules — auto-categorisation for imports and entry suggestions
-- ---------------------------------------------------------------------------
create table if not exists public.rules (
  id          uuid primary key,
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  updated_at  text not null,
  deleted_at  timestamptz,

  name        text not null,
  -- Lower runs first.
  priority    integer not null default 0,
  -- [{field, op, value}] — all must match.
  conditions  jsonb not null default '[]'::jsonb,
  -- Set account, payee, tags, memo.
  actions     jsonb not null default '{}'::jsonb,
  enabled     boolean not null default true
);

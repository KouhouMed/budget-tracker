-- 0008_planning_transfers.sql
-- The audit trail for planning moves (Phase 4).
--
-- `budget_amounts` and `envelope_allocations` hold the plan's *state*. This
-- table holds *what was done to it*: moving EUR 50 from Gifts to Food is one
-- decision, not two unrelated edits that happen to net to zero, and a month
-- later the only way to tell them apart — or to undo one — is to have recorded
-- it as a move.
--
-- Undo writes the inverse and stamps `reverted_at`. The row itself is never
-- removed: a trail that can erase its own entries is not a trail.
create table if not exists public.planning_transfers (
  id          uuid primary key,
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  updated_at  text not null,
  deleted_at  timestamptz,

  kind        text not null
                check (kind in ('budget_reallocation', 'envelope_fund', 'envelope_move')),
  -- The budget a reallocation belongs to; null for envelope moves.
  budget_id   uuid references public.budgets (id) on delete cascade,
  -- `period_index` for a budget, the period's first day for an envelope. Text
  -- rather than two nullable columns: it is an opaque key here, and the kind
  -- says how to read it.
  period      text not null,
  -- Account id, envelope id, or null for unallocated cash. Deliberately not a
  -- foreign key: the trail must survive the deletion of an envelope, or it
  -- would lose exactly the history somebody deleted something to hide.
  from_id     uuid,
  to_id       uuid,
  -- Always positive; the direction is in from_id/to_id.
  amount_minor  bigint not null check (amount_minor >= 0),
  note          text,
  reverted_at   timestamptz
);

comment on table public.planning_transfers is
  'Audit trail for budget reallocations and envelope funding/moves. State lives in budget_amounts and envelope_allocations; this records the decisions that changed it.';

create index if not exists planning_transfers_pull_idx
  on public.planning_transfers (user_id, updated_at);
create index if not exists planning_transfers_budget_idx
  on public.planning_transfers (budget_id);
create index if not exists planning_transfers_period_idx
  on public.planning_transfers (period);

alter table public.planning_transfers enable row level security;

drop policy if exists planning_transfers_owner on public.planning_transfers;
create policy planning_transfers_owner on public.planning_transfers
  for all
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

drop trigger if exists planning_transfers_set_updated_at on public.planning_transfers;
create trigger planning_transfers_set_updated_at
  before update on public.planning_transfers
  for each row execute function public.set_updated_at();

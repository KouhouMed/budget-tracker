-- 0001_helpers.sql
-- Shared functions used by the schema that follows.

create extension if not exists "pgcrypto";

-- ---------------------------------------------------------------------------
-- updated_at
-- ---------------------------------------------------------------------------
--
-- `updated_at` is a hybrid logical clock string, not a timestamp:
--
--     "<iso8601>|<counter>|<nodeId>"     e.g. 2026-01-31T12:00:00.000Z|00003|a1b2
--
-- Both leading fields are fixed width, so plain text ordering equals causal
-- ordering. That is what makes the pull cursor (`updated_at > $1`) correct as a
-- text comparison, and it is why this column is text rather than timestamptz.
--
-- Clients always supply their own HLC. This trigger only covers the case of a
-- client that omits it (a manual edit in the dashboard, say). The node id is
-- literally "server" so such a row is identifiable later.

create or replace function public.hlc_now()
returns text
language sql
stable
as $$
  select to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
      || '|00000|server';
$$;

create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  -- Only fill in a missing value; never overwrite the client's clock, or
  -- last-write-wins would resolve against the wrong timestamp.
  if new.updated_at is null or new.updated_at = '' then
    new.updated_at := public.hlc_now();
  end if;
  return new;
end;
$$;

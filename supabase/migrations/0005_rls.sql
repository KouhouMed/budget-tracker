-- 0005_rls.sql
-- Row-level security: a user sees and touches only their own rows.
--
-- RLS is enabled on every synced table, with an explicit policy for each of the
-- four operations. `with check` on insert/update is what stops a client
-- writing a row that belongs to someone else — `using` alone would not.
--
-- The anon key ships in the browser bundle, so these policies are the entire
-- security boundary. No service-role key ever reaches the client.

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
    execute format('alter table public.%I enable row level security', t);
    -- Not even the table owner may bypass these.
    execute format('alter table public.%I force row level security', t);

    execute format('drop policy if exists %I on public.%I', t || '_select_own', t);
    execute format('drop policy if exists %I on public.%I', t || '_insert_own', t);
    execute format('drop policy if exists %I on public.%I', t || '_update_own', t);
    execute format('drop policy if exists %I on public.%I', t || '_delete_own', t);

    execute format(
      'create policy %I on public.%I for select to authenticated using (user_id = auth.uid())',
      t || '_select_own', t
    );
    execute format(
      'create policy %I on public.%I for insert to authenticated with check (user_id = auth.uid())',
      t || '_insert_own', t
    );
    execute format(
      'create policy %I on public.%I for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid())',
      t || '_update_own', t
    );
    execute format(
      'create policy %I on public.%I for delete to authenticated using (user_id = auth.uid())',
      t || '_delete_own', t
    );
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------
-- updated_at fallback
-- ---------------------------------------------------------------------------
--
-- Fires before insert as well as update: a row created outside the app (a
-- dashboard edit) would otherwise have no HLC at all and could never be pulled.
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
    execute format('drop trigger if exists %I on public.%I', t || '_set_updated_at', t);
    execute format(
      'create trigger %I before insert or update on public.%I
         for each row execute function public.set_updated_at()',
      t || '_set_updated_at', t
    );
  end loop;
end;
$$;

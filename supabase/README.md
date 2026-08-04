# Supabase setup

Sync is **optional**. The app runs fully offline without any of this — local
ledger, import, reports, everything. Do this only when you want the same data on
your phone and your laptop.

Takes about five minutes.

---

## 1. Create the project

1. Go to <https://supabase.com/dashboard> and sign in.
2. **New project**.
   - **Name**: `budget-tracker`
   - **Database password**: generate one and save it in your password manager.
     You will not need it for the app, only for direct database access.
   - **Region**: pick the one closest to you.
3. Wait for provisioning to finish (~2 minutes).

## 2. Run the migrations

In the dashboard, open **SQL Editor** → **New query**.

Run the files in `supabase/migrations/` **in numerical order**, one at a time.
Paste the whole file, press **Run**, confirm it says *Success*, then move to the
next.

| # | File | What it does |
|---|---|---|
| 1 | `0001_helpers.sql` | `hlc_now()` and the `updated_at` trigger function |
| 2 | `0002_core_ledger.sql` | commodities, prices, accounts, payees, transactions, splits |
| 3 | `0003_planning.sql` | budgets, envelopes, goals, scheduled transactions, rules |
| 4 | `0004_indexes.sql` | every index, including the `(user_id, updated_at)` pull cursors |
| 5 | `0005_rls.sql` | row-level security + `updated_at` triggers |
| 6 | `0006_balance_trigger.sql` | the deferred `sum(value_minor) = 0` constraint |
| 7 | `0007_price_plausibility.sql` | `prices.implausible` — the FX plausibility guard |
| 8 | `0008_planning_transfers.sql` | `planning_transfers` — the audit trail for budget reallocations and envelope moves |

Order matters: later files reference tables and functions the earlier ones
create.

If you set the project up before `0007` existed, just run that one file now —
it is `add column if not exists`, so it is safe to run again on a database that
already has it. Without it, pushing prices fails on an unknown column.

> Using the Supabase CLI instead? `supabase link --project-ref <ref>` then
> `supabase db push` applies the same files.

## 3. Turn on email auth

**Authentication** → **Providers** → **Email**: make sure it is enabled.

For a personal install, also go to **Authentication** → **Sign In / Providers**
and turn **Confirm email** *off*. Otherwise your first sign-in waits on a
confirmation mail.

## 4. Create your user

**Authentication** → **Users** → **Add user** → **Create new user**.
Enter the email and password you will sign in with, and tick *Auto Confirm User*.

## 5. Get the keys

**Project Settings** → **API**.

**Project URL** — the *origin only*, like `https://abcdefghijklm.supabase.co`.
The dashboard also shows a REST endpoint ending `/rest/v1/` right next to it —
that is **not** the project URL. The client appends its own paths.

**The key** — Supabase uses two naming schemes depending on your project's age:

| Copy this | Never this |
|---|---|
| `sb_publishable_…` | `sb_secret_…` |
| legacy **anon** JWT (`eyJ…`, `"role":"anon"`) | legacy **service_role** JWT |

> **The dangerous key sits directly below the safe one in the dashboard.**
> A secret or `service_role` key bypasses every row-level-security policy and
> grants full read/write access to your database. It must never be in a
> browser, a `VITE_*` variable, or a commit. `supabase-js` refuses to run with
> one and reports *"Forbidden use of secret API key in browser"*.
>
> If you have already pasted one anywhere, treat it as compromised: **revoke it**
> under **Project Settings → API Keys** before doing anything else. Rotating is
> free; assuming it was never read is not.

The app checks this for you: if the wrong key is configured, Settings → Sync
names the problem and refuses to create a client, rather than failing later
with an opaque network error.

## 6. Fill in `.env.local`

In the project root, copy `.env.example` to `.env.local` and paste both values:

```sh
cp .env.example .env.local
```

```dotenv
VITE_SUPABASE_URL=https://abcdefghijklm.supabase.co
VITE_SUPABASE_ANON_KEY=sb_publishable_xxxxxxxxxxxxxxxxxxxxxx
```

The variable is still named `..._ANON_KEY` for continuity; a publishable key is
what belongs in it. No trailing `/rest/v1/` on the URL — the app strips one if
you leave it, but the dashboard makes that easy to copy by mistake.

`.env.local` is gitignored. Restart `npm run dev` — Vite only reads env files at
startup.

## 7. Sign in

Open the app → **Settings** → **Sync**. It should now offer a sign-in form
instead of "not configured". Sign in with the user from step 4.

The first sync pushes your whole local ledger up. On a second device, install
the app, sign in with the same account, and it pulls everything down.

---

## Verifying it worked

In the SQL editor:

```sql
-- All 7 migrations applied? Expect 16 tables and implausible = true.
select
  (select count(*) from pg_class
    where relnamespace = 'public'::regnamespace and relkind = 'r') as tables,
  (select count(*) = 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'prices'
      and column_name = 'implausible') as has_0007;

-- Row counts per table for the signed-in user.
select 'accounts' as t, count(*) from public.accounts
union all select 'transactions', count(*) from public.transactions
union all select 'splits', count(*) from public.splits;

-- Every transaction must balance. This should return zero rows.
select transaction_id, sum(value_minor) as imbalance
from public.splits
where deleted_at is null
group by transaction_id
having sum(value_minor) <> 0;

-- RLS must be on everywhere. Every row should say true.
select relname, relrowsecurity
from pg_class
where relnamespace = 'public'::regnamespace and relkind = 'r'
order by relname;
```

## Troubleshooting

**"new row violates row-level security policy"**
You are not signed in, or the row's `user_id` is not yours. Sign out and back in
from Settings → Sync; push stamps `user_id` from the live session.

**"transaction … does not balance"**
The balance trigger did its job and rejected a bad write. The client should
never produce one; if you see this, the transaction in the message is worth
inspecting in Settings → Data health.

**"Forbidden use of secret API key in browser"**
You pasted a `sb_secret_…` or `service_role` key. Revoke it in **Project
Settings → API Keys** — it grants unrestricted access to your database and has
now been written to disk — then use the publishable key instead. Settings →
Sync names this specific mistake and links the fix.

**Nothing syncs and Settings says "not configured"**
`.env.local` is missing, misspelled, or the dev server was not restarted. The
variables must be named exactly `VITE_SUPABASE_URL` and
`VITE_SUPABASE_ANON_KEY` — Vite only exposes `VITE_`-prefixed variables to the
client.

**Realtime updates do not arrive**
Realtime is enabled per table. **Database** → **Replication** → add the tables
you care about (at minimum `transactions` and `splits`). Sync still works
without it — it falls back to the 60-second timer and sync-on-focus.

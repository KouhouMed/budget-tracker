# Data Model

One schema, mirrored in Dexie (local) and Postgres (Supabase). Postgres is the
source of truth for conflict resolution; Dexie is the source of truth for the UI.

Every table carries the sync envelope:

```ts
interface SyncMeta {
  id: string;            // UUID v7 (time-sortable)
  user_id: string;       // Supabase auth.uid()
  updated_at: string;    // HLC: "<iso8601>|<counter>|<nodeId>"
  deleted_at: string | null;
}
```

## Core ledger

### commodities
Currencies and any other tradeable unit.

| field | type | notes |
|---|---|---|
| code | text | "EUR", "MAD", "BTC" — unique per user |
| name | text | "Euro" |
| kind | enum | `currency` \| `crypto` \| `security` |
| fraction | int | smallest-unit divisor: 100, 1e8 |
| symbol | text | "€" |
| quote_source | text | nullable, for future auto-rates |

Seed: EUR (base), MAD.

### prices
Historical exchange rates. Stored as exact rationals, matching GnuCash.

| field | type | notes |
|---|---|---|
| commodity | text | what is being priced, e.g. "EUR" |
| currency | text | priced in, e.g. "MAD" |
| date | date | |
| value_num | bigint | numerator, e.g. 3125 |
| value_denom | bigint | denominator, e.g. 294 |
| source | text | `user`, `import`, `api`, `transaction` |
| implausible | bool | failed the plausibility guard; excluded from lookup |

Seed: the 21 rates from the 2026 file. Rate lookup for a date takes the most
recent price at or before that date; falls back to nearest later price; if the
pair is missing, tries the inverse, then a triangulation through base currency.

**Plausibility guard.** GnuCash's transfer dialog writes a price row for every
cross-currency entry, and writes `1/1` when an amount is typed into the rate
field. The real files contain six such MAD→EUR quotes on 2026-06-03 and one on
2025-06-08; against a true rate of ~0.094 they are 10.6× (and 21× for the `2/1`)
out, which would multiply every converted figure near those dates by the same
factor. Each quote is therefore compared against the **median of its own
`(commodity, currency)` pair** and flagged when it deviates by more than a
configurable factor (default 4×, either direction) — never hardcoded to a pair.

Flagged rows are imported, not dropped: a dropped bad quote is indistinguishable
from a quote that was never there. They are skipped by rate lookup, so the
fallback chain resolves through the nearest sound quote instead, and listed in
the data-health panel where the rate can be deleted or kept.

### accounts
Hierarchical, unlimited depth.

| field | type | notes |
|---|---|---|
| parent_id | uuid | null for roots |
| name | text | unique among siblings |
| type | enum | `ASSET` `BANK` `CASH` `CREDIT` `LIABILITY` `EQUITY` `INCOME` `EXPENSE` `STOCK` `MUTUAL` `RECEIVABLE` `PAYABLE` |
| commodity | text | FK commodities.code |
| code | text | optional account number |
| description | text | |
| notes | text | |
| placeholder | bool | cannot hold transactions directly |
| hidden | bool | |
| color | text | UI accent |
| icon | text | lucide icon name |
| sort_order | int | manual ordering among siblings |
| closed | bool | archived |

`full_name` ("Expenses:Food:Groceries") is derived, never stored — it must not
go stale on rename.

**Sign convention:** stored signs are raw double-entry (debits positive). The UI
presents INCOME and EXPENSE with natural signs via a display layer, so an
expense reads as a positive spend, not a negative credit.

### transactions

| field | type | notes |
|---|---|---|
| date_posted | date | the economic date; drives all reporting |
| date_entered | timestamptz | audit only |
| description | text | |
| num | text | cheque/reference |
| currency | text | FK commodities.code |
| notes | text | |
| payee_id | uuid | nullable |
| tags | text[] | free-form, multi |

### splits

| field | type | notes |
|---|---|---|
| transaction_id | uuid | cascade delete |
| account_id | uuid | |
| value_minor | bigint | in transaction currency; **sums to 0 per transaction** |
| quantity_minor | bigint | in account commodity |
| memo | text | |
| action | text | |
| reconcile_state | enum | `n` not \| `c` cleared \| `y` reconciled \| `f` frozen |
| reconcile_date | date | |

A 2-split transaction is the common case; the model allows N splits.

### payees
| field | type | notes |
|---|---|---|
| name | text | unique |
| default_account_id | uuid | category to suggest |
| notes | text | |

## Planning

### budgets
| field | type | notes |
|---|---|---|
| name | text | |
| period | enum | `monthly` \| `quarterly` \| `yearly` \| `custom` |
| start_date | date | |
| num_periods | int | |
| currency | text | |

### budget_amounts
| field | type | notes |
|---|---|---|
| budget_id | uuid | |
| account_id | uuid | |
| period_index | int | 0-based |
| amount_minor | bigint | |
| rollover | bool | unspent carries to next period |

### envelopes
Envelope budgeting layered over the ledger — envelopes hold *allocations of
money you already have*, distinct from budgets which are *forecasts of spend*.

| field | type | notes |
|---|---|---|
| name | text | |
| account_ids | uuid[] | expense accounts this envelope funds |
| funding_account_id | uuid | asset account money comes from |
| target_minor | bigint | monthly fill target |
| rollover_policy | enum | `accumulate` \| `reset` \| `cap` |
| cap_minor | bigint | for `cap` |
| sort_order | int | |

### envelope_allocations
| field | type | notes |
|---|---|---|
| envelope_id | uuid | |
| period | date | first day of period |
| allocated_minor | bigint | |

Envelope balance = carried-in + allocated − actual spend on `account_ids`
in the period. Unallocated cash ("to be budgeted") = sum of liquid asset
accounts − sum of positive envelope balances.

### goals
| field | type | notes |
|---|---|---|
| name | text | |
| target_minor | bigint | |
| target_date | date | nullable |
| account_id | uuid | asset account holding the savings |
| start_minor | bigint | balance treated as the zero point |
| priority | int | |
| color | text | |

Progress is computed live from the linked account's balance, so a goal can
never drift from reality. Derived: required monthly contribution, projected
completion date from the trailing 3-month contribution rate, on-track flag.

### scheduled_transactions
| field | type | notes |
|---|---|---|
| name | text | |
| template | jsonb | transaction + splits, amounts may be null |
| rrule | text | RFC 5545 recurrence |
| start_date | date | |
| end_date | date | nullable |
| last_created | date | |
| auto_create | bool | create silently vs. prompt |
| advance_days | int | how early to create/notify |
| estimate_from_history | bool | fill amount from trailing average |

### rules
Auto-categorization for imports and entry suggestions.

| field | type | notes |
|---|---|---|
| name | text | |
| priority | int | lower runs first |
| conditions | jsonb | `[{field, op, value}]`, all must match |
| actions | jsonb | set account, payee, tags, memo |
| enabled | bool | |

Condition fields: `description`, `memo`, `amount`, `account`, `date`, `currency`.
Ops: `contains`, `equals`, `regex`, `starts_with`, `gt`, `lt`, `between`.

Rules run lowest `priority` first and every condition of a rule must match. The
first matching rule wins **per action**, so a broad "tag anything from this bank"
rule and a narrow "this is groceries" rule compose rather than fight; tags
accumulate across rules. An invalid regex matches nothing, never everything.

### planning_transfers
The audit trail for planning moves. `budget_amounts` and `envelope_allocations`
hold the plan's *state*; this holds *what was done to it*.

| field | type | notes |
|---|---|---|
| kind | enum | `budget_reallocation` \| `envelope_fund` \| `envelope_move` |
| budget_id | uuid | nullable; set for reallocations |
| period | text | `period_index` for a budget, the period's first day for an envelope |
| from_id | uuid | account or envelope; null means unallocated cash |
| to_id | uuid | account or envelope |
| amount_minor | bigint | always positive — the direction is in the two ids |
| note | text | |
| reverted_at | timestamptz | set by an undo; the row is never deleted |

Moving €50 from Gifts to Food is one decision, not two edits that happen to net
to zero, and a month later nothing else can tell them apart. Undo writes the
inverse and stamps `reverted_at` — a trail that can erase its own entries is not
a trail. `from_id`/`to_id` are deliberately **not** foreign keys: the trail has
to outlive the deletion of an envelope, which is exactly when it matters most.

## Local-only tables (Dexie, never synced)

| table | purpose |
|---|---|
| outbox | pending writes: `{id, table, op, payload, created_at}` |
| sync_state | `last_pull_cursor`, `node_id`, `last_push_at` |
| conflict_log | rows overwritten by LWW, for user inspection |
| ui_prefs | theme, default account, saved filter views, column layout |

## Postgres specifics

- All tables: RLS `using (user_id = auth.uid())` for select/insert/update/delete.
- `splits` has a deferred constraint trigger asserting
  `sum(value_minor) = 0` per `transaction_id` at statement end.
- Indexes: `splits(account_id)`, `splits(transaction_id)`,
  `transactions(date_posted)`, `transactions(user_id, updated_at)`,
  and `(user_id, updated_at)` on every synced table for pull cursors.
- `updated_at` set by a `before update` trigger if the client omits it.

## Migration from GnuCash

Both files parse with the same reader; records merge into one ledger.

1. Parse gzipped XML (`DecompressionStream('gzip')` in-browser — no server).
2. Map `gnc:commodity` → commodities; `gnc:pricedb` → prices (rationals kept).
3. Map `gnc:account` → accounts, preserving GUIDs as `legacy_id` so re-import
   is idempotent and matches existing rows instead of duplicating.
4. Map `gnc:transaction` → transactions + splits. `split:value` and
   `split:quantity` are `num/denom` strings; convert to minor units using the
   commodity fraction. Assert exact division — a remainder means the fraction
   is wrong and must fail loudly, not round.
5. Deduplicate across the two files by GUID (the 2026 file may restate
   opening balances).
6. Report: accounts created, transactions imported, duplicates skipped,
   imbalances detected.

`Imbalance-EUR` imports as a normal account and is surfaced in the dashboard as
a warning when non-zero.

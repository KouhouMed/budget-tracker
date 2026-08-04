# Budget Tracker — Architecture

A local-first, double-entry personal finance app. Runs as an installable PWA on
Android and laptop, works fully offline, syncs through Supabase.

## Decisions

| Area | Choice | Why |
|---|---|---|
| Delivery | Vite + React 19 + TypeScript PWA | One codebase, installs on phone + laptop, no store friction |
| Local store | Dexie (IndexedDB) | Reliable on Android Chrome; dataset (<50k splits) fits in memory for reporting |
| Sync | Supabase (Postgres + Auth + Realtime) | Managed, free tier ample, row-level security per user |
| Ledger model | Full double-entry, simplified entry UI | Preserves GnuCash rigor; entry is "from → to → amount", splits on demand |
| Money | Integer minor units, never floats | Exact; mirrors GnuCash `value`/`quantity` pair |
| Styling | Tailwind v4 + Radix primitives | Modern, themeable, light/dark |
| Charts | Recharts + custom SVG | Covers every report type needed |
| XLSX export | Hand-written writer, no dependency | An `.xlsx` is a ZIP of four XML files, and ZIP's *stored* method removes the only hard part (DEFLATE). SheetJS is ~500 kB, ExcelJS ~900 kB, `write-excel-file` ~40 kB — all heavier than ~200 lines with no supply chain. Cost is file size (uncompressed), which is noise for a ledger. Lazy-loaded either way. |
| PDF export | The browser's print pipeline + a print stylesheet | A PDF library would need its own layout engine for tables and SVG charts already laid out on screen, and still would not match what the user sees. `window.print()` does. |

### Ledger scope

The 2025 and 2026 GnuCash files merge into **one continuous ledger**. Per-year
files are a GnuCash storage artifact; balances should carry across the year
boundary. Year views come from date filters.

### Currency

Base currency **EUR**. Secondary **MAD**. Any commodity may be added later
(crypto, equities) — the model is commodity-generic, not currency-hardcoded.

## Money representation

Never use floats. Every amount is an integer in the commodity's smallest unit.

```ts
type Minor = number;              // integer, e.g. 12345 = 123.45 EUR
interface Commodity {
  code: string;                   // "EUR", "MAD", "BTC"
  fraction: number;               // 100 for EUR/MAD, 1e8 for BTC
}
```

Each split carries **two** amounts, exactly as GnuCash does:

- `value_minor` — amount in the **transaction's** currency
- `quantity_minor` — amount in the **account's** commodity

For same-currency splits they are equal. For the 44 cross-currency (EUR↔MAD)
transactions they differ, and their ratio *is* the exchange rate actually used.
Storing both means historical FX is never recomputed or lost.

**Invariant:** for every transaction, `sum(value_minor) === 0`.
This is enforced in the domain layer and by a Postgres constraint trigger.

## Layers

```
src/
  domain/        pure TS: money math, balancing, FX, recurrence, report engines
  db/            Dexie schema, migrations, queries, outbox
  sync/          Supabase client, push/pull engine, conflict resolution
  features/      accounts, transactions, budgets, envelopes, goals, reports, import-export
  ui/            design system primitives, charts, layout, theming
  routes/        route components (React Router v7)
```

`domain/` has zero imports from `db/`, `sync/`, or React. It is the part that
must be correct, and it is unit-tested in isolation.

## Sync engine

Local-first: every write goes to Dexie first and the UI updates immediately.
Sync happens in the background and never blocks interaction.

- Every synced row carries `id` (UUID v7), `updated_at` (HLC timestamp),
  `deleted_at` (soft delete), and `user_id`.
- Local writes append to an **outbox** table.
- **Push:** drain outbox → upsert to Supabase → clear on ack.
- **Pull:** fetch rows where `updated_at > last_pull_cursor` → merge.
- **Conflict:** last-write-wins per row, compared on the hybrid logical clock.
  Transactions and splits are edited as one unit (splits replaced wholesale)
  so a partial merge can never unbalance a transaction.
- Supabase Realtime subscription triggers an immediate pull when another device
  writes; otherwise pull on app focus, on reconnect, and every 60s.

Conflicts are rare in practice (one user, two devices) but the design is
correct rather than hopeful: no silent data loss, and a conflict log the user
can inspect.

### Security

- Supabase Auth (email + password, or magic link).
- Row-level security on every table: `user_id = auth.uid()`.
- No service-role key ever ships in the client bundle.
- Optional client-side encryption of `description`/`memo` is a later phase, not
  Phase 1 — it breaks server-side search and should be a deliberate tradeoff.

## PWA

- `vite-plugin-pwa`, offline-first service worker, precached shell.
- Installable with maskable icons; standalone display.
- Background sync where Android supports it; falls back to sync-on-focus.
- Storage persistence requested via `navigator.storage.persist()`.

## Phases

1. **Foundation** — scaffold, domain money/balancing, Dexie schema, Supabase
   schema + RLS + migrations, sync engine, GnuCash XML importer.
2. **Core ledger** — account tree, register, entry forms, dashboard.
3. **Reporting** — filter engine + full report suite.
4. **Planning** — budgets, envelopes, goals, scheduled transactions, rules.
5. **Interop & polish** — import/export formats, PWA/mobile refinement.

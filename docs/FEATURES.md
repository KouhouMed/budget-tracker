# Feature Specification

## Entry

- **Quick entry** (default): date, amount, from-account, to-category, description.
  Two taps on mobile for a repeat transaction.
- **Split editor**: expands inline when a transaction needs >2 splits. Live
  running imbalance shown; save blocked until zero.
- **Multi-currency entry**: when the two accounts differ in commodity, the form
  asks for the rate *or* the other-side amount, and derives the third value.
  Rate defaults to the latest price and is written back to `prices`.
- **Transfer mode**: asset→asset, excluded from income/expense reporting.
- **Duplicate / reverse / edit / delete** with undo.
- **Payee autocomplete** with the last-used category, amount, and account.
- **Attachments**: receipt photo → Supabase Storage, thumbnail cached locally.
- **Keyboard-first on desktop**: register grid navigable without the mouse.

## Register

Virtualized table (handles 50k+ rows). Per-account or all-accounts.
Columns: date, description, payee, category/other-account, memo, reconcile,
amount, running balance. Column visibility and order persisted.
Inline edit, multi-select, bulk recategorize / tag / delete.

## Filters

One filter engine, shared by register, reports, and exports.

- Date: presets (this/last month, quarter, YTD, last 12m, custom range)
- Accounts: multi-select with "include sub-accounts" toggle
- Categories: same, hierarchical
- Amount: `>`, `<`, `between`, `is negative/positive`
- Text: description / memo / payee — contains, regex
- Tags: any / all / none
- Currency, reconcile state, has-attachment, split-count
- Saved views: name a filter set, pin to sidebar

## Reports

Every report obeys the active filter, is exportable (CSV / JSON / PNG / PDF),
and drills down to the underlying transactions on click.

**Position**
- Net worth over time (area, assets vs liabilities)
- Balance sheet (point-in-time, hierarchical)
- Account balance history (multi-account line)
- Currency exposure (EUR vs MAD split over time)

**Flow**
- Income vs expense (bar, per period)
- Cash flow Sankey (income → categories)
- Income statement / P&L (hierarchical, period columns)
- Savings rate over time
- Category breakdown (treemap, sunburst, pie — same data, switchable)
- Category trend (stacked area, monthly)
- Top payees / top categories (ranked bar)
- Month-over-month and year-over-year comparison
- Average spend per category with variance and outlier flagging

**Accounting**
- General ledger, trial balance
- Reconciliation report, unreconciled aging
- Imbalance / orphan split detector

**Planning**
- Budget vs actual (per category, with variance and burn-down)
- Envelope status board
- Goal progress with projection
- Recurring-spend detection (finds subscriptions you forgot)
- Forecast: projected balances from scheduled transactions + trailing averages

## Budgets, envelopes, goals

- Budget: per-category amounts per period, copy-from-previous, copy-from-actuals,
  rollover toggle, mid-period reallocation.
- Envelopes: fill from unallocated cash, move money between envelopes,
  overspend surfaced immediately, rollover policies per envelope.
- Goals: contribute manually or auto-link an account, progress ring,
  required-per-month, projected completion.

## Import / export

**Import**: GnuCash XML (.gnucash/.xac, gzipped or plain), JSON (native),
CSV with a column-mapping UI and saved mappings per source, QIF, OFX/QFX.
All imports: preview table → duplicate detection → rule application → confirm.

**Export**: JSON (full fidelity, round-trips), CSV (transactions / accounts /
splits), XLSX, and a printable PDF for any report. Full-backup export includes
every table plus a schema version.

## Cross-cutting

- Dark / light / system theme
- Multi-currency display: any report toggles between native currency and
  base-currency conversion at historical or current rates
- Search across every field, keyboard-accessible from anywhere
- Offline indicator + sync status with last-synced time and pending count
- Data health panel: imbalances, orphan splits, missing rates, duplicates

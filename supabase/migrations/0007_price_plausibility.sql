-- 0007_price_plausibility.sql
-- `prices.implausible` — the FX plausibility guard.
--
-- GnuCash's transfer dialog writes a price row every time a cross-currency
-- amount is entered, and writes `1/1` when the user types an amount into the
-- rate field instead of a rate. For MAD→EUR (true rate ~0.094) that quote is
-- 10.6× the truth, and every report converting a transaction near that date is
-- wrong by the same factor.
--
-- The guard compares each quote against the median of its own
-- (commodity, currency) pair and flags anything more than 4× away, in either
-- direction. Flagged rows are KEPT: deleting them on import would make a bad
-- quote indistinguishable from one that was never there. They are excluded
-- from rate lookup and listed in the data-health panel, where the user can
-- delete the rate or keep it anyway.
--
-- Backfilled to false: existing rows predate the guard and must read as
-- "not flagged", not as unknown.
alter table public.prices
  add column if not exists implausible boolean not null default false;

comment on column public.prices.implausible is
  'Quote deviates from its (commodity, currency) median by more than the plausibility factor. Excluded from rate lookup; surfaced in data health.';

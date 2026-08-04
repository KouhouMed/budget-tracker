/**
 * Map parsed GnuCash records onto ledger entities.
 *
 * The rules that matter (docs/DATA-MODEL.md, "Migration from GnuCash"):
 *
 * - GUIDs are preserved as `legacy_id`, so a re-import matches existing rows
 *   instead of duplicating them.
 * - Records from both files merge into one ledger, deduplicated by GUID.
 * - `split:value` / `split:quantity` convert to minor units via the commodity
 *   fraction, and the division **must be exact** — a remainder means the
 *   fraction is wrong and has to fail loudly, never round.
 */

import * as R from '@/domain/rational';
import { sumValues } from '@/domain/balance';
import { findImplausiblePrices, findRate, type PriceLike } from '@/domain/fx';
import type {
  AccountType,
  CommodityKind,
  Minor,
  PriceSource,
  ReconcileState,
} from '@/domain/types';
import { LEDGER_ACCOUNT_TYPES, RECONCILE_STATES } from '@/domain/types';
import type { GncAccount, GncBook, GncPrice, GncTransaction } from './parse';

export class ImportMappingError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'ImportMappingError';
  }
}

// ---------------------------------------------------------------------------
// Commodities
// ---------------------------------------------------------------------------

const KNOWN_CURRENCIES: Record<string, { name: string; symbol: string }> = {
  EUR: { name: 'Euro', symbol: '€' },
  MAD: { name: 'Moroccan Dirham', symbol: 'DH' },
  USD: { name: 'US Dollar', symbol: '$' },
  GBP: { name: 'Pound Sterling', symbol: '£' },
  CHF: { name: 'Swiss Franc', symbol: 'CHF' },
};

export interface MappedCommodity {
  code: string;
  name: string;
  kind: CommodityKind;
  fraction: number;
  symbol: string;
  quote_source: string | null;
}

function commodityKind(space: string): CommodityKind {
  const s = space.toUpperCase();
  if (s === 'CURRENCY' || s === 'ISO4217') return 'currency';
  if (s === 'CRYPTO') return 'crypto';
  return 'security';
}

// ---------------------------------------------------------------------------
// Accounts
// ---------------------------------------------------------------------------

const LEDGER_TYPES = new Set<string>(LEDGER_ACCOUNT_TYPES);

/**
 * Map a GnuCash account type onto ours.
 *
 * `ROOT` is kept: preserving it means every GnuCash GUID maps 1:1 to a row, so
 * re-import stays idempotent. It is a placeholder that holds no splits and the
 * account tree hides it (see `fullName` in domain/accounts.ts).
 */
export function mapAccountType(raw: string): { type: AccountType; warning: string | null } {
  const t = raw.toUpperCase();
  if (t === 'ROOT') return { type: 'ROOT', warning: null };
  if (LEDGER_TYPES.has(t)) return { type: t as AccountType, warning: null };

  // Legacy and edge-case GnuCash types.
  if (t === 'CURRENCY') return { type: 'CASH', warning: null };
  if (t === 'TRADING') {
    return { type: 'EQUITY', warning: `mapped GnuCash TRADING account type to EQUITY` };
  }
  return { type: 'ASSET', warning: `unknown GnuCash account type "${raw}" mapped to ASSET` };
}

export interface MappedAccount {
  legacy_id: string;
  parent_legacy_id: string | null;
  name: string;
  type: AccountType;
  commodity: string;
  code: string | null;
  description: string | null;
  notes: string | null;
  placeholder: boolean;
  hidden: boolean;
  color: string | null;
  sort_order: number;
  closed: boolean;
}

// ---------------------------------------------------------------------------
// Prices
// ---------------------------------------------------------------------------

export interface MappedPrice {
  commodity: string;
  currency: string;
  date: string;
  value_num: string;
  value_denom: string;
  source: PriceSource;
  /** Set by the plausibility guard; see {@link findImplausiblePrices}. */
  implausible: boolean;
}

function mapPriceSource(price: GncPrice): PriceSource {
  if (price.type === 'transaction') return 'transaction';
  const source = (price.source ?? '').toLowerCase();
  if (source.startsWith('user')) return 'user';
  if (source.includes('quote') || source.includes('finance')) return 'api';
  return 'import';
}

// ---------------------------------------------------------------------------
// Transactions and splits
// ---------------------------------------------------------------------------

export interface MappedSplit {
  legacy_id: string;
  account_legacy_id: string;
  value_minor: Minor;
  quantity_minor: Minor;
  memo: string | null;
  action: string | null;
  reconcile_state: ReconcileState;
  reconcile_date: string | null;
}

export interface MappedTransaction {
  legacy_id: string;
  date_posted: string;
  date_entered: string;
  description: string;
  num: string | null;
  currency: string;
  notes: string | null;
  splits: MappedSplit[];
}

function mapReconcileState(raw: string | null): ReconcileState {
  const v = (raw ?? 'n').toLowerCase();
  return (RECONCILE_STATES as readonly string[]).includes(v) ? (v as ReconcileState) : 'n';
}

/**
 * Convert a GnuCash `num/denom` amount to minor units.
 *
 * @throws {ImportMappingError} when the division leaves a remainder.
 */
export function amountToMinor(raw: string, fraction: number, what: string): Minor {
  let rational: R.Rational;
  try {
    rational = R.parse(raw);
  } catch (err) {
    throw new ImportMappingError(`${what}: cannot parse amount "${raw}"`, { cause: err });
  }
  try {
    return R.toMinor(rational, fraction);
  } catch (err) {
    throw new ImportMappingError(
      `${what}: "${raw}" is not an exact multiple of 1/${fraction} — the commodity fraction is wrong; refusing to round`,
      { cause: err },
    );
  }
}

// ---------------------------------------------------------------------------
// The merge
// ---------------------------------------------------------------------------

export interface UnbalancedRecord {
  legacy_id: string;
  date_posted: string;
  description: string;
  currency: string;
  imbalance_minor: Minor;
}

export interface MissingPriceRecord {
  from: string;
  to: string;
  date: string;
}

/** A quote the plausibility guard flagged. Imported, but not used for lookup. */
export interface ImplausiblePriceRecord {
  commodity: string;
  currency: string;
  date: string;
  /** The stored quote, `"num/denom"`. */
  value: string;
  /** The pair's median it was compared against, `"num/denom"`. */
  median: string;
  /** How many times off the median, ≥ 1. */
  deviation: number;
}

export interface MergedLedger {
  commodities: MappedCommodity[];
  prices: MappedPrice[];
  accounts: MappedAccount[];
  transactions: MappedTransaction[];
  /** Transactions whose splits do not sum to zero. Never written. */
  unbalanced: UnbalancedRecord[];
  /** Cross-currency splits with no rate anywhere in the fallback chain. */
  missingPrices: MissingPriceRecord[];
  /** Quotes too far from their pair's median to be real. Imported, but flagged. */
  implausiblePrices: ImplausiblePriceRecord[];
  /** GUIDs seen more than once across the input files. */
  duplicateAccountIds: string[];
  duplicateTransactionIds: string[];
  warnings: string[];
}

function defaultFraction(code: string): number {
  return code === 'BTC' ? 100_000_000 : 100;
}

/**
 * Merge one or more parsed books into a single ledger.
 *
 * Deduplication is by GUID; when the same GUID appears in several files the
 * **last** occurrence wins, because the later file restates opening balances
 * and is the more current record.
 */
export function mergeBooks(books: readonly GncBook[]): MergedLedger {
  const warnings: string[] = [...books.flatMap((b) => b.warnings)];

  // --- commodities -------------------------------------------------------
  const commodityFractions = new Map<string, number>();
  const commodityMeta = new Map<string, { space: string; name: string | null; quote: string | null }>();

  for (const book of books) {
    for (const c of book.commodities) {
      commodityMeta.set(c.id, { space: c.space, name: c.name, quote: c.quoteSource });
      if (c.fraction && Number.isSafeInteger(c.fraction) && c.fraction > 0) {
        commodityFractions.set(c.id, c.fraction);
      }
    }
    // GnuCash omits <cmdty:fraction> for currencies; the accounts' smallest
    // currency unit carries it instead.
    for (const a of book.accounts) {
      if (!a.commodityId || !a.commodityScu) continue;
      if (commodityFractions.has(a.commodityId)) continue;
      if (Number.isSafeInteger(a.commodityScu) && a.commodityScu > 0) {
        commodityFractions.set(a.commodityId, a.commodityScu);
      }
    }
  }

  const fractionOf = (code: string): number =>
    commodityFractions.get(code) ?? defaultFraction(code);

  const commodities: MappedCommodity[] = [...commodityMeta.entries()].map(([code, meta]) => {
    const known = KNOWN_CURRENCIES[code];
    return {
      code,
      name: meta.name ?? known?.name ?? code,
      kind: commodityKind(meta.space),
      fraction: fractionOf(code),
      symbol: known?.symbol ?? code,
      quote_source: meta.quote,
    };
  });

  // --- accounts ----------------------------------------------------------
  const accountsByGuid = new Map<string, GncAccount>();
  const duplicateAccountIds: string[] = [];

  for (const book of books) {
    for (const a of book.accounts) {
      if (accountsByGuid.has(a.id)) duplicateAccountIds.push(a.id);
      accountsByGuid.set(a.id, a);
    }
  }

  const siblingCounters = new Map<string, number>();
  const accounts: MappedAccount[] = [...accountsByGuid.values()].map((a) => {
    const { type, warning } = mapAccountType(a.type);
    if (warning) warnings.push(`account "${a.name}": ${warning}`);

    const parentKey = a.parentId ?? '';
    const order = siblingCounters.get(parentKey) ?? 0;
    siblingCounters.set(parentKey, order + 1);

    const commodity = a.commodityId ?? 'EUR';
    if (!a.commodityId) {
      warnings.push(`account "${a.name}" has no commodity; defaulted to EUR`);
    }

    return {
      legacy_id: a.id,
      parent_legacy_id: a.parentId,
      name: a.name,
      type,
      commodity,
      code: a.code,
      description: a.description,
      notes: a.notes,
      placeholder: a.placeholder,
      hidden: a.hidden,
      color: a.color,
      sort_order: order,
      closed: false,
    };
  });

  const accountCommodity = new Map(accounts.map((a) => [a.legacy_id, a.commodity]));

  // --- prices ------------------------------------------------------------
  // The natural key is (commodity, currency, date): the schema stores one rate
  // per day and there is no price GUID to key on. GnuCash may hold several
  // quotes for one day, so the one with the latest timestamp wins — taking the
  // last in document order would silently pick an earlier quote, since GnuCash
  // writes its price database newest-first.
  const priceByKey = new Map<string, { price: MappedPrice; at: string }>();

  for (const book of books) {
    for (const p of book.prices) {
      let rational: R.Rational;
      try {
        rational = R.parse(p.value);
      } catch {
        warnings.push(
          `skipped price ${p.commodityId}/${p.currencyId} on ${p.date}: unparseable value "${p.value}"`,
        );
        continue;
      }

      // A non-positive exchange rate is not a rate. GnuCash writes these as an
      // artefact of balancing entries; letting one through would flip the sign
      // of every amount converted through it.
      if (rational.num <= 0n) {
        warnings.push(
          `skipped price ${p.commodityId}/${p.currencyId} on ${p.date}: non-positive rate "${p.value}"`,
        );
        continue;
      }

      const key = `${p.commodityId}|${p.currencyId}|${p.date}`;
      const existing = priceByKey.get(key);
      if (existing && existing.at >= p.dateTime) continue;

      priceByKey.set(key, {
        at: p.dateTime,
        price: {
          commodity: p.commodityId,
          currency: p.currencyId,
          date: p.date,
          value_num: rational.num.toString(),
          value_denom: rational.denom.toString(),
          source: mapPriceSource(p),
          implausible: false,
        },
      });
    }
  }

  const prices = [...priceByKey.values()]
    .map((e) => e.price)
    .sort((a, b) => a.date.localeCompare(b.date) || a.commodity.localeCompare(b.commodity));

  // A rate that is 10× its pair's median is not a rate. GnuCash's transfer
  // dialog writes one whenever an amount is typed into the rate field, and
  // every report converting a transaction near that date inherits the error.
  //
  // Flag rather than drop: a dropped bad quote is indistinguishable from a
  // quote that was never there, and the user is the one who can say which of
  // the two it was. The flag is what keeps it out of `findRate`.
  const implausiblePrices: ImplausiblePriceRecord[] = [];
  for (const issue of findImplausiblePrices(prices)) {
    issue.price.implausible = true;
    implausiblePrices.push({
      commodity: issue.price.commodity,
      currency: issue.price.currency,
      date: issue.price.date,
      value: `${issue.price.value_num}/${issue.price.value_denom}`,
      median: R.serialize(issue.median),
      deviation: issue.deviation,
    });
    warnings.push(
      `flagged price ${issue.price.commodity}/${issue.price.currency} on ${issue.price.date}: ` +
        `${issue.price.value_num}/${issue.price.value_denom} is ${issue.deviation.toFixed(1)}× the pair's median ` +
        `${R.serialize(issue.median)}; imported but excluded from rate lookup`,
    );
  }

  // --- transactions ------------------------------------------------------
  const transactionsByGuid = new Map<string, GncTransaction>();
  const duplicateTransactionIds: string[] = [];

  for (const book of books) {
    for (const t of book.transactions) {
      if (transactionsByGuid.has(t.id)) duplicateTransactionIds.push(t.id);
      transactionsByGuid.set(t.id, t);
    }
  }

  const transactions: MappedTransaction[] = [];
  const unbalanced: UnbalancedRecord[] = [];
  const missingPriceKeys = new Set<string>();
  const missingPrices: MissingPriceRecord[] = [];
  const priceLookup: PriceLike[] = prices;

  for (const t of transactionsByGuid.values()) {
    const currencyFraction = fractionOf(t.currencyId);

    const splits: MappedSplit[] = t.splits.map((s) => {
      const what = `transaction ${t.id} ("${t.description}") split ${s.id}`;
      const accountCode = accountCommodity.get(s.accountId) ?? t.currencyId;
      const quantityFraction = fractionOf(accountCode);

      return {
        legacy_id: s.id,
        account_legacy_id: s.accountId,
        value_minor: amountToMinor(s.value, currencyFraction, `${what} value`),
        quantity_minor: amountToMinor(s.quantity, quantityFraction, `${what} quantity`),
        memo: s.memo,
        action: s.action,
        reconcile_state: mapReconcileState(s.reconciledState),
        reconcile_date: s.reconcileDate,
      };
    });

    // Cross-currency splits: flag any pair the FX chain cannot price.
    for (const s of t.splits) {
      const accountCode = accountCommodity.get(s.accountId);
      if (!accountCode || accountCode === t.currencyId) continue;
      if (findRate(t.currencyId, accountCode, t.datePosted, priceLookup)) continue;
      const key = `${t.currencyId}|${accountCode}|${t.datePosted}`;
      if (missingPriceKeys.has(key)) continue;
      missingPriceKeys.add(key);
      missingPrices.push({ from: t.currencyId, to: accountCode, date: t.datePosted });
    }

    const imbalance = sumValues(splits);
    if (imbalance !== 0) {
      // Writing this would break the ledger invariant. Report it; skip it.
      unbalanced.push({
        legacy_id: t.id,
        date_posted: t.datePosted,
        description: t.description,
        currency: t.currencyId,
        imbalance_minor: imbalance,
      });
      continue;
    }

    transactions.push({
      legacy_id: t.id,
      date_posted: t.datePosted,
      date_entered: t.dateEntered,
      description: t.description,
      num: t.num,
      currency: t.currencyId,
      notes: t.notes,
      splits,
    });
  }

  transactions.sort(
    (a, b) => a.date_posted.localeCompare(b.date_posted) || a.legacy_id.localeCompare(b.legacy_id),
  );

  return {
    commodities,
    prices,
    accounts,
    transactions,
    unbalanced,
    missingPrices,
    implausiblePrices,
    duplicateAccountIds,
    duplicateTransactionIds,
    warnings,
  };
}

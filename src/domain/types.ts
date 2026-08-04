/**
 * Entity interfaces — the single schema shared by Dexie (local) and Postgres
 * (Supabase). See docs/DATA-MODEL.md.
 *
 * This module is pure types plus a handful of literal-union constants. It has
 * zero runtime dependencies and never imports from `db/`, `sync/` or React.
 */

/** An integer amount in a commodity's smallest unit. e.g. 12345 === 123.45 EUR. */
export type Minor = number;

/** `YYYY-MM-DD`. The economic date; drives all reporting. */
export type IsoDate = string;

/** Full ISO-8601 instant, e.g. `2026-01-31T12:00:00.000Z`. */
export type IsoTimestamp = string;

/** Serialized hybrid logical clock: `"<iso>|<counter>|<nodeId>"`. */
export type HlcString = string;

/** The sync envelope every synced table carries. */
export interface SyncMeta {
  /** UUID v7 (time-sortable). */
  id: string;
  /** Supabase `auth.uid()`. Empty string while the user is signed out. */
  user_id: string;
  /** HLC timestamp. Fixed-width so lexicographic order === causal order. */
  updated_at: HlcString;
  /** Soft delete. */
  deleted_at: IsoTimestamp | null;
}

// ---------------------------------------------------------------------------
// Core ledger
// ---------------------------------------------------------------------------

export const COMMODITY_KINDS = ['currency', 'crypto', 'security'] as const;
export type CommodityKind = (typeof COMMODITY_KINDS)[number];

export interface Commodity extends SyncMeta {
  /** "EUR", "MAD", "BTC" — unique per user. */
  code: string;
  name: string;
  kind: CommodityKind;
  /** Smallest-unit divisor: 100 for EUR/MAD, 1e8 for BTC. */
  fraction: number;
  symbol: string;
  quote_source: string | null;
}

/** The minimum a money routine needs to know about a commodity. */
export interface CommodityUnit {
  code: string;
  fraction: number;
}

export const PRICE_SOURCES = ['user', 'import', 'api', 'transaction'] as const;
export type PriceSource = (typeof PRICE_SOURCES)[number];

export interface Price extends SyncMeta {
  /** What is being priced, e.g. "EUR". */
  commodity: string;
  /** Priced in, e.g. "MAD". */
  currency: string;
  date: IsoDate;
  /** Numerator, e.g. 3125. Stored as a decimal string so bigint round-trips. */
  value_num: string;
  /** Denominator, e.g. 294. */
  value_denom: string;
  source: PriceSource;
  /**
   * Flagged by the FX plausibility guard: too far from this pair's median to be
   * a real quote (GnuCash's transfer dialog writes `1/1` when the user types an
   * amount into the rate field). Kept, because deleting it would hide real
   * data, but excluded from rate lookup and surfaced in data health.
   */
  implausible: boolean;
}

/**
 * The 12 account types of docs/DATA-MODEL.md.
 */
export const LEDGER_ACCOUNT_TYPES = [
  'ASSET',
  'BANK',
  'CASH',
  'CREDIT',
  'LIABILITY',
  'EQUITY',
  'INCOME',
  'EXPENSE',
  'STOCK',
  'MUTUAL',
  'RECEIVABLE',
  'PAYABLE',
] as const;
export type LedgerAccountType = (typeof LEDGER_ACCOUNT_TYPES)[number];

/**
 * `ROOT` is GnuCash's tree root. It is preserved on import so account GUIDs
 * round-trip 1:1 and re-import stays idempotent, but it is a placeholder that
 * holds no splits and is hidden from the UI (see `fullName` in accounts.ts).
 */
export const ACCOUNT_TYPES = [...LEDGER_ACCOUNT_TYPES, 'ROOT'] as const;
export type AccountType = (typeof ACCOUNT_TYPES)[number];

export interface Account extends SyncMeta {
  parent_id: string | null;
  /** Unique among siblings. */
  name: string;
  type: AccountType;
  /** FK commodities.code */
  commodity: string;
  /** Optional account number. */
  code: string | null;
  description: string | null;
  notes: string | null;
  /** Cannot hold transactions directly. */
  placeholder: boolean;
  hidden: boolean;
  /** UI accent. */
  color: string | null;
  /** lucide icon name. */
  icon: string | null;
  /** Manual ordering among siblings. */
  sort_order: number;
  /** Archived. */
  closed: boolean;
  /** Source-system GUID (GnuCash), so re-import matches instead of duplicating. */
  legacy_id: string | null;
}

export interface Transaction extends SyncMeta {
  date_posted: IsoDate;
  /** Audit only. */
  date_entered: IsoTimestamp;
  description: string;
  /** Cheque / reference. */
  num: string | null;
  /** FK commodities.code */
  currency: string;
  notes: string | null;
  payee_id: string | null;
  tags: string[];
  legacy_id: string | null;
}

export const RECONCILE_STATES = ['n', 'c', 'y', 'f'] as const;
/** `n` not | `c` cleared | `y` reconciled | `f` frozen */
export type ReconcileState = (typeof RECONCILE_STATES)[number];

export interface Split extends SyncMeta {
  transaction_id: string;
  account_id: string;
  /** In the transaction currency. **Sums to 0 per transaction.** */
  value_minor: Minor;
  /** In the account's commodity. */
  quantity_minor: Minor;
  memo: string | null;
  action: string | null;
  reconcile_state: ReconcileState;
  reconcile_date: IsoDate | null;
}

export interface Payee extends SyncMeta {
  name: string;
  default_account_id: string | null;
  notes: string | null;
}

// ---------------------------------------------------------------------------
// Planning
// ---------------------------------------------------------------------------

export const BUDGET_PERIODS = ['monthly', 'quarterly', 'yearly', 'custom'] as const;
export type BudgetPeriod = (typeof BUDGET_PERIODS)[number];

export interface Budget extends SyncMeta {
  name: string;
  period: BudgetPeriod;
  start_date: IsoDate;
  num_periods: number;
  currency: string;
}

export interface BudgetAmount extends SyncMeta {
  budget_id: string;
  account_id: string;
  /** 0-based. */
  period_index: number;
  amount_minor: Minor;
  /** Unspent carries to next period. */
  rollover: boolean;
}

export const ROLLOVER_POLICIES = ['accumulate', 'reset', 'cap'] as const;
export type RolloverPolicy = (typeof ROLLOVER_POLICIES)[number];

export interface Envelope extends SyncMeta {
  name: string;
  /** Expense accounts this envelope funds. */
  account_ids: string[];
  /** Asset account money comes from. */
  funding_account_id: string | null;
  /** Monthly fill target. */
  target_minor: Minor;
  rollover_policy: RolloverPolicy;
  /** For `cap`. */
  cap_minor: Minor | null;
  sort_order: number;
}

export interface EnvelopeAllocation extends SyncMeta {
  envelope_id: string;
  /** First day of period. */
  period: IsoDate;
  allocated_minor: Minor;
}

export interface Goal extends SyncMeta {
  name: string;
  target_minor: Minor;
  target_date: IsoDate | null;
  /** Asset account holding the savings. */
  account_id: string;
  /** Balance treated as the zero point. */
  start_minor: Minor;
  priority: number;
  color: string | null;
}

/** A transaction template with optional amounts, used by scheduled transactions. */
export interface TransactionTemplate {
  description: string;
  currency: string;
  num?: string | null;
  notes?: string | null;
  payee_id?: string | null;
  tags?: string[];
  splits: Array<{
    account_id: string;
    value_minor: Minor | null;
    quantity_minor: Minor | null;
    memo?: string | null;
  }>;
}

export interface ScheduledTransaction extends SyncMeta {
  name: string;
  /** Transaction + splits; amounts may be null. */
  template: TransactionTemplate;
  /** RFC 5545 recurrence. */
  rrule: string;
  start_date: IsoDate;
  end_date: IsoDate | null;
  last_created: IsoDate | null;
  /** Create silently vs. prompt. */
  auto_create: boolean;
  /** How early to create/notify. */
  advance_days: number;
  /** Fill amount from trailing average. */
  estimate_from_history: boolean;
}

export const RULE_FIELDS = [
  'description',
  'memo',
  'amount',
  'account',
  'date',
  'currency',
] as const;
export type RuleField = (typeof RULE_FIELDS)[number];

export const RULE_OPS = [
  'contains',
  'equals',
  'regex',
  'starts_with',
  'gt',
  'lt',
  'between',
] as const;
export type RuleOp = (typeof RULE_OPS)[number];

export interface RuleCondition {
  field: RuleField;
  op: RuleOp;
  value: string | number | [number, number];
}

export interface RuleActions {
  account_id?: string;
  payee_id?: string;
  tags?: string[];
  memo?: string;
}

export interface Rule extends SyncMeta {
  name: string;
  /** Lower runs first. */
  priority: number;
  /** All must match. */
  conditions: RuleCondition[];
  actions: RuleActions;
  enabled: boolean;
}

export const PLANNING_TRANSFER_KINDS = [
  'budget_reallocation',
  'envelope_fund',
  'envelope_move',
] as const;
export type PlanningTransferKind = (typeof PLANNING_TRANSFER_KINDS)[number];

/**
 * The audit trail for planning moves.
 *
 * Budget amounts and envelope allocations hold the *state*; this table holds
 * *what happened to it*. Moving €50 from Gifts to Food is not the same event as
 * two independent edits that happen to net to zero, and a month later the only
 * way to tell them apart — or to undo one — is to have recorded it as a move.
 *
 * An undo writes the inverse and stamps `reverted_at` rather than deleting the
 * row: a trail that can erase its own entries is not a trail.
 */
export interface PlanningTransfer extends SyncMeta {
  kind: PlanningTransferKind;
  /** The budget a reallocation belongs to. Null for envelope moves. */
  budget_id: string | null;
  /**
   * Which period the move landed in: `period_index` for a budget (as a string),
   * or the period's first day for an envelope.
   */
  period: string;
  /** Source — an account id, an envelope id, or null for unallocated cash. */
  from_id: string | null;
  /** Destination — an account id or an envelope id. */
  to_id: string | null;
  /** Always positive; the direction lives in `from_id`/`to_id`. */
  amount_minor: Minor;
  note: string | null;
  /** Set when the move was undone. The row itself is never removed. */
  reverted_at: IsoTimestamp | null;
}

// ---------------------------------------------------------------------------
// Local-only tables (Dexie, never synced)
// ---------------------------------------------------------------------------

/** Names of the tables that participate in sync. */
export const SYNCED_TABLES = [
  'commodities',
  'prices',
  'accounts',
  'transactions',
  'splits',
  'payees',
  'budgets',
  'budget_amounts',
  'envelopes',
  'envelope_allocations',
  'goals',
  'scheduled_transactions',
  'rules',
  'planning_transfers',
] as const;
export type SyncedTable = (typeof SYNCED_TABLES)[number];

export type OutboxOp = 'put' | 'delete';

export interface OutboxEntry {
  /** Auto-incrementing sequence — outbox is drained in insertion order. */
  seq?: number;
  table: SyncedTable;
  op: OutboxOp;
  /** Primary key of the affected row. */
  row_id: string;
  /**
   * Full row for `put`. For `delete` this is the soft-deleted row (deleted_at
   * set), so a delete is just an upsert of a tombstone and is idempotent.
   */
  payload: Record<string, unknown>;
  created_at: IsoTimestamp;
  /**
   * Transactions and their splits push as ONE unit. Entries sharing a group id
   * are drained together and never partially applied.
   */
  group_id: string | null;
}

export interface SyncStateRow {
  /** Singleton key: `"default"`. */
  key: string;
  /** HLC string; pull fetches rows with `updated_at > last_pull_cursor`. */
  last_pull_cursor: HlcString | null;
  node_id: string;
  last_push_at: IsoTimestamp | null;
  last_synced_at: IsoTimestamp | null;
}

export interface ConflictLogEntry {
  id: string;
  table: SyncedTable;
  row_id: string;
  /** The local row that lost. */
  local: Record<string, unknown>;
  /** The remote row that won. */
  remote: Record<string, unknown>;
  resolved_at: IsoTimestamp;
  winner: 'local' | 'remote';
}

export interface UiPrefRow {
  key: string;
  value: unknown;
}

/**
 * The one import pipeline: parse → preview → dedupe → rules → confirm → write.
 *
 * Every format joins at the same point. A CSV, a QIF and an OFX file all become
 * `ImportedTransaction[]`, and from there they take identical steps — which is
 * what makes "rules are applied on import" a property of importing rather than
 * something four code paths have to remember.
 *
 * **Nothing here writes until `commitImport` is called**, and `commitImport`
 * takes exactly the rows the preview showed. The preview is not a simulation of
 * the import; it is the import, minus the last line.
 */

import { fullNameIndex } from '@/domain/accounts';
import { uuidv7 } from '@/domain/id';
import {
  detectDuplicates,
  defaultSelected,
  type DuplicateMatch,
  type ExistingEntry,
  type ImportedTransaction,
  type ParsedImport,
} from '@/domain/import';
import { applyRules, type RuleOutcome, type RuleSubject } from '@/domain/rules';
import type {
  Account,
  IsoDate,
  Minor,
  Payee,
  Rule,
  Split,
  SyncMeta,
  Transaction,
} from '@/domain/types';
import { db as defaultDb, type BudgetDb } from '@/db/db';
import { withEnvelope, writeRows, type RowWrite } from '@/db/repository';

/**
 * A row as the preview shows it: what was parsed, whether it looks like a
 * duplicate, what the rules would do to it, and where it will land.
 */
export interface PreviewRow {
  source: ImportedTransaction;
  /** Ticked rows are the ones that will be written. */
  selected: boolean;
  duplicate: DuplicateMatch | null;
  /** What the rules matched, and what each of them set. */
  rules: RuleOutcome | null;
  /**
   * The category the transaction's other leg will use.
   *
   * Resolved in this order: the rule that set one, the file's own category
   * column matched against the account tree, the payee's default category, and
   * finally the fallback account. `categorySource` says which, because "why is
   * this going to Imbalance-EUR" must be answerable from the preview.
   */
  categoryAccountId: string | null;
  categorySource: 'rule' | 'file' | 'payee' | 'fallback' | 'unmatched';
  /** Payee the row will be filed under, when one is resolved or created. */
  payeeName: string | null;
  payeeId: string | null;
  /** Tags a rule would add. */
  tags: string[];
  /**
   * A QIF record's own legs, each resolved against the account tree
   * independently. Empty for the ordinary two-sided row.
   */
  splitLegs: Array<{ account_id: string; amount_minor: Minor; memo: string | null }>;
}

export interface PreviewOptions {
  /** The asset/liability account the statement belongs to. */
  targetAccountId: string;
  /** Where a row with no resolvable category goes. */
  fallbackAccountId: string;
  accounts: readonly Account[];
  payees: readonly Payee[];
  rules: readonly Rule[];
  /** Off entirely when the user chooses to skip rule application. */
  applyRulesToImport: boolean;
  existing: readonly ExistingEntry[];
}

export interface ImportPreview {
  rows: PreviewRow[];
  /** Parse failures, carried through so the confirm screen still shows them. */
  parsed: ParsedImport;
  duplicates: Map<number, DuplicateMatch>;
}

/**
 * Build the preview.
 *
 * Pure with respect to the database: everything it needs is passed in, so the
 * same call powers the on-screen table and the tests.
 */
export function buildPreview(parsed: ParsedImport, options: PreviewOptions): ImportPreview {
  const duplicates = detectDuplicates(parsed.transactions, options.existing);

  const fullNames = fullNameIndex(options.accounts);
  const byFullName = new Map<string, string>();
  const byLeafName = new Map<string, string>();
  for (const account of options.accounts) {
    if (account.type === 'ROOT') continue;
    const path = fullNames.get(account.id);
    if (path) byFullName.set(normaliseName(path), account.id);
    // A leaf name is only usable when it is unique; a second "Food" makes the
    // short name ambiguous and the file's category is then not resolvable.
    const leaf = normaliseName(account.name);
    byLeafName.set(leaf, byLeafName.has(leaf) ? '' : account.id);
  }

  const payeeByName = new Map(options.payees.map((p) => [normaliseName(p.name), p]));

  const rows = parsed.transactions.map<PreviewRow>((source) => {
    const duplicate = duplicates.get(source.index) ?? null;

    const outcome = options.applyRulesToImport
      ? applyRules(options.rules, toRuleSubject(source, options.targetAccountId))
      : null;

    const payeeName = source.payee?.trim() || null;
    const payeeRow = payeeName ? payeeByName.get(normaliseName(payeeName)) : undefined;

    let categoryAccountId: string | null = null;
    let categorySource: PreviewRow['categorySource'] = 'unmatched';

    if (outcome?.actions.account_id) {
      categoryAccountId = outcome.actions.account_id;
      categorySource = 'rule';
    } else if (source.category) {
      const matched = matchCategory(source.category, byFullName, byLeafName);
      if (matched) {
        categoryAccountId = matched;
        categorySource = 'file';
      }
    }

    if (categoryAccountId === null && payeeRow?.default_account_id) {
      categoryAccountId = payeeRow.default_account_id;
      categorySource = 'payee';
    }
    if (categoryAccountId === null) {
      categoryAccountId = options.fallbackAccountId;
      categorySource = 'fallback';
    }

    // Each leg of a split record resolves on its own; falling back to the row's
    // category for all of them would file "cinema" under "groceries".
    const splitLegs = source.splits
      .filter((s) => s.amount_minor !== 0)
      .map((s) => ({
        account_id:
          (s.category ? matchCategory(s.category, byFullName, byLeafName) : null) ??
          categoryAccountId ??
          options.fallbackAccountId,
        amount_minor: s.amount_minor,
        memo: s.memo,
      }));

    return {
      source,
      selected: defaultSelected(duplicate ?? undefined),
      duplicate,
      rules: outcome && outcome.matched.length > 0 ? outcome : null,
      categoryAccountId,
      categorySource,
      payeeName,
      payeeId: outcome?.actions.payee_id ?? payeeRow?.id ?? null,
      tags: outcome?.actions.tags ?? [],
      splitLegs,
    };
  });

  return { rows, parsed, duplicates };
}

function normaliseName(value: string): string {
  return value.toLowerCase().replace(/\s+/g, ' ').trim();
}

/**
 * Match the file's category text against the account tree.
 *
 * Full paths first ("Expenses:Food:Groceries"), then the leaf name, and only
 * when that leaf is unique. Anything else is left unmatched and lands in the
 * fallback account, visibly — inventing an account from a string in a bank file
 * is how a ledger acquires forty near-duplicate categories.
 */
function matchCategory(
  raw: string,
  byFullName: ReadonlyMap<string, string>,
  byLeafName: ReadonlyMap<string, string>,
): string | null {
  const text = normaliseName(raw);
  if (text === '') return null;

  const direct = byFullName.get(text);
  if (direct) return direct;

  // QIF writes "Expenses:Food"; the ledger may store it under a different root.
  const leaf = normaliseName(text.split(':').pop() ?? text);
  const unique = byLeafName.get(leaf);
  return unique ? unique : null;
}

/** The imported row as the rule engine sees it. */
export function toRuleSubject(
  source: ImportedTransaction,
  targetAccountId: string,
): RuleSubject {
  return {
    description: source.description,
    memo: source.memo,
    amount_minor: source.amount_minor,
    // The statement's own account is the only one known before the import; a
    // rule conditioned on "account is my current account" therefore works.
    account_ids: [targetAccountId],
    date: source.date,
    currency: source.currency,
  };
}

// ---------------------------------------------------------------------------
// Writing
// ---------------------------------------------------------------------------

export interface CommitOptions {
  targetAccountId: string;
  fallbackAccountId: string;
  /** Transaction currency when the row does not state one. */
  defaultCurrency: string;
  /** Create a payee row for a name the ledger has not seen. Default true. */
  createPayees?: boolean;
  database?: BudgetDb;
  batchSize?: number;
  onProgress?: (fraction: number) => void;
}

export interface CommitReport {
  written: number;
  splitsWritten: number;
  skipped: number;
  payeesCreated: number;
  rulesApplied: number;
  tagged: number;
  /** Rows that landed in the fallback account because nothing resolved. */
  uncategorised: number;
  durationMs: number;
}

/**
 * Write the ticked rows.
 *
 * Each row becomes a two-split transaction: the statement's account on one side
 * and the resolved category on the other, with `value_minor` summing to zero by
 * construction. A QIF record carrying its own splits is written with those
 * legs instead, and any remainder lands on the fallback account so the
 * transaction still balances — an unbalanced transaction is refused by the
 * repository, and refusing the whole import over one malformed record would be
 * worse than filing the difference where it can be seen.
 */
export async function commitImport(
  rows: readonly PreviewRow[],
  options: CommitOptions,
): Promise<CommitReport> {
  const database = options.database ?? defaultDb;
  const batchSize = options.batchSize ?? 200;
  const started = Date.now();

  const selected = rows.filter((r) => r.selected);
  const report: CommitReport = {
    written: 0,
    splitsWritten: 0,
    skipped: rows.length - selected.length,
    payeesCreated: 0,
    rulesApplied: 0,
    tagged: 0,
    uncategorised: 0,
    durationMs: 0,
  };

  // Payees first: a transaction referencing a payee that does not exist yet
  // would sync as a dangling id.
  const payeeIdByName = new Map<string, string>();
  if (options.createPayees !== false) {
    const wanted = new Map<string, string>();
    for (const row of selected) {
      if (!row.payeeName || row.payeeId) continue;
      wanted.set(normaliseName(row.payeeName), row.payeeName);
    }
    if (wanted.size > 0) {
      const existing = await database.payees.filter((p) => p.deleted_at === null).toArray();
      for (const payee of existing) payeeIdByName.set(normaliseName(payee.name), payee.id);

      const newRows: RowWrite[] = [];
      for (const [key, name] of wanted) {
        if (payeeIdByName.has(key)) continue;
        const row = withEnvelope<Payee>({
          id: uuidv7(),
          name,
          default_account_id: null,
          notes: null,
        });
        payeeIdByName.set(key, row.id);
        newRows.push({ table: 'payees', row: row as SyncMeta });
        report.payeesCreated += 1;
      }
      await writeRows(newRows, {}, database);
    }
  }

  const entered = new Date().toISOString();

  for (let offset = 0; offset < selected.length; offset += batchSize) {
    const batch = selected.slice(offset, offset + batchSize);
    const writes: RowWrite[] = [];

    for (const row of batch) {
      const { source } = row;
      const transactionId = uuidv7();
      const currency = source.currency || options.defaultCurrency;

      const payeeId =
        row.payeeId ??
        (row.payeeName ? (payeeIdByName.get(normaliseName(row.payeeName)) ?? null) : null);

      const transaction = withEnvelope<Transaction>({
        id: transactionId,
        date_posted: source.date,
        date_entered: entered,
        description: source.description,
        num: source.num,
        currency,
        notes: source.memo,
        payee_id: payeeId,
        tags: row.tags,
        // The bank's own id, kept so a later re-import of the same statement
        // recognises what it already wrote. This is what makes the importer
        // idempotent for OFX, exactly as GnuCash GUIDs do for XML.
        legacy_id: source.external_id,
      });
      writes.push({ table: 'transactions', row: transaction as SyncMeta, groupId: transactionId });

      const legs = buildLegs(row, options);
      for (const leg of legs) {
        const split = withEnvelope<Split>({
          id: uuidv7(),
          transaction_id: transactionId,
          account_id: leg.account_id,
          value_minor: leg.amount,
          quantity_minor: leg.amount,
          memo: leg.memo,
          action: null,
          reconcile_state: source.cleared ? 'c' : 'n',
          reconcile_date: source.cleared ? (source.date as IsoDate) : null,
        });
        writes.push({ table: 'splits', row: split as SyncMeta, groupId: transactionId });
        report.splitsWritten += 1;
      }

      report.written += 1;
      if (row.rules) report.rulesApplied += 1;
      if (row.tags.length > 0) report.tagged += 1;
      if (row.categorySource === 'fallback') report.uncategorised += 1;
    }

    await writeRows(writes, {}, database);
    options.onProgress?.((offset + batch.length) / Math.max(selected.length, 1));
  }

  report.durationMs = Date.now() - started;
  return report;
}

interface Leg {
  account_id: string;
  amount: Minor;
  memo: string | null;
}

/**
 * The splits for one row.
 *
 * The statement side is the row's own signed amount. Everything else is its
 * mirror image, so `sum(value_minor)` is zero by construction rather than by
 * hope — the repository would refuse it otherwise, and it should.
 */
export function buildLegs(row: PreviewRow, options: CommitOptions): Leg[] {
  const { source } = row;
  const legs: Leg[] = [
    { account_id: options.targetAccountId, amount: source.amount_minor, memo: source.memo },
  ];

  const category = row.categoryAccountId ?? options.fallbackAccountId;

  if (row.splitLegs.length === 0) {
    legs.push({ account_id: category, amount: -source.amount_minor, memo: null });
    return legs;
  }

  let placed = 0;
  for (const leg of row.splitLegs) {
    legs.push({ account_id: leg.account_id, amount: -leg.amount_minor, memo: leg.memo });
    placed += leg.amount_minor;
  }

  const remainder = source.amount_minor - placed;
  if (remainder !== 0) {
    legs.push({
      account_id: options.fallbackAccountId,
      amount: -remainder,
      memo: 'difference between the record total and its splits',
    });
  }

  return legs;
}

/**
 * Everything already in the ledger, flattened for the duplicate detector.
 *
 * The amount is the split on the account being imported into, when there is
 * one, because that is the figure the statement states. Falling back to the
 * largest split keeps a transaction comparable even when it does not touch the
 * target account at all.
 */
export function existingEntries(
  transactions: readonly Transaction[],
  splitsByTransaction: ReadonlyMap<string, Split[]>,
  targetAccountId: string,
): ExistingEntry[] {
  return transactions.map((transaction) => {
    const splits = splitsByTransaction.get(transaction.id) ?? [];
    const onTarget = splits.find((s) => s.account_id === targetAccountId);
    let amount = onTarget?.value_minor ?? 0;
    if (!onTarget) {
      for (const split of splits) {
        if (Math.abs(split.value_minor) > Math.abs(amount)) amount = split.value_minor;
      }
    }
    return {
      transaction_id: transaction.id,
      date: transaction.date_posted,
      description: transaction.description,
      amount_minor: amount,
      external_id: transaction.legacy_id,
    };
  });
}

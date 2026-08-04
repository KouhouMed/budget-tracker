/**
 * "Have I imported this already?"
 *
 * Three answers, and the difference between them matters:
 *
 * - **`external`** — the bank's own `FITID` (or a GnuCash `legacy_id`) already
 *   exists in the ledger. This is not a guess; the bank says it is the same
 *   entry. Skipped by default.
 * - **`exact`** — same date, same amount, same description. Almost certainly
 *   the same entry, but a coffee bought twice on the same day at the same price
 *   is not a duplicate, so it is still shown and still overridable.
 * - **`possible`** — same amount within a few days, near-identical wording. A
 *   statement re-downloaded after the bank finalised a pending entry looks
 *   exactly like this: the date shifts by a day and the description gains a
 *   reference number.
 *
 * **Nothing is ever skipped silently.** A possible duplicate defaults to *not*
 * importing and says why, and the user can flip any row either way. Silently
 * dropping a real transaction is worse than importing one twice, because the
 * second is visible and the first is not.
 */

import { daysBetween } from '../dates';
import type { IsoDate, Minor } from '../types';
import type { ImportedTransaction } from './types';

export const DUPLICATE_KINDS = ['external', 'exact', 'possible'] as const;
export type DuplicateKind = (typeof DUPLICATE_KINDS)[number];

export const DUPLICATE_LABELS: Record<DuplicateKind, string> = {
  external: 'Already imported',
  exact: 'Duplicate',
  possible: 'Possible duplicate',
};

/** A transaction already in the ledger, flattened to what matching needs. */
export interface ExistingEntry {
  transaction_id: string;
  date: IsoDate;
  description: string;
  /** Signed, in the transaction's currency. */
  amount_minor: Minor;
  /** OFX `FITID` or another source system's id, when the ledger kept one. */
  external_id: string | null;
}

export interface DuplicateMatch {
  kind: DuplicateKind;
  /** What it matched. Null when the match is against another row of this file. */
  existing: ExistingEntry | null;
  /** Index of the earlier row in the same file, when that is what it matched. */
  withinFileIndex: number | null;
  /** 0–1. Exact and external matches are 1. */
  score: number;
  /** A sentence for the preview's "why" column. */
  reason: string;
}

export interface DedupeOptions {
  /** How many days apart a fuzzy match may be. Default 3. */
  windowDays?: number;
  /** Description similarity required for a fuzzy match, 0–1. Default 0.75. */
  minSimilarity?: number;
}

/**
 * The comparable core of a description.
 *
 * Deliberately harsher than `domain/rules.ts`'s `normalise`: that one keeps
 * words so a rule can match on them, this one only has to decide whether two
 * strings are the same string written twice, and card terminals rewrite the
 * digits and the punctuation between downloads.
 */
export function comparableText(value: string): string {
  return String(value ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[^a-z0-9\s]+/g, ' ')
    .replace(/\b\d+\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Dice coefficient over character bigrams, 0–1.
 *
 * Chosen over an edit distance because it is insensitive to a chunk being added
 * or removed — which is the actual failure mode here: "CARREFOUR MARKET" and
 * "CARREFOUR MARKET 3345 PARIS" are the same shop, and a Levenshtein ratio
 * would call them 62% similar because the addition is long.
 */
export function similarity(a: string, b: string): number {
  if (a === b) return a === '' ? 0 : 1;
  if (a.length < 2 || b.length < 2) return 0;

  const bigrams = new Map<string, number>();
  for (let i = 0; i < a.length - 1; i++) {
    const gram = a.slice(i, i + 2);
    bigrams.set(gram, (bigrams.get(gram) ?? 0) + 1);
  }

  let hits = 0;
  for (let i = 0; i < b.length - 1; i++) {
    const gram = b.slice(i, i + 2);
    const count = bigrams.get(gram) ?? 0;
    if (count > 0) {
      bigrams.set(gram, count - 1);
      hits++;
    }
  }

  return (2 * hits) / (a.length - 1 + (b.length - 1));
}

interface Indexed {
  byExternal: Map<string, ExistingEntry>;
  byExact: Map<string, ExistingEntry>;
  byAmount: Map<number, ExistingEntry[]>;
}

function exactKey(date: IsoDate, amount: Minor, description: string): string {
  return `${date}|${amount}|${comparableText(description)}`;
}

function index(existing: readonly ExistingEntry[]): Indexed {
  const byExternal = new Map<string, ExistingEntry>();
  const byExact = new Map<string, ExistingEntry>();
  const byAmount = new Map<number, ExistingEntry[]>();

  for (const entry of existing) {
    if (entry.external_id) byExternal.set(entry.external_id, entry);
    const key = exactKey(entry.date, entry.amount_minor, entry.description);
    if (!byExact.has(key)) byExact.set(key, entry);
    const list = byAmount.get(entry.amount_minor);
    if (list) list.push(entry);
    else byAmount.set(entry.amount_minor, [entry]);
  }

  return { byExternal, byExact, byAmount };
}

/**
 * Match every incoming row against the ledger, and against the rows before it
 * in the same file.
 *
 * Returned as a map keyed by the row's own `index`, so the preview can look up
 * a verdict per row without a second pass.
 */
export function detectDuplicates(
  incoming: readonly ImportedTransaction[],
  existing: readonly ExistingEntry[],
  options: DedupeOptions = {},
): Map<number, DuplicateMatch> {
  const windowDays = options.windowDays ?? 3;
  const minSimilarity = options.minSimilarity ?? 0.75;

  const { byExternal, byExact, byAmount } = index(existing);
  const out = new Map<number, DuplicateMatch>();

  // Rows seen so far in this file, so a file that repeats itself is caught too.
  const seenExact = new Map<string, number>();
  const seenExternal = new Map<string, number>();

  for (const row of incoming) {
    const text = comparableText(row.description);

    if (row.external_id) {
      const hit = byExternal.get(row.external_id);
      if (hit) {
        out.set(row.index, {
          kind: 'external',
          existing: hit,
          withinFileIndex: null,
          score: 1,
          reason: `the bank's own id ${row.external_id} is already in the ledger`,
        });
        continue;
      }
      const earlier = seenExternal.get(row.external_id);
      if (earlier !== undefined) {
        out.set(row.index, {
          kind: 'external',
          existing: null,
          withinFileIndex: earlier,
          score: 1,
          reason: `row ${earlier} in this file carries the same bank id`,
        });
        continue;
      }
      seenExternal.set(row.external_id, row.index);
    }

    const key = exactKey(row.date, row.amount_minor, row.description);
    const exact = byExact.get(key);
    if (exact) {
      out.set(row.index, {
        kind: 'exact',
        existing: exact,
        withinFileIndex: null,
        score: 1,
        reason: 'same date, same amount and same description as an existing entry',
      });
      continue;
    }

    const earlierExact = seenExact.get(key);
    if (earlierExact !== undefined) {
      out.set(row.index, {
        kind: 'exact',
        existing: null,
        withinFileIndex: earlierExact,
        score: 1,
        reason: `row ${earlierExact} in this file is identical`,
      });
      continue;
    }
    seenExact.set(key, row.index);

    // Fuzzy: the amount must match to the cent. An importer that fuzzes the
    // amount as well has stopped detecting duplicates and started guessing.
    let best: DuplicateMatch | null = null;
    for (const candidate of byAmount.get(row.amount_minor) ?? []) {
      const gap = Math.abs(daysBetween(candidate.date, row.date));
      if (gap > windowDays) continue;
      const score = similarity(text, comparableText(candidate.description));
      if (score < minSimilarity) continue;
      if (best === null || score > best.score) {
        best = {
          kind: 'possible',
          existing: candidate,
          withinFileIndex: null,
          score,
          reason:
            gap === 0
              ? `same amount and a ${Math.round(score * 100)}% similar description on the same day`
              : `same amount ${gap} day${gap === 1 ? '' : 's'} apart, description ${Math.round(score * 100)}% similar`,
        };
      }
    }

    if (best) out.set(row.index, best);
  }

  return out;
}

/**
 * Should this row be ticked when the preview opens?
 *
 * Anything that matched is unticked — and shown, with the reason and the entry
 * it matched. That is the difference between "skipped" and "auto-skipped
 * silently": every one of these rows is on screen with a checkbox next to it,
 * and two identical coffees bought on one day are re-ticked in one click.
 */
export function defaultSelected(match: DuplicateMatch | undefined): boolean {
  return match === undefined;
}

export interface DedupeSummary {
  external: number;
  exact: number;
  possible: number;
  clean: number;
}

export function summarizeDuplicates(
  incoming: readonly ImportedTransaction[],
  matches: ReadonlyMap<number, DuplicateMatch>,
): DedupeSummary {
  const summary: DedupeSummary = { external: 0, exact: 0, possible: 0, clean: 0 };
  for (const row of incoming) {
    const match = matches.get(row.index);
    if (!match) summary.clean += 1;
    else summary[match.kind] += 1;
  }
  return summary;
}

/**
 * Saved CSV mappings.
 *
 * Kept in `ui_prefs`, which is local-only and never synced — a column layout is
 * a property of the machine the file is downloaded on, and a phone that has
 * never seen the bank's CSV has no use for it.
 *
 * Keyed by the header fingerprint, so the second export from the same bank
 * selects its own mapping without being asked. That is the whole point of
 * saving one: the first import is work, and every one after it should not be.
 */

import { db } from '@/db/db';
import type { CsvMapping } from '@/domain/import';

export const CSV_MAPPINGS_KEY = 'import.csvMappings';

/** Newest first, so the picker offers the one most recently used. */
export function sortMappings(mappings: readonly CsvMapping[]): CsvMapping[] {
  return [...mappings].sort((a, b) => (b.saved_at ?? '').localeCompare(a.saved_at ?? ''));
}

export async function loadMappings(): Promise<CsvMapping[]> {
  const row = await db.ui_prefs.get(CSV_MAPPINGS_KEY);
  const value = row?.value;
  return Array.isArray(value) ? sortMappings(value as CsvMapping[]) : [];
}

/**
 * Save a mapping, replacing any earlier one for the same file shape.
 *
 * Replacing rather than appending is deliberate: two mappings for one
 * fingerprint means the auto-select has to guess, and a guess is what saving
 * the mapping was meant to remove.
 */
export async function saveMapping(mapping: CsvMapping): Promise<CsvMapping[]> {
  const existing = await loadMappings();
  const stamped: CsvMapping = { ...mapping, saved_at: new Date().toISOString() };
  const next = sortMappings([
    stamped,
    ...existing.filter((m) => m.fingerprint !== mapping.fingerprint),
  ]);
  await db.ui_prefs.put({ key: CSV_MAPPINGS_KEY, value: next });
  return next;
}

export async function deleteMapping(fingerprint: string): Promise<CsvMapping[]> {
  const next = (await loadMappings()).filter((m) => m.fingerprint !== fingerprint);
  await db.ui_prefs.put({ key: CSV_MAPPINGS_KEY, value: next });
  return next;
}

/** The saved mapping for a file with this header shape, if there is one. */
export function findMapping(
  mappings: readonly CsvMapping[],
  fingerprint: string,
): CsvMapping | null {
  return mappings.find((m) => m.fingerprint === fingerprint) ?? null;
}

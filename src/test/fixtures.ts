/**
 * Access to the GnuCash fixtures a few suites run against.
 *
 * These are the maintainer's own private GnuCash files — real financial data,
 * deliberately not in the repository and never to be committed. The suites that
 * need them skip themselves when the files are absent, so a fresh clone still
 * runs fully green. To run those suites, drop your own files under exactly
 * these names in the repository root.
 */

import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

/** The file names the fixture-dependent suites expect, in merge order. */
export const GNUCASH_FIXTURES = ['Finance_2025.xac', 'Finance_2026.gnucash'] as const;

/** `src/test` → `src` → the repository root. */
export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

/**
 * Whether both fixtures are present. Evaluated once, at module load: the answer
 * cannot change mid-run, and `describe.skipIf` needs it before any hook runs.
 */
export const hasGnuCashFixtures: boolean = GNUCASH_FIXTURES.every((name) =>
  existsSync(resolve(REPO_ROOT, name)),
);

/**
 * Reads one fixture from the repository root as raw bytes.
 *
 * The view keeps the buffer's own offset and length — Node hands out slices of
 * a shared pool, and copying the whole pool would be both wrong and huge.
 */
export function loadFixture(name: string): Uint8Array {
  const buf = readFileSync(resolve(REPO_ROOT, name));
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

/**
 * Both fixtures shaped as importer inputs.
 *
 * A function, never a module-level constant: reading at module scope would
 * throw at collection time on a clone that does not have the files, before
 * `skipIf` ever gets a chance to skip the suite.
 */
export function gnuCashInputs(): { name: string; data: Uint8Array }[] {
  return GNUCASH_FIXTURES.map((name) => ({ name, data: loadFixture(name) }));
}

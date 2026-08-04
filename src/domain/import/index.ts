/**
 * The format-agnostic half of importing.
 *
 * Everything here is pure: text in, {@link ParsedImport} out. Nothing reads the
 * database, nothing writes, and nothing knows what an account id is. That is
 * what lets the preview run the exact pipeline the import runs, and what lets
 * the whole thing be tested without a browser.
 *
 * The GnuCash XML importer predates this and keeps its own module under
 * `features/import/gnucash` — it produces accounts, prices and commodities as
 * well as transactions, which is a different job from reading a statement.
 */

export * from './types';
export * from './numbers';
export * from './dates';
export * from './csv';
export * from './qif';
export * from './ofx';
export * from './dedupe';

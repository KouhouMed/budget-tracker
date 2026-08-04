/**
 * Database entry point.
 *
 * `initDb()` must resolve before anything reads or writes: it opens Dexie,
 * establishes the HLC write context, and seeds the base commodities.
 */

import { db, createDb, BudgetDb, DB_NAME, SYNC_STATE_KEY } from './db';
import { initContext, resetContext } from './context';
import { seedIfEmpty, type SeedResult } from './seed';

export { db, createDb, BudgetDb, DB_NAME, SYNC_STATE_KEY };
export * from './context';
export * from './repository';
export * from './seed';

export { createCommoditiesRepository, commoditiesRepo } from './repositories/commodities';
export { createPricesRepository, pricesRepo } from './repositories/prices';
export { createAccountsRepository, accountsRepo } from './repositories/accounts';
export { createPayeesRepository, payeesRepo } from './repositories/payees';
export {
  createTransactionsRepository,
  createSplitsRepository,
  transactionsRepo,
  splitsRepo,
  UnbalancedTransactionError,
  type TransactionWithSplits,
} from './repositories/ledger';
export * from './repositories/planning';
export * from './repositories/local';

export interface InitResult {
  nodeId: string;
  seed: SeedResult;
}

let initPromise: Promise<InitResult> | null = null;

/** Open the database and prepare the write context. Safe to call repeatedly. */
export function initDb(database: BudgetDb = db): Promise<InitResult> {
  if (database === db && initPromise) return initPromise;

  const run = async (): Promise<InitResult> => {
    await database.open();
    const state = await initContext(database);
    const seed = await seedIfEmpty(database);
    return { nodeId: state.node_id, seed };
  };

  const promise = run();
  if (database === db) initPromise = promise;
  return promise;
}

/** Test hook — forgets the memoised init so the next call re-runs it. */
export function resetInit(): void {
  initPromise = null;
  resetContext();
}

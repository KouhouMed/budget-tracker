/**
 * First-run seed data.
 *
 * Idempotent: seeding an already-seeded database is a no-op, so it is safe to
 * call on every startup.
 */

import type { Commodity } from '@/domain/types';
import { db as defaultDb, type BudgetDb } from './db';
import { createCommoditiesRepository } from './repositories/commodities';

/** The ledger's base currency. */
export const BASE_COMMODITY_CODE = 'EUR';

type CommoditySeed = Omit<Commodity, 'id' | 'user_id' | 'updated_at' | 'deleted_at'>;

export const SEED_COMMODITIES: CommoditySeed[] = [
  {
    code: 'EUR',
    name: 'Euro',
    kind: 'currency',
    fraction: 100,
    symbol: '€',
    quote_source: null,
  },
  {
    code: 'MAD',
    name: 'Moroccan Dirham',
    kind: 'currency',
    fraction: 100,
    symbol: 'DH',
    quote_source: null,
  },
];

export interface SeedResult {
  commoditiesCreated: string[];
}

/**
 * Insert the base commodities if they are not already present.
 *
 * Goes through the repository, so the seed rows land in the outbox and reach
 * Supabase on the first sync like any other write.
 */
export async function seedIfEmpty(database: BudgetDb = defaultDb): Promise<SeedResult> {
  const commodities = createCommoditiesRepository(database);
  const created: string[] = [];

  for (const seed of SEED_COMMODITIES) {
    const existing = await commodities.byCode(seed.code);
    if (existing) continue;
    await commodities.put(seed);
    created.push(seed.code);
  }

  return { commoditiesCreated: created };
}

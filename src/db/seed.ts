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

type CommoditySeed = Omit<Commodity, 'user_id' | 'updated_at' | 'deleted_at'>;

/**
 * Seed ids are constants, not freshly generated.
 *
 * Every device seeds independently on first run, so two devices on the same
 * account must produce the *identical* row. With random ids they would not:
 * the new device's EUR would carry an id the server has never seen, its first
 * push would INSERT rather than UPDATE, and that INSERT violates
 * `commodities_user_code_uniq` (user_id, code). The outbox entry can then never
 * be acked, and sync deadlocks permanently — the device can neither send nor
 * receive.
 *
 * Shaped like a v7 UUID (version nibble at index 14, variant at index 19) so
 * `isUuidV7()` still holds for them.
 */
export const SEED_COMMODITY_IDS = {
  EUR: '01950000-0000-7000-8000-000000000001',
  MAD: '01950000-0000-7000-8000-000000000002',
} as const;

export const SEED_COMMODITIES: CommoditySeed[] = [
  {
    id: SEED_COMMODITY_IDS.EUR,
    code: 'EUR',
    name: 'Euro',
    kind: 'currency',
    fraction: 100,
    symbol: '€',
    quote_source: null,
  },
  {
    id: SEED_COMMODITY_IDS.MAD,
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

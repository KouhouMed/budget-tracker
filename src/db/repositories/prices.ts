import type { IsoDate, Price } from '@/domain/types';
import type { PriceLike } from '@/domain/fx';
import { createRepository, type Repository } from '../repository';
import { db as defaultDb, type BudgetDb } from '../db';

export interface PricesRepository extends Repository<Price> {
  /** Every live price, shaped for the FX lookup chain. */
  forLookup(): Promise<PriceLike[]>;
  forPair(commodity: string, currency: string): Promise<Price[]>;
  /** Existing row for the exact (commodity, currency, date) key, if any. */
  findExact(commodity: string, currency: string, date: IsoDate): Promise<Price | undefined>;
}

export function createPricesRepository(database: BudgetDb = defaultDb): PricesRepository {
  const base = createRepository<Price>('prices', database);

  return {
    ...base,
    get dexie() {
      return base.dexie;
    },

    async forLookup() {
      return base.getAll();
    },

    async forPair(commodity, currency) {
      const rows = await base.dexie
        .where('[commodity+currency+date]')
        .between([commodity, currency, ''], [commodity, currency, '￿'])
        .toArray();
      return rows.filter((r) => r.deleted_at === null);
    },

    async findExact(commodity, currency, date) {
      const rows = await base.dexie
        .where('[commodity+currency+date]')
        .equals([commodity, currency, date])
        .toArray();
      return rows.find((r) => r.deleted_at === null);
    },
  };
}

export const pricesRepo = createPricesRepository();

import type { Commodity, CommodityUnit } from '@/domain/types';
import { createRepository, type Repository } from '../repository';
import { db as defaultDb, type BudgetDb } from '../db';

export interface CommoditiesRepository extends Repository<Commodity> {
  byCode(code: string): Promise<Commodity | undefined>;
  /** Code → fraction/symbol map, for the money helpers. */
  unitMap(): Promise<Map<string, CommodityUnit>>;
}

export function createCommoditiesRepository(database: BudgetDb = defaultDb): CommoditiesRepository {
  const base = createRepository<Commodity>('commodities', database);

  return {
    ...base,
    get dexie() {
      return base.dexie;
    },

    async byCode(code) {
      const rows = await base.dexie.where('code').equals(code).toArray();
      return rows.find((r) => r.deleted_at === null);
    },

    async unitMap() {
      const rows = await base.getAll();
      return new Map(rows.map((r) => [r.code, { code: r.code, fraction: r.fraction }]));
    },
  };
}

export const commoditiesRepo = createCommoditiesRepository();

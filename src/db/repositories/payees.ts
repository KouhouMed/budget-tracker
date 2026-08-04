import type { Payee } from '@/domain/types';
import { createRepository, type Repository } from '../repository';
import { db as defaultDb, type BudgetDb } from '../db';

export interface PayeesRepository extends Repository<Payee> {
  byName(name: string): Promise<Payee | undefined>;
  /** Case-insensitive prefix search for the entry-form autocomplete. */
  search(prefix: string, limit?: number): Promise<Payee[]>;
}

export function createPayeesRepository(database: BudgetDb = defaultDb): PayeesRepository {
  const base = createRepository<Payee>('payees', database);

  return {
    ...base,
    get dexie() {
      return base.dexie;
    },

    async byName(name) {
      const rows = await base.dexie.where('name').equals(name).toArray();
      return rows.find((r) => r.deleted_at === null);
    },

    async search(prefix, limit = 20) {
      const needle = prefix.toLowerCase();
      const all = await base.getAll();
      return all
        .filter((p) => p.name.toLowerCase().startsWith(needle))
        .sort((a, b) => a.name.localeCompare(b.name))
        .slice(0, limit);
    },
  };
}

export const payeesRepo = createPayeesRepository();

import { buildTree, fullNameIndex, type AccountNode } from '@/domain/accounts';
import type { Account } from '@/domain/types';
import { createRepository, type Repository } from '../repository';
import { db as defaultDb, type BudgetDb } from '../db';

export interface AccountsRepository extends Repository<Account> {
  /** Match by the source-system GUID, so a re-import updates instead of duplicating. */
  byLegacyId(legacyId: string): Promise<Account | undefined>;
  byLegacyIds(legacyIds: string[]): Promise<Map<string, Account>>;
  children(parentId: string | null): Promise<Account[]>;
  tree(): Promise<Array<AccountNode<Account>>>;
  /** id → "Expenses:Food:Groceries" */
  fullNames(): Promise<Map<string, string>>;
}

export function createAccountsRepository(database: BudgetDb = defaultDb): AccountsRepository {
  const base = createRepository<Account>('accounts', database);

  return {
    ...base,
    get dexie() {
      return base.dexie;
    },

    async byLegacyId(legacyId) {
      const rows = await base.dexie.where('legacy_id').equals(legacyId).toArray();
      return rows.find((r) => r.deleted_at === null);
    },

    async byLegacyIds(legacyIds) {
      const out = new Map<string, Account>();
      if (legacyIds.length === 0) return out;
      const rows = await base.dexie
        .where('legacy_id')
        .anyOf(legacyIds)
        .filter((r) => r.deleted_at === null)
        .toArray();
      for (const r of rows) if (r.legacy_id) out.set(r.legacy_id, r);
      return out;
    },

    async children(parentId) {
      const all = await base.getAll();
      return all.filter((a) => a.parent_id === parentId);
    },

    async tree() {
      return buildTree(await base.getAll());
    },

    async fullNames() {
      return fullNameIndex(await base.getAll());
    },
  };
}

export const accountsRepo = createAccountsRepository();

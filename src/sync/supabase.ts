/**
 * Supabase client and transport.
 *
 * **The app must run fully without these env vars.** When they are absent
 * `getSupabase()` returns `null` and the engine falls back to
 * {@link NullTransport}, so every local-first feature keeps working and only
 * sync is unavailable.
 */

import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { SYNCED_TABLES, type SyncedTable } from '@/domain/types';
import type { Row, SyncTransport } from './transport';

export interface SupabaseConfig {
  url: string;
  anonKey: string;
}

function readEnv(): SupabaseConfig | null {
  const env = import.meta.env as Record<string, string | undefined>;
  const url = env['VITE_SUPABASE_URL']?.trim();
  const anonKey = env['VITE_SUPABASE_ANON_KEY']?.trim();
  if (!url || !anonKey) return null;
  return { url, anonKey };
}

let cached: SupabaseClient | null | undefined;

/** The configured Supabase client, or `null` when sync is not set up. */
export function getSupabase(): SupabaseClient | null {
  if (cached !== undefined) return cached;
  const config = readEnv();
  cached = config
    ? createClient(config.url, config.anonKey, {
        auth: { persistSession: true, autoRefreshToken: true },
      })
    : null;
  return cached;
}

/** True when both env vars are present. Drives the Settings → Sync screen. */
export function isSyncConfigured(): boolean {
  return getSupabase() !== null;
}

/** Test hook — forget the memoised client. */
export function resetSupabase(): void {
  cached = undefined;
}

export class SupabaseTransport implements SyncTransport {
  readonly enabled = true;
  private readonly client: SupabaseClient;

  constructor(client: SupabaseClient) {
    this.client = client;
  }

  async getUserId(): Promise<string | null> {
    const { data } = await this.client.auth.getSession();
    return data.session?.user.id ?? null;
  }

  async upsert(table: SyncedTable, rows: Row[]): Promise<void> {
    if (rows.length === 0) return;
    const { error } = await this.client.from(table).upsert(rows, { onConflict: 'id' });
    if (error) throw new Error(`upsert into ${table} failed: ${error.message}`);
  }

  async fetchSince(table: SyncedTable, cursor: string | null, limit: number): Promise<Row[]> {
    let query = this.client.from(table).select('*').order('updated_at', { ascending: true }).limit(limit);
    if (cursor !== null) query = query.gt('updated_at', cursor);

    const { data, error } = await query;
    if (error) throw new Error(`fetch from ${table} failed: ${error.message}`);
    return (data ?? []) as Row[];
  }

  async fetchSplitsForTransactions(transactionIds: string[]): Promise<Row[]> {
    if (transactionIds.length === 0) return [];

    const out: Row[] = [];
    // `in` filters go into the URL, so chunk to stay well under any length cap.
    const chunkSize = 100;
    for (let i = 0; i < transactionIds.length; i += chunkSize) {
      const chunk = transactionIds.slice(i, i + chunkSize);
      const { data, error } = await this.client.from('splits').select('*').in('transaction_id', chunk);
      if (error) throw new Error(`fetch splits failed: ${error.message}`);
      out.push(...((data ?? []) as Row[]));
    }
    return out;
  }

  subscribe(onChange: () => void): () => void {
    const channel = this.client.channel('budget-tracker-sync');

    for (const table of SYNCED_TABLES) {
      channel.on('postgres_changes', { event: '*', schema: 'public', table }, () => onChange());
    }

    void channel.subscribe();
    return () => {
      void this.client.removeChannel(channel);
    };
  }
}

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

/**
 * A misconfiguration we can name precisely, so the user is told what to change
 * instead of being handed whatever error the network layer happened to raise.
 */
export interface ConfigProblem {
  code: 'secret-key' | 'service-role-key' | 'unknown-key' | 'url-invalid';
  message: string;
}

export type KeyKind =
  | 'publishable'
  | 'secret'
  | 'legacy-anon'
  | 'legacy-service-role'
  | 'unknown';

/**
 * Which kind of API key this is.
 *
 * Supabase now issues `sb_publishable_…` / `sb_secret_…`; older projects have
 * JWTs carrying a `role` claim. Both naming schemes are in the wild, and the
 * dashboard shows the dangerous key immediately below the safe one, so getting
 * this wrong is easy and the consequence is total: a secret key bypasses every
 * row-level-security policy.
 */
export function classifyKey(key: string): KeyKind {
  if (key.startsWith('sb_publishable_')) return 'publishable';
  if (key.startsWith('sb_secret_')) return 'secret';
  if (key.startsWith('eyJ')) {
    try {
      const payload = key.split('.')[1];
      if (!payload) return 'unknown';
      const json = atob(payload.replace(/-/g, '+').replace(/_/g, '/'));
      const role = (JSON.parse(json) as { role?: string }).role;
      if (role === 'service_role') return 'legacy-service-role';
      if (role === 'anon') return 'legacy-anon';
    } catch {
      return 'unknown';
    }
  }
  return 'unknown';
}

/**
 * Supabase's project URL is an origin. The dashboard also displays a REST
 * endpoint (`…/rest/v1/`) right next to it, and supabase-js appends its own
 * paths — so a pasted endpoint yields requests to `/rest/v1/rest/v1/…`.
 * Correct it rather than failing: the intent is unambiguous.
 */
export function normalizeUrl(raw: string): string {
  let url = raw.trim().replace(/\/+$/, '');
  url = url.replace(/\/(rest|auth|realtime|storage)\/v1$/, '');
  return url;
}

let problem: ConfigProblem | null = null;

function readEnv(): SupabaseConfig | null {
  problem = null;
  const env = import.meta.env as Record<string, string | undefined>;
  const rawUrl = env['VITE_SUPABASE_URL']?.trim();
  const anonKey = env['VITE_SUPABASE_ANON_KEY']?.trim();
  if (!rawUrl || !anonKey) return null;

  const url = normalizeUrl(rawUrl);
  try {
    new URL(url);
  } catch {
    problem = {
      code: 'url-invalid',
      message: `VITE_SUPABASE_URL is not a valid URL. It should look like https://your-ref.supabase.co — no path, no trailing /rest/v1/.`,
    };
    return null;
  }

  const kind = classifyKey(anonKey);
  if (kind === 'secret' || kind === 'legacy-service-role') {
    problem = {
      code: kind === 'secret' ? 'secret-key' : 'service-role-key',
      message:
        `VITE_SUPABASE_ANON_KEY holds a ${kind === 'secret' ? 'secret' : 'service_role'} key. ` +
        'That key bypasses row-level security and grants full access to your database — it must never reach a browser. ' +
        'Revoke it in the Supabase dashboard, then use the publishable key (sb_publishable_…) instead.',
    };
    return null;
  }
  if (kind === 'unknown') {
    problem = {
      code: 'unknown-key',
      message:
        'VITE_SUPABASE_ANON_KEY is not in a recognised format. Expected a publishable key (sb_publishable_…) or a legacy anon JWT (eyJ…).',
    };
    return null;
  }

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

/**
 * Why sync is off, when it is off for a reason worth naming. `null` means
 * either sync is working or the env vars are simply absent, which is a valid
 * offline-only setup rather than a mistake.
 */
export function getConfigProblem(): ConfigProblem | null {
  getSupabase();
  return problem;
}

/** Test hook — forget the memoised client. */
export function resetSupabase(): void {
  cached = undefined;
  problem = null;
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

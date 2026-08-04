/**
 * Supabase auth, wrapped so the UI never has to care whether sync is
 * configured. Every function is safe to call in a local-only install.
 */

import { setUserId } from '@/db/context';
import { getSupabase } from './supabase';
import { useSyncStore } from './store';

export interface AuthResult {
  ok: boolean;
  error: string | null;
}

const NOT_CONFIGURED: AuthResult = {
  ok: false,
  error: 'Sync is not configured. Add VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY to .env.local.',
};

export interface CurrentUser {
  id: string;
  email: string | null;
}

export async function getCurrentUser(): Promise<CurrentUser | null> {
  const client = getSupabase();
  if (!client) return null;
  const { data } = await client.auth.getSession();
  const user = data.session?.user;
  return user ? { id: user.id, email: user.email ?? null } : null;
}

export async function signInWithPassword(email: string, password: string): Promise<AuthResult> {
  const client = getSupabase();
  if (!client) return NOT_CONFIGURED;

  const { data, error } = await client.auth.signInWithPassword({ email, password });
  if (error) return { ok: false, error: error.message };

  const user = data.user;
  if (user) {
    setUserId(user.id);
    useSyncStore.getState().patch({ userEmail: user.email ?? null, status: 'idle', error: null });
  }
  return { ok: true, error: null };
}

export async function signUpWithPassword(email: string, password: string): Promise<AuthResult> {
  const client = getSupabase();
  if (!client) return NOT_CONFIGURED;

  const { error } = await client.auth.signUp({ email, password });
  if (error) return { ok: false, error: error.message };
  return { ok: true, error: null };
}

export async function sendMagicLink(email: string): Promise<AuthResult> {
  const client = getSupabase();
  if (!client) return NOT_CONFIGURED;

  const { error } = await client.auth.signInWithOtp({ email });
  if (error) return { ok: false, error: error.message };
  return { ok: true, error: null };
}

/**
 * Sign out. The local ledger is untouched — signing out is not a data-loss
 * operation, it just stops syncing.
 */
export async function signOut(): Promise<AuthResult> {
  const client = getSupabase();
  if (!client) return NOT_CONFIGURED;

  const { error } = await client.auth.signOut();
  if (error) return { ok: false, error: error.message };

  setUserId('');
  useSyncStore.getState().patch({ userEmail: null, status: 'signed-out' });
  return { ok: true, error: null };
}

/** Keep the store in step with the session. Returns an unsubscribe function. */
export function watchAuth(): () => void {
  const client = getSupabase();
  if (!client) {
    useSyncStore.getState().patch({ status: 'disabled' });
    return () => {};
  }

  void getCurrentUser().then((user) => {
    if (user) setUserId(user.id);
    useSyncStore.getState().patch({
      userEmail: user?.email ?? null,
      status: user ? 'idle' : 'signed-out',
    });
  });

  const { data } = client.auth.onAuthStateChange((_event, session) => {
    const user = session?.user;
    setUserId(user?.id ?? '');
    useSyncStore.getState().patch({
      userEmail: user?.email ?? null,
      status: user ? 'idle' : 'signed-out',
    });
  });

  return () => data.subscription.unsubscribe();
}

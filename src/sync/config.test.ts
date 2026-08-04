/**
 * Guards on the two Supabase config values a user can plausibly get wrong.
 *
 * Both mistakes were made in practice on a real setup: the dashboard shows the
 * secret key directly beneath the publishable one, and it shows the REST
 * endpoint beside the project URL. One of those mistakes hands out full
 * database access, so it is worth a test rather than a comment.
 */

import { describe, it, expect } from 'vitest';
import { classifyKey, normalizeUrl } from './supabase';

/** Build a JWT-shaped string with the given role claim. Not signed — only the payload is read. */
function jwt(role: string): string {
  const b64 = (o: unknown) =>
    Buffer.from(JSON.stringify(o)).toString('base64').replace(/=+$/, '');
  return `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ role, iss: 'supabase' })}.sig`;
}

describe('classifyKey', () => {
  it('accepts a publishable key', () => {
    expect(classifyKey('sb_publishable_abc123')).toBe('publishable');
  });

  it('rejects a secret key by prefix', () => {
    expect(classifyKey('sb_secret_tSgJexample')).toBe('secret');
  });

  it('reads the role out of a legacy anon JWT', () => {
    expect(classifyKey(jwt('anon'))).toBe('legacy-anon');
  });

  it('catches a legacy service_role JWT, which looks identical at a glance', () => {
    expect(classifyKey(jwt('service_role'))).toBe('legacy-service-role');
  });

  it('does not guess at unrecognised formats', () => {
    expect(classifyKey('hunter2')).toBe('unknown');
    expect(classifyKey('')).toBe('unknown');
  });

  it('treats a malformed JWT as unknown rather than throwing', () => {
    expect(classifyKey('eyJnot.valid')).toBe('unknown');
    expect(classifyKey('eyJ')).toBe('unknown');
  });
});

describe('normalizeUrl', () => {
  it('keeps a correct project URL as-is', () => {
    expect(normalizeUrl('https://abcdef.supabase.co')).toBe('https://abcdef.supabase.co');
  });

  it('strips the REST endpoint path shown next to it in the dashboard', () => {
    expect(normalizeUrl('https://abcdef.supabase.co/rest/v1/')).toBe(
      'https://abcdef.supabase.co',
    );
  });

  it('strips the other v1 service paths too', () => {
    for (const service of ['auth', 'realtime', 'storage']) {
      expect(normalizeUrl(`https://abcdef.supabase.co/${service}/v1`)).toBe(
        'https://abcdef.supabase.co',
      );
    }
  });

  it('trims whitespace and trailing slashes', () => {
    expect(normalizeUrl('  https://abcdef.supabase.co///  ')).toBe(
      'https://abcdef.supabase.co',
    );
  });

  it('leaves a self-hosted URL with a real path alone', () => {
    expect(normalizeUrl('https://supabase.example.com/project-one')).toBe(
      'https://supabase.example.com/project-one',
    );
  });
});

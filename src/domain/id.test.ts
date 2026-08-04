import { describe, it, expect, beforeEach } from 'vitest';
import { uuidv7, isUuid, isUuidV7, timestampOf, newNodeId, resetIdCounter } from './id';

beforeEach(() => resetIdCounter());

describe('uuidv7', () => {
  it('produces a well-formed v7 UUID', () => {
    const id = uuidv7();
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(isUuid(id)).toBe(true);
    expect(isUuidV7(id)).toBe(true);
  });

  it('embeds the creation time', () => {
    const t = Date.parse('2026-01-31T12:00:00.000Z');
    expect(timestampOf(uuidv7(t))).toBe(t);
  });

  it('sorts lexicographically in creation order', () => {
    const ids = [
      uuidv7(Date.parse('2025-01-01T00:00:00.000Z')),
      uuidv7(Date.parse('2026-01-01T00:00:00.000Z')),
      uuidv7(Date.parse('2026-06-01T00:00:00.000Z')),
    ];
    expect([...ids].sort()).toEqual(ids);
  });

  it('stays sortable within a single millisecond', () => {
    const t = Date.parse('2026-01-31T12:00:00.000Z');
    const ids = Array.from({ length: 500 }, () => uuidv7(t));
    expect([...ids].sort()).toEqual(ids);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('stays sortable when the clock goes backwards', () => {
    const t = Date.parse('2026-01-31T12:00:00.000Z');
    const ids = [uuidv7(t), uuidv7(t - 10_000), uuidv7(t - 20_000)];
    expect([...ids].sort()).toEqual(ids);
  });

  it('rolls into the next millisecond when the sequence saturates', () => {
    const t = Date.parse('2026-01-31T12:00:00.000Z');
    const ids = Array.from({ length: 4100 }, () => uuidv7(t));
    expect([...ids].sort()).toEqual(ids);
    expect(new Set(ids).size).toBe(ids.length);
    expect(timestampOf(ids[4099] as string)).toBe(t + 1);
  });

  it('is unique across many draws', () => {
    const ids = new Set(Array.from({ length: 10_000 }, () => uuidv7()));
    expect(ids.size).toBe(10_000);
  });
});

describe('validators', () => {
  it('rejects non-uuids', () => {
    expect(isUuid('nope')).toBe(false);
    expect(isUuid('')).toBe(false);
    expect(() => timestampOf('nope')).toThrow();
  });

  it('rejects a v4 uuid as v7', () => {
    expect(isUuidV7('6ba7b810-9dad-41d1-80b4-00c04fd430c8')).toBe(false);
  });
});

describe('newNodeId', () => {
  it('produces a short hex id', () => {
    const id = newNodeId();
    expect(id).toMatch(/^[0-9a-f]{16}$/);
    expect(newNodeId()).not.toBe(id);
  });

  it('contains no pipe, so it cannot corrupt an HLC string', () => {
    for (let i = 0; i < 100; i++) expect(newNodeId()).not.toContain('|');
  });
});

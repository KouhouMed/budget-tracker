import { describe, it, expect, beforeEach } from 'vitest';
import {
  HlcClock,
  HlcError,
  MAX_COUNTER,
  MAX_DRIFT_MS,
  clockFor,
  compare,
  isAfter,
  max,
  now,
  parse,
  receive,
  resetClocks,
  serialize,
  type Hlc,
} from './hlc';

const T0 = Date.parse('2026-01-31T12:00:00.000Z');

function fixedClock(nodeId: string, start = T0) {
  let t = start;
  const clock = new HlcClock(nodeId, () => t);
  return {
    clock,
    advance(ms: number) {
      t += ms;
    },
    set(ms: number) {
      t = ms;
    },
  };
}

beforeEach(() => resetClocks());

describe('serialize / parse', () => {
  it('round-trips', () => {
    const h: Hlc = { wallMs: T0, counter: 3, nodeId: 'abc123' };
    expect(serialize(h)).toBe('2026-01-31T12:00:00.000Z|00003|abc123');
    expect(parse(serialize(h))).toEqual(h);
  });

  it('zero-pads the counter to a fixed width', () => {
    expect(serialize({ wallMs: T0, counter: 0, nodeId: 'n' })).toContain('|00000|');
    expect(serialize({ wallMs: T0, counter: 99_999, nodeId: 'n' })).toContain('|99999|');
  });

  it('keeps lexicographic order equal to causal order', () => {
    // This is what makes the Postgres `updated_at > cursor` text comparison correct.
    const samples: Hlc[] = [
      { wallMs: T0, counter: 0, nodeId: 'a' },
      { wallMs: T0, counter: 1, nodeId: 'a' },
      { wallMs: T0, counter: 10, nodeId: 'a' },
      { wallMs: T0, counter: 10, nodeId: 'b' },
      { wallMs: T0 + 1, counter: 0, nodeId: 'a' },
      { wallMs: T0 + 1000, counter: 0, nodeId: 'a' },
      { wallMs: Date.parse('2027-01-01T00:00:00.000Z'), counter: 0, nodeId: 'a' },
    ];
    for (let i = 0; i < samples.length - 1; i++) {
      const a = samples[i] as Hlc;
      const b = samples[i + 1] as Hlc;
      expect(compare(a, b)).toBeLessThan(0);
      expect(serialize(a) < serialize(b)).toBe(true);
    }
  });

  it('rejects malformed strings', () => {
    expect(() => parse('nope')).toThrow(HlcError);
    expect(() => parse('a|b')).toThrow(HlcError);
    expect(() => parse('not-a-date|00001|node')).toThrow(HlcError);
    expect(() => parse('2026-01-31T12:00:00.000Z|xx|node')).toThrow(HlcError);
    expect(() => parse('2026-01-31T12:00:00.000Z|00001|')).toThrow(HlcError);
  });

  it('rejects an out-of-range counter on serialize', () => {
    expect(() => serialize({ wallMs: T0, counter: MAX_COUNTER + 1, nodeId: 'n' })).toThrow(HlcError);
    expect(() => serialize({ wallMs: T0, counter: -1, nodeId: 'n' })).toThrow(HlcError);
  });
});

describe('compare', () => {
  it('orders by wall time, then counter, then node id', () => {
    expect(compare({ wallMs: 1, counter: 9, nodeId: 'z' }, { wallMs: 2, counter: 0, nodeId: 'a' })).toBeLessThan(0);
    expect(compare({ wallMs: 1, counter: 0, nodeId: 'z' }, { wallMs: 1, counter: 1, nodeId: 'a' })).toBeLessThan(0);
    expect(compare({ wallMs: 1, counter: 1, nodeId: 'a' }, { wallMs: 1, counter: 1, nodeId: 'b' })).toBeLessThan(0);
    expect(compare({ wallMs: 1, counter: 1, nodeId: 'a' }, { wallMs: 1, counter: 1, nodeId: 'a' })).toBe(0);
  });

  it('accepts serialized strings on either side', () => {
    const a = serialize({ wallMs: T0, counter: 0, nodeId: 'a' });
    const b: Hlc = { wallMs: T0, counter: 1, nodeId: 'a' };
    expect(compare(a, b)).toBeLessThan(0);
    expect(isAfter(b, a)).toBe(true);
    expect(max(a, b)).toEqual(b);
  });

  it('is a total order over a shuffled set', () => {
    const values: Hlc[] = [
      { wallMs: 3, counter: 0, nodeId: 'a' },
      { wallMs: 1, counter: 5, nodeId: 'b' },
      { wallMs: 1, counter: 5, nodeId: 'a' },
      { wallMs: 2, counter: 0, nodeId: 'c' },
    ];
    const sorted = [...values].sort(compare).map(serialize);
    expect(sorted).toEqual([...sorted].sort());
  });
});

describe('HlcClock.now', () => {
  it('is strictly increasing', () => {
    const { clock } = fixedClock('node-a');
    const stamps = Array.from({ length: 50 }, () => serialize(clock.now()));
    for (let i = 1; i < stamps.length; i++) {
      expect(stamps[i - 1] as string < (stamps[i] as string)).toBe(true);
    }
  });

  it('bumps the counter inside a single millisecond', () => {
    const { clock } = fixedClock('node-a');
    expect(clock.now()).toEqual({ wallMs: T0, counter: 0, nodeId: 'node-a' });
    expect(clock.now()).toEqual({ wallMs: T0, counter: 1, nodeId: 'node-a' });
    expect(clock.now()).toEqual({ wallMs: T0, counter: 2, nodeId: 'node-a' });
  });

  it('resets the counter when physical time advances', () => {
    const h = fixedClock('node-a');
    h.clock.now();
    h.clock.now();
    h.advance(5);
    expect(h.clock.now()).toEqual({ wallMs: T0 + 5, counter: 0, nodeId: 'node-a' });
  });

  it('stays monotonic when the wall clock jumps backwards', () => {
    const h = fixedClock('node-a');
    const first = h.clock.now();
    h.set(T0 - 60_000);
    const second = h.clock.now();
    expect(compare(second, first)).toBeGreaterThan(0);
    expect(second.wallMs).toBe(T0);
  });

  it('borrows a millisecond when the counter saturates', () => {
    const h = fixedClock('node-a');
    for (let i = 0; i <= MAX_COUNTER; i++) h.clock.now();
    const next = h.clock.now();
    expect(next.wallMs).toBe(T0 + 1);
    expect(next.counter).toBe(0);
  });

  it('rejects an empty node id', () => {
    expect(() => new HlcClock('')).toThrow(HlcError);
  });
});

describe('HlcClock.receive', () => {
  it('produces a stamp strictly after both local and remote', () => {
    const h = fixedClock('local');
    const local = h.clock.now();
    const remote: Hlc = { wallMs: T0, counter: 7, nodeId: 'remote' };
    const merged = h.clock.receive(remote);
    expect(compare(merged, local)).toBeGreaterThan(0);
    expect(compare(merged, remote)).toBeGreaterThan(0);
  });

  it('adopts a remote wall time that is ahead of local', () => {
    const h = fixedClock('local');
    h.clock.now();
    const remote: Hlc = { wallMs: T0 + 1000, counter: 4, nodeId: 'remote' };
    const merged = h.clock.receive(remote);
    expect(merged.wallMs).toBe(T0 + 1000);
    expect(merged.counter).toBe(5);
  });

  it('ignores a remote wall time behind local physical time', () => {
    const h = fixedClock('local');
    h.advance(10_000);
    const merged = h.clock.receive({ wallMs: T0, counter: 99, nodeId: 'remote' });
    expect(merged.wallMs).toBe(T0 + 10_000);
    expect(merged.counter).toBe(0);
  });

  it('takes the max counter when both sides share the wall time', () => {
    const h = fixedClock('local');
    h.clock.now();
    h.clock.now(); // counter 1
    const merged = h.clock.receive({ wallMs: T0, counter: 5, nodeId: 'remote' });
    expect(merged).toEqual({ wallMs: T0, counter: 6, nodeId: 'local' });
  });

  it('preserves causality across a two-node exchange', () => {
    const a = fixedClock('node-a');
    const b = fixedClock('node-b', T0 - 30_000); // b's clock is behind

    const e1 = a.clock.now();
    const e2 = b.clock.receive(e1);
    const e3 = b.clock.now();
    const e4 = a.clock.receive(e3);

    expect(compare(e2, e1)).toBeGreaterThan(0);
    expect(compare(e3, e2)).toBeGreaterThan(0);
    expect(compare(e4, e3)).toBeGreaterThan(0);
  });

  it('accepts a serialized remote stamp', () => {
    const h = fixedClock('local');
    const merged = h.clock.receive('2026-01-31T12:00:01.000Z|00002|remote');
    expect(merged.wallMs).toBe(T0 + 1000);
  });

  it('rejects a remote clock beyond the drift limit', () => {
    const h = fixedClock('local');
    expect(() => h.clock.receive({ wallMs: T0 + MAX_DRIFT_MS + 1, counter: 0, nodeId: 'r' })).toThrow(
      HlcError,
    );
  });
});

describe('seed', () => {
  it('restores a persisted state so ids stay monotonic across reloads', () => {
    const h = fixedClock('node-a', T0 - 10_000);
    h.clock.seed({ wallMs: T0, counter: 40, nodeId: 'node-a' });
    const next = h.clock.now();
    expect(next.wallMs).toBe(T0);
    expect(next.counter).toBe(41);
  });

  it('ignores a state older than the current one', () => {
    const h = fixedClock('node-a');
    h.clock.now();
    h.clock.seed({ wallMs: T0 - 5000, counter: 0, nodeId: 'node-a' });
    expect(h.clock.state.wallMs).toBe(T0);
  });
});

describe('module-level clocks', () => {
  it('keeps one clock per node id', () => {
    expect(clockFor('n1')).toBe(clockFor('n1'));
    expect(clockFor('n1')).not.toBe(clockFor('n2'));
  });

  it('now() and receive() advance the shared clock', () => {
    const first = now('n1');
    const second = now('n1');
    expect(compare(second, first)).toBeGreaterThan(0);
    const third = receive(serialize({ wallMs: second.wallMs + 5, counter: 0, nodeId: 'other' }), 'n1');
    expect(compare(third, second)).toBeGreaterThan(0);
  });
});

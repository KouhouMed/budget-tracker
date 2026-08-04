/**
 * Hybrid logical clock.
 *
 * Every synced row's `updated_at` is an HLC string. It gives a total order
 * across devices that respects causality even when wall clocks disagree, which
 * is what makes last-write-wins safe rather than merely hopeful.
 *
 * Wire format: `"<iso8601>|<counter>|<nodeId>"`, e.g.
 * `"2026-01-31T12:00:00.000Z|00003|a1b2c3"`.
 *
 * The counter is zero-padded to a fixed width and the ISO stamp is fixed width,
 * so **lexicographic string order equals causal order**. That matters: the pull
 * cursor is a `updated_at > $cursor` comparison on a Postgres `text` column.
 */

import type { HlcString } from './types';

export interface Hlc {
  /** Physical time, milliseconds since the epoch. */
  wallMs: number;
  /** Logical counter, breaking ties within the same millisecond. */
  counter: number;
  nodeId: string;
}

export class HlcError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'HlcError';
  }
}

const COUNTER_WIDTH = 5;
export const MAX_COUNTER = 10 ** COUNTER_WIDTH - 1;

/** Reject remote clocks this far ahead of local wall time (5 minutes). */
export const MAX_DRIFT_MS = 5 * 60 * 1000;

export function serialize(h: Hlc): HlcString {
  if (h.counter > MAX_COUNTER || h.counter < 0) {
    throw new HlcError(`HLC counter ${h.counter} out of range 0..${MAX_COUNTER}`);
  }
  const iso = new Date(h.wallMs).toISOString();
  return `${iso}|${String(h.counter).padStart(COUNTER_WIDTH, '0')}|${h.nodeId}`;
}

export function parse(s: HlcString): Hlc {
  const parts = s.split('|');
  if (parts.length !== 3) throw new HlcError(`malformed HLC string: "${s}"`);
  const [iso, counterStr, nodeId] = parts as [string, string, string];
  const wallMs = Date.parse(iso);
  if (Number.isNaN(wallMs)) throw new HlcError(`malformed HLC timestamp: "${iso}"`);
  const counter = Number(counterStr);
  if (!Number.isInteger(counter) || counter < 0) {
    throw new HlcError(`malformed HLC counter: "${counterStr}"`);
  }
  if (nodeId === '') throw new HlcError(`HLC string "${s}" has an empty node id`);
  return { wallMs, counter, nodeId };
}

function coerce(v: Hlc | HlcString): Hlc {
  return typeof v === 'string' ? parse(v) : v;
}

/**
 * Total order: wall time, then counter, then node id. Returns <0, 0, or >0.
 */
export function compare(a: Hlc | HlcString, b: Hlc | HlcString): number {
  const x = coerce(a);
  const y = coerce(b);
  if (x.wallMs !== y.wallMs) return x.wallMs < y.wallMs ? -1 : 1;
  if (x.counter !== y.counter) return x.counter < y.counter ? -1 : 1;
  if (x.nodeId === y.nodeId) return 0;
  return x.nodeId < y.nodeId ? -1 : 1;
}

/** True when `a` happened after `b` under the total order. */
export function isAfter(a: Hlc | HlcString, b: Hlc | HlcString): boolean {
  return compare(a, b) > 0;
}

export function max(a: Hlc | HlcString, b: Hlc | HlcString): Hlc {
  return compare(a, b) >= 0 ? coerce(a) : coerce(b);
}

/**
 * A stateful clock. One instance per node; `nodeId` is persisted in
 * `sync_state` so the device keeps its identity across reloads.
 */
export class HlcClock {
  readonly nodeId: string;
  private wallMs: number;
  private counter: number;
  private readonly physicalNow: () => number;

  constructor(nodeId: string, physicalNow: () => number = () => Date.now()) {
    if (!nodeId) throw new HlcError('HlcClock requires a non-empty node id');
    this.nodeId = nodeId;
    this.physicalNow = physicalNow;
    this.wallMs = 0;
    this.counter = 0;
  }

  /** Current state without advancing. */
  get state(): Hlc {
    return { wallMs: this.wallMs, counter: this.counter, nodeId: this.nodeId };
  }

  /** Restore a persisted state (e.g. the highest HLC this device has issued). */
  seed(value: Hlc | HlcString): void {
    const h = coerce(value);
    if (h.wallMs > this.wallMs || (h.wallMs === this.wallMs && h.counter > this.counter)) {
      this.wallMs = h.wallMs;
      this.counter = h.counter;
    }
  }

  /** Issue a new timestamp for a local write. Strictly increasing. */
  now(): Hlc {
    const physical = this.physicalNow();
    if (physical > this.wallMs) {
      this.wallMs = physical;
      this.counter = 0;
    } else {
      this.counter += 1;
      if (this.counter > MAX_COUNTER) {
        // Counter saturated within a millisecond: borrow from the future.
        this.wallMs += 1;
        this.counter = 0;
      }
    }
    return this.state;
  }

  /**
   * Merge a timestamp received from another node and issue a local timestamp
   * that is strictly after both.
   */
  receive(remote: Hlc | HlcString): Hlc {
    const r = coerce(remote);
    const physical = this.physicalNow();

    if (r.wallMs - physical > MAX_DRIFT_MS) {
      throw new HlcError(
        `remote HLC is ${r.wallMs - physical}ms ahead of local time, exceeding the ${MAX_DRIFT_MS}ms drift limit`,
      );
    }

    const previous = this.wallMs;
    const merged = Math.max(previous, r.wallMs, physical);

    if (merged === previous && merged === r.wallMs) {
      this.counter = Math.max(this.counter, r.counter) + 1;
    } else if (merged === previous) {
      this.counter += 1;
    } else if (merged === r.wallMs) {
      this.counter = r.counter + 1;
    } else {
      this.counter = 0;
    }
    this.wallMs = merged;

    if (this.counter > MAX_COUNTER) {
      this.wallMs += 1;
      this.counter = 0;
    }
    return this.state;
  }
}

// ---------------------------------------------------------------------------
// Module-level convenience clocks
// ---------------------------------------------------------------------------

const clocks = new Map<string, HlcClock>();

/** Get (creating if needed) the process-wide clock for a node id. */
export function clockFor(nodeId: string): HlcClock {
  let c = clocks.get(nodeId);
  if (!c) {
    c = new HlcClock(nodeId);
    clocks.set(nodeId, c);
  }
  return c;
}

/** Issue a new local timestamp for `nodeId`. */
export function now(nodeId: string): Hlc {
  return clockFor(nodeId).now();
}

/** Merge a remote timestamp into `nodeId`'s clock and issue a local one. */
export function receive(remote: Hlc | HlcString, nodeId: string): Hlc {
  return clockFor(nodeId).receive(remote);
}

/** Test hook — drops all cached module-level clocks. */
export function resetClocks(): void {
  clocks.clear();
}

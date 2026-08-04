/**
 * UUID v7 (RFC 9562) — time-sortable identifiers.
 *
 * Layout (128 bits):
 * ```
 *  0                   1                   2                   3
 *  0 1 2 3 4 5 6 7 8 9 0 1 2 3 4 5 6 7 8 9 0 1 2 3 4 5 6 7 8 9 0 1
 * +-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
 * |                        unix_ts_ms (48)                        |
 * +-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
 * |unix_ts_ms|  ver  |  seq (12)     |var|        rand_b (62)      |
 * +-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
 * ```
 *
 * `rand_a` is used as a monotonic sequence counter (RFC 9562 §6.2 method 1) so
 * ids generated inside the same millisecond still sort in creation order. No
 * external dependency.
 */

const HEX: string[] = [];
for (let i = 0; i < 256; i++) HEX.push(i.toString(16).padStart(2, '0'));

const MAX_SEQ = 0xfff;

let lastMs = -1;
let seq = 0;

function randomBytes(n: number): Uint8Array {
  const out = new Uint8Array(n);
  const c = globalThis.crypto;
  if (!c || typeof c.getRandomValues !== 'function') {
    throw new Error('crypto.getRandomValues is unavailable — cannot generate secure ids');
  }
  c.getRandomValues(out);
  return out;
}

/**
 * Generate a UUID v7. Strictly monotonic within a process.
 */
export function uuidv7(nowMs: number = Date.now()): string {
  let ms = nowMs;

  if (ms > lastMs) {
    lastMs = ms;
    seq = 0;
  } else {
    // Same millisecond (or the clock went backwards): keep advancing.
    ms = lastMs;
    seq += 1;
    if (seq > MAX_SEQ) {
      lastMs += 1;
      ms = lastMs;
      seq = 0;
    }
  }

  const bytes = new Uint8Array(16);
  const rand = randomBytes(10);

  // 48-bit big-endian millisecond timestamp.
  let t = BigInt(ms);
  for (let i = 5; i >= 0; i--) {
    bytes[i] = Number(t & 0xffn);
    t >>= 8n;
  }

  // Version 7 + 12-bit sequence.
  bytes[6] = 0x70 | ((seq >> 8) & 0x0f);
  bytes[7] = seq & 0xff;

  // Variant 10xxxxxx + 62 bits of randomness.
  bytes[8] = 0x80 | ((rand[0] as number) & 0x3f);
  for (let i = 9; i < 16; i++) bytes[i] = rand[i - 8] as number;

  return format(bytes);
}

function format(b: Uint8Array): string {
  const h = (i: number) => HEX[b[i] as number] as string;
  return (
    h(0) + h(1) + h(2) + h(3) +
    '-' + h(4) + h(5) +
    '-' + h(6) + h(7) +
    '-' + h(8) + h(9) +
    '-' + h(10) + h(11) + h(12) + h(13) + h(14) + h(15)
  );
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: string): boolean {
  return UUID_RE.test(value);
}

export function isUuidV7(value: string): boolean {
  return isUuid(value) && value[14] === '7' && '89abAB'.includes(value[19] as string);
}

/** Extract the embedded creation time, in milliseconds since the epoch. */
export function timestampOf(uuid: string): number {
  if (!isUuid(uuid)) throw new Error(`not a UUID: "${uuid}"`);
  const hex = uuid.replace(/-/g, '').slice(0, 12);
  return Number(BigInt(`0x${hex}`));
}

/**
 * A stable identifier for this device, used as the HLC node id. Short and
 * random; uniqueness across a single user's handful of devices is enough.
 */
export function newNodeId(): string {
  const bytes = randomBytes(8);
  let out = '';
  for (const b of bytes) out += HEX[b];
  return out;
}

/** Test hook — resets the monotonic sequence state. */
export function resetIdCounter(): void {
  lastMs = -1;
  seq = 0;
}

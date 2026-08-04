/**
 * Turn a GnuCash file's bytes into XML text — in the browser, with no server
 * and no Node-only API.
 *
 * GnuCash writes `.gnucash` / `.xac` files gzipped by default but will happily
 * write them plain, so both are handled. Decompression uses the platform
 * `DecompressionStream('gzip')`.
 */

export class DecodeError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'DecodeError';
  }
}

/** gzip member header: 0x1f 0x8b. */
export function isGzip(bytes: Uint8Array): boolean {
  return bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
}

/**
 * Inflate a gzip member using the platform streaming API.
 *
 * Deliberately built from `ReadableStream` + a reader rather than
 * `Blob.stream()` / `Response.arrayBuffer()`: those are unevenly implemented
 * outside real browsers, and this path has to work identically in the app and
 * under test.
 */
export async function gunzip(bytes: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') {
    throw new DecodeError(
      'DecompressionStream is unavailable in this environment — cannot read a gzipped GnuCash file',
    );
  }

  try {
    const source = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes);
        controller.close();
      },
    });

    const reader = source.pipeThrough(new DecompressionStream('gzip')).getReader();

    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = value as Uint8Array;
      chunks.push(chunk);
      total += chunk.byteLength;
    }

    const out = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      out.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return out;
  } catch (err) {
    throw new DecodeError('failed to gunzip the GnuCash file — is it corrupt?', { cause: err });
  }
}

/**
 * Read the `encoding="..."` pseudo-attribute from the XML declaration.
 * The declaration is ASCII by definition, so a latin1 peek at the head is safe.
 */
export function sniffEncoding(bytes: Uint8Array): string | null {
  const head = bytes.subarray(0, 256);
  let ascii = '';
  for (const b of head) ascii += String.fromCharCode(b);
  const m = /<\?xml[^>]*encoding\s*=\s*["']([\w.-]+)["']/i.exec(ascii);
  return m ? (m[1] as string).toLowerCase() : null;
}

/**
 * CP1252 differs from Latin-1 only in 0x80–0x9F, where it has printable
 * characters instead of C1 controls. Text mangled through CP1252 therefore
 * shows these characters where the original UTF-8 had those lead/continuation
 * bytes, so the reverse map is needed to get the bytes back.
 *
 * Five positions (0x81, 0x8D, 0x8F, 0x90, 0x9D) are undefined in CP1252 and are
 * absent here on purpose — a character map that guessed at them would let
 * invalid input through.
 */
const CP1252_REVERSE = new Map<string, number>([
  ['\u20AC', 0x80], ['\u201A', 0x82], ['\u0192', 0x83], ['\u201E', 0x84],
  ['\u2026', 0x85], ['\u2020', 0x86], ['\u2021', 0x87], ['\u02C6', 0x88],
  ['\u2030', 0x89], ['\u0160', 0x8a], ['\u2039', 0x8b], ['\u0152', 0x8c],
  ['\u017D', 0x8e], ['\u2018', 0x91], ['\u2019', 0x92], ['\u201C', 0x93],
  ['\u201D', 0x94], ['\u2022', 0x95], ['\u2013', 0x96], ['\u2014', 0x97],
  ['\u02DC', 0x98], ['\u2122', 0x99], ['\u0161', 0x9a], ['\u203A', 0x9b],
  ['\u0153', 0x9c], ['\u017E', 0x9e], ['\u0178', 0x9f],
]);

/** The characters a UTF-8 continuation byte (0x80–0xBF) turns into. */
const CONTINUATION_CHARS =
  '\u0080-\u00BF' +
  '\u20AC\u201A\u0192\u201E\u2026\u2020\u2021\u02C6\u2030\u0160\u2039\u0152' +
  '\u017D\u2018\u2019\u201C\u201D\u2022\u2013\u2014\u02DC\u2122\u0161\u203A' +
  '\u0153\u017E\u0178';

/**
 * Sequences that only occur when UTF-8 bytes were decoded as Latin-1/CP1252:
 * a lead byte (0xC2, 0xC3, 0xE2 → \u00C2, \u00C3, \u00E2) followed by
 * something that was a continuation byte.
 */
const MOJIBAKE_RE = new RegExp(`[\\u00C2\\u00C3\\u00E2][${CONTINUATION_CHARS}]`, 'g');

function mojibakeScore(text: string): number {
  return (text.match(MOJIBAKE_RE) ?? []).length;
}

/**
 * Undo one round of Latin-1/CP1252 mis-decoding of UTF-8 text.
 *
 * `Dépenses` is the signature: the UTF-8 bytes `C3 A9` for `é` were read as two
 * Latin-1 characters and re-encoded. Reversing it means mapping each character
 * back to a byte and decoding the result as UTF-8.
 *
 * Returns the input unchanged when it shows no sign of double encoding or when
 * the reversal does not produce valid UTF-8 — a file that is already correct
 * must never be corrupted by the repair.
 */
export function repairMojibake(text: string): string {
  const before = mojibakeScore(text);
  if (before === 0) return text;

  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) {
    const ch = text[i] as string;
    const code = ch.charCodeAt(0);
    if (code < 0x100) {
      bytes[i] = code;
      continue;
    }
    const mapped = CP1252_REVERSE.get(ch);
    if (mapped === undefined) return text; // Not a pure single-byte round-trip.
    bytes[i] = mapped;
  }

  let candidate: string;
  try {
    candidate = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return text; // Not valid UTF-8 underneath; leave it alone.
  }

  return mojibakeScore(candidate) < before ? candidate : text;
}

/**
 * Decode XML bytes to text, honouring the declared encoding and repairing
 * double-encoded text if any is present.
 */
export function decodeXmlText(bytes: Uint8Array): string {
  const declared = sniffEncoding(bytes);
  const labels = [declared, 'utf-8'].filter((v): v is string => Boolean(v));

  let text: string | null = null;
  for (const label of labels) {
    try {
      text = new TextDecoder(label, { fatal: true }).decode(bytes as AllowSharedBufferSource);
      break;
    } catch {
      // Try the next candidate.
    }
  }

  // Nothing decoded cleanly: fall back to a lossy UTF-8 read rather than fail,
  // then let the repair pass have a go.
  if (text === null) {
    text = new TextDecoder('utf-8').decode(bytes as AllowSharedBufferSource);
  }

  return repairMojibake(text.replace(/^\uFEFF/, ''));
}

export type GnuCashSource = ArrayBuffer | Uint8Array | Blob;

async function toBytes(source: GnuCashSource): Promise<Uint8Array> {
  // `instanceof` is unreliable across realms (a File from an iframe, a typed
  // array from another context), so shape checks come first.
  if (ArrayBuffer.isView(source)) {
    const view = source as ArrayBufferView;
    return new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
  }
  if (source instanceof ArrayBuffer) return new Uint8Array(source);
  if (typeof (source as Blob).arrayBuffer === 'function') {
    return new Uint8Array(await (source as Blob).arrayBuffer());
  }
  throw new DecodeError('unsupported GnuCash source — expected a File, Blob, ArrayBuffer or Uint8Array');
}

export interface ReadResult {
  xml: string;
  gzipped: boolean;
  /** Size of the file on disk, before decompression. */
  bytes: number;
}

/**
 * Read a `.gnucash` / `.xac` file — gzipped or plain — into XML text.
 */
export async function readGnuCashFile(source: GnuCashSource): Promise<ReadResult> {
  const raw = await toBytes(source);
  const gzipped = isGzip(raw);
  const xmlBytes = gzipped ? await gunzip(raw) : raw;
  return { xml: decodeXmlText(xmlBytes), gzipped, bytes: raw.byteLength };
}

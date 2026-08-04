/**
 * OFX / QFX import — both the SGML and the XML dialect.
 *
 * OFX 1.x is SGML: tags are not closed, and a value is whatever follows the tag
 * up to the next `<`. OFX 2.x is well-formed XML with closing tags. Banks emit
 * both, sometimes with an XML declaration on top of SGML content, so the reader
 * here is one tolerant scanner that accepts either rather than two parsers and
 * a guess about which to run.
 *
 * **`FITID` is the point of this format.** It is the bank's own identifier for
 * the entry, stable across downloads, which makes duplicate detection exact
 * instead of heuristic — the one place in the whole importer where "is this the
 * same transaction?" has a real answer rather than a good guess.
 */

import { parseImportDate } from './dates';
import { parseAmount, type DecimalStyle } from './numbers';
import {
  emptyParsedImport,
  type ImportedTransaction,
  type ParsedImport,
} from './types';

export interface OfxOptions {
  fraction: number;
  /** Used when the file states no `CURDEF`. */
  defaultCurrency: string;
  decimal?: DecimalStyle;
}

/** A node in the tolerant tag tree. Leaves carry text, branches carry children. */
export interface OfxNode {
  tag: string;
  text: string;
  children: OfxNode[];
}

/**
 * Tags that are containers in OFX even when a bank forgets to close them.
 *
 * SGML OFX has no way to tell a container from a leaf syntactically: both are
 * written `<TAG>`. The spec's aggregate names are the only reliable signal, so
 * the reader keeps this list and treats everything else as a leaf. An unknown
 * container simply flattens rather than derailing the parse.
 */
const AGGREGATES = new Set([
  'OFX', 'SIGNONMSGSRSV1', 'SONRS', 'STATUS', 'FI',
  'BANKMSGSRSV1', 'STMTTRNRS', 'STMTRS', 'BANKACCTFROM', 'BANKTRANLIST',
  'CREDITCARDMSGSRSV1', 'CCSTMTTRNRS', 'CCSTMTRS', 'CCACCTFROM',
  'INVSTMTMSGSRSV1', 'INVSTMTTRNRS', 'INVSTMTRS', 'INVACCTFROM', 'INVTRANLIST',
  'STMTTRN', 'LEDGERBAL', 'AVAILBAL', 'PAYEE', 'ORIGCURRENCY', 'CURRENCY',
]);

/**
 * Read OFX text into a tree.
 *
 * Handles: the `OFXHEADER:100` preamble, XML declarations, self-closing tags,
 * closing tags in either dialect, and entity references.
 */
export function parseOfxTree(text: string): OfxNode {
  // Everything before the first `<OFX` (or `<?xml`) is the header block, which
  // is key:value lines in 1.x and an XML PI in 2.x. Neither is markup.
  const start = text.search(/<OFX[\s>]/i);
  const body = start >= 0 ? text.slice(start) : text;

  const root: OfxNode = { tag: '#root', text: '', children: [] };
  const stack: OfxNode[] = [root];
  /**
   * Where loose text goes.
   *
   * In SGML OFX a leaf's value is the text *after* its opening tag, with no
   * close of its own, so the target is the leaf until the next tag appears. In
   * XML the value sits between the open and close of the same leaf, which is
   * the same rule. Tracking it separately from the stack is what lets one
   * scanner read both without deciding which dialect it is in.
   */
  let textTarget: OfxNode = root;

  const tagRe = /<\s*(\/?)\s*([A-Za-z0-9_.:-]+)([^>]*)>/g;
  let match: RegExpExecArray | null;
  let cursor = 0;

  while ((match = tagRe.exec(body)) !== null) {
    const closing = match[1] === '/';
    const tag = (match[2] ?? '').toUpperCase();
    const attributes = match[3] ?? '';
    const selfClosing = attributes.trimEnd().endsWith('/');

    const between = body.slice(cursor, match.index);
    cursor = tagRe.lastIndex;
    if (between.trim() !== '') textTarget.text += between;

    if (closing) {
      // Pop to the matching tag. A stray close for something never opened —
      // which is every leaf's close in the XML dialect — is ignored rather than
      // unwinding the whole document.
      const at = findLast(stack, (n) => n.tag === tag);
      if (at > 0) stack.length = at;
      textTarget = stack[stack.length - 1] as OfxNode;
      continue;
    }

    const node: OfxNode = { tag, text: '', children: [] };
    const parent = stack[stack.length - 1];
    if (parent) parent.children.push(node);

    if (selfClosing) {
      textTarget = parent as OfxNode;
    } else if (AGGREGATES.has(tag)) {
      stack.push(node);
      textTarget = node;
    } else {
      textTarget = node;
    }
  }

  const tail = body.slice(cursor);
  if (tail.trim() !== '') textTarget.text += tail;

  decodeAll(root);
  return root;
}

function findLast(stack: readonly OfxNode[], predicate: (n: OfxNode) => boolean): number {
  for (let i = stack.length - 1; i >= 0; i--) {
    if (predicate(stack[i] as OfxNode)) return i;
  }
  return -1;
}

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

function decodeEntities(value: string): string {
  return value.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (whole, body: string) => {
    if (body.startsWith('#x') || body.startsWith('#X')) {
      const code = Number.parseInt(body.slice(2), 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
    }
    if (body.startsWith('#')) {
      const code = Number.parseInt(body.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[body.toLowerCase()] ?? whole;
  });
}

function decodeAll(node: OfxNode): void {
  node.text = decodeEntities(node.text).trim();
  for (const child of node.children) decodeAll(child);
}

/** First descendant with this tag, depth-first. */
export function findNode(node: OfxNode, tag: string): OfxNode | null {
  for (const child of node.children) {
    if (child.tag === tag) return child;
    const found = findNode(child, tag);
    if (found) return found;
  }
  return null;
}

/** Every descendant with this tag, in document order. */
export function findNodes(node: OfxNode, tag: string): OfxNode[] {
  const out: OfxNode[] = [];
  const walk = (current: OfxNode): void => {
    for (const child of current.children) {
      if (child.tag === tag) out.push(child);
      walk(child);
    }
  };
  walk(node);
  return out;
}

function textOf(node: OfxNode | null, tag: string): string | null {
  if (!node) return null;
  const found = findNode(node, tag);
  const value = found?.text.trim() ?? '';
  return value === '' ? null : value;
}

/**
 * Parse an OFX/QFX statement.
 *
 * Bank, credit-card and investment statement blocks are all read; a file with
 * several accounts in it yields all of their transactions, and the account hint
 * names the first, because the importer writes into one account at a time.
 */
export function parseOfx(text: string, options: OfxOptions): ParsedImport {
  const out = emptyParsedImport('ofx');
  const root = parseOfxTree(text);

  const statement =
    findNode(root, 'STMTRS') ?? findNode(root, 'CCSTMTRS') ?? findNode(root, 'INVSTMTRS');
  if (!statement) {
    out.warnings.push('no statement block (STMTRS / CCSTMTRS) found in this file');
  }

  const currency = textOf(statement, 'CURDEF') ?? textOf(root, 'CURDEF');
  out.currency = currency ?? options.defaultCurrency;

  const acctFrom =
    findNode(root, 'BANKACCTFROM') ?? findNode(root, 'CCACCTFROM') ?? findNode(root, 'INVACCTFROM');
  if (acctFrom) {
    out.account = {
      id: textOf(acctFrom, 'ACCTID'),
      name: textOf(acctFrom, 'ACCTID'),
      type: textOf(acctFrom, 'ACCTTYPE'),
      currency: out.currency,
    };
  }

  const entries = findNodes(root, 'STMTTRN');
  if (entries.length === 0 && statement) {
    out.warnings.push('the statement contains no STMTTRN entries');
  }

  entries.forEach((entry, i) => {
    const index = i + 1;
    try {
      out.transactions.push(convert(entry, index, out.currency ?? options.defaultCurrency, options));
    } catch (err) {
      out.errors.push({
        index,
        raw: summarise(entry),
        message: err instanceof Error ? err.message : String(err),
      });
    }
  });

  return out;
}

function summarise(entry: OfxNode): string {
  return entry.children
    .filter((c) => c.text !== '')
    .map((c) => `${c.tag}=${c.text}`)
    .join(' ');
}

function convert(
  entry: OfxNode,
  index: number,
  currency: string,
  options: OfxOptions,
): ImportedTransaction {
  const posted = textOf(entry, 'DTPOSTED') ?? textOf(entry, 'DTUSER') ?? textOf(entry, 'DTAVAIL');
  if (posted === null) throw new Error('the entry has no DTPOSTED');
  const date = parseImportDate(posted, 'YYYYMMDD');
  if (date === null) throw new Error(`"${posted}" is not an OFX timestamp`);

  const amountText = textOf(entry, 'TRNAMT');
  if (amountText === null) throw new Error('the entry has no TRNAMT');
  // OFX states amounts with a dot, but a handful of European banks emit a
  // comma; `auto` reads both and the commodity's precision settles the rest.
  const amount = parseAmount(amountText, options.fraction, options.decimal ?? 'auto');

  const payeeNode = findNode(entry, 'PAYEE');
  const payee = textOf(payeeNode, 'NAME') ?? textOf(entry, 'NAME');
  const memo = textOf(entry, 'MEMO');
  const type = textOf(entry, 'TRNTYPE');

  const warnings: string[] = [];
  const fitid = textOf(entry, 'FITID');
  if (fitid === null) {
    warnings.push('no FITID — this entry falls back to date/amount matching for duplicates');
  }

  return {
    index,
    date,
    description: payee ?? memo ?? type ?? '(no description)',
    amount_minor: amount,
    currency: textOf(entry, 'CURSYM') ?? currency,
    payee: payee ?? null,
    memo: memo ?? null,
    category: null,
    external_id: fitid,
    num: textOf(entry, 'CHECKNUM') ?? textOf(entry, 'REFNUM'),
    // OFX carries no reconcile state; an entry on a downloaded statement has
    // cleared the bank, which is exactly what `c` means.
    cleared: true,
    splits: [],
    warnings,
  };
}

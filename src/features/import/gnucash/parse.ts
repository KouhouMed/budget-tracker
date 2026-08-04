/**
 * GnuCash XML → plain typed records.
 *
 * Uses the platform `DOMParser`; nothing here is Node-specific. Amounts stay as
 * their original `"num/denom"` strings — conversion to minor units happens in
 * the mapping step, where the commodity fraction is known and exactness can be
 * asserted.
 */

export class ParseError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'ParseError';
  }
}

const NS = {
  gnc: 'http://www.gnucash.org/XML/gnc',
  act: 'http://www.gnucash.org/XML/act',
  book: 'http://www.gnucash.org/XML/book',
  cmdty: 'http://www.gnucash.org/XML/cmdty',
  price: 'http://www.gnucash.org/XML/price',
  slot: 'http://www.gnucash.org/XML/slot',
  split: 'http://www.gnucash.org/XML/split',
  trn: 'http://www.gnucash.org/XML/trn',
  ts: 'http://www.gnucash.org/XML/ts',
} as const;

type Prefix = keyof typeof NS;

/**
 * Match by namespace when the parser is namespace-aware, and fall back to the
 * qualified name when it is not. Some XML parsers in the wild leave
 * `namespaceURI` null; a GnuCash reader that only worked in one of them would
 * be a support problem.
 */
function matches(el: Element, prefix: Prefix, local: string): boolean {
  if (el.namespaceURI === NS[prefix]) return el.localName === local;
  return el.nodeName === `${prefix}:${local}`;
}

/** Direct children with the given qualified name (not descendants). */
function childrenNamed(parent: Element, prefix: Prefix, local: string): Element[] {
  const out: Element[] = [];
  for (const child of Array.from(parent.children)) {
    if (matches(child, prefix, local)) out.push(child);
  }
  return out;
}

function childNamed(parent: Element, prefix: Prefix, local: string): Element | null {
  for (const child of Array.from(parent.children)) {
    if (matches(child, prefix, local)) return child;
  }
  return null;
}

function childText(parent: Element, prefix: Prefix, local: string): string | null {
  const el = childNamed(parent, prefix, local);
  if (!el) return null;
  const text = el.textContent;
  return text === null ? null : text.trim();
}

function descendantsNamed(root: Document | Element, prefix: Prefix, local: string): Element[] {
  const byNs = root.getElementsByTagNameNS(NS[prefix], local);
  if (byNs.length > 0) return Array.from(byNs);
  return Array.from(root.getElementsByTagName(`${prefix}:${local}`));
}

// ---------------------------------------------------------------------------
// Slots
// ---------------------------------------------------------------------------

/** A GnuCash slot value, flattened to what this importer needs. */
export type SlotValue = string | SlotFrame;

/** A nested `frame` slot. An interface, because a type alias cannot self-reference. */
export interface SlotFrame {
  [key: string]: SlotValue;
}

function isUnprefixed(el: Element, name: string): boolean {
  return el.nodeName === name || el.localName === name;
}

/**
 * Read a `<*:slots>` (or a nested `frame` value) into a plain object.
 *
 * The `<slot>` wrapper elements are unprefixed in the GnuCash schema while
 * `<slot:key>` and `<slot:value>` are not, hence the mixed matching.
 */
function readSlots(container: Element | null): Record<string, SlotValue> {
  const out: Record<string, SlotValue> = {};
  if (!container) return out;

  for (const slot of Array.from(container.children)) {
    if (!isUnprefixed(slot, 'slot')) continue;

    const key = Array.from(slot.children).find(
      (c) => c.nodeName === 'slot:key' || c.localName === 'key',
    );
    const value = Array.from(slot.children).find(
      (c) => c.nodeName === 'slot:value' || c.localName === 'value',
    );
    if (!key || !value) continue;

    const name = (key.textContent ?? '').trim();
    if (!name) continue;

    const type = value.getAttribute('type');
    if (type === 'frame') {
      out[name] = readSlots(value);
    } else if (type === 'gdate') {
      const gdate = Array.from(value.children).find((c) => isUnprefixed(c, 'gdate'));
      out[name] = (gdate?.textContent ?? '').trim();
    } else {
      out[name] = (value.textContent ?? '').trim();
    }
  }
  return out;
}

function slotString(slots: Record<string, SlotValue>, key: string): string | null {
  const v = slots[key];
  return typeof v === 'string' && v !== '' ? v : null;
}

function slotBool(slots: Record<string, SlotValue>, key: string): boolean {
  return slotString(slots, key) === 'true';
}

// ---------------------------------------------------------------------------
// Dates
// ---------------------------------------------------------------------------

const GNC_TS_RE = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})(?:\s*([+-]\d{2}):?(\d{2}))?/;

/** `"2025-03-24 10:59:00 +0000"` → `"2025-03-24T10:59:00.000Z"`. */
export function parseGncTimestamp(raw: string): string | null {
  const m = GNC_TS_RE.exec(raw.trim());
  if (!m) return null;
  const [, y, mo, d, h, mi, s, tzh, tzm] = m as unknown as string[];
  const offset = tzh === undefined ? '+00:00' : `${tzh}:${tzm ?? '00'}`;
  const ms = Date.parse(`${y}-${mo}-${d}T${h}:${mi}:${s}${offset}`);
  return Number.isNaN(ms) ? null : new Date(ms).toISOString();
}

/** The calendar date portion, in the file's own local terms. */
export function parseGncDate(raw: string): string | null {
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(raw.trim());
  return m ? (m[1] as string) : null;
}

// ---------------------------------------------------------------------------
// Record shapes
// ---------------------------------------------------------------------------

export interface GncCommodity {
  space: string;
  id: string;
  name: string | null;
  fraction: number | null;
  quoteSource: string | null;
}

export interface GncPrice {
  id: string;
  commoditySpace: string;
  commodityId: string;
  currencySpace: string;
  currencyId: string;
  /** `YYYY-MM-DD`; the schema stores prices per day. */
  date: string;
  /**
   * Full instant. GnuCash records several quotes on one day, so this is what
   * decides which of them is the day's rate.
   */
  dateTime: string;
  source: string | null;
  type: string | null;
  /** `"3125/294"` — kept exact. */
  value: string;
}

export interface GncAccount {
  id: string;
  name: string;
  type: string;
  commoditySpace: string;
  commodityId: string | null;
  commodityScu: number | null;
  description: string | null;
  code: string | null;
  notes: string | null;
  parentId: string | null;
  placeholder: boolean;
  hidden: boolean;
  color: string | null;
}

export interface GncSplit {
  id: string;
  memo: string | null;
  action: string | null;
  reconciledState: string | null;
  reconcileDate: string | null;
  /** `"-1591/100"` — kept exact. */
  value: string;
  quantity: string;
  accountId: string;
}

export interface GncTransaction {
  id: string;
  currencySpace: string;
  currencyId: string;
  /** `YYYY-MM-DD` — the economic date. */
  datePosted: string;
  dateEntered: string;
  description: string;
  num: string | null;
  notes: string | null;
  splits: GncSplit[];
}

export interface GncBook {
  bookId: string | null;
  commodities: GncCommodity[];
  prices: GncPrice[];
  accounts: GncAccount[];
  transactions: GncTransaction[];
  /** `gnc:count-data` values, used to sanity-check the parse. */
  declaredCounts: Record<string, number>;
  warnings: string[];
}

// ---------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------

function requireText(el: Element, prefix: Prefix, local: string, what: string): string {
  const value = childText(el, prefix, local);
  if (value === null || value === '') {
    throw new ParseError(`GnuCash ${what} is missing <${prefix}:${local}>`);
  }
  return value;
}

function parseCommodityRef(
  el: Element | null,
): { space: string; id: string | null } {
  if (!el) return { space: '', id: null };
  return {
    space: childText(el, 'cmdty', 'space') ?? '',
    id: childText(el, 'cmdty', 'id'),
  };
}

function parseCommodity(el: Element): GncCommodity {
  const fractionText = childText(el, 'cmdty', 'fraction');
  return {
    space: childText(el, 'cmdty', 'space') ?? '',
    id: requireText(el, 'cmdty', 'id', 'commodity'),
    name: childText(el, 'cmdty', 'name'),
    fraction: fractionText === null ? null : Number(fractionText),
    quoteSource: childText(el, 'cmdty', 'quote_source'),
  };
}

function parsePrice(el: Element): GncPrice | null {
  const commodity = parseCommodityRef(childNamed(el, 'price', 'commodity'));
  const currency = parseCommodityRef(childNamed(el, 'price', 'currency'));
  const timeEl = childNamed(el, 'price', 'time');
  const rawDate = timeEl ? childText(timeEl, 'ts', 'date') : null;
  const date = rawDate ? parseGncDate(rawDate) : null;
  const value = childText(el, 'price', 'value');

  if (!commodity.id || !currency.id || !date || !value) return null;

  return {
    id: childText(el, 'price', 'id') ?? '',
    commoditySpace: commodity.space,
    commodityId: commodity.id,
    currencySpace: currency.space,
    currencyId: currency.id,
    date,
    dateTime: (rawDate ? parseGncTimestamp(rawDate) : null) ?? `${date}T00:00:00.000Z`,
    source: childText(el, 'price', 'source'),
    type: childText(el, 'price', 'type'),
    value,
  };
}

function parseAccount(el: Element): GncAccount {
  const commodity = parseCommodityRef(childNamed(el, 'act', 'commodity'));
  const slots = readSlots(childNamed(el, 'act', 'slots'));
  const scuText = childText(el, 'act', 'commodity-scu');

  return {
    id: requireText(el, 'act', 'id', 'account'),
    name: childText(el, 'act', 'name') ?? '',
    type: childText(el, 'act', 'type') ?? 'ASSET',
    commoditySpace: commodity.space,
    commodityId: commodity.id,
    commodityScu: scuText === null ? null : Number(scuText),
    description: childText(el, 'act', 'description'),
    code: childText(el, 'act', 'code'),
    notes: slotString(slots, 'notes'),
    parentId: childText(el, 'act', 'parent'),
    placeholder: slotBool(slots, 'placeholder'),
    hidden: slotBool(slots, 'hidden'),
    color: slotString(slots, 'color'),
  };
}

function parseSplit(el: Element): GncSplit | null {
  const accountId = childText(el, 'split', 'account');
  const value = childText(el, 'split', 'value');
  const quantity = childText(el, 'split', 'quantity');
  if (!accountId || !value) return null;

  return {
    id: childText(el, 'split', 'id') ?? '',
    memo: childText(el, 'split', 'memo'),
    action: childText(el, 'split', 'action'),
    reconciledState: childText(el, 'split', 'reconciled-state'),
    reconcileDate: (() => {
      const dateEl = childNamed(el, 'split', 'reconcile-date');
      const raw = dateEl ? childText(dateEl, 'ts', 'date') : null;
      return raw ? parseGncDate(raw) : null;
    })(),
    value,
    quantity: quantity ?? value,
    accountId,
  };
}

function parseTransaction(el: Element): GncTransaction | null {
  const currency = parseCommodityRef(childNamed(el, 'trn', 'currency'));
  if (!currency.id) return null;

  const slots = readSlots(childNamed(el, 'trn', 'slots'));

  const postedEl = childNamed(el, 'trn', 'date-posted');
  const enteredEl = childNamed(el, 'trn', 'date-entered');
  const postedRaw = postedEl ? childText(postedEl, 'ts', 'date') : null;
  const enteredRaw = enteredEl ? childText(enteredEl, 'ts', 'date') : null;

  // GnuCash 3+ writes the authoritative calendar date in a `date-posted` gdate
  // slot; the timestamp is a legacy representation with a spurious time-of-day.
  const datePosted =
    slotString(slots, 'date-posted') ?? (postedRaw ? parseGncDate(postedRaw) : null);
  if (!datePosted) return null;

  const splitsEl = childNamed(el, 'trn', 'splits');
  const splits = splitsEl
    ? childrenNamed(splitsEl, 'trn', 'split')
        .map(parseSplit)
        .filter((s): s is GncSplit => s !== null)
    : [];

  return {
    id: requireText(el, 'trn', 'id', 'transaction'),
    currencySpace: currency.space,
    currencyId: currency.id,
    datePosted,
    dateEntered:
      (enteredRaw ? parseGncTimestamp(enteredRaw) : null) ?? `${datePosted}T00:00:00.000Z`,
    description: childText(el, 'trn', 'description') ?? '',
    num: childText(el, 'trn', 'num'),
    notes: slotString(slots, 'notes'),
    splits,
  };
}

function createDomParser(): DOMParser {
  if (typeof DOMParser === 'undefined') {
    throw new ParseError('DOMParser is unavailable in this environment');
  }
  return new DOMParser();
}

/**
 * Parse a GnuCash XML document.
 *
 * Template transactions and the `template` commodity space are skipped —
 * they are scheduled-transaction scaffolding, not ledger data.
 */
export function parseGnuCashXml(xml: string): GncBook {
  const doc = createDomParser().parseFromString(xml, 'application/xml');

  const error = doc.getElementsByTagName('parsererror')[0];
  if (error) {
    throw new ParseError(`GnuCash XML is not well-formed: ${error.textContent?.trim() ?? ''}`);
  }
  if (doc.documentElement === null || doc.documentElement.nodeName !== 'gnc-v2') {
    throw new ParseError(
      `not a GnuCash XML file (root element is <${doc.documentElement?.nodeName ?? '?'}>)`,
    );
  }

  const warnings: string[] = [];

  const declaredCounts: Record<string, number> = {};
  for (const el of descendantsNamed(doc, 'gnc', 'count-data')) {
    const type = el.getAttribute('cd:type') ?? el.getAttribute('type');
    const value = Number((el.textContent ?? '').trim());
    if (type && Number.isFinite(value)) declaredCounts[type] = value;
  }

  const commodities = descendantsNamed(doc, 'gnc', 'commodity')
    .map(parseCommodity)
    .filter((c) => c.space !== 'template');

  const prices: GncPrice[] = [];
  for (const pricedb of descendantsNamed(doc, 'gnc', 'pricedb')) {
    for (const priceEl of Array.from(pricedb.children)) {
      if (!isUnprefixed(priceEl, 'price')) continue;
      const parsed = parsePrice(priceEl);
      if (parsed) prices.push(parsed);
      else warnings.push('skipped a price with a missing commodity, date or value');
    }
  }

  const accounts = descendantsNamed(doc, 'gnc', 'account')
    .map(parseAccount)
    .filter((a) => a.commoditySpace !== 'template');

  // Template transactions live under <gnc:template-transactions>; excluding
  // that subtree keeps scheduled-transaction scaffolding out of the ledger.
  const templateRoots = descendantsNamed(doc, 'gnc', 'template-transactions');
  const isTemplate = (el: Element): boolean =>
    templateRoots.some((root) => root.contains(el));

  const transactions: GncTransaction[] = [];
  for (const el of descendantsNamed(doc, 'gnc', 'transaction')) {
    if (isTemplate(el)) continue;
    const parsed = parseTransaction(el);
    if (!parsed) {
      warnings.push('skipped a transaction with no currency or posting date');
      continue;
    }
    if (parsed.currencySpace === 'template') continue;
    transactions.push(parsed);
  }

  const bookIdEl = descendantsNamed(doc, 'book', 'id')[0];

  return {
    bookId: bookIdEl ? (bookIdEl.textContent ?? '').trim() : null,
    commodities,
    prices,
    accounts,
    transactions,
    declaredCounts,
    warnings,
  };
}

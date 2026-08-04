/**
 * The one filter model.
 *
 * The register, every report and every export read the same structure, so a
 * view the user narrowed down in one place means exactly the same thing in the
 * next. There is no second filter type anywhere.
 *
 * Three properties this module exists to guarantee:
 *
 * 1. **Pure.** No `Date`, no `new Date()`, no Dexie, no React. Date presets
 *    resolve against a `today` the caller passes in — a report that silently
 *    depended on the wall clock could not be tested, and would change under the
 *    user at midnight.
 * 2. **Serializable.** Every filter round-trips through a URL query string, so
 *    a filtered view is a link and survives a reload.
 * 3. **Total.** `matches` answers for one row; nothing else decides what a
 *    filter means.
 */

import { addMonths, inDateRange, monthOf, monthStart, type MonthKey } from './dates';
import type { IsoDate, Minor, ReconcileState } from './types';

// ---------------------------------------------------------------------------
// Dates
// ---------------------------------------------------------------------------

export const DATE_PRESETS = [
  'all',
  'this-month',
  'last-month',
  'this-quarter',
  'last-quarter',
  'ytd',
  'last-12-months',
  'custom',
] as const;
export type DatePreset = (typeof DATE_PRESETS)[number];

export const DATE_PRESET_LABELS: Record<DatePreset, string> = {
  all: 'All time',
  'this-month': 'This month',
  'last-month': 'Last month',
  'this-quarter': 'This quarter',
  'last-quarter': 'Last quarter',
  ytd: 'Year to date',
  'last-12-months': 'Last 12 months',
  custom: 'Custom range',
};

export interface DateFilter {
  preset: DatePreset;
  /** Only read when `preset === 'custom'`. */
  from: IsoDate | null;
  to: IsoDate | null;
}

/** A resolved, inclusive window. `null` on a side means open-ended. */
export interface DateRange {
  from: IsoDate | null;
  to: IsoDate | null;
}

function quarterStart(date: IsoDate): MonthKey {
  const year = date.slice(0, 4);
  const month = Number(date.slice(5, 7));
  const first = Math.floor((month - 1) / 3) * 3 + 1;
  return `${year}-${String(first).padStart(2, '0')}`;
}

/** Last day of the month a `YYYY-MM` bucket names. Leap years included. */
function endOfMonth(month: MonthKey): IsoDate {
  const year = Number(month.slice(0, 4));
  const m = Number(month.slice(5, 7));
  const days = new Date(Date.UTC(year, m, 0)).getUTCDate();
  return `${month}-${String(days).padStart(2, '0')}`;
}

/**
 * Turn a preset into real dates, relative to the `today` the caller supplies.
 *
 * `today` is a parameter and not a default, deliberately: a pure function that
 * reads the clock is not pure, and every report in this app is tested against
 * fixed dates.
 */
export function resolveDateRange(filter: DateFilter, today: IsoDate): DateRange {
  const month = monthOf(today);

  switch (filter.preset) {
    case 'all':
      return { from: null, to: null };

    case 'this-month':
      return { from: monthStart(month), to: endOfMonth(month) };

    case 'last-month': {
      const previous = addMonths(month, -1);
      return { from: monthStart(previous), to: endOfMonth(previous) };
    }

    case 'this-quarter': {
      const start = quarterStart(today);
      return { from: monthStart(start), to: endOfMonth(addMonths(start, 2)) };
    }

    case 'last-quarter': {
      const start = addMonths(quarterStart(today), -3);
      return { from: monthStart(start), to: endOfMonth(addMonths(start, 2)) };
    }

    case 'ytd':
      return { from: `${today.slice(0, 4)}-01-01`, to: today };

    case 'last-12-months':
      // Twelve whole months ending with the current one, so a chart has twelve
      // equal bars rather than eleven and a stub.
      return { from: monthStart(addMonths(month, -11)), to: endOfMonth(month) };

    case 'custom':
      return { from: filter.from, to: filter.to };
  }
}

// ---------------------------------------------------------------------------
// The filter
// ---------------------------------------------------------------------------

export const AMOUNT_OPS = ['any', 'gt', 'lt', 'between'] as const;
export type AmountOp = (typeof AMOUNT_OPS)[number];

export const AMOUNT_SIGNS = ['any', 'positive', 'negative'] as const;
export type AmountSign = (typeof AMOUNT_SIGNS)[number];

export interface AmountFilter {
  op: AmountOp;
  /** Major-unit values as typed, converted to minor by the caller. */
  min: Minor | null;
  max: Minor | null;
  sign: AmountSign;
}

export const TEXT_FIELDS = ['description', 'memo', 'payee'] as const;
export type TextField = (typeof TEXT_FIELDS)[number];

export const TEXT_MODES = ['contains', 'regex'] as const;
export type TextMode = (typeof TEXT_MODES)[number];

export interface TextFilter {
  query: string;
  mode: TextMode;
  /** Which fields the query is tested against. Empty means all of them. */
  fields: TextField[];
}

export const TAG_MODES = ['any', 'all', 'none'] as const;
export type TagMode = (typeof TAG_MODES)[number];

export interface TagFilter {
  mode: TagMode;
  tags: string[];
}

export interface AccountSelection {
  ids: string[];
  /** Match the selected accounts' descendants too. */
  includeChildren: boolean;
}

export const SPLIT_COUNTS = ['any', 'simple', 'multi'] as const;
/** `simple` is a two-split transaction; `multi` is three or more. */
export type SplitCountFilter = (typeof SPLIT_COUNTS)[number];

export interface Filter {
  date: DateFilter;
  /** Asset/liability side. */
  accounts: AccountSelection;
  /** Income/expense side. Separate because reports scope them separately. */
  categories: AccountSelection;
  amount: AmountFilter;
  text: TextFilter;
  tags: TagFilter;
  /** Transaction currencies to keep. Empty means every currency. */
  currencies: string[];
  /** Reconcile states to keep. Empty means every state. */
  reconcile: ReconcileState[];
  splitCount: SplitCountFilter;
}

export const EMPTY_FILTER: Filter = {
  date: { preset: 'all', from: null, to: null },
  accounts: { ids: [], includeChildren: true },
  categories: { ids: [], includeChildren: true },
  amount: { op: 'any', min: null, max: null, sign: 'any' },
  text: { query: '', mode: 'contains', fields: [] },
  tags: { mode: 'any', tags: [] },
  currencies: [],
  reconcile: [],
  splitCount: 'any',
};

/** A filter with every field at its default — nothing is being narrowed. */
export function isEmptyFilter(filter: Filter): boolean {
  return (
    filter.date.preset === 'all' &&
    filter.accounts.ids.length === 0 &&
    filter.categories.ids.length === 0 &&
    filter.amount.op === 'any' &&
    filter.amount.sign === 'any' &&
    filter.text.query.trim() === '' &&
    filter.tags.tags.length === 0 &&
    filter.currencies.length === 0 &&
    filter.reconcile.length === 0 &&
    filter.splitCount === 'any'
  );
}

/** Deep copy, so a caller editing one field cannot mutate a shared default. */
export function cloneFilter(filter: Filter): Filter {
  return {
    date: { ...filter.date },
    accounts: { ...filter.accounts, ids: [...filter.accounts.ids] },
    categories: { ...filter.categories, ids: [...filter.categories.ids] },
    amount: { ...filter.amount },
    text: { ...filter.text, fields: [...filter.text.fields] },
    tags: { ...filter.tags, tags: [...filter.tags.tags] },
    currencies: [...filter.currencies],
    reconcile: [...filter.reconcile],
    splitCount: filter.splitCount,
  };
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

export interface FilterValidation {
  /** Human messages, one per problem. Empty when the filter is usable. */
  messages: string[];
  valid: boolean;
}

/**
 * Check the filter without throwing.
 *
 * An invalid regex is a typo in progress, not an exception: the user is halfway
 * through typing `(foo`. It is reported as a message and the text clause is
 * simply not applied, so the screen never blanks out mid-keystroke.
 */
export function validateFilter(filter: Filter): FilterValidation {
  const messages: string[] = [];

  if (filter.text.mode === 'regex' && filter.text.query.trim() !== '') {
    if (compileRegex(filter.text.query) === null) {
      messages.push(`"${filter.text.query}" is not a valid regular expression`);
    }
  }

  if (filter.date.preset === 'custom') {
    const { from, to } = filter.date;
    if (from && to && from > to) messages.push('The date range starts after it ends');
  }

  if (filter.amount.op === 'between') {
    const { min, max } = filter.amount;
    if (min !== null && max !== null && min > max) {
      messages.push('The amount range starts above where it ends');
    }
  }

  return { messages, valid: messages.length === 0 };
}

/** Compile a user-supplied pattern, or `null` if it does not compile. */
export function compileRegex(pattern: string): RegExp | null {
  try {
    return new RegExp(pattern, 'i');
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Matching
// ---------------------------------------------------------------------------

/** The shape any row must present to be filtered. */
export interface FilterableRow {
  date: IsoDate;
  description: string;
  memo: string | null;
  payee: string | null;
  currency: string;
  tags: readonly string[];
  reconcile_state: ReconcileState;
  split_count: number;
  /**
   * The magnitude the amount filter tests, in whatever commodity the row is
   * stated in. Sign is meaningful: the sign filter reads it.
   */
  amount_minor: Minor;
  /** Every account the row touches, ids only. */
  account_ids: readonly string[];
}

/**
 * The parts of a filter that cost something to derive, computed once for a
 * whole pass instead of per row.
 *
 * Building this per row would turn a 1,875-row filter into 1,875 regex
 * compilations and 1,875 subtree expansions.
 */
export interface CompiledFilter {
  filter: Filter;
  range: DateRange;
  regex: RegExp | null;
  needle: string;
  /** Selected accounts, expanded through `includeChildren`. Null means "any". */
  accountIds: ReadonlySet<string> | null;
  currencies: ReadonlySet<string> | null;
  reconcile: ReadonlySet<ReconcileState> | null;
  validation: FilterValidation;
}

export interface CompileOptions {
  /** Resolves a preset. Required — the pure layer never reads the clock. */
  today: IsoDate;
  /** Expands an account id to itself plus its descendants. */
  expandAccount?: (id: string) => readonly string[];
}

export function compileFilter(filter: Filter, options: CompileOptions): CompiledFilter {
  const expand = options.expandAccount ?? ((id: string) => [id]);

  const selected = [...filter.accounts.ids, ...filter.categories.ids];
  let accountIds: Set<string> | null = null;
  if (selected.length > 0) {
    accountIds = new Set<string>();
    for (const id of filter.accounts.ids) {
      if (filter.accounts.includeChildren) for (const child of expand(id)) accountIds.add(child);
      else accountIds.add(id);
    }
    for (const id of filter.categories.ids) {
      if (filter.categories.includeChildren) for (const child of expand(id)) accountIds.add(child);
      else accountIds.add(id);
    }
  }

  const query = filter.text.query.trim();

  return {
    filter,
    range: resolveDateRange(filter.date, options.today),
    regex: filter.text.mode === 'regex' && query !== '' ? compileRegex(query) : null,
    needle: filter.text.mode === 'contains' ? query.toLowerCase() : '',
    accountIds,
    currencies: filter.currencies.length > 0 ? new Set(filter.currencies) : null,
    reconcile: filter.reconcile.length > 0 ? new Set(filter.reconcile) : null,
    validation: validateFilter(filter),
  };
}

function matchesText(row: FilterableRow, compiled: CompiledFilter): boolean {
  const { filter, regex, needle } = compiled;
  const query = filter.text.query.trim();
  if (query === '') return true;

  const fields = filter.text.fields.length > 0 ? filter.text.fields : TEXT_FIELDS;
  const haystacks: string[] = [];
  for (const field of fields) {
    if (field === 'description') haystacks.push(row.description);
    else if (field === 'memo') haystacks.push(row.memo ?? '');
    else haystacks.push(row.payee ?? '');
  }

  if (filter.text.mode === 'regex') {
    // A pattern that does not compile is a typo in progress: the clause is
    // dropped (and reported through `validation`) rather than matching nothing
    // and blanking the screen.
    if (regex === null) return true;
    return haystacks.some((h) => regex.test(h));
  }

  return haystacks.some((h) => h.toLowerCase().includes(needle));
}

function matchesAmount(row: FilterableRow, filter: Filter): boolean {
  const { op, min, max, sign } = filter.amount;

  if (sign === 'positive' && row.amount_minor <= 0) return false;
  if (sign === 'negative' && row.amount_minor >= 0) return false;

  // Thresholds compare on magnitude: a user asking for "more than 100" means a
  // €100 movement, not a €100 debit specifically. The sign filter is the knob
  // for direction.
  const magnitude = Math.abs(row.amount_minor);

  switch (op) {
    case 'any':
      return true;
    case 'gt':
      return min === null || magnitude > min;
    case 'lt':
      return max === null || magnitude < max;
    case 'between':
      if (min !== null && magnitude < min) return false;
      if (max !== null && magnitude > max) return false;
      return true;
  }
}

function matchesTags(row: FilterableRow, filter: TagFilter): boolean {
  if (filter.tags.length === 0) return true;
  switch (filter.mode) {
    case 'any':
      return filter.tags.some((t) => row.tags.includes(t));
    case 'all':
      return filter.tags.every((t) => row.tags.includes(t));
    case 'none':
      return !filter.tags.some((t) => row.tags.includes(t));
  }
}

/** Does one row survive the filter? */
export function matches(row: FilterableRow, compiled: CompiledFilter): boolean {
  const { filter, range, accountIds, currencies, reconcile } = compiled;

  if (!inDateRange(row.date, range.from, range.to)) return false;
  if (currencies && !currencies.has(row.currency)) return false;
  if (reconcile && !reconcile.has(row.reconcile_state)) return false;

  if (filter.splitCount === 'simple' && row.split_count > 2) return false;
  if (filter.splitCount === 'multi' && row.split_count <= 2) return false;

  if (accountIds && !row.account_ids.some((id) => accountIds.has(id))) return false;
  if (!matchesAmount(row, filter)) return false;
  if (!matchesTags(row, filter.tags)) return false;
  if (!matchesText(row, compiled)) return false;

  return true;
}

/** Apply a compiled filter to a list of rows. */
export function applyFilter<T extends FilterableRow>(
  rows: readonly T[],
  compiled: CompiledFilter,
): T[] {
  return rows.filter((row) => matches(row, compiled));
}

// ---------------------------------------------------------------------------
// URL serialization
// ---------------------------------------------------------------------------

/**
 * Query-string keys. Short, because the whole point is a link a person can
 * paste, and stable, because an old bookmark must keep working.
 */
const KEYS = {
  preset: 'd',
  from: 'df',
  to: 'dt',
  accounts: 'a',
  accountChildren: 'ac',
  categories: 'c',
  categoryChildren: 'cc',
  amountOp: 'ao',
  amountMin: 'amin',
  amountMax: 'amax',
  amountSign: 'as',
  text: 'q',
  textMode: 'qm',
  textFields: 'qf',
  tags: 't',
  tagMode: 'tm',
  currencies: 'cur',
  reconcile: 'r',
  splitCount: 's',
} as const;

function putList(params: URLSearchParams, key: string, values: readonly string[]): void {
  if (values.length > 0) params.set(key, values.join(','));
}

function getList(params: URLSearchParams, key: string): string[] {
  const raw = params.get(key);
  if (!raw) return [];
  return raw
    .split(',')
    .map((v) => v.trim())
    .filter((v) => v !== '');
}

function oneOf<T extends string>(
  value: string | null,
  allowed: readonly T[],
  fallback: T,
): T {
  return value !== null && (allowed as readonly string[]).includes(value) ? (value as T) : fallback;
}

function getMinor(params: URLSearchParams, key: string): Minor | null {
  const raw = params.get(key);
  if (raw === null || raw.trim() === '') return null;
  const value = Number(raw);
  return Number.isSafeInteger(value) ? value : null;
}

/**
 * Serialize to a query string.
 *
 * Only fields that differ from the default are written, so an unfiltered view
 * has a clean URL and a link stays readable.
 */
export function filterToSearchParams(filter: Filter): URLSearchParams {
  const params = new URLSearchParams();

  if (filter.date.preset !== 'all') params.set(KEYS.preset, filter.date.preset);
  if (filter.date.preset === 'custom') {
    if (filter.date.from) params.set(KEYS.from, filter.date.from);
    if (filter.date.to) params.set(KEYS.to, filter.date.to);
  }

  putList(params, KEYS.accounts, filter.accounts.ids);
  if (filter.accounts.ids.length > 0 && !filter.accounts.includeChildren) {
    params.set(KEYS.accountChildren, '0');
  }
  putList(params, KEYS.categories, filter.categories.ids);
  if (filter.categories.ids.length > 0 && !filter.categories.includeChildren) {
    params.set(KEYS.categoryChildren, '0');
  }

  if (filter.amount.op !== 'any') {
    params.set(KEYS.amountOp, filter.amount.op);
    if (filter.amount.min !== null) params.set(KEYS.amountMin, String(filter.amount.min));
    if (filter.amount.max !== null) params.set(KEYS.amountMax, String(filter.amount.max));
  }
  if (filter.amount.sign !== 'any') params.set(KEYS.amountSign, filter.amount.sign);

  if (filter.text.query.trim() !== '') {
    params.set(KEYS.text, filter.text.query);
    if (filter.text.mode !== 'contains') params.set(KEYS.textMode, filter.text.mode);
    putList(params, KEYS.textFields, filter.text.fields);
  }

  putList(params, KEYS.tags, filter.tags.tags);
  if (filter.tags.tags.length > 0 && filter.tags.mode !== 'any') {
    params.set(KEYS.tagMode, filter.tags.mode);
  }

  putList(params, KEYS.currencies, filter.currencies);
  putList(params, KEYS.reconcile, filter.reconcile);
  if (filter.splitCount !== 'any') params.set(KEYS.splitCount, filter.splitCount);

  return params;
}

/** `?d=ytd&q=rent` — the empty filter serializes to `''`, not `'?'`. */
export function filterToQueryString(filter: Filter): string {
  const params = filterToSearchParams(filter);
  const s = params.toString();
  return s === '' ? '' : `?${s}`;
}

/**
 * Read a filter back out of a query string.
 *
 * Every field falls back to its default rather than throwing: a URL is user
 * input, and a hand-edited one must degrade to a wider view, never to a crash.
 */
export function filterFromSearchParams(params: URLSearchParams): Filter {
  const preset = oneOf(params.get(KEYS.preset), DATE_PRESETS, 'all');

  const reconcile = getList(params, KEYS.reconcile).filter((v): v is ReconcileState =>
    ['n', 'c', 'y', 'f'].includes(v),
  );
  const textFields = getList(params, KEYS.textFields).filter((v): v is TextField =>
    (TEXT_FIELDS as readonly string[]).includes(v),
  );

  return {
    date: {
      preset,
      from: params.get(KEYS.from),
      to: params.get(KEYS.to),
    },
    accounts: {
      ids: getList(params, KEYS.accounts),
      includeChildren: params.get(KEYS.accountChildren) !== '0',
    },
    categories: {
      ids: getList(params, KEYS.categories),
      includeChildren: params.get(KEYS.categoryChildren) !== '0',
    },
    amount: {
      op: oneOf(params.get(KEYS.amountOp), AMOUNT_OPS, 'any'),
      min: getMinor(params, KEYS.amountMin),
      max: getMinor(params, KEYS.amountMax),
      sign: oneOf(params.get(KEYS.amountSign), AMOUNT_SIGNS, 'any'),
    },
    text: {
      query: params.get(KEYS.text) ?? '',
      mode: oneOf(params.get(KEYS.textMode), TEXT_MODES, 'contains'),
      fields: textFields,
    },
    tags: {
      tags: getList(params, KEYS.tags),
      mode: oneOf(params.get(KEYS.tagMode), TAG_MODES, 'any'),
    },
    currencies: getList(params, KEYS.currencies),
    reconcile,
    splitCount: oneOf(params.get(KEYS.splitCount), SPLIT_COUNTS, 'any'),
  };
}

export function filterFromQueryString(search: string): Filter {
  return filterFromSearchParams(new URLSearchParams(search.replace(/^\?/, '')));
}

// ---------------------------------------------------------------------------
// Chips
// ---------------------------------------------------------------------------

/** One removable piece of the active filter. */
export interface FilterChip {
  /** Stable id, so React keys and the remove handler agree. */
  id: string;
  label: string;
  value: string;
  /** The filter with just this clause removed. */
  remove: Filter;
}

export interface ChipLabels {
  /** Account id → the name to show. Falls back to the raw id. */
  accountName?: (id: string) => string;
  /** Render a minor amount in whatever the user is thinking in. */
  amount?: (minor: Minor) => string;
}

const RECONCILE_LABELS: Record<ReconcileState, string> = {
  n: 'not reconciled',
  c: 'cleared',
  y: 'reconciled',
  f: 'frozen',
};

/**
 * The active filter, broken into individually removable chips.
 *
 * Each chip carries the filter it would leave behind rather than a mutation
 * instruction — the UI only has to hand that back, and the removal logic stays
 * here where it is tested.
 */
export function describeFilter(filter: Filter, labels: ChipLabels = {}): FilterChip[] {
  const name = labels.accountName ?? ((id: string) => id);
  const money = labels.amount ?? ((minor: Minor) => String(minor));
  const chips: FilterChip[] = [];

  if (filter.date.preset !== 'all') {
    const value =
      filter.date.preset === 'custom'
        ? `${filter.date.from ?? '…'} → ${filter.date.to ?? '…'}`
        : DATE_PRESET_LABELS[filter.date.preset];
    chips.push({
      id: 'date',
      label: 'Date',
      value,
      remove: { ...cloneFilter(filter), date: { preset: 'all', from: null, to: null } },
    });
  }

  for (const id of filter.accounts.ids) {
    chips.push({
      id: `account:${id}`,
      label: 'Account',
      value: name(id),
      remove: {
        ...cloneFilter(filter),
        accounts: {
          ...filter.accounts,
          ids: filter.accounts.ids.filter((v) => v !== id),
        },
      },
    });
  }

  for (const id of filter.categories.ids) {
    chips.push({
      id: `category:${id}`,
      label: 'Category',
      value: name(id),
      remove: {
        ...cloneFilter(filter),
        categories: {
          ...filter.categories,
          ids: filter.categories.ids.filter((v) => v !== id),
        },
      },
    });
  }

  if (filter.amount.op !== 'any') {
    const { op, min, max } = filter.amount;
    const value =
      op === 'gt'
        ? `> ${money(min ?? 0)}`
        : op === 'lt'
          ? `< ${money(max ?? 0)}`
          : `${money(min ?? 0)} – ${money(max ?? 0)}`;
    chips.push({
      id: 'amount',
      label: 'Amount',
      value,
      remove: {
        ...cloneFilter(filter),
        amount: { ...filter.amount, op: 'any', min: null, max: null },
      },
    });
  }

  if (filter.amount.sign !== 'any') {
    chips.push({
      id: 'sign',
      label: 'Sign',
      value: filter.amount.sign === 'positive' ? 'money in' : 'money out',
      remove: { ...cloneFilter(filter), amount: { ...filter.amount, sign: 'any' } },
    });
  }

  if (filter.text.query.trim() !== '') {
    const where =
      filter.text.fields.length > 0 && filter.text.fields.length < TEXT_FIELDS.length
        ? ` in ${filter.text.fields.join('/')}`
        : '';
    chips.push({
      id: 'text',
      label: filter.text.mode === 'regex' ? 'Matches' : 'Contains',
      value: `${filter.text.query}${where}`,
      remove: { ...cloneFilter(filter), text: { ...filter.text, query: '' } },
    });
  }

  if (filter.tags.tags.length > 0) {
    chips.push({
      id: 'tags',
      label: filter.tags.mode === 'none' ? 'Without tags' : `Tags (${filter.tags.mode})`,
      value: filter.tags.tags.join(', '),
      remove: { ...cloneFilter(filter), tags: { ...filter.tags, tags: [] } },
    });
  }

  for (const code of filter.currencies) {
    chips.push({
      id: `currency:${code}`,
      label: 'Currency',
      value: code,
      remove: {
        ...cloneFilter(filter),
        currencies: filter.currencies.filter((v) => v !== code),
      },
    });
  }

  for (const state of filter.reconcile) {
    chips.push({
      id: `reconcile:${state}`,
      label: 'State',
      value: RECONCILE_LABELS[state],
      remove: {
        ...cloneFilter(filter),
        reconcile: filter.reconcile.filter((v) => v !== state),
      },
    });
  }

  if (filter.splitCount !== 'any') {
    chips.push({
      id: 'splitCount',
      label: 'Splits',
      value: filter.splitCount === 'simple' ? 'two only' : 'three or more',
      remove: { ...cloneFilter(filter), splitCount: 'any' },
    });
  }

  return chips;
}

// ---------------------------------------------------------------------------
// Saved views
// ---------------------------------------------------------------------------

export interface SavedView {
  id: string;
  name: string;
  filter: Filter;
  /** Shown in the sidebar. */
  pinned: boolean;
  created_at: string;
}

/** Round-trip a saved view's filter through the same serializer the URL uses. */
export function savedViewToQueryString(view: SavedView): string {
  return filterToQueryString(view.filter);
}

/**
 * Normalise a stored view, which may predate a field.
 *
 * `ui_prefs` holds whatever an older build wrote; reading it back must never
 * produce a half-built filter that then throws in `compileFilter`.
 */
export function normalizeSavedView(raw: unknown): SavedView | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const record = raw as Record<string, unknown>;
  if (typeof record['id'] !== 'string' || typeof record['name'] !== 'string') return null;

  const stored = (record['filter'] ?? {}) as Partial<Filter>;
  const filter: Filter = {
    ...cloneFilter(EMPTY_FILTER),
    ...stored,
    date: { ...EMPTY_FILTER.date, ...(stored.date ?? {}) },
    accounts: { ...EMPTY_FILTER.accounts, ...(stored.accounts ?? {}) },
    categories: { ...EMPTY_FILTER.categories, ...(stored.categories ?? {}) },
    amount: { ...EMPTY_FILTER.amount, ...(stored.amount ?? {}) },
    text: { ...EMPTY_FILTER.text, ...(stored.text ?? {}) },
    tags: { ...EMPTY_FILTER.tags, ...(stored.tags ?? {}) },
  };

  return {
    id: record['id'],
    name: record['name'],
    filter,
    pinned: record['pinned'] === true,
    created_at: typeof record['created_at'] === 'string' ? record['created_at'] : '',
  };
}

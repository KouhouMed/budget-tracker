/**
 * The state every report shares: one filter, one currency mode, one row set.
 *
 * Two rules this provider exists to enforce:
 *
 * 1. **Aggregations are memoised on the data and the filter, never on render.**
 *    `rows` is rebuilt only when the ledger changes; `filteredRows` only when
 *    the filter changes. Switching the currency toggle re-selects a field that
 *    was already computed — it does not re-convert 3,700 splits.
 * 2. **The filter lives in the URL.** A filtered report is a link, and a reload
 *    restores exactly what was on screen.
 */

import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { useSearchParams } from 'react-router';

import { today } from '@/domain/dates';
import {
  cloneFilter,
  describeFilter,
  filterFromSearchParams,
  filterToSearchParams,
  isEmptyFilter,
  EMPTY_FILTER,
  type CompiledFilter,
  type Filter,
  type FilterChip,
} from '@/domain/filter';
import {
  amountSelector,
  buildReportRows,
  compileForReports,
  commoditiesIn,
  filterReportRows,
  missingRateRows,
  monthsSpanned,
  type AmountSelector,
  type FxMode,
  type ReportRow,
} from '@/domain/reports';
import type { MonthKey } from '@/domain/dates';
import type { CommodityUnit, Minor } from '@/domain/types';
import { useLedger, type LedgerSnapshot } from '@/features/ledger/LedgerContext';
import { useUiPref, PREF_KEYS } from '@/ui';

export interface DrillDown {
  title: string;
  rows: ReportRow[];
}

export interface ReportState {
  ledger: LedgerSnapshot;
  filter: Filter;
  setFilter(next: Filter): void;
  resetFilter(): void;
  compiled: CompiledFilter;
  chips: FilterChip[];
  filtered: boolean;

  fxMode: FxMode;
  setFxMode(mode: FxMode): void;
  amountOf: AmountSelector;
  /** The unit figures are stated in under the active mode. */
  unit: CommodityUnit & { symbol?: string | null };
  /** True when `native` is showing more than one commodity in one figure. */
  mixed: boolean;
  /** Commodities present in the filtered rows. */
  commodities: string[];
  /** Rows whose conversion failed — every total is understated by them. */
  missing: ReportRow[];

  /** Every row in the ledger, unfiltered. Balance-sheet reports need all of it. */
  allRows: ReportRow[];
  rows: ReportRow[];
  months: MonthKey[];
  asOf: string;

  drill: DrillDown | null;
  openDrill(title: string, rows: readonly ReportRow[]): void;
  closeDrill(): void;
}

const ReportContext = createContext<ReportState | null>(null);

export function ReportProvider({ children }: { children: ReactNode }) {
  const ledger = useLedger();
  const [searchParams, setSearchParams] = useSearchParams();
  const [fxMode, setFxModeRaw] = useUiPref<FxMode>(PREF_KEYS.reportFxMode, 'historical');
  const [drill, setDrill] = useState<DrillDown | null>(null);

  const search = searchParams.toString();
  const filter = useMemo(() => filterFromSearchParams(new URLSearchParams(search)), [search]);

  const setFilter = useCallback(
    (next: Filter) => {
      // `replace` so the back button steps out of the report rather than
      // rewinding one chip at a time — a filter is a view, not a page.
      setSearchParams(filterToSearchParams(next), { replace: true });
    },
    [setSearchParams],
  );

  const resetFilter = useCallback(() => {
    setFilter(cloneFilter(EMPTY_FILTER));
  }, [setFilter]);

  const setFxMode = useCallback(
    (mode: FxMode) => {
      setFxModeRaw(mode);
    },
    [setFxModeRaw],
  );

  const asOf = ledger.asOf;

  const payeeNames = useMemo(
    () => new Map(ledger.payees.map((p) => [p.id, p.name])),
    [ledger.payees],
  );

  // The one expensive pass. Rebuilt only when the ledger itself changes — not
  // when the filter, the currency mode or anything on screen does.
  const allRows = useMemo(
    () =>
      buildReportRows({
        transactions: ledger.transactions,
        splits: ledger.splits,
        accounts: ledger.accounts,
        payeeNames,
        currency: {
          base: ledger.base,
          units: ledger.units,
          prices: ledger.prices,
          asOf,
        },
      }),
    [
      ledger.transactions,
      ledger.splits,
      ledger.accounts,
      ledger.base,
      ledger.units,
      ledger.prices,
      payeeNames,
      asOf,
    ],
  );

  const compiled = useMemo(
    () => compileForReports(filter, ledger.accounts, today()),
    [filter, ledger.accounts],
  );

  const rows = useMemo(() => filterReportRows(allRows, compiled), [allRows, compiled]);
  const months = useMemo(() => monthsSpanned(rows), [rows]);

  const amountOf = useMemo(() => amountSelector(fxMode), [fxMode]);
  const commodities = useMemo(() => commoditiesIn(rows), [rows]);
  const missing = useMemo(() => missingRateRows(rows, fxMode), [rows, fxMode]);

  const unit = useMemo(() => {
    if (fxMode !== 'native') return ledger.base;
    if (commodities.length === 1) {
      return ledger.commodityByCode.get(commodities[0] as string) ?? ledger.base;
    }
    return ledger.base;
  }, [fxMode, commodities, ledger.base, ledger.commodityByCode]);

  const mixed = fxMode === 'native' && commodities.length > 1;

  const chips = useMemo(
    () =>
      describeFilter(filter, {
        accountName: (id) => ledger.fullNames.get(id) ?? ledger.accountById.get(id)?.name ?? id,
        amount: (minor: Minor) => (minor / ledger.base.fraction).toFixed(2),
      }),
    [filter, ledger.fullNames, ledger.accountById, ledger.base.fraction],
  );

  const openDrill = useCallback((title: string, drillRows: readonly ReportRow[]) => {
    setDrill({ title, rows: [...drillRows] });
  }, []);
  const closeDrill = useCallback(() => setDrill(null), []);

  const value = useMemo<ReportState>(
    () => ({
      ledger,
      filter,
      setFilter,
      resetFilter,
      compiled,
      chips,
      filtered: !isEmptyFilter(filter),
      fxMode,
      setFxMode,
      amountOf,
      unit,
      mixed,
      commodities,
      missing,
      allRows,
      rows,
      months,
      asOf,
      drill,
      openDrill,
      closeDrill,
    }),
    [
      ledger,
      filter,
      setFilter,
      resetFilter,
      compiled,
      chips,
      fxMode,
      setFxMode,
      amountOf,
      unit,
      mixed,
      commodities,
      missing,
      allRows,
      rows,
      months,
      asOf,
      drill,
      openDrill,
      closeDrill,
    ],
  );

  return <ReportContext.Provider value={value}>{children}</ReportContext.Provider>;
}

export function useReports(): ReportState {
  const value = useContext(ReportContext);
  if (!value) throw new Error('useReports must be used inside a <ReportProvider>');
  return value;
}

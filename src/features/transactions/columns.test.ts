import { describe, it, expect } from 'vitest';
import {
  activeColumns,
  gridTemplate,
  normaliseColumns,
  reorderColumns,
  COLUMN_META,
  DEFAULT_COLUMNS,
  type ColumnConfig,
} from './columns';

describe('normaliseColumns', () => {
  it('falls back to the defaults for a missing preference', () => {
    expect(normaliseColumns(null).map((c) => c.key)).toEqual(DEFAULT_COLUMNS.map((c) => c.key));
  });

  it('drops columns that no longer exist', () => {
    const stored = [
      { key: 'date', width: 100, visible: true },
      { key: 'obsolete', width: 100, visible: true },
    ] as unknown as ColumnConfig[];
    expect(normaliseColumns(stored).some((c) => (c.key as string) === 'obsolete')).toBe(false);
  });

  it('appends columns added since the preference was saved', () => {
    const stored: ColumnConfig[] = [{ key: 'date', width: 100, visible: true }];
    const result = normaliseColumns(stored);
    expect(result[0]?.key).toBe('date');
    expect(result.map((c) => c.key)).toContain('balance');
    expect(result).toHaveLength(DEFAULT_COLUMNS.length);
  });

  it('never lets a required column be hidden', () => {
    const stored: ColumnConfig[] = [
      { key: 'date', width: 100, visible: false },
      { key: 'amount', width: 100, visible: false },
      { key: 'memo', width: 100, visible: false },
    ];
    const result = normaliseColumns(stored);
    expect(result.find((c) => c.key === 'date')?.visible).toBe(true);
    expect(result.find((c) => c.key === 'amount')?.visible).toBe(true);
    expect(result.find((c) => c.key === 'memo')?.visible).toBe(false);
  });

  it('clamps a width below the column minimum', () => {
    const stored: ColumnConfig[] = [{ key: 'description', width: 5, visible: true }];
    expect(normaliseColumns(stored)[0]?.width).toBe(COLUMN_META.description.minWidth);
  });

  it('ignores a duplicated key', () => {
    const stored: ColumnConfig[] = [
      { key: 'date', width: 100, visible: true },
      { key: 'date', width: 200, visible: true },
    ];
    expect(normaliseColumns(stored).filter((c) => c.key === 'date')).toHaveLength(1);
  });
});

describe('reorderColumns', () => {
  it('moves a column to the target position', () => {
    const result = reorderColumns(DEFAULT_COLUMNS, 'amount', 'date');
    expect(result[0]?.key).toBe('amount');
    expect(result).toHaveLength(DEFAULT_COLUMNS.length);
  });

  it('is a no-op when source and target are the same', () => {
    expect(reorderColumns(DEFAULT_COLUMNS, 'date', 'date').map((c) => c.key)).toEqual(
      DEFAULT_COLUMNS.map((c) => c.key),
    );
  });

  it('does not mutate its input', () => {
    const before = DEFAULT_COLUMNS.map((c) => c.key);
    reorderColumns(DEFAULT_COLUMNS, 'amount', 'date');
    expect(DEFAULT_COLUMNS.map((c) => c.key)).toEqual(before);
  });
});

describe('activeColumns', () => {
  it('hides the balance column outside a single-account view', () => {
    const result = activeColumns(DEFAULT_COLUMNS, { scoped: false, showBalance: true });
    expect(result.map((c) => c.key)).not.toContain('balance');
  });

  it('hides the balance column when the running balance is meaningless', () => {
    const result = activeColumns(DEFAULT_COLUMNS, { scoped: true, showBalance: false });
    expect(result.map((c) => c.key)).not.toContain('balance');
  });

  it('shows it when both conditions hold', () => {
    const result = activeColumns(DEFAULT_COLUMNS, { scoped: true, showBalance: true });
    expect(result.map((c) => c.key)).toContain('balance');
  });

  it('respects per-column visibility', () => {
    const hidden = DEFAULT_COLUMNS.map((c) => (c.key === 'memo' ? { ...c, visible: false } : c));
    expect(activeColumns(hidden, { scoped: false, showBalance: false }).map((c) => c.key)).not.toContain(
      'memo',
    );
  });
});

describe('gridTemplate', () => {
  it('lets the description column absorb the spare width', () => {
    const template = gridTemplate([
      { key: 'date', width: 104, visible: true },
      { key: 'description', width: 220, visible: true },
      { key: 'amount', width: 116, visible: true },
    ]);
    expect(template).toBe('104px minmax(220px, 1fr) 116px');
  });

  it('keeps the default layout inside a 1280px laptop viewport', () => {
    const total = DEFAULT_COLUMNS.filter((c) => c.key !== 'balance').reduce(
      (sum, c) => sum + c.width,
      0,
    );
    expect(total).toBeLessThanOrEqual(960);
  });
});

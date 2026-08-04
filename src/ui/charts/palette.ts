/**
 * The chart palette.
 *
 * Eight categorical slots, assigned **in fixed order and never cycled**: a
 * ninth series folds into "Other" rather than reusing slot 1, so a colour never
 * means two different categories in the same picture. The order itself is the
 * colour-vision-deficiency safety mechanism — adjacent slots were checked for
 * separation — so it must not be rearranged.
 *
 * Every value is a CSS variable, not a hex, so both themes swap in one place
 * and the dark palette is its own selected set rather than an automatic flip.
 */

/** Categorical slots, in assignment order. */
export const SERIES_VARS = [
  'var(--bt-series-1)',
  'var(--bt-series-2)',
  'var(--bt-series-3)',
  'var(--bt-series-4)',
  'var(--bt-series-5)',
  'var(--bt-series-6)',
  'var(--bt-series-7)',
  'var(--bt-series-8)',
] as const;

export const SERIES_COUNT = SERIES_VARS.length;

/**
 * Colour for series `index`.
 *
 * Past the eighth slot this returns the muted ink rather than wrapping around:
 * a chart that has run out of slots should have folded into "Other" already,
 * and a grey band is a visible reminder rather than a silent collision.
 */
export function seriesColor(index: number): string {
  return SERIES_VARS[index] ?? 'var(--bt-faint)';
}

/** Semantic colours. Reserved — never reused as "series 9". */
export const CHART_COLORS = {
  positive: 'var(--bt-positive)',
  negative: 'var(--bt-negative)',
  accent: 'var(--bt-accent)',
  warning: 'var(--bt-warning)',
  grid: 'var(--bt-grid)',
  axis: 'var(--bt-axis)',
  surface: 'var(--bt-surface)',
  muted: 'var(--bt-muted)',
} as const;

/** Shared Recharts axis props — recessive by default. */
export const AXIS_PROPS = {
  stroke: CHART_COLORS.axis,
  fontSize: 11,
  tickLine: false,
  axisLine: false,
} as const;

/**
 * Compact axis labels: `1.2M`, `24k`, `380`.
 *
 * Axis ticks are one of the few places a rounded figure is right — the exact
 * number belongs in the tooltip and the table, where it can be read.
 */
export function compactNumber(value: number): string {
  const abs = Math.abs(value);
  if (abs >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (abs >= 10_000) return `${Math.round(value / 1000)}k`;
  if (abs >= 1000) return `${(value / 1000).toFixed(1)}k`;
  return String(Math.round(value));
}

/** Minor units to a plotting number. Charts are pixels; exactness ends here. */
export function major(minor: number, fraction: number): number {
  return minor / fraction;
}

/**
 * The datum under a Recharts click.
 *
 * Recharts' own click-handler type does not declare `activePayload`, though it
 * is what every chart passes and the only way to know which bar was hit. Narrowed
 * here once, so the reports do not each carry a cast.
 */
export function clickedDatum<T>(event: unknown): T | undefined {
  const payload = (event as { activePayload?: Array<{ payload?: unknown }> } | null | undefined)
    ?.activePayload;
  return payload?.[0]?.payload as T | undefined;
}

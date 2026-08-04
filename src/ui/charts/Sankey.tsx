/**
 * A cash-flow Sankey, drawn as plain SVG.
 *
 * Recharts' Sankey lays nodes out with its own solver and gives no control over
 * column assignment, so the four-column story this diagram tells (sources →
 * pool → top-level categories → leaves) cannot be expressed with it. The
 * geometry here is a few dozen lines and is exactly the shape the aggregation
 * already produced, so it is drawn directly.
 *
 * Links are cubic Béziers between the two ports; ports stack in link order so
 * ribbons never cross inside a node.
 */

import { useMemo, useState } from 'react';
import { format } from '@/domain/money';
import type { SankeyData, SankeyLink, SankeyNode } from '@/domain/reports';
import type { Minor } from '@/domain/types';
import { cn } from '../cn';
import { seriesColor } from './palette';
import type { ChartUnit } from './ChartFrame';

interface PlacedNode extends SankeyNode {
  x: number;
  y: number;
  height: number;
  color: string;
}

interface PlacedLink extends SankeyLink {
  path: string;
  width: number;
  color: string;
}

const NODE_WIDTH = 10;
const NODE_GAP = 6;

function layout(
  data: SankeyData,
  width: number,
  height: number,
): { nodes: PlacedNode[]; links: PlacedLink[] } {
  const columns = new Map<number, SankeyNode[]>();
  for (const node of data.nodes) {
    const list = columns.get(node.column);
    if (list) list.push(node);
    else columns.set(node.column, [node]);
  }

  const columnKeys = [...columns.keys()].sort((a, b) => a - b);
  const lastColumn = columnKeys[columnKeys.length - 1] ?? 0;
  const usableWidth = Math.max(width - NODE_WIDTH, 1);

  const placed = new Map<string, PlacedNode>();

  // Colour is assigned by *entity*, in one fixed order, to the nodes a reader
  // actually tells apart: the **terminals** — the last node on each path.
  //
  // Colouring the middle column instead would paint this ledger's whole
  // right-hand side one colour, because every expense rolls up to a single
  // top-level "Expenses" account and the distinctions the reader cares about
  // (Rent, Groceries) all sit below it. Sources, the pool and any pass-through
  // hub stay on the accent: they are one flow, not categories in their own
  // right.
  const hasOutgoing = new Set(data.links.map((l) => l.source));
  const terminals = data.nodes
    .filter((n) => n.column >= 2 && n.id !== 'saved' && !hasOutgoing.has(n.id))
    .sort((a, b) => b.value - a.value);

  const colorOf = new Map<string, string>();
  let slot = 0;
  for (const node of terminals) colorOf.set(node.id, seriesColor(slot++));
  colorOf.set('saved', 'var(--bt-positive)');

  for (const column of columnKeys) {
    const nodes = (columns.get(column) ?? []).slice().sort((a, b) => b.value - a.value);
    const total = nodes.reduce((s, n) => s + n.value, 0);
    const gaps = Math.max(nodes.length - 1, 0) * NODE_GAP;
    const usableHeight = Math.max(height - gaps, 1);

    let y = 0;
    for (const node of nodes) {
      const nodeHeight = total === 0 ? 0 : (node.value / total) * usableHeight;
      placed.set(node.id, {
        ...node,
        x: lastColumn === 0 ? 0 : (column / lastColumn) * usableWidth,
        y,
        height: Math.max(nodeHeight, 1),
        color: colorOf.get(node.id) ?? (column <= 1 ? 'var(--bt-accent)' : 'var(--bt-faint)'),
      });
      y += nodeHeight + NODE_GAP;
    }
  }

  const links: PlacedLink[] = [];
  const outPort = new Map<string, number>();
  const inPort = new Map<string, number>();

  const ordered = [...data.links].sort((a, b) => b.value - a.value);

  for (const link of ordered) {
    const source = placed.get(link.source);
    const target = placed.get(link.target);
    if (!source || !target) continue;

    const sourceTotal = data.links
      .filter((l) => l.source === link.source)
      .reduce((s, l) => s + l.value, 0);
    const targetTotal = data.links
      .filter((l) => l.target === link.target)
      .reduce((s, l) => s + l.value, 0);

    const sourceHeight = sourceTotal === 0 ? 0 : (link.value / sourceTotal) * source.height;
    const targetHeight = targetTotal === 0 ? 0 : (link.value / targetTotal) * target.height;

    const sy = source.y + (outPort.get(link.source) ?? 0) + sourceHeight / 2;
    const ty = target.y + (inPort.get(link.target) ?? 0) + targetHeight / 2;
    outPort.set(link.source, (outPort.get(link.source) ?? 0) + sourceHeight);
    inPort.set(link.target, (inPort.get(link.target) ?? 0) + targetHeight);

    const x0 = source.x + NODE_WIDTH;
    const x1 = target.x;
    const mid = (x0 + x1) / 2;

    links.push({
      ...link,
      path: `M${x0},${sy} C${mid},${sy} ${mid},${ty} ${x1},${ty}`,
      width: Math.max(Math.min(sourceHeight, targetHeight), 1),
      // A ribbon takes the colour of whichever end carries an identity, so the
      // eye can follow one category from the hub out to its own node.
      color: colorOf.get(link.target) ?? colorOf.get(link.source) ?? source.color,
    });
  }

  return { nodes: [...placed.values()], links };
}

export function Sankey({
  data,
  unit,
  height = 380,
  onSelect,
}: {
  data: SankeyData;
  unit: ChartUnit;
  height?: number;
  onSelect?: (nodeId: string) => void;
}) {
  const [hovered, setHovered] = useState<string | null>(null);

  // A viewBox rather than a measured width: the diagram scales to whatever the
  // card gives it, down to 390px, without a resize observer.
  const WIDTH = 900;
  const PADDING = { top: 8, right: 150, bottom: 8, left: 130 };
  const plotWidth = WIDTH - PADDING.left - PADDING.right;
  const plotHeight = height - PADDING.top - PADDING.bottom;

  const { nodes, links } = useMemo(
    () => layout(data, plotWidth, plotHeight),
    [data, plotWidth, plotHeight],
  );

  const money = (minor: Minor): string => format(minor, unit, { unit: 'symbol' });

  return (
    <figure className="m-0">
      <svg
        viewBox={`0 0 ${WIDTH} ${height}`}
        width="100%"
        height={height}
        role="img"
        aria-label={`Cash flow: ${money(data.income)} in, ${money(data.expense)} out, ${money(data.saved)} saved`}
        className="overflow-visible"
      >
        <g transform={`translate(${PADDING.left}, ${PADDING.top})`}>
          {links.map((link) => {
            const active = hovered === null || hovered === link.source || hovered === link.target;
            return (
              <path
                key={`${link.source}->${link.target}`}
                d={link.path}
                stroke={link.color}
                strokeWidth={link.width}
                fill="none"
                opacity={active ? 0.34 : 0.08}
                className="transition-opacity motion-reduce:transition-none"
              >
                <title>{`${link.source} → ${link.target}: ${money(link.value)}`}</title>
              </path>
            );
          })}

          {nodes.map((node) => {
            const isRight = node.column >= 2;
            const label = node.label;
            return (
              <g
                key={node.id}
                onMouseEnter={() => setHovered(node.id)}
                onMouseLeave={() => setHovered(null)}
                onFocus={() => setHovered(node.id)}
                onBlur={() => setHovered(null)}
                onClick={() => onSelect?.(node.id)}
                tabIndex={onSelect ? 0 : -1}
                role={onSelect ? 'button' : undefined}
                className={cn(onSelect && 'cursor-pointer focus:outline-none')}
              >
                {/* A 2px surface ring keeps two touching nodes from reading as
                    one block. */}
                <rect
                  x={node.x}
                  y={node.y}
                  width={NODE_WIDTH}
                  height={node.height}
                  rx={2}
                  fill={node.color}
                  stroke="var(--bt-surface)"
                  strokeWidth={2}
                />
                <text
                  x={isRight ? node.x + NODE_WIDTH + 8 : node.x - 8}
                  y={node.y + node.height / 2}
                  dominantBaseline="middle"
                  textAnchor={isRight ? 'start' : 'end'}
                  className="fill-[var(--bt-text)] text-[11px]"
                >
                  {label.length > 18 ? `${label.slice(0, 17)}…` : label}
                </text>
                <text
                  x={isRight ? node.x + NODE_WIDTH + 8 : node.x - 8}
                  y={node.y + node.height / 2 + 13}
                  dominantBaseline="middle"
                  textAnchor={isRight ? 'start' : 'end'}
                  className="fill-[var(--bt-faint)] text-[10px] tabular-nums"
                >
                  {money(node.value)}
                </text>
              </g>
            );
          })}
        </g>
      </svg>
    </figure>
  );
}

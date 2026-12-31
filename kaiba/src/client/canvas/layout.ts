import {
  type EpicEdge,
  type EpicNode,
  EPIC_PHASES,
  type NodeType,
} from "../../shared/contracts.ts";
import type { Point, Rect, Size } from "./camera.ts";

export type LayoutMode = "lanes" | "compact";
/** What the user chooses: phases as columns, or phases as rows. */
export type Orientation = "horizontal" | "vertical";
/** The way time runs. */
export type Direction = "right" | "down";

export interface Lane {
  id: string;
  phase: string;
  label: string;
  /** Only for a lane that holds one wave. */
  wave: number | undefined;
  nodeIds: string[];
  rect: Rect;
}

export interface Layout {
  size: Size;
  lanes: Lane[];
  /** Node IDs in canonical reading and Tab order, even in compact mode where `lanes` is empty. */
  order: string[];
  positions: Record<string, Point>;
  bounds: Rect;
  /** Where a lane has its name. Beside the cards it costs no height, but a phone has no room there. */
  header: "top" | "left";
}

export const CARD: Record<LayoutMode, Size> = {
  lanes: { width: 236, height: 124 },
  compact: { width: 208, height: 76 },
};
/** The space between lanes is where the edges run. */
const LANE_GAP = 38;
const LANE_PADDING = 12;
const LANE_HEADER = 44;
const ROW_GAP = 26;
const COLUMN_GAP = 28;
/** A lane with more nodes gets another column, so a wave of 40 does not become a tower. */
const MAX_ROWS = 7;
/** On a phone, where the lanes run down. */
const NARROW_COLUMNS = 2;
/** The name of a lane that is a row of its own. The same width is in canvas.css. */
const LANE_SIDE = 176;
/** A row with more nodes goes on in the next line. */
const MAX_COLUMNS = 7;

const TYPE_PHASE: Record<Exclude<NodeType, "phase">, string> = {
  scout: "discovery",
  architect: "blueprint",
  issue: "execution",
  release: "release",
  deploy: "deploy",
  acceptance: "acceptance",
};

type Nodes = Readonly<Record<string, EpicNode>>;
type Edges = Readonly<Record<string, EpicEdge>>;

export function phaseLabel(phase: string): string {
  const words = phase.replaceAll(/[-_.]+/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function edgeEnds(edgeId: string): [from: string, to: string] | undefined {
  const [from, to, ...rest] = edgeId.split("->");
  return from && to && rest.length === 0 ? [from, to] : undefined;
}

export function phaseOf(nodeId: string, node: EpicNode): string {
  return node.type === "phase" ? nodeId.slice("phase:".length) : TYPE_PHASE[node.type];
}

/** Compares "issue:9" before "issue:10". It does not depend on the language of the browser. */
const natural = new Intl.Collator("en", { numeric: true }).compare;

/**
 * The same nodes and edges give the same layout, in whatever order they arrive. Time that runs down
 * gives every lane a row as wide as it needs, or two columns where the screen is `narrow`.
 */
export function layoutEpic(
  nodes: Nodes,
  edges: Edges,
  mode: LayoutMode,
  direction: Direction,
  narrow = false,
): Layout {
  const lanes = groupIntoLanes(nodes);
  orderLanes(lanes, nodes, edges);
  const order = lanes.flatMap((lane) => lane.nodeIds);
  if (mode === "compact") {
    const positions = direction === "down" && !narrow ? stackTight(lanes) : packTight(order, direction);
    return { size: CARD.compact, lanes: [], order, positions, bounds: boundsOf(positions, CARD.compact), header: "top" };
  }
  const placed = direction === "down" && !narrow ? stackLanes(lanes, nodes) : placeLanes(lanes, nodes, direction);
  return { ...placed, order };
}

function groupIntoLanes(nodes: Nodes): Lane[] {
  const lanes = new Map<string, Lane>();
  // The phase "execution" has no wave of its own. It joins the first lane of its phase.
  const waves = Object.values(nodes).flatMap(({ type, wave }) =>
    type === "issue" ? [wave ?? -1] : [],
  );
  const firstWave = waves.length > 0 ? Math.min(...waves) : -1;
  for (const id of Object.keys(nodes).sort(natural)) {
    const node = nodes[id];
    if (!node) continue;
    const phase = phaseOf(id, node);
    let wave: number | undefined;
    if (node.type === "issue") wave = node.wave;
    else if (phase === "execution" && firstWave >= 0) wave = firstWave;
    const laneId = wave === undefined ? phase : `${phase}/${wave}`;
    let lane = lanes.get(laneId);
    if (!lane) {
      const label = wave === undefined ? phaseLabel(phase) : `Wave ${wave}`;
      const rect = { x: 0, y: 0, width: 0, height: 0 };
      lane = { id: laneId, phase, label, wave, nodeIds: [], rect };
      lanes.set(laneId, lane);
    }
    lane.nodeIds.push(id);
  }
  const rank = (phase: string) => {
    const index = (EPIC_PHASES as readonly string[]).indexOf(phase);
    // An unknown phase goes before the closeout, which is always last.
    if (phase === "closeout") return EPIC_PHASES.length + 1;
    return index < 0 ? EPIC_PHASES.length : index;
  };
  return [...lanes.values()].sort(
    (a, b) =>
      rank(a.phase) - rank(b.phase) || natural(a.phase, b.phase) || (a.wave ?? -1) - (b.wave ?? -1),
  );
}

/** Puts each node near the ones it depends on, which avoids most crossings. */
function orderLanes(lanes: Lane[], nodes: Nodes, edges: Edges): void {
  const before = new Map<string, string[]>();
  for (const id of Object.keys(edges).sort(natural)) {
    const ends = edgeEnds(id);
    if (ends) before.set(ends[1], [...(before.get(ends[1]) ?? []), ends[0]]);
  }
  const place = new Map<string, number>();
  for (const lane of lanes) {
    const pull = new Map(
      lane.nodeIds.map((id) => {
        const places = (before.get(id) ?? []).flatMap((from) => place.get(from) ?? []);
        const sum = places.reduce((total, at) => total + at, 0);
        return [id, places.length > 0 ? sum / places.length : Number.MAX_SAFE_INTEGER];
      }),
    );
    const isWork = (id: string) => Number(!isMilestone(nodes[id]));
    lane.nodeIds.sort(
      (a, b) => isWork(a) - isWork(b) || (pull.get(a) ?? 0) - (pull.get(b) ?? 0) || natural(a, b),
    );
    lane.nodeIds.forEach((id, index) => {
      // Relative to the size of the lane, so a long lane does not outweigh a short one.
      place.set(id, (index + 0.5) / lane.nodeIds.length);
    });
  }
}

/** The steps of the whole epic form a spine of their own, and the work hangs below it. */
function isMilestone(node: EpicNode | undefined): boolean {
  return node !== undefined && !["scout", "architect", "issue"].includes(node.type);
}

type PlacedLayout = Omit<Layout, "order">;

const TIGHT_GAP: Size = { width: 36, height: 30 };
const STEP: Record<LayoutMode, Size> = {
  lanes: { width: CARD.lanes.width + COLUMN_GAP, height: CARD.lanes.height + ROW_GAP },
  compact: { width: CARD.compact.width + TIGHT_GAP.width, height: CARD.compact.height + TIGHT_GAP.height },
};

/** Places `ids` into rows of at most `columns`, centered in `span` columns (left-aligned if `span <= 0`). */
function placeRows(
  positions: Record<string, Point>,
  ids: readonly string[],
  columns: number,
  span: number,
  origin: Point,
  step: Size,
): number {
  ids.forEach((id, index) => {
    const row = Math.floor(index / columns);
    const inRow = Math.min(columns, ids.length - row * columns);
    const indent = span > 0 ? (span - inRow) / 2 : 0;
    positions[id] = {
      x: origin.x + (indent + (index % columns)) * step.width,
      y: origin.y + row * step.height,
    };
  });
  return Math.ceil(ids.length / columns);
}

function placeLanes(lanes: Lane[], nodes: Nodes, direction: Direction): PlacedLayout {
  const size = CARD.lanes;
  const step = STEP.lanes;
  const positions: Record<string, Point> = {};
  const hasSpine = Object.values(nodes).some(isMilestone);
  const isDown = direction === "down";
  let along = 0;
  let across = 0;

  for (const lane of lanes) {
    const milestones = lane.nodeIds.filter((id) => isMilestone(nodes[id]));
    const work = lane.nodeIds.filter((id) => !isMilestone(nodes[id]));
    const columns = isDown
      ? NARROW_COLUMNS
      : Math.max(1, Math.ceil(work.length / MAX_ROWS), Math.ceil(milestones.length / MAX_ROWS));
    // To the right, the first row belongs to the spine in every lane, so the spine is a straight line.
    const spineRows = Math.ceil(milestones.length / columns) || (isDown || !hasSpine ? 0 : 1);
    const rows = spineRows + Math.ceil(work.length / columns);
    const width = columns * step.width - COLUMN_GAP + 2 * LANE_PADDING;
    const height = LANE_HEADER + rows * step.height - ROW_GAP + LANE_PADDING;
    const origin = isDown ? { x: 0, y: along } : { x: along, y: 0 };
    const x = origin.x + LANE_PADDING;

    placeRows(positions, milestones, columns, columns, { x, y: origin.y + LANE_HEADER }, step);
    placeRows(positions, work, columns, columns, { x, y: origin.y + LANE_HEADER + spineRows * step.height }, step);
    lane.rect = { ...origin, width, height };
    along += (isDown ? height : width) + LANE_GAP;
    across = Math.max(across, isDown ? width : height);
  }
  for (const { rect } of lanes) rect[isDown ? "width" : "height"] = across;
  const length = Math.max(along - LANE_GAP, 1);
  const bounds = isDown
    ? { x: 0, y: 0, width: Math.max(across, 1), height: length }
    : { x: 0, y: 0, width: length, height: Math.max(across, 1) };
  return { size, lanes, positions, bounds, header: "top" };
}

/** Lanes as rows from top to bottom, with their names on the left. */
function stackLanes(lanes: Lane[], nodes: Nodes): PlacedLayout {
  const size = CARD.lanes;
  const step = STEP.lanes;
  const positions: Record<string, Point> = {};
  // The first column belongs to the spine in every lane, so the spine is a straight line.
  const indent = Object.values(nodes).some(isMilestone) ? 1 : 0;
  let y = 0;
  let columns = 1;

  for (const lane of lanes) {
    let row = 0;
    let column = 0;
    for (const id of lane.nodeIds) {
      const first = isMilestone(nodes[id]) ? 0 : indent;
      if (column >= MAX_COLUMNS) {
        row += 1;
        column = first;
      }
      column = Math.max(column, first);
      positions[id] = { x: LANE_SIDE + column * step.width, y: y + LANE_PADDING + row * step.height };
      columns = Math.max(columns, ++column);
    }
    const height = 2 * LANE_PADDING + (row + 1) * step.height - ROW_GAP;
    lane.rect = { x: 0, y, width: 0, height };
    y += height + LANE_GAP;
  }
  const width = LANE_SIDE + columns * step.width - COLUMN_GAP + LANE_PADDING;
  for (const { rect } of lanes) rect.width = width;
  return { size, lanes, positions, bounds: { x: 0, y: 0, width, height: Math.max(y - LANE_GAP, 1) }, header: "left" };
}

/** Every phase and wave on lines of its own around one axis, so nearly all edges run down. */
function stackTight(lanes: Lane[]): Record<string, Point> {
  const step = STEP.compact;
  const count = lanes.reduce((total, { nodeIds }) => total + nodeIds.length, 0);
  // A large epic gets wider lines, or it would become a tower.
  const columns = Math.max(MAX_COLUMNS, Math.ceil(Math.sqrt(count)));
  const widest = Math.min(columns, Math.max(1, ...lanes.map(({ nodeIds }) => nodeIds.length)));
  const positions: Record<string, Point> = {};
  let line = 0;
  for (const { nodeIds } of lanes) {
    line += placeRows(positions, nodeIds, columns, widest, { x: 0, y: line * step.height }, step);
  }
  return positions;
}

/** Everything in reading order in one grid, for an epic that is too large to see at once. */
function packTight(ids: readonly string[], direction: Direction): Record<string, Point> {
  const step = STEP.compact;
  const columns =
    direction === "down"
      ? NARROW_COLUMNS
      : Math.max(1, Math.ceil(Math.sqrt((ids.length * 1.7 * step.height) / step.width)));
  const positions: Record<string, Point> = {};
  placeRows(positions, ids, columns, 0, { x: 0, y: 0 }, step);
  return positions;
}

/** The smallest rectangle around cards at these positions. */
export function boundsOf(positions: Readonly<Record<string, Point>>, size: Size): Rect {
  const points = Object.values(positions);
  if (points.length === 0) return { x: 0, y: 0, width: 1, height: 1 };
  let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const { x, y } of points) {
    left = Math.min(left, x);
    top = Math.min(top, y);
    right = Math.max(right, x + size.width);
    bottom = Math.max(bottom, y + size.height);
  }
  return { x: left, y: top, width: right - left, height: bottom - top };
}

export function unionOf(a: Rect, b: Rect): Rect {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return {
    x,
    y,
    width: Math.max(a.x + a.width, b.x + b.width) - x,
    height: Math.max(a.y + a.height, b.y + b.height) - y,
  };
}

export interface EdgeCurve {
  path: string;
  end: Point;
  /** Where the arrowhead points, in degrees: 0 is to the right and 90 is down. */
  heading: number;
  middle: Point;
}

/** Whether another card lies on the straight way down, or up, from one card to another. */
export function isBlocked(
  from: string,
  to: string,
  positions: Readonly<Record<string, Point>>,
  size: Size,
): boolean {
  const [a, b] = [positions[from], positions[to]];
  if (!a || !b) return false;
  const [upper, lower] = a.y <= b.y ? [a, b] : [b, a];
  return Object.entries(positions).some(([id, { x, y }]) => {
    if (id === from || id === to) return false;
    if (y < upper.y + size.height || y + size.height > lower.y) return false;
    // Where the way is at the height of this card.
    const share = (y - upper.y) / (lower.y - upper.y);
    return Math.abs(upper.x + (lower.x - upper.x) * share - x) < size.width / 2;
  });
}

/**
 * A smooth curve between the sides of two cards that face each other: from side to side when time
 * runs to the right, and from bottom to top when it runs down. In a `crowded` layout other cards lie
 * between two cards of the same row, so the curve goes over them. A `clear` way down needs no detour.
 */
export function edgeCurve(
  from: Point,
  to: Point,
  size: Size,
  direction: Direction,
  { crowded = false, clear = false }: { crowded?: boolean; clear?: boolean } = {},
): EdgeCurve {
  const { width, height } = size;
  const gapX = Math.abs(to.x - from.x) - width;
  const gapY = Math.abs(to.y - from.y) - height;

  if (crowded && gapX > width && Math.abs(to.y - from.y) < height / 2) {
    const [a, b] = [{ x: from.x + width / 2, y: from.y }, { x: to.x + width / 2, y: to.y }];
    const y = Math.min(a.y, b.y) - 26;
    return curve(a, { x: a.x, y }, { x: b.x, y }, b, 90);
  }
  if (gapX >= 0 && (direction === "right" || gapY < 0)) return sCurve(from, to, size, "x");
  // Another card may lie between two cards of the same column, so the curve goes around it.
  if (!clear && gapY > height && Math.abs(to.x - from.x) < width / 2) {
    const [a, b] = [{ x: from.x, y: from.y + height / 2 }, { x: to.x, y: to.y + height / 2 }];
    const x = Math.min(a.x, b.x) - 34;
    return curve(a, { x, y: a.y }, { x, y: b.y }, b, 0);
  }
  return sCurve(from, to, size, "y");
}

function sCurve(from: Point, to: Point, { width, height }: Size, axis: "x" | "y"): EdgeCurve {
  const h = axis === "x";
  const fwd = to[axis] >= from[axis];
  const start: Point = h
    ? { x: from.x + (fwd ? width : 0), y: from.y + height / 2 }
    : { x: from.x + width / 2, y: from.y + (fwd ? height : 0) };
  const end: Point = h
    ? { x: to.x + (fwd ? 0 : width), y: to.y + height / 2 }
    : { x: to.x + width / 2, y: to.y + (fwd ? 0 : height) };
  const reach = Math.max(h ? 28 : 14, Math.abs(end[axis] - start[axis]) * 0.5) * (fwd ? 1 : -1);
  return curve(
    start,
    { ...start, [axis]: start[axis] + reach },
    { ...end, [axis]: end[axis] - reach },
    end,
    (h ? 0 : 90) + (fwd ? 0 : 180),
  );
}

const round = (value: number) => Math.round(value * 10) / 10;
function curve(a: Point, b: Point, c: Point, d: Point, heading: number): EdgeCurve {
  const [start, first, second, end] = [a, b, c, d].map(({ x, y }) => `${round(x)} ${round(y)}`);
  return {
    path: `M${start} C${first} ${second} ${end}`,
    end: d,
    heading,
    middle: { x: (a.x + 3 * b.x + 3 * c.x + d.x) / 8, y: (a.y + 3 * b.y + 3 * c.y + d.y) / 8 },
  };
}

/** The nearest node in the direction of an arrow key. */
export function neighborOf(
  id: string,
  arrow: "ArrowUp" | "ArrowDown" | "ArrowLeft" | "ArrowRight",
  positions: Readonly<Record<string, Point>>,
): string | undefined {
  const here = positions[id];
  if (!here) return undefined;
  const horizontal = arrow === "ArrowLeft" || arrow === "ArrowRight";
  const sign = arrow === "ArrowLeft" || arrow === "ArrowUp" ? -1 : 1;
  let best: { id: string; cost: number } | undefined;
  for (const [other, point] of Object.entries(positions)) {
    if (other === id) continue;
    const ahead = (horizontal ? point.x - here.x : point.y - here.y) * sign;
    const aside = Math.abs(horizontal ? point.y - here.y : point.x - here.x);
    if (ahead < 1) continue;
    const cost = ahead + aside * 2;
    if (!best || cost < best.cost) best = { id: other, cost };
  }
  return best?.id;
}

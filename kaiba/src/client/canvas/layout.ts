import {
  type EpicEdge,
  type EpicNode,
  EPIC_PHASES,
  type NodeType,
} from "../../shared/contracts.ts";
import type { Point, Rect, Size } from "./camera.ts";

/** The way time runs: phases as columns with lanes, or rows of small cards from top to bottom. */
export type Orientation = "horizontal" | "vertical";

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
  /** Empty in a vertical layout. */
  lanes: Lane[];
  /** Node IDs in canonical reading and Tab order, the same in every layout. */
  order: string[];
  positions: Record<string, Point>;
  bounds: Rect;
}

export const CARD: Record<Orientation, Size> = {
  horizontal: { width: 236, height: 124 },
  vertical: { width: 208, height: 76 },
};
/** The space between lanes is where the edges run. */
const LANE_GAP = 38;
const LANE_PADDING = 12;
const LANE_HEADER = 44;
const ROW_GAP = 26;
const COLUMN_GAP = 28;
/** A lane with more nodes gets another column, so a wave of 40 does not become a tower. */
const MAX_ROWS = 7;
/** On a phone, in a vertical layout. */
const NARROW_COLUMNS = 2;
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
 * The same nodes and edges give the same layout, in whatever order they arrive. A vertical one gives
 * every phase and wave rows of its own, or two columns in reading order where the screen is `narrow`.
 */
export function layoutEpic(
  nodes: Nodes,
  edges: Edges,
  orientation: Orientation,
  narrow = false,
): Layout {
  const lanes = groupIntoLanes(nodes);
  orderLanes(lanes, nodes, edges);
  const order = lanes.flatMap((lane) => lane.nodeIds);
  if (orientation === "horizontal") return { ...placeLanes(lanes, nodes), order };
  const size = CARD.vertical;
  const positions = narrow
    ? stackRows([order], NARROW_COLUMNS)
    : stackRows(lanes.map(({ nodeIds }) => nodeIds), wideColumns(order.length));
  return { size, lanes: [], order, positions, bounds: boundsOf(positions, size) };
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

const STEP: Record<Orientation, Size> = {
  horizontal: {
    width: CARD.horizontal.width + COLUMN_GAP,
    height: CARD.horizontal.height + ROW_GAP,
  },
  vertical: { width: CARD.vertical.width + 36, height: CARD.vertical.height + 30 },
};

/** Places `ids` into rows of at most `columns`, each centered in `span` columns. Returns their number. */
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
    positions[id] = {
      x: origin.x + ((span - inRow) / 2 + (index % columns)) * step.width,
      y: origin.y + row * step.height,
    };
  });
  return Math.ceil(ids.length / columns);
}

/** Lanes as columns, side by side. */
function placeLanes(lanes: Lane[], nodes: Nodes): Omit<Layout, "order"> {
  const step = STEP.horizontal;
  const positions: Record<string, Point> = {};
  const hasSpine = Object.values(nodes).some(isMilestone);
  let left = 0;
  let tallest = 0;

  for (const lane of lanes) {
    const milestones = lane.nodeIds.filter((id) => isMilestone(nodes[id]));
    const work = lane.nodeIds.filter((id) => !isMilestone(nodes[id]));
    const columns = Math.max(
      1,
      Math.ceil(work.length / MAX_ROWS),
      Math.ceil(milestones.length / MAX_ROWS),
    );
    // The first row belongs to the spine in every lane, so the spine is a straight line.
    const spineRows = Math.ceil(milestones.length / columns) || (hasSpine ? 1 : 0);
    const rows = spineRows + Math.ceil(work.length / columns);
    const width = columns * step.width - COLUMN_GAP + 2 * LANE_PADDING;
    const height = LANE_HEADER + rows * step.height - ROW_GAP + LANE_PADDING;
    const start = { x: left + LANE_PADDING, y: LANE_HEADER };

    placeRows(positions, milestones, columns, columns, start, step);
    const below = { x: start.x, y: start.y + spineRows * step.height };
    placeRows(positions, work, columns, columns, below, step);
    lane.rect = { x: left, y: 0, width, height };
    left += width + LANE_GAP;
    tallest = Math.max(tallest, height);
  }
  for (const { rect } of lanes) rect.height = tallest;
  const bounds = {
    x: 0,
    y: 0,
    width: Math.max(left - LANE_GAP, 1),
    height: Math.max(tallest, 1),
  };
  return { size: CARD.horizontal, lanes, positions, bounds };
}

/** A large epic gets wider rows, or it would become a tower. */
const wideColumns = (count: number) => Math.max(MAX_COLUMNS, Math.ceil(Math.sqrt(count)));

/** Each group on rows of its own, and all rows around one axis, so nearly all edges run down. */
function stackRows(groups: readonly (readonly string[])[], columns: number): Record<string, Point> {
  const step = STEP.vertical;
  const widest = Math.min(columns, Math.max(1, ...groups.map(({ length }) => length)));
  const positions: Record<string, Point> = {};
  let row = 0;
  for (const ids of groups) {
    row += placeRows(positions, ids, columns, widest, { x: 0, y: row * step.height }, step);
  }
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
 * runs to the right, and from bottom to top when it runs down. In a vertical layout other cards lie
 * between two cards of the same row, so the curve goes over them. A `clear` way down needs no detour.
 */
export function edgeCurve(
  from: Point,
  to: Point,
  size: Size,
  orientation: Orientation,
  { clear = false }: { clear?: boolean } = {},
): EdgeCurve {
  const { width, height } = size;
  const gapX = Math.abs(to.x - from.x) - width;
  const gapY = Math.abs(to.y - from.y) - height;

  if (orientation === "vertical" && gapX > width && Math.abs(to.y - from.y) < height / 2) {
    const [a, b] = [{ x: from.x + width / 2, y: from.y }, { x: to.x + width / 2, y: to.y }];
    const y = Math.min(a.y, b.y) - 26;
    return curve(a, { x: a.x, y }, { x: b.x, y }, b, 90);
  }
  if (gapX >= 0 && (orientation === "horizontal" || gapY < 0)) return sCurve(from, to, size, "x");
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

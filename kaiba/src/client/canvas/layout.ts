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
  if (direction === "down" && !narrow) {
    return mode === "compact" ? stackTight(lanes) : stackLanes(lanes, nodes);
  }
  return mode === "compact" ? packTight(lanes, direction) : placeLanes(lanes, nodes, direction);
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

function placeLanes(lanes: Lane[], nodes: Nodes, direction: Direction): Layout {
  const size = CARD.lanes;
  const positions: Record<string, Point> = {};
  const stepX = size.width + COLUMN_GAP;
  const stepY = size.height + ROW_GAP;
  const hasSpine = Object.values(nodes).some(isMilestone);
  let along = 0;
  let across = 0;

  for (const lane of lanes) {
    const milestones = lane.nodeIds.filter((id) => isMilestone(nodes[id]));
    const work = lane.nodeIds.filter((id) => !isMilestone(nodes[id]));
    const isDown = direction === "down";
    const columns = isDown
      ? NARROW_COLUMNS
      : Math.max(1, Math.ceil(work.length / MAX_ROWS), Math.ceil(milestones.length / MAX_ROWS));
    // To the right, the first row belongs to the spine in every lane, so the spine is a straight line.
    const spineRows = Math.ceil(milestones.length / columns) || (isDown || !hasSpine ? 0 : 1);
    const rows = spineRows + Math.ceil(work.length / columns);
    const width = columns * stepX - COLUMN_GAP + 2 * LANE_PADDING;
    const height = LANE_HEADER + rows * stepY - ROW_GAP + LANE_PADDING;
    const origin = isDown ? { x: 0, y: along } : { x: along, y: 0 };

    const put = (ids: string[], firstRow: number) => {
      ids.forEach((id, index) => {
        const row = Math.floor(index / columns);
        const inRow = Math.min(columns, ids.length - row * columns);
        // A row that is not full is centered.
        const indent = ((columns - inRow) * stepX) / 2;
        positions[id] = {
          x: origin.x + LANE_PADDING + indent + (index % columns) * stepX,
          y: origin.y + LANE_HEADER + (firstRow + row) * stepY,
        };
      });
    };
    put(milestones, 0);
    put(work, spineRows);
    lane.rect = { ...origin, width, height };
    along += (isDown ? height : width) + LANE_GAP;
    across = Math.max(across, isDown ? width : height);
  }
  for (const { rect } of lanes) {
    if (direction === "down") rect.width = across;
    else rect.height = across;
  }
  const length = Math.max(along - LANE_GAP, 1);
  const bounds =
    direction === "down"
      ? { x: 0, y: 0, width: Math.max(across, 1), height: length }
      : { x: 0, y: 0, width: length, height: Math.max(across, 1) };
  return { size, lanes, positions, bounds, header: "top" };
}

/** Lanes as rows from top to bottom, with their names on the left. */
function stackLanes(lanes: Lane[], nodes: Nodes): Layout {
  const size = CARD.lanes;
  const positions: Record<string, Point> = {};
  const stepX = size.width + COLUMN_GAP;
  const stepY = size.height + ROW_GAP;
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
      positions[id] = {
        x: LANE_SIDE + column * stepX,
        y: y + LANE_PADDING + row * stepY,
      };
      column += 1;
      columns = Math.max(columns, column);
    }
    const height = 2 * LANE_PADDING + (row + 1) * stepY - ROW_GAP;
    lane.rect = { x: 0, y, width: 0, height };
    y += height + LANE_GAP;
  }
  const width = LANE_SIDE + columns * stepX - COLUMN_GAP + LANE_PADDING;
  for (const { rect } of lanes) rect.width = width;
  const bounds = { x: 0, y: 0, width, height: Math.max(y - LANE_GAP, 1) };
  return { size, lanes, positions, bounds, header: "left" };
}

const TIGHT_GAP: Size = { width: 36, height: 30 };

/** Every phase and wave on lines of its own around one axis, so nearly all edges run down. */
function stackTight(lanes: Lane[]): Layout {
  const size = CARD.compact;
  const stepX = size.width + TIGHT_GAP.width;
  const stepY = size.height + TIGHT_GAP.height;
  const count = lanes.reduce((total, { nodeIds }) => total + nodeIds.length, 0);
  // A large epic gets wider lines, or it would become a tower.
  const columns = Math.max(MAX_COLUMNS, Math.ceil(Math.sqrt(count)));
  const widest = Math.min(columns, Math.max(1, ...lanes.map(({ nodeIds }) => nodeIds.length)));
  const positions: Record<string, Point> = {};
  let line = 0;
  for (const { nodeIds } of lanes) {
    nodeIds.forEach((id, index) => {
      const row = Math.floor(index / columns);
      const inRow = Math.min(columns, nodeIds.length - row * columns);
      positions[id] = {
        x: ((widest - inRow) / 2 + (index % columns)) * stepX,
        y: (line + row) * stepY,
      };
    });
    line += Math.ceil(nodeIds.length / columns);
  }
  return { size, lanes: [], positions, bounds: boundsOf(positions, size), header: "top" };
}

/** Everything in reading order in one grid, for an epic that is too large to see at once. */
function packTight(lanes: Lane[], direction: Direction): Layout {
  const size = CARD.compact;
  const ids = lanes.flatMap(({ nodeIds }) => nodeIds);
  const stepX = size.width + TIGHT_GAP.width;
  const stepY = size.height + TIGHT_GAP.height;
  const columns =
    direction === "down"
      ? NARROW_COLUMNS
      : Math.max(1, Math.ceil(Math.sqrt((ids.length * 1.7 * stepY) / stepX)));
  const positions = Object.fromEntries(
    ids.map((id, index) => [
      id,
      { x: (index % columns) * stepX, y: Math.floor(index / columns) * stepY },
    ]),
  );
  return { size, lanes: [], positions, bounds: boundsOf(positions, size), header: "top" };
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
  const forwardX = to.x >= from.x;
  const forwardY = to.y >= from.y;

  if (crowded && gapX > width && Math.abs(to.y - from.y) < height / 2) {
    const start = { x: from.x + width / 2, y: from.y };
    const end = { x: to.x + width / 2, y: to.y };
    const y = Math.min(start.y, end.y) - 26;
    return curve(start, { x: start.x, y }, { x: end.x, y }, end, 90);
  }
  if (gapX >= 0 && (direction === "right" || gapY < 0)) {
    const start = { x: forwardX ? from.x + width : from.x, y: from.y + height / 2 };
    const end = { x: forwardX ? to.x : to.x + width, y: to.y + height / 2 };
    const reach = Math.max(28, Math.abs(end.x - start.x) * 0.5) * (forwardX ? 1 : -1);
    const heading = forwardX ? 0 : 180;
    return curve(
      start,
      { ...start, x: start.x + reach },
      { ...end, x: end.x - reach },
      end,
      heading,
    );
  }
  // Another card may lie between two cards of the same column, so the curve goes around it.
  if (!clear && gapY > height && Math.abs(to.x - from.x) < width / 2) {
    const start = { x: from.x, y: from.y + height / 2 };
    const end = { x: to.x, y: to.y + height / 2 };
    const x = Math.min(start.x, end.x) - 34;
    return curve(start, { x, y: start.y }, { x, y: end.y }, end, 0);
  }
  const start = { x: from.x + width / 2, y: forwardY ? from.y + height : from.y };
  const end = { x: to.x + width / 2, y: forwardY ? to.y : to.y + height };
  const reach = Math.max(14, Math.abs(end.y - start.y) * 0.5) * (forwardY ? 1 : -1);
  const heading = forwardY ? 90 : 270;
  return curve(start, { ...start, y: start.y + reach }, { ...end, y: end.y - reach }, end, heading);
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

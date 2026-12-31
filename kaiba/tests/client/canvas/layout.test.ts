import { beforeAll, describe, expect, test } from "bun:test";
import {
  CARD,
  type Direction,
  edgeCurve,
  isBlocked,
  type Layout,
  type LayoutMode,
  layoutEpic,
  neighborOf,
} from "../../../src/client/canvas/layout.ts";
import { Timeline } from "../../../src/client/replay/timeline.ts";
import type { EpicEvent, EpicNode, EpicState } from "../../../src/shared/contracts.ts";
import { GOLDEN, readJson } from "../../fixtures.ts";
import { syntheticEpic } from "../replay/synthetic.ts";

let golden: EpicState;
beforeAll(async () => {
  golden = (await readJson(`${GOLDEN}/state.json`)) as EpicState;
});

const issue = (wave?: number): EpicNode => ({
  type: "issue",
  label: "Issue",
  status: "pending",
  ...(wave === undefined ? {} : { wave }),
});

function overlaps({ positions, size }: Layout): string[] {
  const cards = Object.entries(positions);
  return cards.flatMap(([id, a], index) =>
    cards
      .slice(index + 1)
      .filter(([, b]) => Math.abs(a.x - b.x) < size.width && Math.abs(a.y - b.y) < size.height)
      .map(([other]) => `${id} and ${other}`),
  );
}

describe("layout", () => {
  test("has one lane per phase and wave, in order", () => {
    const { lanes } = layoutEpic(golden.nodes, golden.edges, "lanes", "right");
    expect(lanes.map(({ id }) => id)).toEqual([
      "charter",
      "discovery",
      "blueprint",
      "execution/1",
      "execution/2",
      "execution/3",
      "release",
      "deploy",
      "acceptance",
    ]);
    // The phase comes before its work.
    expect(lanes[3]?.nodeIds).toEqual(["phase:execution", "issue:43"]);
  });

  test("does not depend on the order of its input", () => {
    const reversed = <T>(record: Record<string, T>) =>
      Object.fromEntries(Object.entries(record).reverse());
    for (const mode of ["lanes", "compact"] as const) {
      const a = layoutEpic(golden.nodes, golden.edges, mode, "right");
      const b = layoutEpic(reversed(golden.nodes), reversed(golden.edges), mode, "right");
      expect(b.positions).toEqual(a.positions);
    }
  });

  test("no two cards overlap, and every card is inside its lane and the bounds", () => {
    const large = new Timeline(syntheticEpic(200, 400));
    const inputs = [golden, { nodes: large.nodes, edges: large.edges }];
    for (const { nodes, edges } of inputs) {
      for (const mode of ["lanes", "compact"] satisfies LayoutMode[]) {
        const ways: [Direction, narrow?: boolean][] = [["right"], ["down"], ["down", true]];
        for (const [direction, narrow] of ways) {
          const layout = layoutEpic(nodes, edges, mode, direction, narrow);
          expect(Object.keys(layout.positions)).toHaveLength(Object.keys(nodes).length);
          expect(overlaps(layout)).toEqual([]);
          for (const { rect, nodeIds } of layout.lanes) {
            for (const id of nodeIds) {
              const at = layout.positions[id];
              if (!at) throw new Error(id);
              expect(at.x).toBeGreaterThanOrEqual(rect.x);
              expect(at.x + layout.size.width).toBeLessThanOrEqual(rect.x + rect.width);
              expect(at.y + layout.size.height).toBeLessThanOrEqual(rect.y + rect.height);
              expect(rect.y + rect.height).toBeLessThanOrEqual(layout.bounds.height);
            }
          }
        }
      }
    }
  });

  test("vertical lanes are rows from top to bottom, with their cards side by side", () => {
    const layout = layoutEpic(golden.nodes, golden.edges, "lanes", "down");
    const { lanes, positions, header, bounds } = layout;
    expect(header).toBe("left");
    expect(lanes.map(({ id }) => id)).toEqual(
      layoutEpic(golden.nodes, golden.edges, "lanes", "right").lanes.map(({ id }) => id),
    );
    let bottom = -1;
    for (const { rect, nodeIds } of lanes) {
      expect(rect).toMatchObject({ x: 0, width: bounds.width });
      expect(rect.y).toBeGreaterThan(bottom);
      bottom = rect.y + rect.height;
      expect(new Set(nodeIds.map((id) => positions[id]?.y)).size).toBe(1);
    }
    expect(bottom).toBe(bounds.height);
    // The steps of the epic are one straight line, and the work is beside it.
    const spine = Object.keys(positions).filter((id) => id.startsWith("phase:"));
    expect(new Set(spine.map((id) => positions[id]?.x)).size).toBe(1);
    const spineX = positions["phase:charter"]?.x ?? Number.NaN;
    expect(positions["issue:44"]?.x).toBeGreaterThan(spineX);
  });

  test("a vertical lane with many nodes goes on in the next line", () => {
    const nodes = Object.fromEntries(
      Array.from({ length: 16 }, (_, index) => [`issue:${index + 1}`, issue(1)]),
    );
    for (const mode of ["lanes", "compact"] satisfies LayoutMode[]) {
      const { positions } = layoutEpic(nodes, {}, mode, "down");
      expect(new Set(Object.values(positions).map(({ y }) => y)).size).toBe(3);
    }
  });

  test("compact and vertical gives every phase and wave lines of its own", () => {
    const { positions } = layoutEpic(golden.nodes, golden.edges, "compact", "down");
    const { lanes } = layoutEpic(golden.nodes, golden.edges, "lanes", "down");
    let last = -1;
    for (const { nodeIds } of lanes) {
      const ys = new Set(nodeIds.map((id) => positions[id]?.y ?? Number.NaN));
      expect(ys.size).toBe(1);
      const [y = Number.NaN] = ys;
      expect(y).toBeGreaterThan(last);
      last = y;
    }
  });

  test("vertical edges between lanes run from the bottom to the top", () => {
    for (const mode of ["lanes", "compact"] satisfies LayoutMode[]) {
      const { positions, size } = layoutEpic(golden.nodes, golden.edges, mode, "down");
      let checked = 0;
      for (const id of Object.keys(golden.edges)) {
        const [from = "", to = ""] = id.split("->");
        const [a, b] = [positions[from], positions[to]];
        if (!a || !b || b.y <= a.y || isBlocked(from, to, positions, size)) continue;
        const { path, end, heading } = edgeCurve(a, b, size, "down", { crowded: true, clear: true });
        expect(path).toStartWith(`M${a.x + size.width / 2} ${a.y + size.height} C`);
        expect(end).toEqual({ x: b.x + size.width / 2, y: b.y });
        expect(heading).toBe(90);
        checked += 1;
      }
      expect(checked).toBeGreaterThan(5);
    }
  });

  test("sorts issues by number, and puts an unknown phase before the closeout", () => {
    const phase = (label: string): EpicNode => ({ type: "phase", label, status: "pending" });
    const { lanes } = layoutEpic(
      {
        "phase:closeout": phase("Closeout"),
        "phase:field_test": phase("Field test"),
        "issue:10": issue(),
        "issue:9": issue(),
        "issue:11": issue(0),
      },
      {},
      "lanes",
      "right",
    );
    expect(lanes.map(({ id }) => id)).toEqual([
      "execution",
      "execution/0",
      "field_test",
      "closeout",
    ]);
    expect(lanes[0]?.nodeIds).toEqual(["issue:9", "issue:10"]);
    expect(lanes[2]?.label).toBe("Field test");
  });

  test("a node goes next to the one it depends on", () => {
    const nodes = {
      "issue:1": issue(1),
      "issue:2": issue(1),
      "issue:3": issue(2),
      "issue:4": issue(2),
    };
    const edges = {
      "issue:1->issue:4": { kind: "depends_on" as const },
      "issue:2->issue:3": { kind: "depends_on" as const },
    };
    expect(layoutEpic(nodes, edges, "lanes", "right").lanes[1]?.nodeIds).toEqual([
      "issue:4",
      "issue:3",
    ]);
  });

  test("an empty epic has an empty layout", () => {
    const layout = layoutEpic({}, {}, "lanes", "right");
    expect(layout.positions).toEqual({});
    expect(layout.bounds.width).toBeGreaterThan(0);
  });

  test("the events of the golden epic lead to the same layout as its state", async () => {
    const lines = (await Bun.file(`${GOLDEN}/events.jsonl`).text()).trim().split("\n");
    const timeline = new Timeline(lines.map((line) => JSON.parse(line) as EpicEvent));
    expect(layoutEpic(timeline.nodes, timeline.edges, "lanes", "right")).toEqual(
      layoutEpic(golden.nodes, golden.edges, "lanes", "right"),
    );
  });

  test("returns canonical node order across all layout modes and directions", () => {
    const canonical = layoutEpic(golden.nodes, golden.edges, "lanes", "right");
    expect(canonical.order).toEqual(canonical.lanes.flatMap((lane) => lane.nodeIds));
    for (const mode of ["lanes", "compact"] satisfies LayoutMode[]) {
      for (const [direction, narrow] of [
        ["right", false],
        ["down", false],
        ["down", true],
      ] as const) {
        expect(layoutEpic(golden.nodes, golden.edges, mode, direction, narrow).order).toEqual(
          canonical.order,
        );
      }
    }
  });
});

test("an edge connects the sides that face each other", () => {
  const size = CARD.lanes;
  const { width, height } = size;
  const curve = (x: number, y: number, direction: Direction = "right") =>
    edgeCurve({ x: 0, y: 0 }, { x, y }, size, direction);
  expect(curve(400, 0).path).toStartWith(`M${width} ${height / 2} `);
  expect(curve(400, 0)).toMatchObject({ end: { x: 400, y: height / 2 }, heading: 0 });
  expect(curve(-400, 0).path).toStartWith(`M0 ${height / 2} `);
  expect(curve(-400, 0).heading).toBe(180);
  expect(curve(0, 200).path).toStartWith(`M${width / 2} ${height} `);
  expect(curve(0, -200).heading).toBe(270);
  // Around the card in between.
  expect(curve(0, 600).path).toContain("C-34 ");
  // Over the cards in between, but only where there are some.
  const over = edgeCurve({ x: 0, y: 0 }, { x: 600, y: 0 }, size, "right", {
    crowded: true,
  });
  expect(over).toMatchObject({ end: { x: 600 + width / 2, y: 0 }, heading: 90 });
  expect(curve(600, 0).heading).toBe(0);
  expect(curve(400, 300, "down").path).toStartWith(`M${width / 2} ${height} `);
});

test("a card in between blocks the way down", () => {
  const size = CARD.lanes;
  const positions = {
    top: { x: 0, y: 0 },
    between: { x: 20, y: 300 },
    bottom: { x: 0, y: 600 },
    aside: { x: 600, y: 600 },
  };
  expect(isBlocked("top", "bottom", positions, size)).toBe(true);
  expect(isBlocked("bottom", "top", positions, size)).toBe(true);
  expect(isBlocked("top", "between", positions, size)).toBe(false);
  expect(isBlocked("top", "aside", positions, size)).toBe(false);
  const { top, bottom } = positions;
  const direct = edgeCurve(top, bottom, size, "down", { clear: true });
  expect(direct.path).toStartWith(`M${size.width / 2} ${size.height} `);
  expect(direct).toMatchObject({ end: { x: size.width / 2, y: 600 }, heading: 90 });
  expect(edgeCurve(top, bottom, size, "down").path).toContain("C-34 ");
});

test("arrow keys find the nearest node in their direction", () => {
  const positions = {
    a: { x: 0, y: 0 },
    b: { x: 300, y: 10 },
    c: { x: 0, y: 200 },
    d: { x: 600, y: 0 },
  };
  expect(neighborOf("a", "ArrowRight", positions)).toBe("b");
  expect(neighborOf("a", "ArrowDown", positions)).toBe("c");
  expect(neighborOf("a", "ArrowLeft", positions)).toBeUndefined();
  expect(neighborOf("d", "ArrowLeft", positions)).toBe("b");
});

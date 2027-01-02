import { describe, expect, test } from "bun:test";
import {
  byAttention,
  cardProgress,
  countByFilter,
  epicAttention,
  epicPercent,
  epicProgress,
  matchesFilter,
  matchesSearch,
} from "../../../src/client/dashboard/epics.ts";
import type { EpicListItem, EpicState } from "../../../src/shared/contracts.ts";
import { toListItem } from "../../../src/shared/epic-list.ts";
import type { BlockerKind, EpicHealthState } from "../../../src/shared/health.ts";
import { NO_WAITS, type WaitCounts } from "../../../src/shared/waits.ts";
import { GOLDEN, readJson } from "../../fixtures.ts";

const golden = toListItem((await readJson(`${GOLDEN}/state.json`)) as EpicState, [], true);
/** The health that the event log alone gives an epic with this status. */
const epic = (change: Partial<EpicListItem>): EpicListItem => {
  const { status = golden.status } = change;
  const state = HEALTH[status];
  return { ...golden, waits: NO_WAITS, health: { ...golden.health, state }, ...change };
};
const HEALTH = { planned: "planned", active: "running", blocked: "blocked", closed: "done", failed: "failed" } as const;

describe("filters", () => {
  test("a planned, active or blocked epic is active, a failed one is closed", () => {
    for (const status of ["planned", "active", "blocked"] as const) {
      expect(matchesFilter(epic({ status }), "active")).toBe(true);
      expect(matchesFilter(epic({ status }), "closed")).toBe(false);
    }
    for (const status of ["closed", "failed"] as const) {
      expect(matchesFilter(epic({ status }), "active")).toBe(false);
      expect(matchesFilter(epic({ status }), "closed")).toBe(true);
    }
  });

  test("an imported epic counts twice", () => {
    const epics = [golden, epic({ status: "active" }), epic({ provenance: "imported-github" })];
    expect(countByFilter(epics)).toEqual({ all: 3, active: 1, closed: 2, imported: 1 });
  });

  test("a search needs every word, in any order and case", () => {
    expect(matchesSearch(golden, "")).toBe(true);
    expect(matchesSearch(golden, "  APP  offline ")).toBe(true);
    expect(matchesSearch(golden, "example/app")).toBe(true);
    expect(matchesSearch(golden, "app-42")).toBe(true);
    expect(matchesSearch(golden, "offline missing")).toBe(false);
  });
});

describe("progress", () => {
  test("of the golden epic leaves out what was skipped", () => {
    expect(epicProgress(golden.nodes)).toEqual({
      done: 13,
      total: 13,
      skipped: 1,
      parts: [
        { status: "merged", count: 4 },
        { status: "passed", count: 9 },
      ],
    });
  });

  test("of an epic without nodes is empty", () => {
    const none = Object.fromEntries(Object.keys(golden.nodes).map((status) => [status, 0]));
    expect(epicProgress(none as EpicListItem["nodes"])).toEqual({
      done: 0,
      total: 0,
      skipped: 0,
      parts: [],
    });
  });

  test("counts failed and blocked nodes as open work", () => {
    const { done, total, parts } = epicProgress({ ...golden.nodes, failed: 1, blocked: 2 });
    expect([done, total]).toEqual([13, 16]);
    expect(parts.map(({ status }) => status)).toEqual(["merged", "passed", "blocked", "failed"]);
  });
});

describe("the numbers of a card", () => {
  const counts = (done: number, total: number, change: Partial<EpicListItem> = {}) => {
    const item = epic({ status: "active", ...change });
    return { ...item, health: { ...item.health, done, total } };
  };

  test("are those of the health, which leaves out the phases", () => {
    // Nine issues are done, and one of two phases still runs.
    const nodes = { ...golden.nodes, merged: 9, passed: 1, running: 1, skipped: 2 };
    const { done, total, skipped, parts } = cardProgress(counts(9, 9, { nodes }));
    expect([done, total, skipped]).toEqual([9, 9, 2]);
    expect(parts).toEqual(epicProgress(nodes).parts);
    expect(epicPercent(counts(9, 9, { nodes }))).toBe(100);
  });

  test("of the golden epic leave out its three phases", () => {
    const { done, total } = cardProgress(golden);
    expect([done, total]).toEqual([10, 10]);
  });

  test("the percentage is 100 only when nothing is left", () => {
    expect(epicPercent(counts(2, 4))).toBe(50);
    expect(epicPercent(counts(2, 3))).toBe(66);
    expect(epicPercent(counts(199, 200))).toBe(99);
    expect(epicPercent(counts(200, 200))).toBe(100);
  });

  test("the percentage without a node is 0, and 100 when the epic is done", () => {
    expect(epicPercent(counts(0, 0))).toBe(0);
    expect(epicPercent(counts(0, 0, { status: "closed" }))).toBe(100);
  });

  test("the percentage of an epic that is done is 100 whatever its log left open, but not of a failed one", () => {
    expect(epicPercent(counts(3, 4, { status: "closed" }))).toBe(100);
    expect(epicPercent(counts(3, 4, { status: "failed" }))).toBe(75);
  });
});

describe("attention", () => {
  const NOW = Date.parse("2026-01-05T12:00:00.000Z");

  const since = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
  const withHealth = (state: EpicHealthState, ...blockers: [BlockerKind, number][]) =>
    epic({
      status: "active",
      health: {
        ...golden.health,
        state,
        blockers: blockers.map(([kind, minutes]) => ({
          id: `${kind}-${minutes}`,
          node: "issue:43",
          kind,
          since: since(minutes),
          summary: `About ${kind}`,
        })),
      },
    });

  test("names what the agents wait for, with the time of the first", () => {
    expect(epicAttention(withHealth("needs_you", ["question", 90], ["question", 5]), NOW)).toEqual({
      level: "error",
      reasons: ["2 open questions for 1h 30m"],
    });
    expect(epicAttention(withHealth("running", ["released", 20], ["limit", 5]), NOW)).toEqual({
      level: "warning",
      reasons: ["1 usage limit for 5m", "1 node free to go on for 20m"],
    });
  });

  test("says what only the user can solve, also when it is no question", () => {
    expect(epicAttention(withHealth("needs_you", ["blocked", 5]), NOW).reasons[0]).toBe("About blocked");
    expect(epicAttention(withHealth("needs_you"), NOW)).toEqual({ level: "error", reasons: ["Waits for you"] });
  });

  test("an epic that the server sees as blocked says so, also when its log knows nothing of it", () => {
    for (const kind of ["quiet", "blocked", "released"] as const) {
      const { level, reasons } = epicAttention(withHealth("blocked", [kind, 5]), NOW);
      expect(level).toBe("error");
      expect(reasons).toContain("Epic blocked");
    }
    const hazard = { ...withHealth("running"), open_hazards: 1 };
    const quiet = withHealth("blocked", ["quiet", 5]);
    expect(byAttention([hazard, quiet])).toEqual([quiet, hazard]);
  });

  test("a run that failed counts once, and the coordinator has a name", () => {
    const failed = withHealth("running", ["failed", 5]);
    expect(epicAttention(failed, NOW)).toEqual({ level: "error", reasons: ["1 node failed"] });
    const both = { ...failed, nodes: { ...golden.nodes, failed: 1 } };
    expect(epicAttention(both, NOW).reasons).toEqual(["1 node failed"]);
    const { health } = failed;
    const coordinator = { ...failed, health: { ...health, blockers: health.blockers.map((each) => ({ ...each, node: null })) } };
    expect(epicAttention(coordinator, NOW).reasons).toEqual(["The coordinator failed"]);
  });

  test("an epic that the server sees as failed is over", () => {
    expect(matchesFilter(withHealth("failed"), "closed")).toBe(true);
    expect(epicAttention(withHealth("failed"), NOW).level).toBe("none");
  });

  test("an epic that is done on GitHub is over, whatever its log says", () => {
    const done = { ...withHealth("done"), nodes: { ...golden.nodes, failed: 1 } };
    expect(epicAttention(done, NOW).level).toBe("none");
    expect(matchesFilter(done, "closed")).toBe(true);
    expect(matchesFilter(done, "active")).toBe(false);
  });

  const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
  const nothing = Object.fromEntries(
    Object.keys(golden.nodes).map((status) => [status, 0]),
  ) as EpicListItem["nodes"];
  const running = (change: Partial<EpicListItem> = {}, nodes = {}): EpicListItem =>
    epic({
      status: "active",
      updated_at: ago(5),
      open_hazards: 0,
      ...change,
      nodes: { ...nothing, passed: 2, ...nodes },
    });

  test("goes to failed and blocked nodes first, with their number", () => {
    expect(epicAttention(running({}, { failed: 2 }), NOW)).toEqual({
      level: "error",
      reasons: ["2 nodes failed"],
    });
    expect(epicAttention(running({}, { failed: 1, blocked: 1 }), NOW)).toEqual({
      level: "error",
      reasons: ["1 node failed", "1 node blocked"],
    });
    expect(epicAttention(running({ status: "blocked" }), NOW)).toEqual({
      level: "error",
      reasons: ["Epic blocked"],
    });
  });

  test("warns about open hazards", () => {
    expect(epicAttention(running({ open_hazards: 1 }), NOW)).toEqual({
      level: "warning",
      reasons: ["1 open hazard"],
    });
    expect(epicAttention(running({ open_hazards: 2 }), NOW).reasons).toEqual(["2 open hazards"]);
  });

  const waits = (warning: number, stuck: number, quiet = 125): { waits: WaitCounts } => ({
    waits: { warning, stuck, quiet_since: ago(quiet) },
  });

  test("a stuck node is an error, and a long wait a warning, with the time it has been quiet", () => {
    expect(epicAttention(running(waits(0, 1)), NOW)).toEqual({
      level: "error",
      reasons: ["1 node stuck, quiet for 2h 05m"],
    });
    expect(epicAttention(running(waits(1, 0, 25)), NOW)).toEqual({
      level: "warning",
      reasons: ["1 long wait, quiet for 25m"],
    });
    // The time is the longest of several.
    expect(epicAttention(running(waits(2, 0, 25)), NOW).reasons).toEqual([
      "2 long waits, quiet for up to 25m",
    ]);
  });

  test("with both, the time comes once, as it can belong to either of them", () => {
    expect(epicAttention(running(waits(1, 2)), NOW)).toEqual({
      level: "error",
      reasons: ["2 nodes stuck", "1 long wait, quiet for up to 2h 05m"],
    });
  });

  test("time without an update alone is no reason", () => {
    const old = running({ updated_at: ago(600) }, { running: 2, waiting: 1 });
    expect(epicAttention(old, NOW)).toEqual({ level: "none", reasons: [] });
  });

  test("lists the warnings of an error, too, after it", () => {
    const all = running({ open_hazards: 1, ...waits(1, 1, 90) }, { failed: 1 });
    expect(epicAttention(all, NOW)).toEqual({
      level: "error",
      reasons: [
        "1 node failed",
        "1 node stuck",
        "1 open hazard",
        "1 long wait, quiet for up to 1h 30m",
      ],
    });
  });

  test("leaves an epic alone that is over", () => {
    for (const status of ["closed", "failed"] as const) {
      const over = running({ status, open_hazards: 3, ...waits(1, 1) }, { failed: 2, blocked: 1 });
      expect(epicAttention(over, NOW)).toEqual({ level: "none", reasons: [] });
    }
  });

  test("orders by level, and keeps the order of the server within one", () => {
    const list = [
      running({ epic_id: "well-1" }),
      running({ epic_id: "warn-1", open_hazards: 1 }),
      running({ epic_id: "bad-1" }, { failed: 1 }),
      running({ epic_id: "over", status: "failed" }, { failed: 1 }),
      running({ epic_id: "warn-2", open_hazards: 4 }),
      running({ epic_id: "bad-2" }, { blocked: 9 }),
    ];
    const before = [...list];
    expect(byAttention(list).map(({ epic_id }) => epic_id)).toEqual([
      "bad-1",
      "bad-2",
      "warn-1",
      "warn-2",
      "well-1",
      "over",
    ]);
    expect(list).toEqual(before);
  });
});

import { describe, expect, test } from "bun:test";
import {
  countByFilter,
  epicProgress,
  matchesFilter,
  matchesSearch,
} from "../../../src/client/dashboard/epics.ts";
import type { EpicListItem, EpicState } from "../../../src/shared/contracts.ts";
import { toListItem } from "../../../src/shared/epic-list.ts";
import { GOLDEN, readJson } from "../../fixtures.ts";

const golden = toListItem((await readJson(`${GOLDEN}/state.json`)) as EpicState, [], true);
const epic = (change: Partial<EpicListItem>): EpicListItem => ({ ...golden, ...change });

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

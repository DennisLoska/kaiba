import { describe, expect, test } from "bun:test";
import { groupEpics, selectedEpic } from "../../../src/client/lib/epic-choice.ts";
import type { EpicListItem, EpicState } from "../../../src/shared/contracts.ts";
import { toListItem } from "../../../src/shared/epic-list.ts";
import { GOLDEN, readJson } from "../../fixtures.ts";

const golden = toListItem((await readJson(`${GOLDEN}/state.json`)) as EpicState, [], true);
const day = (number: number) => `2026-09-0${number}T10:00:00Z`;
const running = (epic_id: string, started: number | null, updated: number): EpicListItem => ({
  ...golden,
  epic_id,
  status: "active",
  health: { ...golden.health, state: "running" },
  started_at: started === null ? null : day(started),
  updated_at: day(updated),
  closed_at: null,
});
const done = (epic_id: string, closed: number): EpicListItem => ({ ...golden, epic_id, closed_at: day(closed), updated_at: day(closed) });
const ids = (epics: readonly EpicListItem[]) => epics.map(({ epic_id }) => epic_id);

describe("groups", () => {
  test("have what is in progress by its beginning, and what is done by its end", () => {
    const all = [done("old", 1), running("b", 2, 9), running("a", 3, 4), done("new", 5), running("no-start", null, 1)];
    const { inProgress, done: over } = groupEpics(all);
    expect(ids(inProgress)).toEqual(["a", "b", "no-start"]);
    expect(ids(over)).toEqual(["new", "old"]);
  });

  test("an epic that GitHub calls done is done, and one that waits for the user is not", () => {
    const observed = { ...running("closed-on-github", 1, 1), health: { ...golden.health, state: "done" as const } };
    const asking = { ...running("asking", 1, 1), health: { ...golden.health, state: "needs_you" as const } };
    const { inProgress, done: over } = groupEpics([observed, asking]);
    expect(ids(inProgress)).toEqual(["asking"]);
    expect(ids(over)).toEqual(["closed-on-github"]);
  });
});

describe("the epic of the Kaiba page", () => {
  const list = [done("over", 9), running("quiet", 5, 5), running("busy", 1, 8)];

  test("is the one in the address, also when the list does not know it", () => {
    expect(selectedEpic({ inAddress: "quiet", last: "busy", epics: list })).toBe("quiet");
    expect(selectedEpic({ inAddress: "new", last: "busy", epics: [] })).toBe("new");
  });

  test("is else the last one, while the list has it", () => {
    expect(selectedEpic({ inAddress: undefined, last: "over", epics: list })).toBe("over");
    expect(selectedEpic({ inAddress: undefined, last: "gone", epics: list })).toBe("busy");
    expect(selectedEpic({ inAddress: undefined, last: "gone", epics: [] })).toBeUndefined();
  });

  test("is else the one with the latest news, and one in progress before one that is done", () => {
    expect(selectedEpic({ inAddress: undefined, last: undefined, epics: list })).toBe("busy");
    expect(selectedEpic({ inAddress: undefined, last: undefined, epics: [done("a", 1), done("b", 2)] })).toBe("b");
  });
});

import { expect, test } from "bun:test";
import { endedBecause, processSummary } from "../../src/client/world/processes.ts";
import { parse, worldSnapshotSchema } from "../../src/shared/schemas.ts";
import { aProcess, SWEPT } from "./processes.ts";
import { hostWorld } from "./gate.ts";

test("says why something was ended, and whether it had to be killed", () => {
  expect(SWEPT.ended.map(endedBecause)).toEqual([
    "The command is gone, and this was left of it: chrome, node. It had to be killed.",
    "The session that started it is gone: bun.",
    "Its node is done: bun.",
    "Its time was over: bun.",
    "An agent stopped it: bun.",
  ]);
  expect(endedBecause(aProcess("a"))).toBe("It is over.");
});

test("the line next to the title", () => {
  expect(processSummary(SWEPT)).toBe("1 running, 1 not certain");
  expect(processSummary({ ...SWEPT, dry_run: true, orphans: [aProcess("a")], reported: [] })).toBe(
    "1 running, 1 left over, dry run",
  );
});

test("the world can have processes, and a wrong reason is refused", () => {
  expect(() => parse(worldSnapshotSchema, { ...hostWorld(), processes: SWEPT })).not.toThrow();
  const wrong = { ...SWEPT, ended: [{ ...SWEPT.ended[0], reason: "age" }] };
  expect(() => parse(worldSnapshotSchema, { ...hostWorld(), processes: wrong })).toThrow("processes.ended");
});

import { expect, test } from "bun:test";
import type { EpicEvent, Json } from "../../src/shared/contracts.ts";
import { applyEvent, fold, mergePatch } from "../../src/shared/fold.ts";
import { FIXTURES, GOLDEN, readJson, readJsonl } from "../fixtures.ts";

const events = (await readJsonl(`${GOLDEN}/events.jsonl`)) as EpicEvent[];
const golden = await readJson(`${GOLDEN}/state.json`);

type PatchCase = { name: string; target: Json; patch: Json; result: Json };
const cases = (await readJson(`${FIXTURES}/merge-patch.json`)) as PatchCase[];

test.each(cases)("merge patch: $name", ({ target, patch, result }) => {
  const before = JSON.stringify(target);
  // Compared as text too, because toEqual treats an own __proto__ key as absent.
  expect(mergePatch(target, patch)).toEqual(result);
  expect(sorted(mergePatch(target, patch))).toBe(sorted(result));
  expect(JSON.stringify(target)).toBe(before);
});

test("a patch cannot pollute the prototype", () => {
  mergePatch({}, JSON.parse('{"__proto__":{"polluted":true}}'));
  expect(Reflect.get({}, "polluted")).toBeUndefined();
});

test("fold(events) is the golden state", () => {
  expect(fold(events)).toStrictEqual(golden as never);
});

test("a replay stopped at any event continues to the same state", () => {
  for (const stop of [1, 20, events.length - 1]) {
    const middle = fold(events.slice(0, stop));
    expect(middle?.seq).toBe(stop);
    expect(fold(events.slice(stop), middle)).toStrictEqual(golden as never);
  }
});

test("the fold leaves earlier states and untouched nodes alone", () => {
  const before = fold(events.slice(0, -1));
  const copy = structuredClone(before);
  const last = events.at(-1);
  if (!before || !last) throw new Error("the golden epic is empty");
  const after = applyEvent(before, last);
  expect(before).toStrictEqual(copy as never);
  expect(after.nodes).toBe(before.nodes);
});

test("the envelope wins over a patch that tries to change it", () => {
  const [first] = events;
  if (!first) throw new Error("the golden epic is empty");
  const forged = { ...first, patch: { ...first.patch, seq: 99, epic_id: "other" } };
  expect(applyEvent(undefined, forged)).toMatchObject({ seq: 1, epic_id: "example-app-42" });
});

test("no events give no state", () => {
  expect(fold([])).toBeUndefined();
});

function sorted(value: unknown): string {
  return JSON.stringify(value, (_key, item) =>
    item && typeof item === "object" && !Array.isArray(item)
      ? Object.entries(item).sort(([a], [b]) => (a < b ? -1 : 1))
      : item,
  );
}

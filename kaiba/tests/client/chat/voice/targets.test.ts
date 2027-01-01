import { expect, test } from "bun:test";
import { createVoiceTargets } from "../../../../src/client/chat/voice/targets.ts";

const target = (id: string) => ({ id, write: () => {} });

test("the words go to the composer that was used last, and to the first one before that", () => {
  const targets = createVoiceTargets();
  expect(targets.current()).toBeUndefined();
  targets.add(target("assistant"));
  targets.add(target("node"));
  expect(targets.current()?.id).toBe("assistant");
  targets.use("node");
  expect(targets.current()?.id).toBe("node");
  targets.use("unknown");
  expect(targets.current()?.id).toBe("node");
});

test("without that composer, the one before it is next", () => {
  const targets = createVoiceTargets();
  targets.add(target("assistant"));
  const leave = targets.add(target("one"));
  targets.add(target("two"));
  targets.use("two");
  targets.use("one");
  leave();
  expect(targets.get("one")).toBeUndefined();
  expect(targets.current()?.id).toBe("two");
});

test("a composer that was replaced does not take the new one with it", () => {
  const targets = createVoiceTargets();
  const leave = targets.add(target("one"));
  const next = target("one");
  targets.add(next);
  leave();
  expect(targets.get("one")).toBe(next);
});

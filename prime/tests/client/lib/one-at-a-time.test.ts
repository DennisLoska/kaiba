import { expect, test } from "bun:test";
import { oneAtATime } from "../../../src/client/lib/one-at-a-time.ts";

function setup() {
  const finish: (() => void)[] = [];
  const run = oneAtATime(() => new Promise<void>((resolve) => finish.push(resolve)));
  const settle = async (index: number) => {
    finish[index]?.();
    await Bun.sleep(0);
  };
  return { finish, run, settle };
}

test("calls during a run cause exactly one more run after it", async () => {
  const { finish, run, settle } = setup();
  run();
  run();
  run();
  expect(finish).toHaveLength(1);
  await settle(0);
  expect(finish).toHaveLength(2);
  await settle(1);
  expect(finish).toHaveLength(2);
});

test("a call after a run starts a new one at once", async () => {
  const { finish, run, settle } = setup();
  run();
  await settle(0);
  run();
  expect(finish).toHaveLength(2);
});

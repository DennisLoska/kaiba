import { expect, test } from "bun:test";
import { sheetMove } from "../../../src/client/inspector/sheet-drag.ts";

test.each([
  ["a tap", 5, 0, false, "stay"],
  ["a short way down, slowly", 80, 0.1, false, "stay"],
  ["a flick down", 80, 1, false, "close"],
  ["a long way down", 260, 0, false, "close"],
  ["up", -60, 0, false, "taller"],
  ["up again", -60, 0, true, "stay"],
  ["down from tall", 120, 1, true, "lower"],
  ["far down from tall", 400, 0, true, "close"],
] as const)("%s", (_name, by, speed, isTall, move) => {
  expect(sheetMove(by, speed, 500, isTall)).toBe(move);
});

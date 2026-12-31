import { expect, test } from "bun:test";
import { arrowOf } from "../../../src/client/canvas/keys.ts";

test("the arrow keys stand for themselves", () => {
  expect(arrowOf("ArrowUp")).toBe("ArrowUp");
  expect(arrowOf("ArrowDown")).toBe("ArrowDown");
  expect(arrowOf("ArrowLeft")).toBe("ArrowLeft");
  expect(arrowOf("ArrowRight")).toBe("ArrowRight");
});

test("h, j, k and l stand for the arrows, in either case", () => {
  for (const key of ["h", "H"]) expect(arrowOf(key)).toBe("ArrowLeft");
  for (const key of ["j", "J"]) expect(arrowOf(key)).toBe("ArrowDown");
  for (const key of ["k", "K"]) expect(arrowOf(key)).toBe("ArrowUp");
  for (const key of ["l", "L"]) expect(arrowOf(key)).toBe("ArrowRight");
});

test("other keys are not arrows", () => {
  for (const key of ["a", "f", "+", "-", "0", "Enter", "Escape", "Tab", "Home", "", "hh"]) {
    expect(arrowOf(key)).toBeUndefined();
  }
});

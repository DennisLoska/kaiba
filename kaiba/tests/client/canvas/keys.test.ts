import { expect, test } from "bun:test";
import { arrowOf, arrowOfPress } from "../../../src/client/canvas/keys.ts";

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

test("with Alt the place of the key counts when its letter is another one", () => {
  const press = (key: string, code: string, altKey = true) => arrowOfPress({ key, code, altKey });
  // What Option makes of them on a Mac.
  expect(press("˙", "KeyH")).toBe("ArrowLeft");
  expect(press("∆", "KeyJ")).toBe("ArrowDown");
  expect(press("˚", "KeyK")).toBe("ArrowUp");
  expect(press("¬", "KeyL")).toBe("ArrowRight");
  expect(press("l", "KeyL")).toBe("ArrowRight");
  expect(press("ArrowUp", "ArrowUp")).toBe("ArrowUp");
  // The letter goes first, also where the keyboard has it at another place.
  expect(press("h", "KeyJ")).toBe("ArrowLeft");
  expect(press("ƒ", "KeyF")).toBeUndefined();
  expect(press("˙", "KeyH", false)).toBeUndefined();
  expect(press("d", "KeyH", false)).toBeUndefined();
});

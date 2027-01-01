import { expect, test } from "bun:test";
import { epicColor } from "../../../src/client/lib/epic-color.ts";

test("an epic has one color, which depends on nothing but its ID", () => {
  expect(epicColor("example-app-42")).toBe(epicColor("example-app-42"));
  // Saved here, so a change of the function does not give every epic another color by accident.
  expect(epicColor("example-app-42")).toBe("light-dark(oklch(0.58 0.17 180), oklch(0.76 0.14 180))");
});

test("epics of one repo use most of the colors", () => {
  const colors = new Set(Array.from({ length: 100 }, (_, number) => epicColor(`example-app-${number}`)));
  expect(colors.size).toBeGreaterThanOrEqual(20);
});

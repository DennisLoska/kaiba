import { describe, expect, test } from "bun:test";
import {
  createMotions,
  type KeyPress,
  type Motion,
  moveIn,
  type Shortcut,
  shortcutOf,
} from "../../../src/client/lib/keys.ts";

function press(key: string, modifiers: Partial<Omit<KeyPress, "key">> = {}): KeyPress {
  return { key, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...modifiers };
}

/** A clock that the test moves by hand. */
function clock(start = 1_000) {
  let now = start;
  return { now: () => now, at: (time: number) => void (now = time) };
}

describe("motions of the keys", () => {
  test.each<[KeyPress, Motion]>([
    [press("j"), "down"],
    [press("ArrowDown"), "down"],
    [press("n", { ctrlKey: true }), "down"],
    [press("k"), "up"],
    [press("ArrowUp"), "up"],
    [press("p", { ctrlKey: true }), "up"],
    [press("h"), "collapse"],
    [press("ArrowLeft"), "collapse"],
    [press("l"), "expand"],
    [press("ArrowRight"), "expand"],
    [press("G", { shiftKey: true }), "last"],
    [press("d", { ctrlKey: true }), "half-down"],
    [press("u", { ctrlKey: true }), "half-up"],
  ])("%p is a motion", (key, motion) => {
    expect(createMotions(clock().now)(key)).toBe(motion);
  });

  test("a key that is no motion is nothing", () => {
    expect(createMotions(clock().now)(press("x"))).toBeUndefined();
    expect(createMotions(clock().now)(press("Enter"))).toBeUndefined();
  });

  test.each([
    press("j", { metaKey: true }),
    press("j", { altKey: true }),
    press("ArrowDown", { altKey: true }),
    press("d", { ctrlKey: true, metaKey: true }),
  ])("%p with meta or alt is nothing", (key) => {
    expect(createMotions(clock().now)(key)).toBeUndefined();
  });

  test.each([
    press("x", { ctrlKey: true }),
    press("j", { ctrlKey: true, shiftKey: true }),
    press("f", { ctrlKey: true }),
  ])("%p with ctrl and another key is nothing", (key) => {
    expect(createMotions(clock().now)(key)).toBeUndefined();
  });

  test.each([press("J", { shiftKey: true }), press("K", { shiftKey: true }), press("H", { shiftKey: true }), press("L", { shiftKey: true })])(
    "%p with shift is nothing",
    (key) => {
      expect(createMotions(clock().now)(key)).toBeUndefined();
    },
  );
});

describe("the gg motion", () => {
  test("the first g is pending, the second within 800 ms is first", () => {
    const time = clock(1_000);
    const motions = createMotions(time.now);
    expect(motions(press("g"))).toBe("pending");
    time.at(1_800);
    expect(motions(press("g"))).toBe("first");
  });

  test("the second g after 800 ms starts again", () => {
    const time = clock(1_000);
    const motions = createMotions(time.now);
    expect(motions(press("g"))).toBe("pending");
    time.at(1_801);
    expect(motions(press("g"))).toBe("pending");
  });

  test("any other key in between cancels the first g", () => {
    const time = clock(1_000);
    const motions = createMotions(time.now);
    expect(motions(press("g"))).toBe("pending");
    expect(motions(press("j"))).toBe("down");
    expect(motions(press("g"))).toBe("pending");
  });

  test("a key that is no motion also cancels it", () => {
    const time = clock(1_000);
    const motions = createMotions(time.now);
    expect(motions(press("g"))).toBe("pending");
    expect(motions(press("x"))).toBeUndefined();
    expect(motions(press("g"))).toBe("pending");
  });

  test("a pair is used up by its second g", () => {
    const time = clock(1_000);
    const motions = createMotions(time.now);
    expect(motions(press("g"))).toBe("pending");
    time.at(1_500);
    expect(motions(press("g"))).toBe("first");
    // The pair is used up: the next g starts over.
    time.at(1_600);
    expect(motions(press("g"))).toBe("pending");
  });
});

describe("shortcuts", () => {
  test.each<[KeyPress, Shortcut]>([
    [press("f"), "fullscreen"],
    [press("?", { shiftKey: true }), "help"],
    [press("?"), "help"],
    [press("e"), "sidebar"],
  ])("%p is %p", (key, shortcut) => {
    expect(shortcutOf(key)).toBe(shortcut);
  });

  test("f and e take no modifier", () => {
    expect(shortcutOf(press("f", { shiftKey: true }))).toBeUndefined();
    expect(shortcutOf(press("f", { ctrlKey: true }))).toBeUndefined();
    expect(shortcutOf(press("f", { metaKey: true }))).toBeUndefined();
    expect(shortcutOf(press("e", { altKey: true }))).toBeUndefined();
    expect(shortcutOf(press("e", { ctrlKey: true }))).toBeUndefined();
  });

  test("a repeated press is nothing", () => {
    expect(shortcutOf(press("f", { repeat: true }))).toBeUndefined();
    expect(shortcutOf(press("e", { repeat: true }))).toBeUndefined();
    expect(shortcutOf(press("?", { shiftKey: true, repeat: true }))).toBeUndefined();
  });

  test("other keys are nothing", () => {
    expect(shortcutOf(press("x"))).toBeUndefined();
    expect(shortcutOf(press("F", { shiftKey: true }))).toBeUndefined();
  });
});

describe("where a motion leads", () => {
  test("down and up move one row, and stop at the ends", () => {
    expect(moveIn("down", 1, 5, 3)).toBe(2);
    expect(moveIn("up", 3, 5, 3)).toBe(2);
    expect(moveIn("down", 4, 5, 3)).toBe(4);
    expect(moveIn("up", 0, 5, 3)).toBe(0);
  });

  test("from nowhere yet, down, half-down and first give the first row", () => {
    expect(moveIn("down", -1, 5, 3)).toBe(0);
    expect(moveIn("half-down", -1, 5, 3)).toBe(0);
    expect(moveIn("first", -1, 5, 3)).toBe(0);
  });

  test("from nowhere yet, up, half-up and last give the last row", () => {
    expect(moveIn("up", -1, 5, 3)).toBe(4);
    expect(moveIn("half-up", -1, 5, 3)).toBe(4);
    expect(moveIn("last", -1, 5, 3)).toBe(4);
  });

  test("first and last go to the ends from anywhere", () => {
    expect(moveIn("first", 3, 5, 3)).toBe(0);
    expect(moveIn("last", 1, 5, 3)).toBe(4);
  });

  test("half a page moves by the page, and is clamped", () => {
    expect(moveIn("half-down", 1, 10, 3)).toBe(4);
    expect(moveIn("half-down", 8, 10, 3)).toBe(9);
    expect(moveIn("half-up", 8, 10, 3)).toBe(5);
    expect(moveIn("half-up", 1, 10, 3)).toBe(0);
  });

  test("an empty list has no row to go to", () => {
    for (const motion of ["down", "up", "first", "last", "half-down", "half-up"] as const) {
      expect(moveIn(motion, -1, 0, 3)).toBeUndefined();
    }
  });

  test("collapse and expand are not a move of the list", () => {
    expect(moveIn("collapse", 2, 5, 3)).toBeUndefined();
    expect(moveIn("expand", 2, 5, 3)).toBeUndefined();
    expect(moveIn("collapse", -1, 0, 3)).toBeUndefined();
    expect(moveIn("expand", -1, 0, 3)).toBeUndefined();
  });
});

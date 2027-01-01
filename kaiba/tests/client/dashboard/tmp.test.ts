import { expect, test } from "bun:test";
import { type TmpLevel, tmpLevel } from "../../../src/client/dashboard/tmp.ts";

test("temp space warns from 70 percent on, and is critical from 80 on", () => {
  expect(tmpLevel(69.9)).toBeUndefined();
  expect(tmpLevel(70)).toBe("warning");
  expect(tmpLevel(79.9)).toBe("warning");
  expect(tmpLevel(80)).toBe("critical");
  expect(tmpLevel(100)).toBe("critical");
});

test("each level ends 5 points below its start, and critical goes to warning first", () => {
  const walk = (...percents: number[]) => {
    let level: TmpLevel | undefined;
    return percents.map((percent) => (level = tmpLevel(percent, level)));
  };
  expect(walk(70, 65, 64.9, 69.9)).toEqual(["warning", "warning", undefined, undefined]);
  expect(walk(80, 75, 74.9, 79.9)).toEqual(["critical", "critical", "warning", "warning"]);
  expect(walk(80, 66, 64)).toEqual(["critical", "warning", undefined]);
  expect(walk(80, 50)).toEqual(["critical", undefined]);
});

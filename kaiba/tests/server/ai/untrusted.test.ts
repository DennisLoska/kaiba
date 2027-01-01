import { expect, test } from "bun:test";
import { MAX_RESULT_CHARS, untrusted } from "../../../server/ai/untrusted.ts";

const SECRET = ["sk-", "ant-api03-", "Ab3dEf6hIj9kLm2nOp5q"].join("");

test("keeps plain data as it is", () => {
  const data = { n: 1, ok: true, none: null, tokens: 5, list: ["a", { b: "c" }], left: undefined };
  const { left: _left, ...rest } = data;
  expect(untrusted(data)).toEqual({ untrusted_data: rest });
});

test("redacts every string, also by the name of its field", () => {
  const result = untrusted({
    text: `The key is ${SECRET} and DB_PASSWORD=hunter2`,
    [`field ${SECRET}`]: 1,
    password: "hunter2",
    api_key: 12345678,
    credentials: { user: "hunter2", list: ["hunter2"] },
    args: ["login", "--password", "hunter2"],
    deep: [{ data: { "x-api-key": "hunter2" } }],
  });
  const text = JSON.stringify(result);
  expect(text).not.toContain("hunter2");
  expect(text).not.toContain("12345678");
  expect(text).not.toContain(SECRET);
  expect(text).toContain("login");
});

test("redacts before it cuts, so no part of a secret is left", () => {
  const text = JSON.stringify(untrusted({ text: `${"x".repeat(485)} ${SECRET}` }));
  expect(text).not.toContain("sk-ant");
});

test("bounds lists, texts, depth and the whole result, and says what it cut", () => {
  const list = Array.from({ length: 60 }, (_, n) => n);
  expect(untrusted({ list, text: "x".repeat(501) })).toEqual({
    untrusted_data: { list: list.slice(0, 50), text: `${"x".repeat(500)}…` },
    cut: "10 items and 1 long texts",
  });
  const huge = Object.fromEntries(
    list.map((n) => [`k${n}`, Array.from({ length: 60 }, () => ({ text: "\n".repeat(900) }))]),
  );
  const result = untrusted(huge);
  expect(JSON.stringify(result).length).toBeLessThanOrEqual(MAX_RESULT_CHARS);
  expect(result.cut).toContain("items");
  let deep: unknown = "x";
  for (let n = 0; n < 5_000; n += 1) deep = [deep];
  expect(JSON.stringify(untrusted(deep)).length).toBeLessThan(200);
});

test("a field called __proto__ stays data", () => {
  const result = untrusted(JSON.parse('{"__proto__":{"polluted":"yes"}}'));
  expect(JSON.stringify(result)).toContain("polluted");
  expect(Object.hasOwn(Object.prototype, "polluted")).toBe(false);
});

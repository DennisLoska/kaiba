import { expect, test } from "bun:test";
import { withoutRole } from "../../../src/client/chat/names.ts";

test.each([
  ["scout: the login page", "the login page"],
  ["Orchestrator:  Offline mode", "Offline mode"],
  // No role, so the word belongs to the name.
  ["fix: the login page", "fix: the login page"],
  ["Note: the login page", "Note: the login page"],
  ["Ship it", "Ship it"],
  ["", null],
  [null, null],
] as const)("the name in %p is %p", (title, name) => {
  expect(withoutRole(title)).toBe(name);
});

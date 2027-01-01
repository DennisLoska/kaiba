import { expect, test } from "bun:test";
import { roleOf } from "../../src/shared/role.ts";

test.each([
  ["scout: the login page", "scout"],
  ["implementer-deep: #43 a note store", "implementer-deep"],
  ["Implementer: Task 1", "implementer"],
  ["librarian: sort the books", "librarian"],
])("%j is from a %s", (title, role) => {
  expect(roleOf(title)).toBe(role);
});

test.each([null, "", "Ship It #318: data safety", "epic-gate A: schemas", "Epic 1322: assets", "Question: why", "fix: a typo", "feat(x): a page", "scout:", "scout:x", "https://x.test", "the scout: x"])(
  "%j names no role",
  (title) => {
    expect(roleOf(title)).toBeNull();
  },
);

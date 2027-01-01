import { expect, test } from "bun:test";
import { takeWantedSession, wantSession } from "../../../src/client/agent-chat/wanted-session.ts";

test("the next chat of a node starts with the wanted session, once", () => {
  wantSession("app-1", "issue:12", "first");
  wantSession("app-1", "issue:12", "second");
  expect(takeWantedSession("web-2", "issue:12")).toBeUndefined();
  expect(takeWantedSession("app-1", "issue:12")).toBe("second");
  expect(takeWantedSession("app-1", "issue:12")).toBeUndefined();
});

import { expect, test } from "bun:test";
import { viewIn, withNode } from "../../../src/client/inspector/view.ts";

test("the address says which view shows", () => {
  expect(viewIn("?node=issue:43&view=chat")).toBe("chat");
  expect(viewIn("?node=issue:43")).toBe("overview");
  expect(viewIn("?node=issue:43&view=nonsense")).toBe("overview");
  expect(viewIn("")).toBe("overview");
});

test("a node and its view go into the address, and the rest of it stays", () => {
  expect(withNode("?from=mail", "issue:43", "chat")).toBe("?from=mail&node=issue:43&view=chat");
  expect(withNode("?from=mail&node=issue:43&view=chat", "issue:43")).toBe("?from=mail&node=issue:43");
  // Another node starts with its overview.
  expect(withNode("?node=issue:43&view=chat", "issue:44")).toBe("?node=issue:44");
  expect(withNode("?from=mail&node=issue:43&view=chat", undefined)).toBe("?from=mail");
  expect(withNode("?node=issue:43", undefined, "chat")).toBe("");
});

test("what goes in comes out again", () => {
  for (const view of ["overview", "chat"] as const) expect(viewIn(withNode("", "issue:43", view))).toBe(view);
});

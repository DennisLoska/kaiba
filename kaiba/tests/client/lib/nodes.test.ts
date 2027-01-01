import { expect, test } from "bun:test";
import { shortName } from "../../../src/client/lib/nodes.ts";
import type { EpicNode } from "../../../src/shared/contracts.ts";

test("the short name of a node is the number of its issue, or else its label", () => {
  const node = (type: EpicNode["type"]): EpicNode => ({ type, label: "Sync", status: "running" });
  const nodes = {
    "issue:43": node("issue"),
    "issue:example-app-44": node("issue"),
    "scout:1": node("scout"),
  };
  expect(shortName(nodes, "issue:43")).toBe("#43");
  expect(shortName(nodes, "issue:example-app-44")).toBe("#44");
  expect(shortName(nodes, "scout:1")).toBe("Sync");
  expect(shortName(nodes, "issue:9")).toBeUndefined();
  expect(shortName(nodes, "constructor")).toBeUndefined();
});

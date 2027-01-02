import { expect, test } from "bun:test";
import { safeHref } from "../../../src/client/lib/links.ts";
import { epicChatPath, epicPath, knownAddress, movedTo, nodeChatPath, parseRoute, sameView } from "../../../src/client/lib/route.ts";

test.each([
  ["/", { name: "kaiba" }],
  ["", { name: "kaiba" }],
  ["/world", { name: "world" }],
  ["/world/", { name: "world" }],
  ["/world/gpu", { name: "not-found" }],
  ["/settings", { name: "settings" }],
  ["/settings/", { name: "settings" }],
  ["/settings/keys", { name: "not-found" }],
  ["/epics/example-app-42/canvas", { name: "epic", epicId: "example-app-42", view: "canvas" }],
  ["/epics/a.b_c-1/sequence/", { name: "epic", epicId: "a.b_c-1", view: "sequence" }],
  ["/epics/example-app-42/summary", { name: "epic", epicId: "example-app-42", view: "summary" }],
  ["/epics", { name: "epics" }],
  ["/epics/", { name: "epics" }],
  ["/epics/example-app-42", { name: "not-found" }],
  ["/epics/example-app-42/replay", { name: "not-found" }],
  ["/epics/example-app-42/canvas/x", { name: "not-found" }],
  ["/epics/Example/canvas", { name: "not-found" }],
  ["/epics/../canvas", { name: "not-found" }],
  ["/epics/%2e%2e/canvas", { name: "not-found" }],
  ["/epics/example-app-42/chat", { name: "epic-chat", epicId: "example-app-42" }],
  ["/epics/example-app-42/chat/", { name: "epic-chat", epicId: "example-app-42" }],
  ["/epics/example-app-42/chat/issue:43", { name: "node-chat", epicId: "example-app-42", nodeId: "issue:43" }],
  ["/epics/example-app-42/chat/issue%3a43", { name: "node-chat", epicId: "example-app-42", nodeId: "issue:43" }],
  ["/epics/a.b/chat/release:v1.2.0", { name: "node-chat", epicId: "a.b", nodeId: "release:v1.2.0" }],
  ["/epics/example-app-42/chat/orchestrator", { name: "node-chat", epicId: "example-app-42", nodeId: "orchestrator" }],
  ["/epics/example-app-42/chat/nobody", { name: "not-found" }],
  ["/epics/example-app-42/chat/issue:43/log", { name: "not-found" }],
  ["/epics/Example/chat", { name: "not-found" }],
  ["/epics/example-app-42/orchestrator", { name: "not-found" }],
  ["/chat", { name: "chat" }],
  ["/chat/", { name: "chat" }],
  ["/chat/example-app-42/issue:43", { name: "node-chat", epicId: "example-app-42", nodeId: "issue:43" }],
  ["/chat/example-app-42/issue%3A43/", { name: "node-chat", epicId: "example-app-42", nodeId: "issue:43" }],
  ["/chat/a.b/release:v1.2.0", { name: "node-chat", epicId: "a.b", nodeId: "release:v1.2.0" }],
  ["/chat/example-app-42", { name: "not-found" }],
  ["/chat/example-app-42/issue:43/log", { name: "not-found" }],
  ["/chat/example-app-42/canvas", { name: "not-found" }],
  ["/chat/example-app-42/task:43", { name: "not-found" }],
  ["/chat/Example/issue:43", { name: "not-found" }],
  ["/chat/../issue:43", { name: "not-found" }],
  ["/epics/example-app-42/issue:43", { name: "not-found" }],
  ["/other", { name: "not-found" }],
] as const)("parseRoute(%p)", (path, route) => {
  expect(parseRoute(path)).toEqual(route);
});

test.each([
  ["/resources", "/world"],
  ["/resources/", "/world"],
  ["/resources/gpu", undefined],
  ["/resource", undefined],
  ["/world", undefined],
  ["/", undefined],
  ["/chat/example-app-42/issue:43", "/epics/example-app-42/chat/issue:43"],
  ["/chat/a.b/release%3Av1.2.0/", "/epics/a.b/chat/release:v1.2.0"],
  ["/chat/example-app-42/nobody", undefined],
  ["/chat/example-app-42", undefined],
  // The page sends it to the epic at hand.
  ["/chat", undefined],
  ["/epics/example-app-42/chat/issue:43", undefined],
  ["/epics/resources/canvas", undefined],
  // The assistant of an epic is now the orchestrator chat of that epic, also with a trailing slash.
  ["/epics/example-app-42/chat", "/epics/example-app-42/chat/orchestrator"],
  ["/epics/example-app-42/chat/", "/epics/example-app-42/chat/orchestrator"],
  ["/epics/example-app-42/canvas", undefined],
])("movedTo(%p)", (path, target) => {
  expect(movedTo(path)).toBe(target);
});

test("the paths of an epic are the inverse of parseRoute", () => {
  expect(parseRoute(epicChatPath("example-app-42"))).toEqual({ name: "epic-chat", epicId: "example-app-42" });
  expect(epicPath("example-app-42", "sequence")).toBe("/epics/example-app-42/sequence");
  const path = nodeChatPath("example-app-42", "issue:43");
  expect(path).toBe("/epics/example-app-42/chat/issue:43");
  expect(parseRoute(path)).toEqual({ name: "node-chat", epicId: "example-app-42", nodeId: "issue:43" });
});

test.each([
  ["https://github.com/example/app/pull/51", "https://github.com/example/app/pull/51"],
  ["t3-thread://v2/example/43", "t3-thread://v2/example/43"],
  ["http://example.com/", undefined],
  ["javascript:alert(1)", undefined],
  [" JaVaScRiPt:alert(1)", undefined],
  ["data:text/html,x", undefined],
  ["/relative", undefined],
  ["", undefined],
  [null, undefined],
  [undefined, undefined],
])("safeHref(%p)", (url, href) => {
  expect(safeHref(url)).toBe(href);
});

test.each([
  ["/", "/"],
  ["/settings", "/settings"],
  ["/epics/example-app-42/canvas?node=issue:43", "/epics/example-app-42/canvas?node=issue:43"],
  ["/epics/example-app-42/canvas?node=issue:43&x=1#top", "/epics/example-app-42/canvas?node=issue:43"],
  ["/chat", "/chat"],
  ["/epics", "/epics"],
  ["/resources", undefined],
  ["/epics/example-app-42/chat/orchestrator", "/epics/example-app-42/chat/orchestrator"],
  ["/chat/example-app-42/issue:43?x=1", "/epics/example-app-42/chat/issue:43"],
  ["/epics/example-app-42/chat", "/epics/example-app-42/chat/orchestrator"],
  ["/epics/example-app-42/chat?x=1", "/epics/example-app-42/chat/orchestrator"],
  ["/chat/example-app-42", undefined],
  ["/epics/../world", "/world"],
  // As a link, two slashes at the start would lead to another host.
  ["/.//world", "/world"],
  ["/..//world", "/world"],
  ["/.\\/world?node=issue:43", "/world?node=issue:43"],
  ["/nowhere", undefined],
  ["/api/epics", undefined],
  ["world", undefined],
  ["//evil.example/world", undefined],
  ["/\\evil.example/world", undefined],
  ["/\t/evil.example/world", undefined],
  ["https://evil.example/world", undefined],
  ["javascript:alert(1)", undefined],
  ["", undefined],
  [null, undefined],
  [{ address: "/world" }, undefined],
  [`/world?node=${"x".repeat(600)}`, undefined],
])("knownAddress(%p)", (address, known) => {
  expect(knownAddress(address)).toBe(known);
});

test.each([
  ["/", "/epics/b/canvas"],
  ["/epics", "/epics/b/canvas"],
  ["/world", "/epics/b/canvas"],
  ["/epics/a/canvas", "/epics/b/canvas"],
  ["/epics/a/summary", "/epics/b/summary"],
  // Every chat of an epic leads to the orchestrator chat of the other one.
  ["/chat", "/epics/b/chat/orchestrator"],
  ["/epics/a/chat", "/epics/b/chat/orchestrator"],
  ["/epics/a/chat/issue:43", "/epics/b/chat/orchestrator"],
  ["/epics/a/chat/orchestrator", "/epics/b/chat/orchestrator"],
  ["/epics/a/chat/", "/epics/b/chat/orchestrator"],
])("sameView(%p)", (path, other) => {
  expect(sameView(parseRoute(path), "b")).toBe(other);
});

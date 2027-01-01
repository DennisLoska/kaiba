import { expect, test } from "bun:test";
import { findNodes, theOne } from "../../../server/ai/find.ts";
import type { EpicNode, EpicState } from "../../../src/shared/contracts.ts";

const node = (label: string, extra: Partial<EpicNode> = {}): EpicNode => ({ type: "issue", label, status: "running", ...extra });
const epic = (epic_id: string, title: string, nodes: Record<string, EpicNode>) =>
  ({ epic_id, epic: { title, repo: "example/app" }, nodes }) as unknown as EpicState;
const pr = (number: number) => ({ pr: { number } }) as Partial<EpicNode>;

const OFFLINE = epic("app-1", "Offline mode", {
  "issue:12": node("Add a note store"),
  "issue:120": node("Login page, part 12"),
  "issue:13": node("Sync the notes", pr(77)),
  "scout:api": node("Look at the API", { type: "scout" }),
  "phase:execution": node("Execution", { type: "phase" }),
});
const BILLING = epic("web-2", "Billing", {
  "issue:12": node("Show the invoice"),
  "issue:web-14": node("Größe der Login-Seite", pr(12)),
});
const ALL = [OFFLINE, BILLING];

const ids = (query: string, epics = ALL) => findNodes(epics, query).map(({ state, nodeId }) => `${state.epic_id}/${nodeId}`);

test.each([
  // The last one has the pull request 12, and nobody has said that they mean the issue.
  ["12", ["app-1/issue:12", "web-2/issue:12", "web-2/issue:web-14"]],
  ["#12", ["app-1/issue:12", "web-2/issue:12", "web-2/issue:web-14"]],
  ["Node 12", ["app-1/issue:12", "web-2/issue:12", "web-2/issue:web-14"]],
  ["PR 12", ["web-2/issue:web-14"]],
  ["the pull request #12", ["web-2/issue:web-14"]],
  ["PR 13", []],
  ["issue 77", []],
  ["77", ["app-1/issue:13"]],
  ["the issue #012", ["app-1/issue:12", "web-2/issue:12"]],
  ["issue:12", ["app-1/issue:12", "web-2/issue:12"]],
  ["14", ["web-2/issue:web-14"]],
  ["PR 77", ["app-1/issue:13"]],
  ["scout:api", ["app-1/scout:api"]],
  ["note store", ["app-1/issue:12"]],
  ["the login page", ["app-1/issue:120"]],
  ["login", ["app-1/issue:120", "web-2/issue:web-14"]],
  ["GRÖSSE", []],
  ["größe", ["web-2/issue:web-14"]],
  ["node 12 in billing", ["web-2/issue:12", "web-2/issue:web-14"]],
  ["12 invoice", ["web-2/issue:12"]],
  ["billing", ["web-2/issue:12", "web-2/issue:web-14"]],
  ["999", []],
  ["1", []],
  ["the node", []],
  ["", []],
])("findNodes(%p)", (query, expected) => {
  expect(ids(query)).toEqual(expected);
});

test("the only one counts, or the only one that the page shows", () => {
  const found = findNodes(ALL, "issue 12");
  const one = (shown: Parameters<typeof theOne>[1], from = found) => theOne(from, shown)?.state.epic_id ?? null;
  expect(one(null)).toBeNull();
  expect(one({ epicId: "other", nodeId: null })).toBeNull();
  expect(one({ epicId: "web-2", nodeId: null })).toBe("web-2");
  expect(one({ epicId: "app-1", nodeId: "issue:13" })).toBe("app-1");
  expect(one(null, findNodes(ALL, "13"))).toBe("app-1");
  expect(one({ epicId: "app-1", nodeId: null }, [])).toBeNull();
  // The issue of one epic and the pull request of another.
  const mixed = findNodes([epic("a-1", "A", { "issue:5": node("x") }), epic("b-2", "B", { "issue:6": node("y", pr(5)) })], "5");
  expect(theOne(mixed, null)).toBeNull();
  expect(theOne(mixed, { epicId: "b-2", nodeId: null })?.nodeId).toBe("issue:6");
  // Two in the epic of the page: only the node that it shows can decide.
  const named = findNodes(ALL, "billing");
  expect(theOne(named, { epicId: "web-2", nodeId: null })).toBeNull();
  expect(theOne(named, { epicId: "web-2", nodeId: "issue:12" })?.nodeId).toBe("issue:12");
});

import { expect, test } from "bun:test";
import { edgeTone } from "../../../src/client/canvas/edge-tone.ts";
import type { EpicNode, NodeStatus } from "../../../src/shared/contracts.ts";

const running = { url: "t3-thread://v2/example/1", status: "running" };

function node(status: NodeStatus, extra: Partial<EpicNode> = {}): EpicNode {
  return { type: "issue", label: "Issue", status, ...extra };
}

test("a waiting end with a running thread is active", () => {
  expect(edgeTone(node("passed"), node("waiting", { thread: running }))).toBe("active");
});

test("a waiting end without any agent is done", () => {
  expect(edgeTone(node("passed"), node("waiting"))).toBe("done");
});

test("a blocked end with a running thread is stuck", () => {
  expect(edgeTone(node("passed"), node("blocked", { thread: running }))).toBe("stuck");
});

test("a merged end with a stale running thread is done", () => {
  expect(edgeTone(node("passed"), node("merged", { thread: running }))).toBe("done");
});

test("a failed end is stuck", () => {
  expect(edgeTone(node("passed"), node("failed"))).toBe("stuck");
});

test("a failed start with an active end is active", () => {
  expect(edgeTone(node("failed"), node("running"))).toBe("active");
});

test("a failed start otherwise is stuck", () => {
  expect(edgeTone(node("failed"), node("pending"))).toBe("stuck");
  expect(edgeTone(node("failed"), node("passed"))).toBe("stuck");
});

test("a pending end is idle", () => {
  expect(edgeTone(node("passed"), node("pending"))).toBe("idle");
});

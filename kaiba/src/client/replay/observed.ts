import type { EpicNode, NodeStatus } from "../../shared/contracts.ts";
import type { EpicTruth, NodeTruth } from "../../shared/truth.ts";

type Nodes = Readonly<Record<string, EpicNode>>;

/**
 * The node as it is really doing, for everything that a live page shows. It is `node` itself where the log is
 * right. A status that only repeats the log is ignored, as the events can be newer than that answer.
 */
export function observedNode(node: EpicNode, truth: NodeTruth | undefined): EpicNode {
  // What the log has as done stays so. The last reading of its thread and of GitHub can be older than that.
  if (!truth || DONE.includes(node.status)) return node;
  const next = { ...node };
  if (truth.reason !== "event") next.status = truth.status;
  if (truth.thread && node.thread) {
    const isRunning = truth.thread.state === "running";
    if (isRunning !== (node.thread.status === "running")) {
      next.thread = { ...node.thread, status: isRunning ? "running" : truth.thread.state };
    }
  }
  const { pr } = truth;
  if (pr && node.pr?.number === pr.number) {
    // It can have been read before the event that ended it.
    const isOlder = node.pr.state !== "open" && pr.state === "open";
    if (isOlder) return isUnchanged(next, node) ? node : next;
    if (pr.state !== node.pr.state) next.pr = { ...node.pr, state: pr.state };
    if (pr.checks !== "none" && pr.checks !== node.ci?.state) next.ci = { ...node.ci, state: pr.checks };
  }
  return isUnchanged(next, node) ? node : next;
}

const DONE: readonly NodeStatus[] = ["merged", "passed", "skipped"];

const isUnchanged = (next: EpicNode, node: EpicNode) =>
  next.status === node.status && next.thread === node.thread && next.pr === node.pr && next.ci === node.ci;

/** All nodes of a live page. A replay uses the state of its moment as it is. */
export function observedNodes(nodes: Nodes, truth: EpicTruth | undefined): Nodes {
  if (!truth) return nodes;
  const all = Object.entries(nodes).map(([id, node]) => [id, observedNode(node, truth.nodes[id])] as const);
  return all.every(([id, node]) => node === nodes[id]) ? nodes : Object.fromEntries(all);
}

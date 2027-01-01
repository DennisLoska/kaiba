import { type EpicNode, TERMINAL_NODE_STATUSES } from "./contracts.ts";

/** Whether an agent works on this node. A coordinator marks it as waiting while its PR is open. */
export function isActive(node: EpicNode): boolean {
  // Many merged nodes still say that their thread runs.
  if (TERMINAL_NODE_STATUSES.includes(node.status)) return false;
  if (node.status === "running" || node.thread?.status === "running") return true;
  return node.council !== undefined && node.council.verdict === undefined;
}

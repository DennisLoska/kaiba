import type { EpicNode } from "../../shared/contracts.ts";
import { isActive } from "./jobs.ts";

export type EdgeTone = "idle" | "done" | "active" | "stuck";

/** What an edge says follows from the node that waits at its end. */
export function edgeTone(from: EpicNode, to: EpicNode): EdgeTone {
  if (to.status === "blocked" || to.status === "failed") return "stuck";
  if (isActive(to)) return "active";
  if (from.status === "failed") return "stuck";
  return ["passed", "merged", "waiting"].includes(to.status) ? "done" : "idle";
}

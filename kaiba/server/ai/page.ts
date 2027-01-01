import { epicChatPath, epicPath, type EpicView, nodeChatPath, ORCHESTRATOR, parseRoute } from "../../src/client/lib/route.ts";
import type { KaibaDb } from "../db.ts";

const MAX_ADDRESS_CHARS = 500;

/** The address of a view of an epic, with a node that it selects. */
export function epicAddress(epicId: string, view: EpicView, nodeId?: string): string {
  return epicPath(epicId, view) + (nodeId === undefined ? "" : `?node=${nodeId}`);
}

/**
 * The page that the user looks at, from the header that the page sends. The result goes into the system
 * prompt, so it is built from the routes and the IDs that Kaiba knows, and never from the header itself.
 */
export function validatePage(header: string | null, db: Pick<KaibaDb, "getEpicMeta">): string | null {
  if (!header || header.length > MAX_ADDRESS_CHARS || !/^\/(?![/\\])/.test(header)) return null;
  const [path = "", query = ""] = (header.split("#")[0] ?? "").split("?");
  const route = parseRoute(path);
  if (route.name === "not-found") return null;
  // The name of every other page is its path.
  if (!("epicId" in route)) return route.name === "kaiba" ? "/" : `/${route.name}`;
  const nodes = db.getEpicMeta(route.epicId)?.state.nodes;
  if (!nodes) return null;
  if (route.name === "epic-chat") return epicChatPath(route.epicId);
  if (route.name === "node-chat") {
    return route.nodeId === ORCHESTRATOR || Object.hasOwn(nodes, route.nodeId) ? nodeChatPath(route.epicId, route.nodeId) : null;
  }
  const node = new URLSearchParams(query).get("node");
  return epicAddress(route.epicId, route.view, node !== null && Object.hasOwn(nodes, node) ? node : undefined);
}

/** The epic and the node that a page of `validatePage` shows, or null when it shows no epic. */
export function shownOn(page: string | null): { readonly epicId: string; readonly nodeId: string | null } | null {
  if (page === null) return null;
  const [path = "", query = ""] = page.split("?");
  const route = parseRoute(path);
  if (!("epicId" in route)) return null;
  if (route.name !== "node-chat") return { epicId: route.epicId, nodeId: new URLSearchParams(query).get("node") };
  // The orchestrator is no node, so nothing may look for one with its name.
  return { epicId: route.epicId, nodeId: route.nodeId === ORCHESTRATOR ? null : route.nodeId };
}

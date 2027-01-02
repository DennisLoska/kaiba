import { EPIC_ID_PATTERN, NODE_ID_PATTERN } from "../../shared/contracts.ts";

export const EPIC_VIEWS = ["canvas", "sequence", "summary"] as const;
export type EpicView = (typeof EPIC_VIEWS)[number];

export const WORLD_PATH = "/world";
export const SETTINGS_PATH = "/settings";
/** The Kaiba page of the epic at hand. It leads to the address of that epic. */
export const KAIBA_PATH = "/";
export const EPICS_PATH = "/epics";
/** The chats of the epic at hand. It leads to its orchestrator, and stays only while there is no epic. */
export const CHAT_PATH = "/chat";
/** In the place of a node, the chat with the agent that runs the epic. No node has this ID. */
export const ORCHESTRATOR = "orchestrator";

export type Route =
  | { name: "kaiba" }
  | { name: "epics" }
  | { name: "world" }
  | { name: "settings" }
  | { name: "chat" }
  | { name: "epic-chat"; epicId: string }
  /** The node can also be `ORCHESTRATOR`. */
  | { name: "node-chat"; epicId: string; nodeId: string }
  | { name: "epic"; epicId: string; view: EpicView }
  | { name: "not-found" };

export function parseRoute(pathname: string): Route {
  const [first, epicId, view, node, ...rest] = pathname.split("/").filter(Boolean);
  if (first === undefined) return { name: "kaiba" };
  if (epicId === undefined) {
    const page = PAGES.find(({ path }) => path === `/${first}`);
    return { name: page?.name ?? "not-found" };
  }
  if (rest.length > 0 || view === undefined || !EPIC_ID_PATTERN.test(epicId)) return { name: "not-found" };
  // The address of a chat before it was a view of its epic.
  if (`/${first}` === CHAT_PATH) return node === undefined ? nodeChat(epicId, view) : { name: "not-found" };
  if (`/${first}` !== EPICS_PATH) return { name: "not-found" };
  if (view === "chat") return node === undefined ? { name: "epic-chat", epicId } : nodeChat(epicId, node);
  return node === undefined && isEpicView(view) ? { name: "epic", epicId, view } : { name: "not-found" };
}

const PAGES = [
  { path: EPICS_PATH, name: "epics" },
  { path: WORLD_PATH, name: "world" },
  { path: SETTINGS_PATH, name: "settings" },
  { path: CHAT_PATH, name: "chat" },
] as const;

function nodeChat(epicId: string, node: string): Route {
  // Some programs encode the ":" of a link.
  const nodeId = node.replace(/%3a/i, ":");
  const isKnown = nodeId === ORCHESTRATOR || NODE_ID_PATTERN.test(nodeId);
  return isKnown ? { name: "node-chat", epicId, nodeId } : { name: "not-found" };
}

const MAX_ADDRESS_CHARS = 500;

/**
 * `address` in the form that Kaiba opens, or `undefined` when it is no page of Kaiba. The chat gets its
 * addresses from a model, so each of them goes through this function.
 */
export function knownAddress(address: unknown): string | undefined {
  if (typeof address !== "string" || address.length > MAX_ADDRESS_CHARS) return undefined;
  // Any other base, because only its origin matters: "//host" and "/\host" lead away from it.
  const base = "https://kaiba.invalid";
  if (!address.startsWith("/") || !URL.canParse(address, base)) return undefined;
  const url = new URL(address, base);
  if (url.origin !== base || parseRoute(url.pathname).name === "not-found") return undefined;
  const node = url.searchParams.get("node");
  // "/.//world" has two slashes here, and a link would take what follows them for a host.
  const clean = url.pathname.replace(/^\/+/, "/");
  const path = movedTo(clean) ?? clean;
  return path + (node === null ? "" : `?node=${encodeURIComponent(node).replaceAll("%3A", ":")}`);
}

/** Where a page is now that had another address before. */
export function movedTo(pathname: string): string | undefined {
  if (/^\/resources\/?$/.test(pathname)) return WORLD_PATH;
  const route = parseRoute(pathname);
  // The chat of an epic without a node was the assistant's, and is the orchestrator's now.
  if (route.name === "epic-chat") return nodeChatPath(route.epicId, ORCHESTRATOR);
  const isOld = pathname.startsWith(`${CHAT_PATH}/`) && route.name === "node-chat";
  return isOld ? nodeChatPath(route.epicId, route.nodeId) : undefined;
}

export function epicPath(epicId: string, view: EpicView): string {
  return `/epics/${epicId}/${view}`;
}

/** The chats of an epic. By itself it leads to the orchestrator. */
export function epicChatPath(epicId: string): string {
  return `/epics/${epicId}/chat`;
}

/** The chat with the agent of a node. */
export function nodeChatPath(epicId: string, nodeId: string): string {
  return `${epicChatPath(epicId)}/${nodeId}`;
}

/** The same view as `route`, of another epic. A node of one epic is not in another one, but each has an orchestrator,
 * so every chat leads to that one. */
export function sameView(route: Route, epicId: string): string {
  if (route.name === "epic") return epicPath(epicId, route.view);
  if (route.name === "chat" || route.name === "epic-chat" || route.name === "node-chat") {
    return nodeChatPath(epicId, ORCHESTRATOR);
  }
  return epicPath(epicId, "canvas");
}

function isEpicView(view: string): view is EpicView {
  return (EPIC_VIEWS as readonly string[]).includes(view);
}

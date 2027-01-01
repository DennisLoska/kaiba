import { EPIC_ID_PATTERN, NODE_ID_PATTERN } from "../../shared/contracts.ts";

export const EPIC_VIEWS = ["canvas", "sequence", "summary"] as const;
export type EpicView = (typeof EPIC_VIEWS)[number];

export const WORLD_PATH = "/world";
export const SETTINGS_PATH = "/settings";
/** The assistant. Below it are the chats with the agent of one node, see `nodeChatPath`. */
export const CHAT_PATH = "/chat";

export type Route =
  | { name: "dashboard" }
  | { name: "world" }
  | { name: "settings" }
  | { name: "chat" }
  | { name: "node-chat"; epicId: string; nodeId: string }
  | { name: "epic"; epicId: string; view: EpicView }
  | { name: "not-found" };

export function parseRoute(pathname: string): Route {
  const [first, epicId, last, ...rest] = pathname.split("/").filter(Boolean);
  if (first === undefined) return { name: "dashboard" };
  if (`/${first}` === WORLD_PATH && epicId === undefined) return { name: "world" };
  if (`/${first}` === SETTINGS_PATH && epicId === undefined) return { name: "settings" };
  if (`/${first}` === CHAT_PATH && epicId === undefined) return { name: "chat" };
  if (epicId === undefined || last === undefined || rest.length > 0) return { name: "not-found" };
  if (!EPIC_ID_PATTERN.test(epicId)) return { name: "not-found" };
  if (`/${first}` === CHAT_PATH) {
    // Some programs encode the ":" of a link.
    const nodeId = last.replace(/%3a/i, ":");
    return NODE_ID_PATTERN.test(nodeId) ? { name: "node-chat", epicId, nodeId } : { name: "not-found" };
  }
  if (first !== "epics" || !isEpicView(last)) return { name: "not-found" };
  return { name: "epic", epicId, view: last };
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
  const path = url.pathname.replace(/^\/+/, "/");
  return path + (node === null ? "" : `?node=${encodeURIComponent(node).replaceAll("%3A", ":")}`);
}

/** Where a page is now that had another address before. */
export function movedTo(pathname: string): string | undefined {
  return /^\/resources\/?$/.test(pathname) ? WORLD_PATH : undefined;
}

export function epicPath(epicId: string, view: EpicView): string {
  return `/epics/${epicId}/${view}`;
}

/** The chat with the agent of a node. */
export function nodeChatPath(epicId: string, nodeId: string): string {
  return `${CHAT_PATH}/${epicId}/${nodeId}`;
}

function isEpicView(view: string): view is EpicView {
  return (EPIC_VIEWS as readonly string[]).includes(view);
}

import { EPIC_ID_PATTERN } from "../../shared/contracts.ts";

export const EPIC_VIEWS = ["canvas", "sequence", "summary"] as const;
export type EpicView = (typeof EPIC_VIEWS)[number];

export const WORLD_PATH = "/world";
export const SETTINGS_PATH = "/settings";

export type Route =
  | { name: "dashboard" }
  | { name: "world" }
  | { name: "settings" }
  | { name: "epic"; epicId: string; view: EpicView }
  | { name: "not-found" };

export function parseRoute(pathname: string): Route {
  const [first, epicId, view, ...rest] = pathname.split("/").filter(Boolean);
  if (first === undefined) return { name: "dashboard" };
  if (`/${first}` === WORLD_PATH && epicId === undefined) return { name: "world" };
  if (`/${first}` === SETTINGS_PATH && epicId === undefined) return { name: "settings" };
  if (first !== "epics" || epicId === undefined || rest.length > 0) return { name: "not-found" };
  if (!EPIC_ID_PATTERN.test(epicId) || !isEpicView(view)) return { name: "not-found" };
  return { name: "epic", epicId, view };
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

function isEpicView(view: string | undefined): view is EpicView {
  return (EPIC_VIEWS as readonly (string | undefined)[]).includes(view);
}

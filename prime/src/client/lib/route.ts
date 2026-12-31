import { EPIC_ID_PATTERN } from "../../shared/contracts.ts";

export const EPIC_VIEWS = ["canvas", "sequence", "summary"] as const;
export type EpicView = (typeof EPIC_VIEWS)[number];

export type Route =
  | { name: "dashboard" }
  | { name: "epic"; epicId: string; view: EpicView }
  | { name: "not-found" };

export function parseRoute(pathname: string): Route {
  const [first, epicId, view, ...rest] = pathname.split("/").filter(Boolean);
  if (first === undefined) return { name: "dashboard" };
  if (first !== "epics" || epicId === undefined || rest.length > 0) return { name: "not-found" };
  if (!EPIC_ID_PATTERN.test(epicId) || !isEpicView(view)) return { name: "not-found" };
  return { name: "epic", epicId, view };
}

export function epicPath(epicId: string, view: EpicView): string {
  return `/epics/${epicId}/${view}`;
}

function isEpicView(view: string | undefined): view is EpicView {
  return (EPIC_VIEWS as readonly (string | undefined)[]).includes(view);
}

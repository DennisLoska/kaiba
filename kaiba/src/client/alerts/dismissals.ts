import type { WorldSnapshot } from "../../shared/contracts.ts";
import type { Store } from "../canvas/storage.ts";
import { isRecord } from "../lib/util.ts";
import { type Alert, epicAlertId, POSTGRES_ID, TMP_ID } from "./alerts.ts";

/** The signature that each alert had when it was dismissed, by its id. */
export type Dismissals = Readonly<Record<string, string>>;

const KEY = "kaiba:alerts:dismissed";

export function loadDismissals(store: Store | undefined): Dismissals {
  try {
    const saved: unknown = JSON.parse(store?.getItem(KEY) ?? "{}");
    if (!isRecord(saved)) return {};
    const texts = Object.entries(saved).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string",
    );
    return Object.fromEntries(texts);
  } catch {
    // Someone else's data under this key, or storage that cannot be read.
    return {};
  }
}

export function saveDismissals(store: Store | undefined, all: Dismissals): void {
  try {
    if (Object.keys(all).length > 0) store?.setItem(KEY, JSON.stringify(all));
    else store?.removeItem(KEY);
  } catch {
    // Then the page remembers it only until it is closed.
  }
}

export const isDismissed = (all: Dismissals, { id, signature }: Alert) =>
  Object.hasOwn(all, id) && all[id] === signature;

/** Forgets what is over, so the same trouble shows again when it comes back. */
export function pruneDismissals(
  all: Dismissals,
  present: readonly Alert[],
  isKnown: (id: string) => boolean,
): Dismissals {
  const ids = new Set(present.map(({ id }) => id));
  const entries = Object.entries(all);
  const left = entries.filter(([id]) => ids.has(id) || !isKnown(id));
  return left.length === entries.length ? all : Object.fromEntries(left);
}

/**
 * Whether the page can tell if an alert is there. If not, an alert that is missing may still be going
 * on: a replay shows the hazards of the past, and a host does not always answer.
 */
export function knownIds(options: {
  epicId: string;
  live: boolean;
  world: WorldSnapshot | undefined;
}): (id: string) => boolean {
  const { epicId, live, world } = options;
  return (id) => {
    if (id.startsWith(epicAlertId(epicId, ""))) return live;
    if (!world || !id.startsWith("host:")) return false;
    if (id === TMP_ID) return world.tmp !== null;
    if (id === POSTGRES_ID) return world.postgres !== "unknown";
    return true;
  };
}

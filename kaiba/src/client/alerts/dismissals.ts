import type { WorldSnapshot } from "../../shared/contracts.ts";
import type { Store } from "../canvas/storage.ts";
import { isRecord } from "../lib/util.ts";
import { waitsInCircles } from "../world/waiting.ts";
import {
  type Alert,
  epicAlertId,
  POSTGRES_ID,
  questionAlertId,
  STARVED_ID,
  TMP_ID,
  waitAlertId,
} from "./alerts.ts";

/** The signature that each alert had when it was dismissed, by its id. */
export type Dismissals = Readonly<Record<string, string>>;

const KEY = "kaiba:alerts:dismissed";

export const loadDismissals = (store: Store | undefined): Dismissals => read(store) ?? {};

/** `undefined` when the storage cannot be read. */
function read(store: Store | undefined): Dismissals | undefined {
  let text: string | null;
  try {
    if (!store) return undefined;
    text = store.getItem(KEY);
  } catch {
    return undefined;
  }
  try {
    const saved: unknown = JSON.parse(text ?? "{}");
    if (!isRecord(saved)) return {};
    const texts = Object.entries(saved).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string",
    );
    return Object.fromEntries(texts);
  } catch {
    // Someone else's data under this key.
    return {};
  }
}

/** Whether it worked. If not, the page remembers them only until it is closed. */
export function saveDismissals(store: Store | undefined, all: Dismissals): boolean {
  try {
    if (!store) return false;
    if (Object.keys(all).length > 0) store.setItem(KEY, JSON.stringify(all));
    else store.removeItem(KEY);
    return true;
  } catch {
    return false;
  }
}

/** The dismissals as this page knows them. */
export function openDismissals(store: Store | undefined) {
  let all = loadDismissals(store);
  let isSaved = true;
  return {
    /**
     * Changes what is stored now, because other tabs dismiss and forget too. Only a storage that does
     * not work makes the page rely on its own memory.
     */
    update(change: (all: Dismissals) => Dismissals): Dismissals {
      all = change((isSaved ? read(store) : undefined) ?? all);
      isSaved = saveDismissals(store, all);
      return all;
    },
  };
}

export const isDismissed = (all: Dismissals, { id, signature }: Alert) =>
  Object.hasOwn(all, id) && all[id] === signature;

/** Forgets what is over or changed, so the same trouble shows again when it comes back. */
export function pruneDismissals(
  all: Dismissals,
  present: readonly Alert[],
  isKnown: (id: string) => boolean,
): Dismissals {
  const signatures = new Map(present.map(({ id, signature }) => [id, signature]));
  const entries = Object.entries(all);
  const left = entries.filter(([id, signature]) => signatures.get(id) === signature || !isKnown(id));
  return left.length === entries.length ? all : Object.fromEntries(left);
}

/**
 * Whether the page can tell if an alert is there. If not, an alert that is missing may still be going
 * on: a replay shows the hazards of the past, a host does not always answer, and a server that has just
 * started does not know who waits.
 */
export function knownIds(options: {
  epicId: string;
  live: boolean;
  waitsReady: boolean;
  /** Whether the server has read the threads, where the questions are. */
  threadsReady: boolean;
  world: WorldSnapshot | undefined;
}): (id: string) => boolean {
  const { epicId, live, waitsReady, threadsReady, world } = options;
  // A wait that is part of a circle has an alert of the circle, and is no shorter for that.
  const inCircle = waitsInCircles(world?.waits ?? []);
  return (id) => {
    if (id.startsWith(waitAlertId(epicId, ""))) return live && waitsReady;
    if (id.startsWith(questionAlertId(epicId, null))) return live && threadsReady;
    if (id.startsWith(epicAlertId(epicId, ""))) return live;
    if (!world || !id.startsWith("host:")) return false;
    if (id === TMP_ID) return world.tmp !== null;
    if (id === POSTGRES_ID) return world.postgres !== "unknown";
    if (id.startsWith(STARVED_ID)) return !inCircle.has(id.slice(STARVED_ID.length));
    return true;
  };
}

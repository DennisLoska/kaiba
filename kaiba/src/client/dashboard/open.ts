import type { Store } from "../canvas/storage.ts";
import { isRecord } from "../lib/util.ts";

const KEY = "kaiba:epics:list";

/** What somebody has opened in the list of epics. */
export interface Open {
  /** Their IDs. */
  epics: ReadonlySet<string>;
  /** The group of the epics that are done. Undefined until somebody opens or closes it. */
  done: boolean | undefined;
}

export function loadOpen(store: Store | undefined): Open {
  let saved: unknown;
  try {
    saved = JSON.parse(store?.getItem(KEY) ?? "{}");
  } catch {
    // Someone else's data under this key, or storage that cannot be read.
  }
  const { epics, done } = isRecord(saved) ? saved : {};
  return {
    epics: new Set(Array.isArray(epics) ? epics.filter((id): id is string => typeof id === "string") : []),
    done: typeof done === "boolean" ? done : undefined,
  };
}

export function saveOpen(store: Store | undefined, { epics, done }: Open): void {
  try {
    store?.setItem(KEY, JSON.stringify({ epics: [...epics], done }));
  } catch {
    // A full storage only costs the memory of this choice.
  }
}

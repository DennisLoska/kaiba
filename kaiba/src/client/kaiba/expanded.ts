import type { Store } from "../canvas/storage.ts";
import { isRecord } from "../lib/util.ts";

const KEY = "kaiba:epics:agents";

/** Which epics of the sidebar show their agents. */
export interface Expanded {
  epics: Readonly<Record<string, boolean>>;
  /** Epics whose done agents are in sight. */
  done: ReadonlySet<string>;
}

export function loadExpanded(store: Store | undefined): Expanded {
  let saved: unknown;
  try {
    saved = JSON.parse(store?.getItem(KEY) ?? "{}");
  } catch {
    // Someone else's data under this key, or storage that cannot be read.
  }
  const { epics, done } = isRecord(saved) ? saved : {};
  return {
    epics: isRecord(epics)
      ? Object.fromEntries(
          Object.entries(epics).filter((entry): entry is [string, boolean] => typeof entry[1] === "boolean"),
        )
      : {},
    done: new Set(Array.isArray(done) ? done.filter((id): id is string => typeof id === "string") : []),
  };
}

export function saveExpanded(store: Store | undefined, { epics, done }: Expanded): void {
  try {
    store?.setItem(KEY, JSON.stringify({ epics, done: [...done] }));
  } catch {
    // A full storage only costs the memory of this choice.
  }
}

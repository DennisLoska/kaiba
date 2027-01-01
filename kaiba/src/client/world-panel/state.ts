import { createSignal } from "solid-js";
import { browserStore, type Store } from "../canvas/storage.ts";
import { isRecord } from "../lib/util.ts";
import type { Choice } from "./rows.ts";

const KEY = "kaiba:world-panel";

interface Saved {
  open: boolean;
  rows: Choice;
  gpus?: readonly string[];
}

/** The part of `window` that says what another tab has stored. */
type Tabs = Pick<Window, "addEventListener">;

/** What the browser remembers about the panel. Every tab and every page shows the same. */
export function createPanelState(store: Store | undefined, tabs: Tabs | undefined) {
  const read = () => {
    try {
      return parseSaved(store?.getItem(KEY));
    } catch {
      // Storage that cannot be read, for example in private mode.
      return undefined;
    }
  };
  const [saved, setSaved] = createSignal<Saved>(read() ?? parseSaved(null));
  /** Whether the storage has what this page shows. It can be full, and then it only has what was before. */
  let isStored = store !== undefined;
  tabs?.addEventListener("storage", (event) => {
    // Without a key, all of the storage was cleared.
    if (event.key !== KEY && event.key !== null) return;
    setSaved(read() ?? saved());
    isStored = true;
  });
  const change = (part: (before: Saved) => Partial<Saved>) => {
    // From the storage, as another tab may have changed it a moment ago.
    const before = (isStored ? read() : undefined) ?? saved();
    const next = { ...before, ...part(before) };
    setSaved(next);
    try {
      store?.setItem(KEY, JSON.stringify(next));
      isStored = store !== undefined;
    } catch {
      // A full storage only costs the memory of this choice, not the choice itself.
      isStored = false;
    }
  };
  return {
    isOpen: () => saved().open,
    setOpen: (open: boolean) => change(() => ({ open })),
    choice: () => saved().rows,
    choose: (row: string, isShown: boolean) =>
      change(({ rows }) => ({ rows: { ...rows, [row]: isShown } })),
    /** The GPUs of the last visit, `undefined` before the first one. */
    lastGpus: () => saved().gpus,
    rememberGpus(names: readonly string[]) {
      if (JSON.stringify(names) !== JSON.stringify(saved().gpus)) change(() => ({ gpus: [...names] }));
    },
  };
}

/** Only what has the right type, as the storage can hold anything. */
function parseSaved(text: string | null | undefined): Saved {
  let value: unknown;
  try {
    value = JSON.parse(text ?? "{}");
  } catch {
    value = {};
  }
  const { open, rows, gpus } = isRecord(value) ? value : {};
  const choices = Object.entries(isRecord(rows) ? rows : {}).filter(
    (entry): entry is [string, boolean] => typeof entry[1] === "boolean",
  );
  return {
    open: open === true,
    rows: Object.fromEntries(choices),
    ...(Array.isArray(gpus) && gpus.every((name) => typeof name === "string") ? { gpus } : {}),
  };
}

/** The one of this page. */
export const panelState = createPanelState(
  browserStore(),
  typeof window === "undefined" ? undefined : window,
);

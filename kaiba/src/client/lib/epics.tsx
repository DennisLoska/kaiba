import {
  type Accessor,
  createComputed,
  createContext,
  createMemo,
  createSignal,
  type ParentProps,
  useContext,
} from "solid-js";
import type { EpicListItem, EpicListResponse } from "../../shared/contracts.ts";
import { browserStore } from "../canvas/storage.ts";
import { createClock } from "../dashboard/clock.ts";
import { byAttention } from "../dashboard/epics.ts";
import { api } from "./api.ts";
import { selectedEpic } from "./epic-choice.ts";
import { createLiveQuery, createReconciledList, type LiveQuery, sameItems } from "./live.tsx";
import { currentPath } from "./navigation.ts";
import { parseRoute } from "./route.ts";

export interface Epics {
  query: LiveQuery<EpicListResponse>;
  /** Those with a problem first. An epic keeps its object for as long as it is in the list. */
  epics: Accessor<readonly EpicListItem[]>;
  /** The ID of the epic in the address, or else of the one that the Kaiba page opens with. */
  selected: Accessor<string | undefined>;
  /** The time of this browser, once per second. */
  now: Accessor<number>;
}

const EpicsContext = createContext<Epics>();

const LAST_KEY = "kaiba:epic";

/** Holds the one list of epics for all pages, and which of them is selected. */
export function EpicsProvider(props: ParentProps) {
  const query = createLiveQuery(api.epics, (message) => message.type !== "world");
  const now = createClock();
  const known = createReconciledList(() => query.data()?.epics, "epic_id");
  // Without a change in the order nothing is drawn again.
  const epics = createMemo(() => byAttention(known()), [], { equals: sameItems });

  const inAddress = createMemo(() => {
    const route = parseRoute(currentPath());
    return "epicId" in route ? route.epicId : undefined;
  });
  const store = browserStore();
  const [last, setLast] = createSignal(store?.getItem(LAST_KEY) ?? undefined);
  createComputed(() => {
    const visited = inAddress();
    if (visited === undefined) return;
    setLast(visited);
    try {
      store?.setItem(LAST_KEY, visited);
    } catch {
      // A full storage only costs the memory of this choice.
    }
  });
  const selected = createMemo(() =>
    selectedEpic({ inAddress: inAddress(), last: last(), epics: epics() }),
  );

  return (
    <EpicsContext.Provider value={{ query, epics, selected, now }}>
      {props.children}
    </EpicsContext.Provider>
  );
}

export function useEpics(): Epics {
  const epics = useContext(EpicsContext);
  if (!epics) throw new Error("useEpics needs an EpicsProvider");
  return epics;
}

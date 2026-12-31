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
import { createClock } from "../dashboard/clock.ts";
import { byAttention, selectedEpic } from "../dashboard/epics.ts";
import { api } from "./api.ts";
import { createLiveQuery, createReconciledList, type LiveQuery, sameItems } from "./live.tsx";
import { currentPath } from "./navigation.ts";
import { parseRoute } from "./route.ts";

export interface Epics {
  query: LiveQuery<EpicListResponse>;
  /** Those with a problem first. An epic keeps its object for as long as it is in the list. */
  epics: Accessor<readonly EpicListItem[]>;
  /** The ID of the epic that the header shows and that its tabs lead to. */
  selected: Accessor<string | undefined>;
  select: (epicId: string) => void;
  /** The time by which the epics are in order, once per second. */
  now: Accessor<number>;
}

const EpicsContext = createContext<Epics>();

/** Holds the one list of epics for the header and the dashboard, and which of them is selected. */
export function EpicsProvider(props: ParentProps) {
  const query = createLiveQuery(api.epics, (message) => message.type !== "world");
  const now = createClock();
  const known = createReconciledList(() => query.data()?.epics, "epic_id");
  // An epic gets stuck by time alone. Without a change in the order nothing is drawn again.
  const epics = createMemo(() => byAttention(known(), now()), [], { equals: sameItems });

  const inAddress = createMemo(() => {
    const route = parseRoute(currentPath());
    return route.name === "epic" ? route.epicId : undefined;
  });
  const [last, setLast] = createSignal<string>();
  createComputed(() => {
    const visited = inAddress();
    if (visited !== undefined) setLast(visited);
  });
  const selected = createMemo(() =>
    selectedEpic({ inAddress: inAddress(), last: last(), epics: epics() }),
  );

  return (
    <EpicsContext.Provider value={{ query, epics, selected, select: setLast, now }}>
      {props.children}
    </EpicsContext.Provider>
  );
}

export function useEpics(): Epics {
  const epics = useContext(EpicsContext);
  if (!epics) throw new Error("useEpics needs an EpicsProvider");
  return epics;
}

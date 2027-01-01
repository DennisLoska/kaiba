import { type Accessor, createEffect, createMemo, on } from "solid-js";
import type { Hazard } from "../../shared/contracts.ts";
import type { EpicHealth } from "../../shared/health.ts";
import type { EpicTruth } from "../../shared/truth.ts";
import type { NodeWait, WaitMessage } from "../../shared/waits.ts";
import { api } from "../lib/api.ts";
import { aboutEpic, createLiveQuery, useLive } from "../lib/live.tsx";
import { createHistoryLoader } from "./loader.ts";
import type { Timeline } from "./timeline.ts";

export interface EpicData {
  /** `undefined` until the first answer. */
  timeline: Accessor<Timeline | undefined>;
  hazards: Accessor<Hazard[]>;
  /** As they are now, also during a replay. */
  waits: Accessor<NodeWait[]>;
  waitMessages: Accessor<WaitMessage[]>;
  /** False while nobody knows all of them. */
  waitsReady: Accessor<boolean>;
  /** What is observed now, also during a replay. `undefined` until the first answer. */
  truth: Accessor<EpicTruth | undefined>;
  /** As it is now, also during a replay. `undefined` until the first answer. */
  health: Accessor<EpicHealth | undefined>;
  error: Accessor<unknown>;
  refetch: () => void;
}

/** The whole history of an epic, kept fresh. New events are added to the ones already here. */
export function createEpicData(epicId: string): EpicData {
  const loader = createHistoryLoader(epicId, api);
  const isAbout = aboutEpic(epicId);

  // While the stream was down nobody reported a re-ingest. This comes before the query, whose own
  // effect loads again as soon as the stream opens.
  createEffect(on(useLive().status, () => loader.distrust(), { defer: true }));
  const query = createLiveQuery(loader.load, (message) => {
    if (!isAbout(message)) return false;
    // A change of the waits comes by time alone, and says nothing about the events.
    if (message.type === "epic.changed") loader.distrust();
    return true;
  });
  return {
    timeline: createMemo(() => query.data()?.timeline),
    hazards: () => query.data()?.hazards ?? [],
    waits: () => query.data()?.waits ?? [],
    waitMessages: () => query.data()?.messages ?? [],
    waitsReady: () => query.data()?.waitsReady ?? false,
    truth: () => query.data()?.truth,
    health: () => query.data()?.health,
    error: query.error,
    refetch: query.refetch,
  };
}

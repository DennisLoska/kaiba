import { type Accessor, createEffect, createMemo, on } from "solid-js";
import type { Hazard } from "../../shared/contracts.ts";
import { api } from "../lib/api.ts";
import { aboutEpic, createLiveQuery, useLive } from "../lib/live.tsx";
import { createHistoryLoader } from "./loader.ts";
import type { Timeline } from "./timeline.ts";

export interface EpicData {
  /** `undefined` until the first answer. */
  timeline: Accessor<Timeline | undefined>;
  hazards: Accessor<Hazard[]>;
  error: Accessor<unknown>;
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
    if (message.type === "epic.changed") loader.distrust();
    return true;
  });
  return {
    timeline: createMemo(() => query.data()?.timeline),
    hazards: () => query.data()?.hazards ?? [],
    error: query.error,
  };
}

import { type Accessor, createEffect, createMemo, on } from "solid-js";
import type { Hazard } from "../../shared/contracts.ts";
import { api } from "../lib/api.ts";
import { aboutEpic, createLiveQuery, useLive } from "../lib/live.tsx";
import { Timeline } from "./timeline.ts";

export interface EpicData {
  /** `undefined` until the first answer. */
  timeline: Accessor<Timeline | undefined>;
  hazards: Accessor<Hazard[]>;
  error: Accessor<unknown>;
}

/** The whole history of an epic, kept fresh. New events are added to the ones already here. */
export function createEpicData(epicId: string): EpicData {
  // Counts the reasons to distrust the events already here. A re-ingest may have rewritten them, and
  // while the stream was down nobody said so.
  let doubts = 0;
  let trusted: { timeline: Timeline; doubts: number } | undefined;
  const isAbout = aboutEpic(epicId);

  // Before the query, whose own effect loads again as soon as the stream opens.
  createEffect(
    on(
      useLive().status,
      () => {
        doubts += 1;
      },
      { defer: true },
    ),
  );
  const query = createLiveQuery(
    async () => {
      const known = doubts;
      const base = trusted?.doubts === known ? trusted.timeline : undefined;
      const [detail, events] = await Promise.all([
        api.epic(epicId),
        api.allEvents(epicId, base?.lastSeq),
      ]);
      const timeline = base ? base.extend(events) : new Timeline(events);
      trusted = { timeline, doubts: known };
      return { timeline, hazards: detail.hazards };
    },
    (message) => {
      if (!isAbout(message)) return false;
      if (message.type === "epic.changed") doubts += 1;
      return true;
    },
  );
  return {
    timeline: createMemo(() => query.data()?.timeline),
    hazards: () => query.data()?.hazards ?? [],
    error: query.error,
  };
}

import type { Hazard } from "../../shared/contracts.ts";
import type { EpicHealth } from "../../shared/health.ts";
import type { EpicTruth } from "../../shared/truth.ts";
import type { NodeWait, WaitMessage } from "../../shared/waits.ts";
import type { Api } from "../lib/api.ts";
import { Timeline } from "./timeline.ts";

export interface History {
  timeline: Timeline;
  hazards: Hazard[];
  /** As they are now. Nobody knows those of the past. */
  waits: NodeWait[];
  /** The latest one of each node. */
  messages: WaitMessage[];
  /** False while the server does not know all of them yet. */
  waitsReady: boolean;
  /** As it is now, beside the history. */
  truth: EpicTruth;
  health: EpicHealth;
}

/** Loads the history of an epic. Later calls only ask for what is new, while that can be trusted. */
export function createHistoryLoader(epicId: string, source: Pick<Api, "epic" | "allEvents">) {
  // Counts the reasons to distrust the events already here. A reason that comes up during a load
  // counts for the next one, because the answer may be from before.
  let doubts = 0;
  let trusted: { timeline: Timeline; doubts: number } | undefined;

  return {
    /** The history may have been rewritten, so the next load starts over. */
    distrust(): void {
      doubts += 1;
    },
    async load(): Promise<History> {
      const known = doubts;
      const base = trusted?.doubts === known ? trusted.timeline : undefined;
      const [detail, added] = await Promise.all([
        source.epic(epicId),
        source.allEvents(epicId, base?.lastSeq),
      ]);
      const first = added[0]?.seq;
      // A shorter history, or a gap, means that it is not the one from before.
      const continues =
        base &&
        detail.state.seq >= base.lastSeq &&
        (first === undefined || first === base.lastSeq + 1);
      let timeline: Timeline;
      if (continues) timeline = base.extend(added);
      else timeline = new Timeline(base ? await source.allEvents(epicId) : added);
      trusted = { timeline, doubts: known };
      const { hazards, waits, wait_messages: messages, waits_ready: waitsReady, truth, health } = detail;
      return { timeline, hazards, waits, messages, waitsReady, truth, health };
    },
  };
}

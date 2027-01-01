import type { EpicDetail, EpicNode, EpicState } from "../../src/shared/contracts.ts";
import { eventHealth } from "../../src/shared/epic-list.ts";
import type { NodeTruth } from "../../src/shared/truth.ts";
import type { NodeWait } from "../../src/shared/waits.ts";
import type { Config } from "../config.ts";
import type { KaibaDb } from "../db.ts";

export interface TruthOptions {
  readonly config: Pick<Config, "sessionRoots" | "github" | "env" | "waits">;
  readonly db: Pick<KaibaDb, "listEpics" | "getEpicMeta" | "getEpicDetail">;
  /** The waits of an epic. They use `apply` themselves, so `apply` must never ask for them. */
  readonly waits: (state: EpicState) => readonly NodeWait[];
  /** Called when the truth or the health of an epic has changed. */
  readonly publish: (epicId: string) => void;
}

/** What is observed about an epic, as a layer over its event log. The log and its state never change. */
export interface Truth {
  /** What the API returns beside the state. */
  view(state: EpicState): Pick<EpicDetail, "truth" | "health">;
  /** The same state with the observed status of each node. */
  apply(state: EpicState): EpicState;
  /** One reading of the sources. Callers during a reading get that one. */
  refresh(): Promise<void>;
  /** Reads the sources now, and then again and again until `stop`. */
  start(): void;
  stop(): Promise<void>;
}

/** No source is read yet, so each node has the status of the event log. */
export function createTruth(_options: TruthOptions): Truth {
  const ofEvents = ({ status }: EpicNode): NodeTruth => ({ status, reason: "event", thread: null, pr: null });
  return {
    view: (state) => ({
      truth: {
        nodes: Object.fromEntries(Object.entries(state.nodes).map(([id, node]) => [id, ofEvents(node)])),
        coordinator: null,
        read_at: null,
        unread: [],
      },
      health: eventHealth(state),
    }),
    apply: (state) => state,
    refresh: () => Promise.resolve(),
    start() {},
    stop: () => Promise.resolve(),
  };
}

import type { EpicEvent, EpicState, Json } from "../../../src/shared/contracts.ts";
import { fold } from "../../../src/shared/fold.ts";

export const EPIC = "example-app-42";
export const MINUTE = 60_000;
export const T0 = Date.parse("2026-01-05T10:00:00.000Z");
/** The time `minutes` after the start of the epic. */
export const at = (minutes: number): number => T0 + minutes * MINUTE;
export const iso = (minutes: number): string => new Date(at(minutes)).toISOString();

const SHA = "7726b0e1e645f66dafdb24b1290915cff551945f";
export const PR = { number: 51, url: "https://github.com/example/app/pull/51", head_sha: SHA, state: "open" };

export type Draft = Partial<Omit<EpicEvent, "patch" | "data">> & {
  patch?: unknown;
  data?: unknown;
  /** Minutes after the start. */
  min?: number;
};

/** The events of an epic with the running nodes `issue:43` and `issue:44`, and then `drafts`. */
export function history(...drafts: readonly Draft[]): EpicEvent[] {
  const issue = (label: string) => ({ type: "issue", label, status: "running" });
  const first: Draft = {
    kind: "epic.started",
    patch: {
      epic: {
        title: "Offline mode",
        repo: "example/app",
        issue: 42,
        url: "https://github.com/example/app/issues/42",
        status: "active",
        phase: "execution",
        started_at: iso(0),
        provenance: "live",
      },
      nodes: {
        "phase:execution": { type: "phase", label: "Execution", status: "running" },
        "issue:43": issue("Store"),
        "issue:44": issue("Sync"),
      },
    },
  };
  return [first, ...drafts].map(({ min = 0, ...draft }, index) => ({
    v: 1,
    id: `00000000-0000-4000-8000-${`${index + 1}`.padStart(12, "0")}`,
    epic_id: EPIC,
    seq: index + 1,
    ts: iso(min),
    kind: "note",
    actor: "coordinator",
    severity: "info",
    summary: "Something happened",
    provenance: "live",
    ...draft,
    patch: (draft.patch ?? {}) as EpicEvent["patch"],
    data: (draft.data ?? {}) as EpicEvent["data"],
  }));
}

export const patch43 = (fields: Record<string, unknown>) => ({ nodes: { "issue:43": fields as Json } });

export function stateOf(events: readonly EpicEvent[]): EpicState {
  const state = fold(events);
  if (!state) throw new Error("No events");
  return state;
}

import { LEASE_CLASSES, type LeaseClass } from "../../shared/contracts.ts";
import type { NodeWait, WaitKind, WaitLevel } from "../../shared/waits.ts";
import { formatElapsed } from "../dashboard/time.ts";
import { classLabel } from "../dashboard/world.ts";

/** What a node is called, `undefined` when the page does not have it. */
export type NameOf = (node: string) => string | undefined;

/** Words for the levels, so none depends on its color. */
export const LEVEL_LABELS: Record<WaitLevel, string> = {
  waiting: "Waiting",
  warning: "Long wait",
  stuck: "Stuck",
};

/** All of them fit behind "Waits for". */
const KIND_WORDS: Record<WaitKind, string> = {
  child: "another agent",
  ci: "CI",
  lease: "a lease",
  gpu: "the GPU",
  cpu: "CPU threads",
  user: "your answer",
  coordinator: "the coordinator",
  unknown: "an unknown reason",
};

/** Behind "Waits for": `Council round 2`, `CI: #554` or the name of a node. */
export function waitedOn({ on, detail, target }: NodeWait, nameOf: NameOf): string {
  const what = detail ?? (target === null ? undefined : nameOf(target));
  if (what === undefined) return KIND_WORDS[on];
  if (on === "child") return what;
  return `${KIND_WORDS[on]}: ${on === "lease" && isLeaseClass(what) ? classLabel(what) : what}`;
}

const isLeaseClass = (text: string): text is LeaseClass =>
  (LEASE_CLASSES as readonly string[]).includes(text);

/** How long ago `ts` was. `now` is the time of the server. */
export const elapsedSince = (ts: string, now: number): string => formatElapsed(now - Date.parse(ts));

export function agentsAtWork(agents: number): string | undefined {
  if (agents === 0) return undefined;
  return agents === 1 ? "1 agent working" : `${agents} agents working`;
}

/** All of it in one line, for the label of a card. */
export function waitInWords(wait: NodeWait, now: number, nameOf: NameOf): string {
  return [
    `waits for ${waitedOn(wait, nameOf)} for ${elapsedSince(wait.since, now)}`,
    wait.level !== "waiting" && LEVEL_LABELS[wait.level].toLowerCase(),
    agentsAtWork(wait.agents),
  ]
    .filter(Boolean)
    .join(", ");
}

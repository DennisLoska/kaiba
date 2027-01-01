import type { EpicEdge, EpicEvent, EpicNode, NodeStatus } from "../../shared/contracts.ts";
import type { Blocker } from "../../shared/health.ts";
import type { NodeTruth } from "../../shared/truth.ts";
import type { NodeWait, WaitLevel } from "../../shared/waits.ts";
import { edgeEnds } from "../canvas/layout.ts";
import { agentsAtWork, elapsedSince, LEVEL_LABELS, type NameOf, waitedOn } from "../lib/waits.ts";
import { isRecord } from "../lib/util.ts";
import { formatClock } from "./format.ts";

/** What happens at a node now, in one sentence. */
export interface Now {
  text: string;
  /** How bad it is, as for a wait. Nothing for what goes its way. */
  level: WaitLevel | undefined;
}

export interface NowFacts {
  /** With the observed status while live. */
  node: EpicNode;
  /** The last event about it at the moment that the page shows. */
  event: Pick<EpicEvent, "summary" | "node" | "patch"> | undefined;
  /** These three are of now, so a replay has none. */
  truth?: NodeTruth | undefined;
  wait?: NodeWait | undefined;
  blocker?: Blocker | undefined;
  /** What a node that has not begun comes after. */
  after?: readonly string[];
  /** The time that the page shows. */
  now: number;
  nameOf: NameOf;
}

const OVER: readonly NodeStatus[] = ["merged", "passed", "skipped"];

/** What keeps the user from going on comes first, and what the log says comes last. */
export function nowInWords(facts: NowFacts): Now {
  const { node, event, truth, wait, blocker, after = [], now } = facts;
  const fine = (text: string): Now => ({ text, level: undefined });
  const thread = truth?.thread;
  if (OVER.includes(node.status)) {
    // The log does not know that it is over, so its last event is about what was before.
    if (truth?.reason === "pr") return fine("Merged on GitHub");
    if (truth?.reason === "issue") return fine("Its issue is closed as completed");
  }
  if (OVER.includes(node.status)) return fine(event?.summary ?? OVER_WORDS[node.status] ?? "");
  if (thread?.state === "asking") {
    const asked = thread.question?.questions[0];
    return { text: `Asks: ${asked?.question || asked?.header || "its agent has a question"}`, level: "warning" };
  }
  const isOfThread = truth?.reason === "thread";
  if (isOfThread && thread?.state === "limited") {
    const until = thread.reset_at ? ` until ${formatClock(thread.reset_at).slice(0, 5)}` : "";
    return { text: `Its usage limit is used up${until}`, level: "warning" };
  }
  if (isOfThread && thread?.state === "failed") return { text: "The last run of its agent failed", level: "stuck" };
  if (wait) return { text: waitSentence(wait, now, facts.nameOf), level: wait.level };
  if (blocker) return { text: blocker.summary, level: blocker.kind === "released" ? "warning" : "stuck" };
  if (isOfThread && thread) {
    // What the log says last is about the status that is no longer true.
    const time = elapsedSince(thread.since, now);
    return thread.state === "running"
      ? fine(`Its agent has been working for ${time}`)
      : { text: `Its agent has been idle for ${time}`, level: "waiting" };
  }
  if (node.status === "blocked" || node.status === "failed") {
    return { text: event?.summary ?? (node.status === "failed" ? "It failed" : "It is blocked"), level: "stuck" };
  }
  if (node.activity && isNewest(event)) return fine(node.activity);
  if (node.status === "pending") {
    return fine(after.length > 0 ? `Starts after ${listed(after)}` : "Has not started yet");
  }
  return fine(event?.summary ?? (node.status === "running" ? "In work" : "Waits"));
}

/** Many leave an activity in the log when it is over, so a later event says more than that. */
function isNewest(event: NowFacts["event"]): boolean {
  if (!event) return true;
  const nodes = isRecord(event.patch.nodes) ? event.patch.nodes : {};
  const change = nodes[event.node ?? ""];
  return isRecord(change) && typeof change.activity === "string";
}

const OVER_WORDS: Partial<Record<NodeStatus, string>> = { merged: "Merged", passed: "Done", skipped: "Skipped" };

function waitSentence(wait: NodeWait, now: number, nameOf: NameOf): string {
  const agents = agentsAtWork(wait.agents);
  const what = `aits for ${waitedOn(wait, nameOf)}`;
  if (wait.level === "waiting") return `W${what}${agents ? `, ${agents}` : ""}`;
  const quiet = agents ?? `quiet for ${elapsedSince(wait.last_activity_at, now)}`;
  return `${LEVEL_LABELS[wait.level]}: w${what}, ${quiet}`;
}

/** Why a node shows another status than its log, or nothing when they agree. */
export function differenceInWords(logged: NodeStatus, truth: NodeTruth | undefined): string | undefined {
  if (!truth || truth.reason === "event" || truth.status === logged) return undefined;
  const why =
    truth.reason === "pr"
      ? "its pull request is merged"
      : truth.reason === "issue"
        ? "its issue is closed"
        : THREAD_WORDS[truth.thread?.state ?? "idle"];
  const word = truth.status.charAt(0).toUpperCase() + truth.status.slice(1);
  return `${word}: ${why}, the log still says ${logged}`;
}

const THREAD_WORDS = {
  running: "its agent works",
  asking: "its agent has a question",
  idle: "its agent does nothing",
  failed: "the last run of its agent failed",
  limited: "its agent has used up its limit",
} as const;

/** The nodes that have to end before `id` can begin, by their short names. */
export function startsAfter(
  id: string,
  nodes: Readonly<Record<string, EpicNode>>,
  edges: Readonly<Record<string, EpicEdge>>,
  nameOf: NameOf,
): string[] {
  return Object.entries(edges).flatMap(([edge, { kind }]) => {
    const [from, to] = edgeEnds(edge) ?? [];
    const before = from === undefined ? undefined : nodes[from];
    if (from === undefined || to !== id || kind === "feeds" || !before || OVER.includes(before.status)) return [];
    return nameOf(from) ?? before.label;
  });
}

/** Three names and how many more there are. */
function listed(names: readonly string[]): string {
  const shown = names.length > 3 ? [...names.slice(0, 2), `${names.length - 2} more`] : names;
  return shown.length < 2 ? shown.join("") : `${shown.slice(0, -1).join(", ")} and ${shown.at(-1)}`;
}

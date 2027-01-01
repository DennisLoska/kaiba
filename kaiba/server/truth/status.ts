import type { EpicNode, NodeStatus } from "../../src/shared/contracts.ts";
import { type NodeThread, type NodeTruth, type ThreadLink, type ThreadQuestion } from "../../src/shared/truth.ts";
import { roleOf } from "../../src/shared/role.ts";
import { normalizeIsoTimestamp } from "../fs-util.ts";
import { asRecord } from "../sessions/adapter.ts";
import { redactSecrets } from "../sessions/redact.ts";
import type { T3Question, T3Thread } from "../sessions/t3-reader.ts";
import { isDone, type LoggedStatus } from "../waits/log.ts";
import type { SeenIssue } from "./github.ts";
import type { SeenPr } from "./pr.ts";

/** A thread that has just ended a run often gets the next message at once. */
const IDLE_MS = 5 * 60_000;
const MAX_QUESTIONS = 10;
/** A question with so many options can have more. */
export const MAX_OPTIONS = 20;
const MAX_TEXT_CHARS = 1_000;

/** The thread of a node, and when its latest run that goes on began. */
export interface SeenThread {
  readonly shown: NodeThread;
  readonly workedSince: string | null;
  /** When its latest run began, also one that has ended. */
  readonly lastRunAt: string | null;
}

export function toThread(thread: T3Thread, url: string, linkedBy: ThreadLink): SeenThread {
  const { run, runningSince, subagentSince, question } = thread;
  const ended = iso(run?.endedAt ?? thread.updatedAt);
  const isLimit = run?.failure?.class === "usage_limit";
  const starts = [runningSince, subagentSince].flatMap((start) => (start === null ? [] : [iso(start)]));
  const [state, since]: [NodeThread["state"], string] = question
    ? ["asking", iso(question.askedAt)]
    : starts[0] !== undefined
      ? ["running", starts[0]]
      : run?.failure
        ? [isLimit ? "limited" : "failed", ended]
        : ["idle", run ? ended : iso(thread.createdAt)];
  return {
    shown: {
      host: "t3code",
      url,
      title: clean(thread.title),
      role: roleOf(clean(thread.title)),
      state,
      since,
      updated_at: iso(thread.updatedAt),
      question: question && toQuestion(question),
      reset_at: state === "limited" ? normalizeIsoTimestamp(run?.failure?.resetAt) : null,
      linked_by: linkedBy,
    },
    // Times in this form sort as text.
    workedSince: starts.sort().at(-1) ?? null,
    lastRunAt: run && iso(run.startedAt),
  };
}

/** T3 Code writes its times in this form already. A broken one must not break the page. */
const iso = (time: string): string => normalizeIsoTimestamp(time) ?? new Date(0).toISOString();

const clean = (value: unknown): string =>
  typeof value === "string" ? redactSecrets(value.slice(0, 4 * MAX_TEXT_CHARS)).trim().slice(0, MAX_TEXT_CHARS) : "";

function toQuestion({ id, askedAt, questions }: T3Question): ThreadQuestion {
  const shown = questions.slice(0, MAX_QUESTIONS).flatMap((value) => {
    const asked = asRecord(value);
    if (!asked) return [];
    const options = Array.isArray(asked.options) ? asked.options.slice(0, MAX_OPTIONS) : [];
    return [
      {
        header: clean(asked.header),
        question: clean(asked.question),
        options: options.flatMap((option) => {
          const fields = asRecord(option);
          return fields ? [{ label: clean(fields.label), description: clean(fields.description) }] : [];
        }),
        multi: asked.multiSelect === true,
      },
    ];
  });
  const permission = { header: "Permission", question: "The agent asks for a permission.", options: [], multi: false };
  return { id, asked_at: iso(askedAt), questions: shown.length > 0 ? shown : [permission] };
}

/** All that is known about a node. */
export interface NodeFacts {
  readonly node: EpicNode;
  readonly logged: LoggedStatus | null;
  readonly thread: SeenThread | null;
  /** Those that the events name, the latest last. Null for one of which nobody has said anything yet. */
  readonly prs: readonly (SeenPr | null)[];
  readonly issue: SeenIssue | null;
  readonly now: number;
}

export interface SeenStatus extends Pick<NodeTruth, "status" | "reason"> {
  /** When a node that is done ended. */
  readonly endedAt: string | null;
}

/** The first rule that fits. */
export function statusOf(facts: NodeFacts): SeenStatus {
  const { node, logged, thread, now } = facts;
  const last = logged?.last;
  const ofEvent: SeenStatus = { status: node.status, reason: "event", endedAt: logged?.first.ts ?? null };
  const ofThread = (status: NodeStatus): SeenStatus => ({ status, reason: "thread", endedAt: null });
  if (isDone(node)) return ofEvent;
  const done = doneOf(facts);
  if (done) return done;

  const isAfterEvent = (time: string) => last === undefined || Date.parse(time) > Date.parse(last.ts);
  if (thread) {
    const { shown, workedSince } = thread;
    if (shown.state === "asking") return ofThread("waiting");
    if (workedSince !== null && isAfterEvent(workedSince)) return ofThread("running");
    const hasFailed = shown.state === "failed" || shown.state === "limited";
    if (hasFailed && isAfterEvent(shown.since)) return ofThread("blocked");
    const isIdle = shown.state !== "running" && now - Date.parse(shown.since) >= IDLE_MS;
    if (node.status === "running" && isIdle) return ofThread("waiting");
  }
  return ofEvent;
}

/** That GitHub has the work as done and the log does not. Null while there is any sign of more to come. */
function doneOf({ node, logged, thread, prs, issue, now }: NodeFacts): SeenStatus | null {
  // One that nobody has seen can be open, too.
  if (prs.some((pr) => pr === null || pr.state === "open")) return null;
  const startedAt = logged?.startedAt ?? null;
  // By anyone but the agent itself. What the agent says after that is about its new work.
  const isSetBack = (end: string) => startedAt !== null && Date.parse(startedAt) >= Date.parse(end);
  const isBusy = thread !== null && (thread.shown.state === "asking" || thread.workedSince !== null);
  const isAtRest = !thread || (!isBusy && now - Date.parse(thread.shown.since) >= IDLE_MS);
  /** Whether nothing goes on after that. Without a thread, only the log can say so. */
  const isEnd = (end: string) =>
    !isSetBack(end) && isAtRest && (thread !== null || !logged || Date.parse(logged.last.ts) <= Date.parse(end));

  const merged = prs.filter((pr) => pr?.state === "merged");
  // After one that was closed without a merge, an earlier merge says nothing about the work that was left.
  if (prs.at(-1)?.state === "merged") {
    const mergedAt = merged.flatMap((pr) => pr?.mergedAt ?? []).sort().at(-1) ?? null;
    const byPr: SeenStatus = { status: "merged", reason: "pr", endedAt: mergedAt };
    if (node.pr?.state === "merged") {
      // The log knows a merge and goes on, so there has to be more than that.
      if (mergedAt !== null && isEnd(mergedAt) && (issue === null || issue.isClosed)) return byPr;
    } else if (!isBusy && (mergedAt === null || !isSetBack(mergedAt))) return byPr;
  }
  if (!issue?.isCompleted) return null;
  const { closedAt } = issue;
  const isOver = node.status === "pending" ? isAtRest : closedAt !== null && isEnd(closedAt);
  return isOver ? { status: "passed", reason: "issue", endedAt: closedAt } : null;
}

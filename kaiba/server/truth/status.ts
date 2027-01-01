import type { EpicNode, NodeStatus } from "../../src/shared/contracts.ts";
import { type NodeThread, type NodeTruth, type ThreadLink, type ThreadQuestion } from "../../src/shared/truth.ts";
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
  /** The pull request that the events name. */
  readonly pr: SeenPr | null;
  readonly issue: SeenIssue | null;
  readonly now: number;
}

/** The first rule that fits. */
export function statusOf({ node, logged, thread, pr, issue, now }: NodeFacts): Pick<NodeTruth, "status" | "reason"> {
  const from = (reason: NodeTruth["reason"], status: NodeStatus) => ({ status, reason });
  const ofEvent = from("event", node.status);
  if (isDone(node)) return ofEvent;
  const last = logged?.last;
  const isAfterEvent = (time: string) => last === undefined || Date.parse(time) > Date.parse(last.ts);

  if (node.pr?.state === "open" && pr?.state === "merged") {
    // By the coordinator. What the agent says after that is about its new work.
    const startedAt = logged?.startedAt ?? null;
    const isSetBack = startedAt !== null && pr.mergedAt !== null && Date.parse(startedAt) >= Date.parse(pr.mergedAt);
    if (!isSetBack) return from("pr", "merged");
  }
  if (thread) {
    const { shown, workedSince } = thread;
    if (shown.state === "asking") return from("thread", "waiting");
    if (workedSince !== null && isAfterEvent(workedSince)) return from("thread", "running");
    const hasFailed = shown.state === "failed" || shown.state === "limited";
    if (hasFailed && isAfterEvent(shown.since)) return from("thread", "blocked");
    const isIdle = shown.state !== "running" && now - Date.parse(shown.since) >= IDLE_MS;
    if (node.status === "running" && isIdle) return from("thread", "waiting");
  }
  if (node.status === "pending" && issue?.isCompleted) return from("issue", "passed");
  return ofEvent;
}

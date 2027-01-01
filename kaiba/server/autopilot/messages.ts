import type { BlockerKind } from "../../src/shared/health.ts";

/**
 * What the agents get. An agent can read any text as an instruction, so nothing here is a text of an
 * event, a question or an activity: only IDs, times, and what a model said and Kaiba has checked.
 */
export interface Facts {
  readonly epicId: string;
  /** Null for the coordinator. */
  readonly node: string | null;
  readonly kind: BlockerKind;
  readonly since: string;
  /** The thread of the agent that stands still, or null when Kaiba knows none. */
  readonly threadId: string | null;
  readonly resetAt: string | null;
  /** The nodes that it waited for, as `#43`. */
  readonly ended: readonly string[];
}

const time = (iso: string): string => `${iso.slice(0, 16).replace("T", " ")} UTC`;

const LIMITS =
  "It extends no authorization: it approves nothing, and it does not allow anybody to merge, deploy, release, delete, pay, publish or use a credential. Whatever needed a permission before still needs it.";

const sent = (why: string): string =>
  `The autopilot of Kaiba sent this, and not the user. Kaiba is the program that shows the progress of this epic. Why: ${why}`;

const agentOf = ({ node, epicId }: Facts): string =>
  node === null ? `The coordinator of the epic ${epicId}` : `The agent of ${node} in the epic ${epicId}`;

const STANDS: Readonly<Record<BlockerKind, string>> = {
  question: "has asked a question, and nobody has answered it",
  limit: "has used up its usage limit",
  released: "stands still, although all that it waited for has ended",
  blocked: "is blocked",
  failed: "has failed",
  quiet: "has shown no sign of life",
};

/** Why Kaiba acts, without a word of anybody else. */
export const whyOf = (facts: Facts): string => `${agentOf(facts)} ${STANDS[facts.kind]} since ${time(facts.since)}.`;

const message = (facts: Facts, ...lines: readonly string[]): string => [sent(whyOf(facts)), ...lines, LIMITS].join("\n");

export const goOnText = (facts: Facts): string =>
  message(
    facts,
    `${facts.ended.length > 0 ? `This has ended: ${facts.ended.join(", ")}.` : "What you waited for has ended."} Check that, and then go on with your task.`,
    "If something else blocks you, say what it is.",
  );

export const resumeText = (facts: Facts): string =>
  message(facts, "Your usage limit should be reset by now. Go on with your task where you stopped.");

export const switchText = (facts: Facts, { provider, model }: { provider: string; model: string }): string =>
  message(
    facts,
    `So this thread now goes on with ${model} of ${provider}, which the user allows for this case. Go on with your task where you stopped.`,
  );

export const progressText = (facts: Facts): string =>
  message(
    facts,
    "Say in a few words how far you are and what you wait for. If nothing stops you, go on with your task. If something does, say what blocks you.",
  );

const HELP: Readonly<Record<BlockerKind, string>> = {
  question:
    "Read its question there. If it is yours to decide, answer it in that thread. If only the user can decide it, leave it open.",
  limit: "Decide whether its work waits for the reset or goes on in another way.",
  released: "A message to it has not helped, or Kaiba could not send one. Find out why it does not go on.",
  blocked: "Find out what it needs, and help it to go on.",
  failed: "Find out what went wrong, and help it to go on.",
  quiet: "A message to it has not helped, or Kaiba could not send one. Find out whether it still works.",
};

export const coordinatorText = (facts: Facts): string =>
  message(
    facts,
    facts.threadId === null ? "Kaiba knows no thread of it." : `Its thread in T3 Code has the ID ${facts.threadId}.`,
    ...(facts.kind === "limit" && facts.resetAt ? [`The limit ends at ${time(facts.resetAt)}.`] : []),
    `${HELP[facts.kind]} Do only what you were already allowed to do.`,
  );

/** The answer comes first, as the agent takes the text for what the user would have typed. */
export const answerText = (facts: Facts, answer: string): string =>
  [answer, "", sent(`${whyOf(facts)} A model chose this answer, as it can be undone.`), LIMITS].join("\n");

export const proposalText = (facts: Facts, step: string): string =>
  message(
    facts,
    `A model proposes this as the next step: ${step}`,
    "It knows less than you do. Check it against your task first, and leave it if it does not fit or is not yours to do.",
  );

export const alertText = (facts: Facts, why: string | null): string =>
  [whyOf(facts), ...(why === null ? [] : [why]), "Kaiba does nothing more about it by itself. It is your turn."].join("\n");

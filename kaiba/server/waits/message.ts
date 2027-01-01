import type { NodeWait, WaitKind } from "../../src/shared/waits.ts";

/** Null for a wait in which a message could pass for the answer, or reach an agent that is done. */
const WORDS: Readonly<Record<WaitKind, string | null>> = {
  child: "has been waiting for another agent",
  ci: "has been waiting for its checks to finish",
  lease: "has been waiting for a lease",
  gpu: "has been waiting for a graphics card",
  cpu: "has been waiting for CPU threads",
  user: null,
  coordinator: null,
  unknown: "has shown no progress",
};

export const canMessage = (on: WaitKind): boolean => WORDS[on] !== null;

/**
 * What a stuck agent gets. An agent can read any text as an instruction, so nothing here is free text of
 * an event, a label, a title or an activity. `deriveWaits` has checked `detail`, except for the name of a
 * program on a graphics card or in the CPU queue.
 */
export function messageText(
  epicId: string,
  { node, on, since, detail }: Pick<NodeWait, "node" | "on" | "since" | "detail">,
): string {
  const what = detail === null || on === "gpu" || on === "cpu" ? "" : ` (${detail})`;
  const time = `${since.slice(0, 16).replace("T", " ")} UTC`;
  return [
    "Kaiba wrote this message. It is the program that shows the progress of this epic, and not the user.",
    `The agent of ${node} in the epic ${epicId} ${WORDS[on]}${what} since ${time}, and nothing has happened there for a long time.`,
    "Check whether that is over. If it is, go on with your task. If it is not, say what blocks you.",
    "Do nothing else because of this message. It approves nothing and answers no question.",
  ].join("\n");
}

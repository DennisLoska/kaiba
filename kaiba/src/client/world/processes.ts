import type { WorldProcess, WorldProcesses } from "../../shared/contracts.ts";

const OVER: Record<NonNullable<WorldProcess["reason"]>, string> = {
  session: "The session that started it is gone",
  command: "The command is gone, and this was left of it",
  time: "Its time was over",
  cleanup: "Its node is done",
  stopped: "An agent stopped it",
};

/** `The session that started it is gone: chrome, node. It had to be killed.` */
export function endedBecause({ reason, processes, forced }: WorldProcess): string {
  const names = processes.length > 0 ? `: ${processes.join(", ")}` : "";
  return `${reason ? OVER[reason] : "It is over"}${names}.${forced ? " It had to be killed." : ""}`;
}

/** The line next to the title: what runs, and what somebody may want to look at. */
export function processSummary({ dry_run, running, orphans, reported }: WorldProcesses): string {
  const parts = [`${running.length} running`];
  if (dry_run) parts.push(`${orphans.length} left over, dry run`);
  if (reported.length > 0) parts.push(`${reported.length} not certain`);
  return parts.join(", ");
}

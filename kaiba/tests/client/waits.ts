import type { NodeWait, WaitMessage } from "../../src/shared/waits.ts";

export const SINCE = "2026-01-05T10:00:00.000Z";
export const MINUTE = 60_000;
/** This many minutes after `SINCE`. */
export const later = (minutes: number) => Date.parse(SINCE) + minutes * MINUTE;

export function wait(change: Partial<NodeWait> = {}): NodeWait {
  return {
    id: "event:36",
    node: "issue:45",
    since: SINCE,
    on: "child",
    detail: "Council round 2",
    target: null,
    last_activity_at: SINCE,
    level: "waiting",
    agents: 0,
    offer: null,
    ...change,
  };
}

export function message(change: Partial<WaitMessage> = {}): WaitMessage {
  return {
    wait_id: "event:36",
    node: "issue:45",
    session_id: "0123456789abcdef0123456789abcdef",
    provider: "claudeAgent",
    text: "Go on, or say what blocks you.",
    sent_at: "2026-01-05T11:05:00.000Z",
    automatic: false,
    status: "queued",
    error: null,
    ...change,
  };
}

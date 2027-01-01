import { type AutopilotAction, DEFAULT_AUTOPILOT } from "../../src/shared/autopilot.ts";
import type { Autopilot } from "../../server/autopilot/index.ts";

const ACTIONS: AutopilotAction[] = [
  {
    id: "d4".repeat(16),
    epic_id: "example-app-42",
    node: "issue:44",
    blocker_id: "question:issue:44:2026-01-05T09:40:00.000Z",
    step: 3,
    kind: "alert",
    target: "user",
    text: "The agent of issue:44 has asked a question.\nIt is your turn.",
    reason: "May I delete the old store?",
    status: "sent",
    error: null,
    created_at: "2026-01-05T10:50:00.000Z",
  },
  {
    id: "c3".repeat(16),
    epic_id: "example-app-42",
    node: "issue:43",
    blocker_id: "released:issue:43",
    step: 1,
    kind: "message",
    target: "t3-thread://v2/example/43",
    text: "Kaiba: issue 42 has merged, so you can go on.",
    reason: "All that it waited for has ended 60 minutes ago",
    status: "sent",
    error: null,
    created_at: "2026-01-05T10:45:00.000Z",
  },
  ...Array.from({ length: 11 }, (_, n): AutopilotAction => ({
    id: `${n}`.padStart(32, "0"),
    epic_id: "example-app-42",
    node: "issue:44",
    blocker_id: `blocked:issue:44:${n}`,
    step: 2,
    kind: "message",
    target: "t3-thread://v2/example/44",
    text: "Kaiba: write a small fixture first.",
    reason: "A model decided: it is the smallest step",
    status: "failed",
    error: "The server of T3 Code is not running",
    created_at: `2026-01-05T09:${`${40 - n}`}:00.000Z`,
  })),
];

/** An autopilot that keeps its settings in memory and never does anything. */
export function fixtureAutopilot(): Autopilot {
  let settings = DEFAULT_AUTOPILOT;
  const view = () => ({ settings, paused_reason: null, actions: ACTIONS });
  return {
    view,
    setSettings(change) {
      settings = { ...settings, ...change };
      return view();
    },
    isInCharge: () => settings.enabled,
    messagedAt: () => null,
    tick: () => Promise.resolve(),
    start() {},
    stop: () => Promise.resolve(),
  };
}

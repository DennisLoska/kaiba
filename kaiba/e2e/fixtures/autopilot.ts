import { type AutopilotAction, DEFAULT_AUTOPILOT } from "../../src/shared/autopilot.ts";
import type { Autopilot } from "../../server/autopilot/index.ts";

const ACTIONS: AutopilotAction[] = [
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
];

/** An autopilot that keeps its settings in memory and never does anything. */
export function fixtureAutopilot(): Autopilot {
  let settings = DEFAULT_AUTOPILOT;
  const view = () => ({ settings, paused_reason: null, actions: ACTIONS });
  return {
    view,
    setSettings(next) {
      settings = next;
      return view();
    },
    isInCharge: () => settings.enabled,
    tick: () => Promise.resolve(),
    start() {},
    stop: () => Promise.resolve(),
  };
}

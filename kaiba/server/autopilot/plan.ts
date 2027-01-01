import type { AutopilotFallback } from "../../src/shared/autopilot.ts";
import type { BlockerKind } from "../../src/shared/health.ts";

/** The reset of a quota can be a little later than its provider says. */
const RESET_GRACE_MS = 60_000;
/** For a reset that is further away than this, the user gets the alert at once. */
const MAX_RESET_WAIT_MS = 24 * 60 * 60_000;

/**
 * What a step does. `go_on`, `resume`, `progress` and `switch` go to the agent, `coordinator` to the one of
 * the epic. `decide` asks a model, and the agent gets what it says. `alert` is for the user.
 */
export const ACTS = ["go_on", "resume", "progress", "switch", "coordinator", "decide", "alert"] as const;
export type Act = (typeof ACTS)[number];

export type Plan =
  | { readonly step: number; readonly act: Act }
  /** Nothing before this time. */
  | { readonly until: number }
  /** The user has the alert. */
  | null;

export interface PlanInput {
  readonly kind: BlockerKind;
  /** The steps that were taken already. */
  readonly used: ReadonlySet<number>;
  /**
   * What was done before about the same standstill, when it was a blocker with another ID: a message can
   * start a run that ends at once, and that is a new blocker. Nothing of it is done again.
   */
  readonly spent: ReadonlySet<Act>;
  readonly now: number;
  readonly limitMs: number;
  readonly resetAt: string | null;
  /** Whether somebody can reach the agent that stands still. */
  readonly hasAgent: boolean;
  /** Whether there is one, and it can help. */
  readonly hasCoordinator: boolean;
  /** Whether a model may decide this. */
  readonly canDecide: boolean;
  readonly fallback: AutopilotFallback | null;
}

const LAST = 3;
const STEPS: Readonly<Record<Exclude<BlockerKind, "limit">, readonly [Act, Act]>> = {
  released: ["go_on", "coordinator"],
  question: ["coordinator", "decide"],
  blocked: ["coordinator", "decide"],
  failed: ["coordinator", "decide"],
  quiet: ["progress", "coordinator"],
};

/** The next step for a blocker that is old enough. One that nobody can take is skipped. */
export function planStep(input: PlanInput): Plan {
  const { kind, used, spent, hasAgent, hasCoordinator, canDecide } = input;
  if (used.has(LAST)) return null;
  if (kind === "limit") return planLimit(input);
  // Both only ask the agent to go on.
  const isSpent = (act: Act): boolean =>
    act === "go_on" || act === "progress" ? spent.has("go_on") || spent.has("progress") : spent.has(act);
  const isPossible = (act: Act): boolean =>
    !isSpent(act) && (act === "coordinator" ? hasCoordinator : act === "decide" ? canDecide : hasAgent);
  const done = Math.max(0, ...used);
  const index = STEPS[kind].findIndex((act, at) => at + 1 > done && isPossible(act));
  const act = STEPS[kind][index];
  return act ? { step: index + 1, act } : { step: LAST, act: "alert" };
}

/**
 * The first step has to wait for the reset, so the second one can come before it. The alert ends
 * everything, so it only comes before the reset when that is far away.
 */
function planLimit({ used, spent, now, limitMs, resetAt, hasAgent, hasCoordinator, fallback }: PlanInput): Plan {
  const canResume = hasAgent && !used.has(1) && !spent.has("resume");
  const reset = canResume && resetAt !== null ? Date.parse(resetAt) + RESET_GRACE_MS : null;
  if (reset !== null && reset <= now) return { step: 1, act: "resume" };
  if (reset !== null && reset - now <= limitMs) return { until: reset };
  if (!used.has(2)) {
    // Another one than before, as each of them is used once.
    if (fallback) return { step: 2, act: "switch" };
    if (hasCoordinator && !spent.has("coordinator")) return { step: 2, act: "coordinator" };
  }
  if (reset !== null && reset - now <= MAX_RESET_WAIT_MS) return { until: reset };
  return { step: LAST, act: "alert" };
}

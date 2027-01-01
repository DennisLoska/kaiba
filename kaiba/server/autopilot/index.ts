import { type AutopilotSettings, type AutopilotView, DEFAULT_AUTOPILOT } from "../../src/shared/autopilot.ts";
import type { Config } from "../config.ts";
import type { KaibaDb } from "../db.ts";
import type { SessionService } from "../sessions/service.ts";
import type { Truth } from "../truth/index.ts";

export interface AutopilotOptions {
  readonly config: Pick<Config, "ai" | "dbPath" | "env" | "sessionRoots">;
  readonly db: KaibaDb;
  readonly sessions: SessionService;
  readonly truth: Truth;
}

export interface Autopilot {
  view(): AutopilotView;
  /** Takes settings that `parseSettings` has checked, and answers with what is true from then on. */
  setSettings(settings: AutopilotSettings): AutopilotView;
  start(): void;
  stop(): Promise<void>;
}

/** It does nothing yet: it cannot be turned on, and its settings are always the defaults. */
export function createAutopilot(_options: AutopilotOptions): Autopilot {
  const view = (): AutopilotView => ({ settings: DEFAULT_AUTOPILOT, paused_reason: null, actions: [] });
  return {
    view,
    setSettings: view,
    start() {},
    stop: () => Promise.resolve(),
  };
}

import { type Autopilot, createAutopilot } from "../../server/autopilot/index.ts";
import { loadConfig } from "../../server/config.ts";
import type { KaibaDb } from "../../server/db.ts";
import type { SessionService } from "../../server/sessions/service.ts";
import { createTruth, type Truth } from "../../server/truth/index.ts";

/** The truth and the autopilot of a server without any source. */
export function makeSeams(db: KaibaDb, sessions: SessionService): { truth: Truth; autopilot: Autopilot } {
  const config = loadConfig({ HOME: "/nonexistent", KAIBA_DB_PATH: ":memory:" });
  const truth = createTruth({ config, db, waits: () => [], publish: () => {} });
  return { truth, autopilot: createAutopilot({ config, db, sessions, truth }) };
}

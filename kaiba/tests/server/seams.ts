import { type Autopilot, createAutopilot } from "../../server/autopilot/index.ts";
import type { KaibaAppOptions } from "../../server/app.ts";
import { loadConfig } from "../../server/config.ts";
import type { KaibaDb } from "../../server/db.ts";
import { createIconStore, type IconStore } from "../../server/icons.ts";
import type { SessionService } from "../../server/sessions/service.ts";
import { createTruth, type Truth } from "../../server/truth/index.ts";

interface Seams {
  truth: Truth;
  autopilot: Autopilot;
  icons: IconStore;
  refresh: KaibaAppOptions["refresh"];
  findFile: KaibaAppOptions["findFile"];
}

/** The parts of a server without any source. */
export function makeSeams(db: KaibaDb, sessions: SessionService): Seams {
  const config = loadConfig({ HOME: "/nonexistent", KAIBA_DB_PATH: ":memory:" });
  const truth = createTruth({ config, db, waits: () => [], publish: () => {} });
  return {
    truth,
    autopilot: createAutopilot({ config, db, sessions, truth }),
    icons: createIconStore(db),
    findFile: async () => null,
    refresh: async () => ({ ok: true, refreshed_at: "2026-01-05T10:00:00.000Z" }),
  };
}

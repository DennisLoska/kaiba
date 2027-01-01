import { type Context, Hono } from "hono";
import {
  type AutopilotView,
  MAX_LIMIT_MINUTES,
  MIN_LIMIT_MINUTES,
} from "../../src/shared/autopilot.ts";
import type { ErrorResponse } from "../../src/shared/contracts.ts";
import { operatorAccess } from "../security.ts";
import { parseRecord } from "../sessions/adapter.ts";
import type { Autopilot } from "./index.ts";
import { parseChange } from "./settings.ts";

/** Everything below `/api/autopilot`. `writeGuard` has checked a write by then. */
export function autopilotRoutes(autopilot: Autopilot, operators: readonly string[]) {
  const fail = (c: Context, status: 400 | 401 | 403, error: string) =>
    c.json({ error } satisfies ErrorResponse, status);
  return new Hono()
    .get("/", (c) => {
      const access = operatorAccess(c.req.raw.headers, operators);
      if (access === 401) return fail(c, 401, "The autopilot needs a direct request or a Tailscale login");
      if (access === 403) return fail(c, 403, "The autopilot is only for a user in KAIBA_OPERATORS");
      return c.json(autopilot.view() satisfies AutopilotView);
    })
    .put("/settings", async (c) => {
      const change = parseChange(parseRecord(await c.req.text()));
      if (!change) {
        const limits = `${MIN_LIMIT_MINUTES} to ${MAX_LIMIT_MINUTES}`;
        return fail(c, 400, `The body must have valid settings, with limit_minutes from ${limits}`);
      }
      return c.json(autopilot.setSettings(change) satisfies AutopilotView);
    });
}

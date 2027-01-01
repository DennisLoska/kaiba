import type { Context } from "hono";
import type { ErrorResponse } from "../../src/shared/contracts.ts";
import { SESSION_ID_PATTERN } from "../../src/shared/sessions.ts";
import type { NudgeResponse } from "../../src/shared/waits.ts";
import { parseRecord } from "../sessions/adapter.ts";
import type { WaitTracker } from "./tracker.ts";

const MAX_WAIT_ID_CHARS = 1_000;

/** `POST /api/epics/:id/nodes/:node/nudge`. The client names a wait and a session, and never a text. */
export function nudgeRoute(waits: WaitTracker) {
  return async (c: Context) => {
    const fail = (status: 400 | 404 | 409, error: string) =>
      c.json({ error } satisfies ErrorResponse, status);
    const { waitId, sessionId } = parseRecord(await c.req.text()) ?? {};
    if (
      typeof waitId !== "string" ||
      waitId.length > MAX_WAIT_ID_CHARS ||
      typeof sessionId !== "string" ||
      !SESSION_ID_PATTERN.test(sessionId)
    ) {
      return fail(400, 'The body must be {"waitId": string, "sessionId": string}');
    }
    const result = await waits.nudge(c.req.param("id") ?? "", c.req.param("node") ?? "", { waitId, sessionId });
    if (!result) return fail(404, "Node not found");
    if ("refusal" in result) return fail(409, result.refusal);
    return c.json({ message: result.message } satisfies NudgeResponse, 202);
  };
}

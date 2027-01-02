import { type Context, Hono } from "hono";
import type { ErrorResponse } from "../../src/shared/contracts.ts";
import {
  DRAFT_ID_PATTERN,
  type EpicLaunchesResponse,
  type EpicLaunchResponse,
} from "../../src/shared/projects.ts";
import { parseRecord } from "../sessions/adapter.ts";
import type { Launches } from "./index.ts";

/** Everything below `/api/epic-launches`, see `src/shared/projects.ts`. `writeGuard` has checked a write by then. */
export function launchRoutes(launches: Launches): Hono {
  const app = new Hono();
  const fail = (c: Context, status: 400 | 404 | 409 | 429 | 503, error: string) =>
    c.json({ error } satisfies ErrorResponse, status);
  const missing = (c: Context) => fail(c, 404, "Kaiba knows no such launch");

  app.get("/api/epic-launches", (c) => c.json({ launches: launches.list() } satisfies EpicLaunchesResponse));

  app.post("/api/epic-launches", async (c) => {
    const answer = await launches.start(parseRecord(await c.req.text()));
    if ("error" in answer) return fail(c, answer.status, answer.error);
    return c.json({ launch: answer.launch } satisfies EpicLaunchResponse, answer.status);
  });

  app.get("/api/epic-launches/:draft", (c) => {
    const id = c.req.param("draft");
    const launch = DRAFT_ID_PATTERN.test(id) ? launches.get(id) : null;
    return launch ? c.json({ launch } satisfies EpicLaunchResponse) : missing(c);
  });

  app.delete("/api/epic-launches/:draft", (c) => {
    const id = c.req.param("draft");
    const status = DRAFT_ID_PATTERN.test(id) ? launches.dismiss(id) : 404;
    if (status === 204) return c.body(null, 204);
    return status === 404 ? missing(c) : fail(c, 409, "This epic is just starting");
  });

  return app;
}

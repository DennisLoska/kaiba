import { type Context, Hono } from "hono";
import type { ErrorResponse } from "../../src/shared/contracts.ts";
import { MAX_UPLOAD_BYTES, UPLOAD_NAME_HEADER, type UploadResponse } from "../../src/shared/uploads.ts";
import { ASSET_CSP, operatorAccess } from "../security.ts";
import type { SessionService } from "../sessions/service.ts";
import type { Uploads } from "./index.ts";

export interface UploadRouteOptions {
  readonly uploads: Uploads;
  readonly sessions: Pick<SessionService, "state">;
  readonly operators: readonly string[];
}

/** The files for the agents of sessions, see `src/shared/uploads.ts`. `writeGuard` has checked a write by then. */
export function uploadRoutes({ uploads, sessions, operators }: UploadRouteOptions): Hono {
  const app = new Hono();
  const fail = (c: Context, status: 400 | 401 | 403 | 404 | 409 | 413 | 507, error: string) =>
    c.json({ error } satisfies ErrorResponse, status);
  const noFile = (c: Context) => fail(c, 404, "This file is not there");

  app.post("/api/sessions/:id/attachments", async (c) => {
    const id = c.req.param("id");
    const state = await sessions.state(id);
    if (!state) return fail(c, 404, "Session not found");
    if (state.sendMode === "unsupported") return fail(c, 409, state.sendReason ?? "This session takes no messages");
    const name = decodeName(c.req.header(UPLOAD_NAME_HEADER));
    if (name === null) return fail(c, 400, "X-Pelen-Filename must be the name of the file, encoded as a URL part");
    const mimeType = (c.req.header("content-type") ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
    const bytes = new Uint8Array(await c.req.arrayBuffer());
    const saved = uploads.save(id, { name, type: mimeType, bytes });
    if (!saved.ok) return fail(c, saved.status, saved.error);
    const url = `/api/sessions/${id}/attachments/${saved.value.id}`;
    // The name and type of the request, as the helper of `@pelen/kit` checks them.
    return c.json({ id: saved.value.id, name, mimeType, size: saved.value.size, url } satisfies UploadResponse, 201);
  });

  app.get("/api/sessions/:id/attachments/:attachment", async (c) => {
    const access = operatorAccess(c.req.raw.headers, operators);
    if (access !== "ok") return fail(c, access, "Only a user in KAIBA_OPERATORS can read an upload");
    const file = uploads.find(c.req.param("id"), c.req.param("attachment"));
    if (!file?.image || file.size > MAX_UPLOAD_BYTES) return noFile(c);
    return c.body(await Bun.file(file.path).bytes(), 200, {
      "Content-Type": file.image,
      "Content-Security-Policy": ASSET_CSP,
      "Cross-Origin-Resource-Policy": "same-origin",
      "Cache-Control": "private, no-cache",
    });
  });

  app.delete("/api/sessions/:id/attachments/:attachment", (c) =>
    uploads.remove(c.req.param("id"), c.req.param("attachment")) ? c.body(null, 204) : noFile(c),
  );

  return app;
}

/** The name of the file from its header, or null. */
function decodeName(header: string | undefined): string | null {
  try {
    return header === undefined ? null : decodeURIComponent(header);
  } catch {
    return null;
  }
}

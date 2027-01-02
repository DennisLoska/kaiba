import { createHash } from "node:crypto";
import { type Context, Hono } from "hono";
import type { ErrorResponse } from "../../src/shared/contracts.ts";
import { PROJECT_ID_PATTERN } from "../../src/shared/projects.ts";
import { ASSET_CSP } from "../security.ts";
import type { Projects } from "./index.ts";

/** The projects of T3 Code and their logos, see `src/shared/projects.ts`. Everybody who reads Kaiba gets them. */
export function projectRoutes(projects: Projects): Hono {
  const app = new Hono();
  app.get("/api/projects", async (c) => c.json(await projects.list()));
  app.get("/api/projects/:id/icon", async (c) => {
    const id = c.req.param("id");
    const icon = PROJECT_ID_PATTERN.test(id) ? await projects.icon(id) : null;
    if (!icon) return c.json({ error: "This project has no logo" } satisfies ErrorResponse, 404);
    return iconResponse(c, icon);
  });
  return app;
}

/** An SVG of a repo must not run as a page of Kaiba. */
export function iconResponse(c: Context, icon: { bytes: Uint8Array<ArrayBuffer>; type: string }) {
  const etag = `"${createHash("sha256").update(icon.bytes).digest("hex")}"`;
  c.header("Content-Security-Policy", ASSET_CSP);
  c.header("Cache-Control", "no-cache");
  c.header("ETag", etag);
  const tokens = c.req.header("if-none-match")?.split(",").map((part) => part.trim()) ?? [];
  if (tokens.some((token) => token === "*" || token === etag || token === `W/${etag}`)) return c.body(null, 304);
  c.header("Content-Type", icon.type);
  return c.body(icon.bytes);
}

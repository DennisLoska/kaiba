import { existsSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { type Context, Hono } from "hono";
import pkg from "../package.json" with { type: "json" };
import {
  ASSET_NAME_PATTERN,
  EPIC_ID_PATTERN,
  type EpicDetail,
  type EpicListResponse,
  type ErrorResponse,
  type EventPage,
  type HealthResponse,
  MAX_EVENT_PAGE,
  STREAM_HEARTBEAT_MS,
  type WorldSnapshot,
} from "../src/shared/contracts.ts";
import { allowedHosts, type TailnetAddress } from "./config.ts";
import type { KaibaDb } from "./db.ts";
import { assetFilePath, parseBoundedInt, verifyRegularFileInside } from "./fs-util.ts";
import { ASSET_CSP, hostGuard, originGuard, readOnlyGuard, securityHeaders } from "./security.ts";
import { STREAM_HEADERS, type StreamHub } from "./stream.ts";
import type { KaibaSystemService } from "./system.ts";

export interface AppBindings {
  server?: Bun.Server<undefined>;
}

export interface KaibaAppOptions {
  readonly address: TailnetAddress;
  readonly db: KaibaDb;
  readonly assetsDir: string;
  readonly distDir?: string;
  readonly getWorld: () => Promise<WorldSnapshot>;
  readonly streamHub: StreamHub;
  readonly system: KaibaSystemService;
  readonly heartbeatMs?: number;
  readonly replayBatchSize?: number;
  readonly version?: string;
}

const fail = (c: Context, status: 400 | 404 | 405 | 500, error: string) =>
  c.json({ error } satisfies ErrorResponse, status);

/** While a stream is open, Bun 1.3 leaves requests unanswered when it sends a Bun.file itself. */
async function fileResponse(path: string, cacheControl: string): Promise<Response> {
  const file = Bun.file(path);
  return new Response(await file.bytes(), {
    headers: {
      "Content-Type": file.type || "application/octet-stream",
      "Cache-Control": cacheControl,
    },
  });
}

export function createApp(options: KaibaAppOptions): Hono<{ Bindings: AppBindings }> {
  const {
    address,
    db,
    assetsDir,
    distDir,
    getWorld,
    streamHub,
    system,
    heartbeatMs = STREAM_HEARTBEAT_MS,
    replayBatchSize,
    version = pkg.version,
  } = options;

  const app = new Hono<{ Bindings: AppBindings }>();

  // Outermost security middleware stack: headers wrap every response including 421/403/405.
  app.use(securityHeaders(), hostGuard(allowedHosts(address)), originGuard(), readOnlyGuard());

  app.use("/api/*", async (c, next) => {
    await next();
    if (!c.res.headers.has("Cache-Control")) {
      c.res.headers.set("Cache-Control", "no-store");
    }
  });

  app.get("/api/health", (c) => {
    const ok = db.ping();
    return c.json(
      {
        ok,
        service: "kaiba",
        version,
        db: ok ? "ok" : "error",
      } satisfies HealthResponse,
      ok ? 200 : 503,
    );
  });

  app.get("/api/epics", (c) =>
    c.json({ epics: db.listEpics() } satisfies EpicListResponse),
  );

  // This pattern also matches /api/epics/:id itself.
  app.use("/api/epics/:id/*", async (c, next) => {
    if (!EPIC_ID_PATTERN.test(c.req.param("id"))) return fail(c, 404, "Epic not found");
    return next();
  });

  app.get("/api/epics/:id", (c) => {
    const detail = db.getEpicDetail(c.req.param("id"));
    if (!detail) return fail(c, 404, "Epic not found");
    return c.json(detail satisfies EpicDetail);
  });

  app.get("/api/epics/:id/events", (c) => {
    const after = parseBoundedInt(c.req.query("after") ?? "0", 0, Number.MAX_SAFE_INTEGER);
    if (after === null) return fail(c, 400, "after must be an integer from 0");

    const limit = parseBoundedInt(c.req.query("limit") ?? `${MAX_EVENT_PAGE}`, 1, MAX_EVENT_PAGE);
    if (limit === null) return fail(c, 400, `limit must be from 1 to ${MAX_EVENT_PAGE}`);

    const page = db.getEpicEvents(c.req.param("id"), after, limit);
    if (!page) return fail(c, 404, "Epic not found");
    return c.json(page satisfies EventPage);
  });

  app.get("/api/epics/:id/summary", (c) => {
    const summary = db.getSummary(c.req.param("id"));
    if (!summary) return fail(c, 404, "Summary not found");
    return c.json(summary);
  });

  app.get("/api/epics/:id/assets/:name", async (c) => {
    const name = c.req.param("name");
    // The pattern allows no path separators.
    if (!ASSET_NAME_PATTERN.test(name)) return fail(c, 400, "Invalid asset name");

    const asset = db.getAsset(c.req.param("id"), name);
    if (!asset) return fail(c, 404, "Asset not found");
    if (!/^[0-9a-f]{64}$/.test(asset.sha256)) return fail(c, 500, "Invalid stored asset hash");

    const filePath = assetFilePath(assetsDir, name, asset.sha256);
    const verifiedPath = await verifyRegularFileInside(filePath, assetsDir);
    if (!verifiedPath) return fail(c, 404, "Asset file unavailable");

    const etag = `"${asset.sha256}"`;
    c.header("Content-Security-Policy", ASSET_CSP);
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Cache-Control", "no-cache");
    c.header("ETag", etag);

    if (matchesIfNoneMatch(c.req.header("if-none-match"), etag)) {
      return c.body(null, 304);
    }

    c.header("Content-Type", asset.mime);
    // As bytes, for the reason given at `fileResponse`.
    return c.body(await Bun.file(verifiedPath).bytes());
  });

  app.get("/api/world", async (c) => c.json(await getWorld()));

  app.get("/api/stream", (c) =>
    streamHub.createResponse(c, { db, getWorld, heartbeatMs, replayBatchSize }),
  );

  // @pelen/kit's system handler only accepts GET; pass a GET Request so Hono handles HEAD cleanly.
  app.get("/api/system", (c) =>
    system.handler(new Request(c.req.url, { signal: c.req.raw.signal })),
  );

  app.get("/api/system/stream", async (c) => {
    if (c.req.method === "HEAD") {
      return c.body(null, 200, { ...STREAM_HEADERS });
    }
    c.env?.server?.timeout(c.req.raw, 0);
    const response = await system.sseHandler(c.req.raw);
    response.headers.set("Cache-Control", "no-cache, no-transform");
    return response;
  });

  app.all("/api/*", (c) => fail(c, 404, "Not found"));

  // Static files + SPA fallback for /, /resources and /epics/* when a client build is present.
  app.get("*", async (c) => {
    if (!distDir) return c.notFound();
    const distRoot = resolve(distDir);
    let pathname: string;
    try {
      pathname = decodeURIComponent(new URL(c.req.url).pathname);
    } catch {
      return fail(c, 400, "Malformed URL path");
    }
    if (pathname.includes("\0")) return fail(c, 400, "Malformed URL path");

    if (pathname !== "/") {
      const candidate = resolve(distRoot, `.${pathname}`);
      if (candidate.startsWith(distRoot + sep)) {
        const verified = await verifyRegularFileInside(candidate, distRoot);
        if (verified) {
          const immutable = pathname.startsWith("/assets/");
          return fileResponse(
            verified,
            immutable ? "public, max-age=31536000, immutable" : "no-cache",
          );
        }
      }
    }

    // Missing files with extensions stay 404 instead of turning into index.html.
    if (/\.[a-z0-9]+$/i.test(pathname)) return c.notFound();

    const indexPath = join(distRoot, "index.html");
    if (!existsSync(indexPath)) return c.notFound();
    return fileResponse(indexPath, "no-cache");
  });

  app.onError((error, c) => {
    console.error(`kaiba: ${c.req.method} ${c.req.path} failed:`, error);
    return fail(c, 500, "Internal server error");
  });

  return app;
}

function matchesIfNoneMatch(header: string | undefined, etag: string): boolean {
  const tokens = header?.split(",").map((part) => part.trim()) ?? [];
  return tokens.some((token) => token === "*" || token === etag || token === `W/${etag}`);
}

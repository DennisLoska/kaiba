import { existsSync } from "node:fs";
import { lstat, realpath } from "node:fs/promises";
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
import {
  ASSET_CSP,
  hostGuard,
  originGuard,
  readOnlyGuard,
  securityHeaders,
} from "./security.ts";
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

function parseIntegerQuery(
  raw: string | undefined,
  fallback: number,
  min: number,
  max: number,
): number | undefined {
  if (raw === undefined) return fallback;
  if (!/^\d{1,15}$/.test(raw)) return undefined;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value >= min && value <= max ? value : undefined;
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

  app.get("/api/epics/:id", (c) => {
    const id = c.req.param("id");
    if (!EPIC_ID_PATTERN.test(id)) return fail(c, 404, "Epic not found");
    const detail = db.getEpicDetail(id);
    if (!detail) return fail(c, 404, "Epic not found");
    return c.json(detail satisfies EpicDetail);
  });

  app.get("/api/epics/:id/events", (c) => {
    const id = c.req.param("id");
    if (!EPIC_ID_PATTERN.test(id)) return fail(c, 404, "Epic not found");

    const after = parseIntegerQuery(c.req.query("after"), 0, 0, Number.MAX_SAFE_INTEGER);
    if (after === undefined) return fail(c, 400, "after must be an integer from 0");

    const limit = parseIntegerQuery(c.req.query("limit"), MAX_EVENT_PAGE, 1, MAX_EVENT_PAGE);
    if (limit === undefined) return fail(c, 400, `limit must be from 1 to ${MAX_EVENT_PAGE}`);

    const page = db.getEpicEvents(id, after, limit);
    if (!page) return fail(c, 404, "Epic not found");
    return c.json(page satisfies EventPage);
  });

  app.get("/api/epics/:id/summary", (c) => {
    const id = c.req.param("id");
    if (!EPIC_ID_PATTERN.test(id)) return fail(c, 404, "Epic not found");
    const summary = db.getSummary(id);
    if (!summary) return fail(c, 404, "Summary not found");
    return c.json(summary);
  });

  app.get("/api/epics/:id/assets/:name", async (c) => {
    const id = c.req.param("id");
    const name = c.req.param("name");
    if (!EPIC_ID_PATTERN.test(id)) return fail(c, 404, "Epic not found");
    if (!ASSET_NAME_PATTERN.test(name) || name.includes("/") || name.includes("\\")) {
      return fail(c, 400, "Invalid asset name");
    }

    const asset = db.getAsset(id, name);
    if (!asset) return fail(c, 404, "Asset not found");
    if (!/^[0-9a-f]{64}$/.test(asset.sha256)) return fail(c, 500, "Invalid stored asset hash");

    const ext = name.slice(name.lastIndexOf(".") + 1);
    const filePath = join(assetsDir, `${asset.sha256}.${ext}`);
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
    return c.body(Bun.file(verifiedPath).stream());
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
    const headers = new Headers(response.headers);
    headers.set("Cache-Control", "no-cache, no-transform");
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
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
          const file = Bun.file(verified);
          const immutable = pathname.startsWith("/assets/");
          // While a stream is open, Bun 1.3 leaves requests unanswered when it sends a Bun.file itself.
          return new Response(await file.bytes(), {
            headers: {
              "Content-Type": file.type || "application/octet-stream",
              "Cache-Control": immutable
                ? "public, max-age=31536000, immutable"
                : "no-cache",
            },
          });
        }
      }
    }

    // Missing files with extensions stay 404 instead of turning into index.html.
    if (/\.[a-z0-9]+$/i.test(pathname)) return c.notFound();

    const indexPath = join(distRoot, "index.html");
    if (!existsSync(indexPath)) return c.notFound();
    const indexFile = Bun.file(indexPath);
    return new Response(await indexFile.bytes(), {
      headers: {
        "Content-Type": indexFile.type || "text/html; charset=utf-8",
        "Cache-Control": "no-cache",
      },
    });
  });

  app.onError((error, c) => {
    console.error(`kaiba: ${c.req.method} ${c.req.path} failed:`, error);
    return fail(c, 500, "Internal server error");
  });

  return app;
}

function matchesIfNoneMatch(header: string | undefined, etag: string): boolean {
  if (!header) return false;
  for (const part of header.split(",")) {
    const token = part.trim();
    if (token === "*" || token === etag || token === `W/${etag}`) return true;
  }
  return false;
}

async function verifyRegularFileInside(
  filePath: string,
  rootDir: string,
): Promise<string | null> {
  try {
    const stat = await lstat(filePath);
    if (stat.isSymbolicLink() || !stat.isFile()) return null;
    const [realFile, realRoot] = await Promise.all([realpath(filePath), realpath(rootDir)]);
    if (!realFile.startsWith(realRoot + sep)) return null;
    return realFile;
  } catch {
    return null;
  }
}

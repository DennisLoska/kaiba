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
  type RefreshResponse,
  MAX_EVENT_PAGE,
  STREAM_HEARTBEAT_MS,
  type WorldSnapshot,
} from "../src/shared/contracts.ts";
import {
  type InterruptResponse,
  MAX_MESSAGE_CHARS,
  type NodeSessionsResponse,
  SESSION_ID_PATTERN,
  type SendMessageResponse,
} from "../src/shared/sessions.ts";
import { withOrigin } from "../src/shared/origin.ts";
import { MAX_UPLOAD_MESSAGE_BYTES, MAX_UPLOADS_PER_MESSAGE, UPLOAD_ID_PATTERN } from "../src/shared/uploads.ts";
import { parseRoute } from "../src/client/lib/route.ts";
import type { KaibaAi } from "./ai/index.ts";
import type { Autopilot } from "./autopilot/index.ts";
import { autopilotRoutes } from "./autopilot/route.ts";
import type { FindFile } from "./chat-files/find.ts";
import { chatFileRoutes } from "./chat-files/route.ts";
import { allowedHosts, type TailnetAddress } from "./config.ts";
import type { KaibaDb } from "./db.ts";
import { assetFilePath, parseBoundedInt, verifyRegularFileInside } from "./fs-util.ts";
import { ASSET_CSP, describeAccess, hostGuard, originGuard, securityHeaders, writeGuard } from "./security.ts";
import { parseRecord } from "./sessions/adapter.ts";
import type { SessionService } from "./sessions/service.ts";
import type { SessionStreams } from "./sessions/stream.ts";
import { STREAM_HEADERS, type StreamHub } from "./stream.ts";
import type { KaibaSystemService } from "./system.ts";
import type { Truth } from "./truth/index.ts";
import type { IconStore } from "./icons.ts";
import type { Launches } from "./launches/index.ts";
import { launchRoutes } from "./launches/route.ts";
import type { Projects } from "./projects/index.ts";
import { iconResponse, projectRoutes } from "./projects/route.ts";
import type { Uploads } from "./uploads/index.ts";
import { uploadRoutes } from "./uploads/route.ts";
import { nudgeRoute } from "./waits/route.ts";
import type { WaitTracker } from "./waits/tracker.ts";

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
  readonly sessions: SessionService;
  readonly sessionStreams: SessionStreams;
  /** Finds the images and HTML files that a chat names. */
  readonly findFile: FindFile;
  /** The chat and its settings. Without it, their routes are not there. */
  readonly ai?: KaibaAi;
  readonly waits: WaitTracker;
  readonly truth: Pick<Truth, "view">;
  readonly autopilot: Autopilot;
  readonly icons: IconStore;
  /** The projects of T3 Code, the epics started from Kaiba and the files for agents. Without one, its routes are not there. */
  readonly projects?: Projects;
  readonly launches?: Launches;
  readonly uploads?: Uploads;
  /** Reads everything again. */
  readonly refresh: () => Promise<RefreshResponse>;
  /** Right after a start: until every source was read once, or that takes too long. */
  readonly ready?: Promise<unknown>;
  /** Tailscale logins that can write from another device. Nobody by default. */
  readonly operators?: readonly string[];
  readonly heartbeatMs?: number;
  readonly replayBatchSize?: number;
  readonly version?: string;
}

const fail = (c: Context, status: 400 | 404 | 405 | 409 | 413 | 429 | 500, error: string) =>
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
    sessions,
    sessionStreams,
    findFile,
    ai,
    waits,
    truth,
    autopilot,
    icons,
    projects,
    launches,
    uploads,
    refresh,
    ready,
    operators = [],
    heartbeatMs = STREAM_HEARTBEAT_MS,
    replayBatchSize,
    version = pkg.version,
  } = options;

  const app = new Hono<{ Bindings: AppBindings }>();

  // Outermost security middleware stack: headers wrap every response including 421/403/405.
  app.use(securityHeaders(), hostGuard(allowedHosts(address)), originGuard(), writeGuard(operators));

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

  // Nobody should see what the event log alone says, just because Kaiba has restarted.
  app.use("/api/epics/*", async (_c, next) => {
    await ready;
    return next();
  });

  app.get("/api/epics", async (c) => {
    await icons.look(db.epicRepos());
    return c.json({
      epics: db.listEpics((state) => ({
        waits: waits.counts(state),
        ...truth.view(state),
        icon_url: icons.has(state.epic.repo) ? `/api/epics/${state.epic_id}/icon` : null,
      })),
    } satisfies EpicListResponse);
  });

  // This pattern also matches /api/epics/:id itself.
  app.use("/api/epics/:id/*", async (c, next) => {
    if (!EPIC_ID_PATTERN.test(c.req.param("id"))) return fail(c, 404, "Epic not found");
    return next();
  });

  app.get("/api/epics/:id", (c) => {
    const detail = db.getEpicDetail(c.req.param("id"));
    if (!detail) return fail(c, 404, "Epic not found");
    return c.json({ ...detail, ...waits.view(detail.state), ...truth.view(detail.state) } satisfies EpicDetail);
  });

  app.get("/api/epics/:id/icon", async (c) => {
    const repo = db.getEpicMeta(c.req.param("id"))?.state.epic.repo;
    const icon = repo ? await icons.read(repo) : null;
    if (!icon) return fail(c, 404, "This repo has no logo");
    return iconResponse(c, icon);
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

  app.get("/api/epics/:id/nodes/:node/sessions", async (c) => {
    const found = await sessions.list(c.req.param("id"), c.req.param("node"));
    if (!found) return fail(c, 404, "Node not found");
    return c.json({ sessions: found } satisfies NodeSessionsResponse);
  });

  app.post("/api/epics/:id/nodes/:node/nudge", nudgeRoute(waits));

  // An ID is only a key of the sessions that the server has listed, so it never becomes a path.
  app.use("/api/sessions/:id/*", async (c, next) => {
    const id = c.req.param("id");
    if (!SESSION_ID_PATTERN.test(id) || !sessions.has(id)) return fail(c, 404, "Session not found");
    return next();
  });

  app.get("/api/sessions/:id/stream", (c) => sessionStreams.open(c, c.req.param("id")));

  app.route("/", chatFileRoutes({ find: findFile, sessions, operators }));

  if (uploads) app.route("/", uploadRoutes({ uploads, sessions, operators }));

  app.post("/api/sessions/:id/messages", async (c) => {
    const id = c.req.param("id");
    const message = readMessage(await c.req.text());
    if (!message) {
      return fail(
        c,
        400,
        `The body must be {"text": string, "attachments"?: string[]} with a text of at most ${MAX_MESSAGE_CHARS} characters ` +
          `or up to ${MAX_UPLOADS_PER_MESSAGE} files`,
      );
    }
    const state = await sessions.state(id);
    if (!state) return fail(c, 404, "Session not found");
    if (state.sendMode === "unsupported") {
      return fail(c, 409, state.sendReason ?? "This session takes no messages");
    }
    // The agent reads each file from its path.
    const lines: string[] = [];
    let bytes = 0;
    for (const attachment of message.attachments) {
      const file = uploads?.find(id, attachment);
      if (!file) return fail(c, 404, "A file of this message is not there");
      bytes += file.size;
      lines.push(`[Attached ${file.image ? "image" : "file"} "${file.name}" is saved at: ${file.path}]`);
    }
    if (bytes > MAX_UPLOAD_MESSAGE_BYTES) {
      return fail(c, 413, `The files of one message can have at most ${MAX_UPLOAD_MESSAGE_BYTES} bytes`);
    }
    const text = [message.text.trim() === "" ? "" : message.text, ...lines].filter(Boolean).join("\n\n");
    const delivery = sessions.send(id, withOrigin("user", text));
    if (!delivery) return fail(c, 429, "Too many messages already wait for this session");
    return c.json({ delivery } satisfies SendMessageResponse, 202);
  });

  // The client names a delivery and never a process.
  app.post("/api/sessions/:id/interrupt", async (c) => {
    const deliveryId = stringField(await c.req.text(), "deliveryId");
    if (!deliveryId) return fail(c, 400, 'The body must be {"deliveryId": string}');
    const result = sessions.interrupt(c.req.param("id"), deliveryId);
    if ("refusal" in result) return fail(c, 409, result.refusal);
    return c.json({ delivery: result.delivery } satisfies InterruptResponse, 202);
  });

  app.post("/api/refresh", async (c) => c.json((await refresh()) satisfies RefreshResponse));

  app.get("/api/access", (c) => c.json(describeAccess(c.req.raw.headers, operators)));

  app.route("/api/autopilot", autopilotRoutes(autopilot, operators));

  if (projects) app.route("/", projectRoutes(projects));

  if (launches) app.route("/", launchRoutes(launches));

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

  if (ai) {
    for (const path of ["/api/chat/*", "/api/ai/*"]) {
      app.all(path, (c) => {
        // A turn can be silent for longer than the idle timeout of Bun while the model thinks.
        c.env?.server?.timeout(c.req.raw, 0);
        // The request itself, because its signal ends the turn when the page goes away.
        return ai.fetch(c.req.raw);
      });
    }
  }

  app.all("/api/*", (c) => fail(c, 404, "Not found"));

  // Static files + SPA fallback for every page when a client build is present.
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

    // Missing files with extensions stay 404 instead of turning into index.html. The ID of a node can look like one.
    if (/\.[a-z0-9]+$/i.test(pathname) && parseRoute(pathname).name === "not-found") return c.notFound();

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

/** A valid message, or null. */
function readMessage(body: string): { text: string; attachments: string[] } | null {
  const { text, attachments = [] } = parseRecord(body) ?? {};
  if (typeof text !== "string" || text.includes("\0") || text.length > MAX_MESSAGE_CHARS) return null;
  if (!Array.isArray(attachments) || attachments.length > MAX_UPLOADS_PER_MESSAGE) return null;
  const ids = attachments.filter((id): id is string => typeof id === "string" && UPLOAD_ID_PATTERN.test(id));
  if (ids.length !== attachments.length || new Set(ids).size !== ids.length) return null;
  return text.trim() === "" && ids.length === 0 ? null : { text, attachments: ids };
}

/** A string field of a JSON body, or null. */
function stringField(body: string, name: string): string | null {
  const value = parseRecord(body)?.[name];
  return typeof value === "string" ? value : null;
}

function matchesIfNoneMatch(header: string | undefined, etag: string): boolean {
  const tokens = header?.split(",").map((part) => part.trim()) ?? [];
  return tokens.some((token) => token === "*" || token === etag || token === `W/${etag}`);
}

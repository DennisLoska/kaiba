import { cp, mkdir, mkdtemp, readdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { GpuTelemetry, SystemSnapshot } from "@pelen/kit/system";
import {
  createSystemHandler,
  createSystemSampler,
  createSystemSSEHandler,
} from "@pelen/kit/system/server";
import { createTestRouter, reply, scriptedProvider } from "@pelen/kit/testing";
import { type Context, Hono } from "hono";
import { parseRoute } from "../src/client/lib/route.ts";
import {
  type EpicDetail,
  type EpicListResponse,
  type ErrorResponse,
  type EventPage,
  type HealthResponse,
  MAX_EVENT_PAGE,
  ORCHESTRATOR_NODE,
  type RefreshResponse,
  STREAM_HEARTBEAT_MS,
  type StreamEvents,
  type WorldSnapshot,
} from "../src/shared/contracts.ts";
import { currentHazards, toListItem } from "../src/shared/epic-list.ts";
import { roleOf } from "../src/shared/role.ts";
import {
  epicEventSchema,
  epicStateSchema,
  executiveSummarySchema,
  handoffSchema,
  hazardSchema,
  parse,
  worldSnapshotSchema,
} from "../src/shared/schemas.ts";
import type {
  AgentSession,
  NodeSessionsResponse,
  SendMessageRequest,
  SendMessageResponse,
  SessionDelivery,
  SessionEntry,
  SessionStreamEvents,
} from "../src/shared/sessions.ts";
import { NO_WAITS } from "../src/shared/waits.ts";
import { autopilotRoutes } from "../server/autopilot/route.ts";
import { createAiRouter, createKaibaAi, type KaibaAi } from "../server/ai/index.ts";
import type { RunRequest } from "../server/ai/runs.ts";
import { createFileFinder } from "../server/chat-files/find.ts";
import { chatFileRoutes } from "../server/chat-files/route.ts";
import { KaibaDb } from "../server/db.ts";
import { createLiveIngestor } from "../server/ingestor.ts";
import { launchRoutes } from "../server/launches/route.ts";
import { projectRoutes } from "../server/projects/route.ts";
import { createUploads } from "../server/uploads/index.ts";
import { uploadRoutes } from "../server/uploads/route.ts";
import { describeAccess, originGuard, securityHeaders, writeGuard } from "../server/security.ts";
import { FIXTURES, GOLDEN, readJson, readJsonl } from "../tests/fixtures.ts";
import { fixtureAutopilot } from "./fixtures/autopilot.ts";
import { fixtureAgents } from "./fixtures/chat-agents.ts";
import { writeChatFiles } from "./fixtures/chat-files.ts";
import { fixtureLaunches } from "./fixtures/launches.ts";
import { chatScript } from "./fixtures/chat-scripts.ts";
import { fixtureTruth } from "./fixtures/truth.ts";

// The API of contracts/epic/v1/README.md, section 5, over the golden epic: no database, no hardware
// access and the same result on every machine. It also serves the page of `bun run build:e2e`.
// Usage: bun e2e/fixture-server.ts <port>

const port = Number(process.argv[2]);
if (!Number.isInteger(port) || port < 1) throw new Error("Usage: bun e2e/fixture-server.ts <port>");
const DIST = join(import.meta.dirname, "../.verify/dist-e2e");
// The chat is the real one, so this makes sure that it reaches no provider.
globalThis.fetch = (() => Promise.reject(new Error("The fixture has no network"))) as unknown as typeof fetch;

const state = parse(epicStateSchema, await readJson(`${GOLDEN}/state.json`));
// The one whose session is in sessions.json.
state.epic.orchestrator_url = "t3-thread://v2/example/42";
const events = (await readJsonl(`${GOLDEN}/events.jsonl`)).map((line) =>
  parse(epicEventSchema, line),
);
const hazards = currentHazards(
  (await readJsonl(`${GOLDEN}/hazards.jsonl`)).map((line) => parse(hazardSchema, line)),
);
const handoffs = await Promise.all(
  (await readdir(`${GOLDEN}/handoffs`))
    .sort()
    .map(async (file) => parse(handoffSchema, await readJson(`${GOLDEN}/handoffs/${file}`))),
);
const summary = parse(
  executiveSummarySchema,
  await readJson(`${GOLDEN}/summary/executive-summary.json`),
);
const observed = fixtureTruth(state);
interface FixtureSession {
  session: Omit<AgentSession, "held" | "role">;
  held: boolean | null;
  entries: SessionEntry[];
}
const nodeSessions = (await readJson(
  join(import.meta.dirname, "fixtures/sessions/sessions.json"),
)) as Record<string, FixtureSession[]>;
const allSessions = Object.values(nodeSessions).flat();
const golden = parse(worldSnapshotSchema, await readJson(`${FIXTURES}/world.json`));
// Half full, as the 75 percent of the fixture are an alert, which only some tests want. For the same reason
// the agents have not been waiting for so long.
const secondsBefore = (seconds: number) =>
  new Date(Date.parse(golden.ts) - seconds * 1_000).toISOString();
const world: WorldSnapshot = {
  ...golden,
  waits: golden.waits.map((wait, index) => ({ ...wait, since: secondsBefore([900, 40, 20][index] ?? 0) })),
  tmp: golden.tmp && { ...golden.tmp, used_bytes: golden.tmp.total_bytes / 2, used_percent: 50 },
};

const ASSET_CSP = "default-src 'none'; style-src 'unsafe-inline'; sandbox";

const GIB = 1024 ** 3;
const gpu = (index: number, vendor: "nvidia" | "amd", usedGib: number, totalGib: number) =>
  ({
    index,
    vendor,
    name: `Example ${vendor === "amd" ? "integrated" : "dedicated"} GPU`,
    utilizationPercent: 40 + index * 20,
    vramUsedBytes: usedGib * GIB,
    vramTotalBytes: totalGib * GIB,
    temperatureC: 55 + index * 6,
  }) satisfies GpuTelemetry;
const system: SystemSnapshot = {
  timestamp: Date.parse(world.ts),
  platform: "linux",
  uptimeSec: 123_456,
  cpu: {
    usagePercent: 37,
    cores: [31, 45, 28, 44],
    loadAvg: [2.4, 2.1, 1.8],
    temperatureC: 61,
    model: "Example CPU",
  },
  memory: {
    totalBytes: 128 * GIB,
    usedBytes: 80 * GIB,
    freeBytes: 24 * GIB,
    cachedBytes: 24 * GIB,
    swapTotalBytes: 0,
    swapUsedBytes: 0,
  },
  gpus: [gpu(0, "nvidia", 12, 32), gpu(1, "amd", 40, 108)],
  disks: [
    {
      mount: "/",
      totalBytes: 2000 * GIB,
      usedBytes: 1400 * GIB,
      availableBytes: 600 * GIB,
    },
  ],
};
const sampler = createSystemSampler({ probe: { sample: async () => system } });
const systemHandler = createSystemHandler({ sampler });
const systemStream = createSystemSSEHandler({ sampler, intervalMs: 1_000 });

const fail = (c: Context, status: 400 | 404 | 409, error: string) =>
  c.json({ error } satisfies ErrorResponse, status);

function integer(text: string | undefined, fallback: number, min: number, max: number) {
  if (text === undefined) return fallback;
  const value = /^\d{1,15}$/.test(text) ? Number(text) : Number.NaN;
  return value >= min && value <= max ? value : undefined;
}

const app = new Hono<{ Bindings: { server: Bun.Server<undefined> } }>();

// The headers and guards of the real server, so a page that could not write or show something there fails here, too.
app.use(securityHeaders(), originGuard(), writeGuard([]));

app.get("/api/health", (c) =>
  c.json({ ok: true, service: "kaiba", version: "fixture", db: "ok" } satisfies HealthResponse),
);
app.get("/api/epics", (c) => {
  const item = toListItem(state, hazards, true, { ...observed, icon_url: `/api/epics/${state.epic_id}/icon` });
  return c.json({ epics: [item] } satisfies EpicListResponse);
});
app.post("/api/refresh", (c) =>
  c.json({ ok: true, refreshed_at: new Date().toISOString() } satisfies RefreshResponse),
);
for (const path of ["/api/epics/:id", "/api/epics/:id/*"]) {
  app.use(path, (c, next) =>
    c.req.param("id") === state.epic_id
      ? next()
      : Promise.resolve(fail(c, 404, "There is no epic with this ID")),
  );
}
app.get("/api/epics/:id", (c) =>
  c.json({
    state,
    hazards,
    handoffs,
    has_summary: true,
    waits: [],
    wait_messages: [],
    waits_ready: true,
    ...observed,
  } satisfies EpicDetail),
);
app.get("/api/epics/:id/events", (c) => {
  const after = integer(c.req.query("after"), 0, 0, Number.MAX_SAFE_INTEGER);
  const limit = integer(c.req.query("limit"), MAX_EVENT_PAGE, 1, MAX_EVENT_PAGE);
  if (after === undefined) return fail(c, 400, "after must be an integer from 0");
  if (limit === undefined) return fail(c, 400, `limit must be from 1 to ${MAX_EVENT_PAGE}`);
  const later = events.filter(({ seq }) => seq > after);
  return c.json({
    events: later.slice(0, limit),
    last_seq: state.seq,
    has_more: later.length > limit,
  } satisfies EventPage);
});
app.get("/api/epics/:id/summary", (c) => c.json(summary));
app.get("/api/epics/:id/icon", (c) => {
  c.header("Content-Security-Policy", ASSET_CSP);
  c.header("Content-Type", "image/svg+xml");
  return c.body(Bun.file(join(import.meta.dirname, "../../favicon.svg")).stream());
});
app.get("/api/epics/:id/assets/:name", (c) => {
  // Only names of the summary are served, so the name never becomes a path by itself.
  const asset = summary.assets.find(({ name }) => name === c.req.param("name"));
  if (!asset) return fail(c, 404, "There is no asset with this name");
  c.header("Content-Security-Policy", ASSET_CSP);
  c.header("Content-Type", asset.mime);
  return c.body(Bun.file(`${GOLDEN}/summary/assets/${asset.name}`).stream());
});
app.get("/api/epics/:id/nodes/:node/sessions", (c) => {
  const node = c.req.param("node");
  if (node !== ORCHESTRATOR_NODE && !Object.hasOwn(state.nodes, node)) return fail(c, 404, "Node not found");
  const sessions = (nodeSessions[node] ?? []).map(({ session, held }) => ({
    ...session,
    role: roleOf(session.title),
    held,
    model: modelOf(session),
  }));
  return c.json({ sessions } satisfies NodeSessionsResponse);
});
app.get("/api/access", (c) => c.json(describeAccess(c.req.raw.headers, [])));
app.get("/api/world", (c) => c.json(world));
// The handler of @pelen/kit answers only GET. Hono drops the body for HEAD.
app.get("/api/system", (c) => systemHandler(new Request(c.req.url)));

const STREAM_HEADERS = {
  "Content-Type": "text/event-stream",
  "Cache-Control": "no-cache, no-transform",
};
app.get("/api/stream", (c) => {
  if (c.req.method === "HEAD") return c.body(null, 200, STREAM_HEADERS);
  // Bun closes a connection that is quiet for 10 seconds.
  c.env.server.timeout(c.req.raw, 0);
  // In this fixture the row ID of an event is its seq.
  const last = integer(c.req.header("Last-Event-ID"), state.seq, 0, Number.MAX_SAFE_INTEGER);
  const missed = events.filter(({ seq }) => seq > (last ?? state.seq));
  let heartbeat: ReturnType<typeof setInterval>;
  const stop = () => clearInterval(heartbeat);
  c.req.raw.signal.addEventListener("abort", stop);
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const encoder = new TextEncoder();
      const send = (text: string) => controller.enqueue(encoder.encode(text));
      for (const event of missed) send(frame("epic.event", event, event.seq));
      send(frame("world", world));
      heartbeat = setInterval(() => send(": heartbeat\n\n"), STREAM_HEARTBEAT_MS);
    },
    cancel: stop,
  });
  return c.body(stream, 200, STREAM_HEADERS);
});
/** Antigravity does not say which model it runs. */
const modelOf = ({ provider }: FixtureSession["session"]) => (provider === "antigravity" ? null : "claude-opus-5-6");
/** Nothing runs in this fixture, so there is nothing to stop. */
const interrupt = { deliveryId: null, reason: "No turn from Kaiba is running" };
/** The open session streams. A message only reaches these, so tests do not see those of each other. */
const followers = new Map<string, Set<(text: string) => void>>();
app.get("/api/sessions/:id/stream", (c) => {
  const found = allSessions.find(({ session }) => session.id === c.req.param("id"));
  if (!found) return fail(c, 404, "Session not found");
  if (c.req.method === "HEAD") return c.body(null, 200, STREAM_HEADERS);
  c.env.server.timeout(c.req.raw, 0);
  const { session, held, entries } = found;
  const { sendMode, sendReason } = session;
  const streams = followers.get(session.id) ?? new Set();
  followers.set(session.id, streams);
  let heartbeat: ReturnType<typeof setInterval>;
  let follower: (text: string) => void;
  const stop = () => {
    clearInterval(heartbeat);
    streams.delete(follower);
  };
  c.req.raw.signal.addEventListener("abort", stop);
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const encoder = new TextEncoder();
      follower = (text) => controller.enqueue(encoder.encode(text));
      streams.add(follower);
      follower(sessionFrame("session.entries", { reset: true, entries }));
      const model = modelOf(session);
      follower(sessionFrame("session.state", { sendMode, sendReason, held, model, deliveries: [], interrupt }));
      heartbeat = setInterval(() => follower(": heartbeat\n\n"), STREAM_HEARTBEAT_MS);
    },
    cancel: stop,
  });
  return c.body(stream, 200, STREAM_HEADERS);
});
/** A free session takes the message at once and shows it. In a held one it stays queued. */
app.post("/api/sessions/:id/messages", async (c) => {
  const found = allSessions.find(({ session }) => session.id === c.req.param("id"));
  if (!found) return fail(c, 404, "Session not found");
  const { session, held } = found;
  const { sendMode, sendReason } = session;
  if (sendMode === "unsupported") return fail(c, 409, sendReason ?? "Unsupported");
  const { text: typed, attachments = [] } = (await c.req.json()) as SendMessageRequest;
  const lines = [];
  for (const id of attachments) {
    const file = uploads.find(session.id, id);
    if (!file) return fail(c, 404, "A file of this message is not there");
    lines.push(`[Attached ${file.image ? "image" : "file"} "${file.name}" is saved at: ${file.path}]`);
  }
  const text = [typed, ...lines].filter(Boolean).join("\n\n");
  const createdAt = new Date().toISOString();
  const delivery: SessionDelivery = {
    id: crypto.randomUUID(),
    status: "queued",
    createdAt,
    error: null,
  };
  const publish = (frameText: string) => {
    for (const follower of followers.get(session.id) ?? []) follower(frameText);
  };
  const publishState = (status: SessionDelivery["status"]) =>
    publish(
      sessionFrame("session.state", {
        sendMode,
        sendReason,
        held,
        model: modelOf(session),
        deliveries: [{ ...delivery, status }],
        interrupt,
      }),
    );
  publishState("queued");
  if (held !== true) {
    const entry: SessionEntry = { id: delivery.id, role: "user", text, truncated: false, ts: createdAt };
    publish(sessionFrame("session.entries", { reset: false, entries: [entry] }));
    publishState("delivered");
  }
  return c.json({ delivery } satisfies SendMessageResponse, 202);
});
app.get("/api/system/stream", (c) => {
  if (c.req.method === "HEAD") return c.body(null, 200, STREAM_HEADERS);
  c.env.server.timeout(c.req.raw, 0);
  return systemStream(c.req.raw);
});

interface FixtureChat {
  ai: KaibaAi;
  /** The runs that a deployed Kaiba would have started. */
  runs: Pick<RunRequest, "kind" | "goal" | "folder">[];
  /** How far its clock is ahead. */
  ahead: number;
}
const script = chatScript(state);
const chats = new Map<string, FixtureChat>();
const home = await realpath(await mkdtemp(join(tmpdir(), "kaiba-fixture-")));
const { db, env } = await createCheckout();
const { projects, launchesOf } = await fixtureLaunches(state, home, env, join(home, "app"));
const uploads = createUploads({ dir: join(home, "uploads") });
const nameOf = (c: Context) => c.req.header("x-kaiba-fixture") ?? "default";
/**
 * Every test names a chat of its own in this header, so parallel tests share no conversation, no
 * setting and no run. One whose name starts with "setup" has no key.
 */
const chatOf = (c: Context): FixtureChat => {
  const name = nameOf(c);
  const existing = chats.get(name);
  if (existing) return existing;
  const providers = [
    scriptedProvider("anthropic", script, { transcription: () => reply.transcript("Spoken words") }),
    scriptedProvider("openai", script),
  ];
  const chat: FixtureChat = {
    ai: createKaibaAi({
      // In memory, so the settings of one test are not those of another.
      config: { ai: { keys: {} }, env, dbPath: ":memory:", operators: [], procDir: "/proc" },
      db,
      sessions: fixtureAgents(nodeSessions),
      autopilot: fixtureAutopilot(),
      // As in the details above: nothing waits.
      waits: {
        counts: () => NO_WAITS,
        view: () => ({ waits: [], wait_messages: [], waits_ready: true }),
      },
      truth: { view: () => observed },
      getWorld: () => Promise.resolve(world),
      system: { sampler },
      projects,
      router: name.startsWith("setup") ? createAiRouter({ keys: {} }) : createTestRouter({ providers }).router,
      // It starts no process. A goal can say how its run ends.
      starter({ kind, goal, folder }) {
        if (goal.includes("cannot start")) return Promise.reject(new Error("`claude` is not on the PATH of Kaiba"));
        chat.runs.push({ kind, goal, folder });
        const exited = goal.includes("ends soon") ? Promise.resolve(0) : new Promise<never>(() => {});
        return Promise.resolve({ pid: null, exited });
      },
      principalOf: () => name,
      now: () => Date.now() + chat.ahead,
      maxRuns: 1,
    }),
    runs: [],
    ahead: 0,
  };
  chats.set(name, chat);
  return chat;
};
// Every agent of the fixture works in the same checkout.
const places = { sessions: [{ provider: "claudeAgent" as const, nativeId: "fixture", cwd: join(home, "app") }], nodes: [] };
app.route(
  "/",
  chatFileRoutes({
    find: createFileFinder({ homeDir: home, agentWorldDir: join(home, "world"), sessionRoots: { t3code: null }, env: {} }),
    sessions: { places: () => places, allPlaces: () => [places] },
    operators: [],
  }),
);
app.route("/", projectRoutes(projects));
/** By the same names, so a test sees only the epics that it started. */
app.all("/api/epic-launches/*", (c) => launchRoutes(launchesOf(nameOf(c))).fetch(c.req.raw));
app.route(
  "/",
  uploadRoutes({
    uploads,
    sessions: {
      async state(id) {
        const found = allSessions.find(({ session }) => session.id === id);
        if (!found) return null;
        const { session, held } = found;
        const { sendMode, sendReason } = session;
        return { sendMode, sendReason, held, model: modelOf(session), deliveries: [], interrupt };
      },
    },
    operators: [],
  }),
);
app.get("/api/fixture/runs", (c) => c.json(chatOf(c).runs));
app.get("/api/fixture/wait", (c) => {
  chatOf(c).ahead += (integer(c.req.query("minutes"), 0, 0, 60) ?? 0) * 60_000;
  return c.json({});
});
for (const path of ["/api/chat/*", "/api/ai/*"]) {
  app.all(path, (c) => {
    c.env.server.timeout(c.req.raw, 0);
    return chatOf(c).ai.fetch(c.req.raw);
  });
}
/** By the same names, so a test can change the settings without the others. */
const autopilots = new Map<string, Hono>();
app.all("/api/autopilot/*", (c) => {
  const name = nameOf(c);
  const routes =
    autopilots.get(name) ?? new Hono().route("/api/autopilot", autopilotRoutes(fixtureAutopilot(), []));
  autopilots.set(name, routes);
  return routes.fetch(c.req.raw);
});
app.all("/api/*", (c) => fail(c, 404, "There is no such route"));

app.get("*", async (c) => {
  const { pathname } = new URL(c.req.url);
  // URL parsing has resolved every "..", and an encoded one stays an ordinary file name.
  const file = Bun.file(join(DIST, pathname));
  if (pathname !== "/" && (await file.exists())) return send(file);
  // Client routes such as /resources have no extension. A missing script must not look like a page.
  if (/\.[a-z0-9]+$/i.test(pathname) && parseRoute(pathname).name === "not-found") return c.notFound();
  return send(Bun.file(join(DIST, "index.html")));
});

/**
 * Bun adds the type of a file only after the middleware, which reads the headers before that. It also
 * leaves requests unanswered when it sends a file itself while a stream is open, so this sends bytes.
 */
async function send(file: Bun.BunFile): Promise<Response> {
  return new Response(await file.bytes(), { headers: { "Content-Type": file.type } });
}

/**
 * A proposed run needs a real checkout whose `origin` is the repo of an epic, so this makes one with the
 * golden epic in it. Its PATH has Git and nothing else, and therefore no agent.
 */
async function createCheckout() {
  const env = { PATH: join(home, "bin"), HOME: home, GIT_CONFIG_GLOBAL: "/dev/null" };
  const folder = join(home, "app");
  for (const path of [env.PATH, folder, join(home, "registry")]) await mkdir(path);
  await symlink("/usr/bin/git", join(env.PATH, "git"));
  for (const args of [
    ["init", "-q", "-b", "main"],
    ["remote", "add", "origin", `https://github.com/${state.epic.repo}.git`],
  ]) {
    const { exitCode, stderr } = Bun.spawnSync([join(env.PATH, "git"), ...args], { cwd: folder, env });
    if (exitCode !== 0) throw new Error(stderr.toString());
  }
  await writeChatFiles(folder, home);
  const dir = join(folder, ".git/info/epics", state.epic_id);
  await cp(GOLDEN, dir, { recursive: true });
  const entry = { v: 1, epic_id: state.epic_id, dir, repo: state.epic.repo, registered_at: state.updated_at };
  await writeFile(join(home, "registry", `${state.epic_id}.json`), JSON.stringify(entry));
  // On a busy disk, a file took seconds before the server could answer.
  const db = new KaibaDb(":memory:");
  await createLiveIngestor({
    db,
    registryDir: join(home, "registry"),
    assetsDir: join(home, "assets"),
  }).pollOnce();
  return { db, env };
}

function frame<K extends keyof StreamEvents>(event: K, data: StreamEvents[K], id?: number) {
  const idLine = id === undefined ? "" : `id: ${id}\n`;
  return `${idLine}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

function sessionFrame<K extends keyof SessionStreamEvents>(event: K, data: SessionStreamEvents[K]) {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

const server = Bun.serve({
  hostname: "127.0.0.1",
  port,
  fetch: (request, server) => app.fetch(request, { server }),
});
process.on("SIGTERM", () => {
  void server.stop(true)
    .then(() => rm(home, { recursive: true, force: true }))
    .finally(() => process.exit(0));
});
console.log(`Kaiba fixture on ${server.url}`);

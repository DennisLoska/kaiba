import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { AI_KEY_NAMES, allowedHosts, launchEnv, loadConfig } from "../../server/config.ts";
import {
  hostGuard,
  operatorAccess,
  originGuard,
  securityHeaders,
  SPEECH_WORKER_CSP,
  writeGuard,
} from "../../server/security.ts";

const HOST = "127.0.0.1:3030";
const TAILNET_HOST = "flux.example.ts.net";
const MESSAGES = `/api/sessions/${"a1".repeat(16)}/messages`;
const INTERRUPT = `/api/sessions/${"a1".repeat(16)}/interrupt`;
const NUDGE = "/api/epics/example-app-42/nodes/issue%3A43/nudge";
const OPERATOR = "alice@example.com";

function makeApp(operators: readonly string[] = [OPERATOR]) {
  const app = new Hono();
  const hosts = allowedHosts({ tailnetHost: TAILNET_HOST, tailnetIp: "198.51.100.10" });
  app.use(hostGuard(hosts), originGuard(), writeGuard(operators));
  app.all("*", (c) => c.text("reached"));
  return app;
}

/** A valid write from this machine. An undefined header is left out. */
function post(
  headers: Record<string, string | undefined> = {},
  { path = MESSAGES, method = "POST", app = makeApp() } = {},
) {
  const all = {
    Host: HOST,
    Origin: `http://${headers.Host ?? HOST}`,
    "Content-Type": "application/json",
    ...headers,
  };
  const sent = Object.entries(all).flatMap(([name, value]) =>
    value === undefined ? [] : [[name, value] as [string, string]],
  );
  const body = method === "DELETE" ? undefined : "{}";
  return app.request(`http://${HOST}${path}`, { method, headers: sent, body });
}

const ACTION = `/api/ai/actions/${"b2".repeat(16)}`;
const MESSAGE = `/api/ai/messages/${"b2".repeat(16)}`;
const KIB = 1024;
/** Every write of the chat, the settings and the autopilot with its kind of body and its limit. */
const AI_WRITES: readonly [method: string, path: string, type: string | undefined, maxBytes: number][] = [
  ["POST", "/api/chat", "application/json", 64 * KIB],
  ["POST", "/api/chat/transcribe", "audio/webm;codecs=opus", 10 * KIB * KIB],
  ["PUT", "/api/ai/settings/ladders", "application/json", 64 * KIB],
  ["POST", "/api/ai/settings/models", "application/json", 64 * KIB],
  ["PUT", "/api/ai/settings/models", "application/json", 64 * KIB],
  ["POST", `${ACTION}/confirm`, "application/json", 64 * KIB],
  ["POST", `${ACTION}/dismiss`, "application/json", 64 * KIB],
  ["POST", `${MESSAGE}/confirm`, "application/json", 64 * KIB],
  ["POST", `${MESSAGE}/dismiss`, "application/json", 64 * KIB],
  ["PUT", "/api/autopilot/settings", "application/json", 64 * KIB],
];

const tailscale = {
  Host: TAILNET_HOST,
  Origin: `https://${TAILNET_HOST}`,
  "X-Forwarded-For": "100.64.0.2",
  "Tailscale-User-Login": OPERATOR,
};

describe("writeGuard", () => {
  describe.each([
    ["/messages", MESSAGES],
    ["/interrupt", INTERRUPT],
    ["/nudge", NUDGE],
  ])("on %s", (_name, path) => {
    const write: typeof post = (headers, options) => post(headers, { path, ...options });

    test("lets the route through, and nothing else", async () => {
      expect((await write()).status).toBe(200);
      const others: [string, string][] = [
        ["PUT", path],
        ["PATCH", path],
        ["DELETE", path],
        ["OPTIONS", path],
        ["POST", "/"],
        ["POST", "/api/epics"],
        ["POST", `${path}/`],
        ["POST", `${path}/more`],
        ["POST", `${path}s`],
        ["POST", `/x${path}`],
        ["POST", path.replace(/a1a1|example/, (id) => id.toUpperCase())],
        ["POST", path.replace(/a1a1|example/, "%61$&")],
        ["POST", path.replace(/a1a1|issue/, "")],
        ["POST", path.replace(/[a-z]+$/, "stream")],
        ["POST", path.replace("/api/", "//api/")],
      ];
      for (const [method, other] of others) {
        const response = await write({}, { method, path: other });
        expect(response.status, `${method} ${other}`).toBe(405);
        expect(response.headers.get("Allow")).toBe("GET, HEAD");
        expect(await response.json()).toEqual({ error: "Kaiba is read-only" });
      }
    });

    test("rejects a write without a matching Origin", async () => {
      for (const Origin of [undefined, "", "null", "https://evil.example", "http://127.0.0.1:9999"]) {
        expect((await write({ Origin })).status, `${Origin}`).toBe(403);
      }
    });

    test("rejects a body that is not JSON", async () => {
      for (const type of [undefined, "text/plain", "application/x-www-form-urlencoded", "application/jsonx"]) {
        expect((await write({ "Content-Type": type })).status, `${type}`).toBe(415);
      }
      expect((await write({ "Content-Type": "Application/JSON; charset=utf-8" })).status).toBe(200);
    });

    test("over Tailscale, only a listed operator can write", async () => {
      expect((await write(tailscale)).status).toBe(200);
      expect((await write({ ...tailscale, "Tailscale-User-Login": "Alice@Example.com" })).status).toBe(200);
      const strangers = [undefined, "", "mallory@example.com", `${OPERATOR}, mallory@example.com`, "alice"];
      for (const login of strangers) {
        const response = await write({ ...tailscale, "Tailscale-User-Login": login });
        expect(response.status, `${login}`).toBe(403);
      }
      expect((await write(tailscale, { app: makeApp([]) })).status).toBe(403);
    });

    test("takes at most 64 KiB, and only with a declared length", async () => {
      expect((await write({ "Content-Length": `${64 * KIB}` })).status).toBe(200);
      for (const length of [`${64 * KIB + 1}`, "9".repeat(20), "-1", "1e3"]) {
        expect((await write({ "Content-Length": length })).status, length).toBe(413);
      }
      expect((await write({ "Transfer-Encoding": "chunked" })).status).toBe(411);
    });
  });

  test("lets the writes of the chat and the settings through, each with its limit", async () => {
    for (const [method, path, type, maxBytes] of AI_WRITES) {
      const send = (headers: Record<string, string | undefined>) =>
        post({ "Content-Type": type, ...headers }, { method, path });
      const name = `${method} ${path}`;
      expect((await send({})).status, name).toBe(200);
      expect((await send({ "Content-Length": `${maxBytes}` })).status, name).toBe(200);
      for (const length of [`${maxBytes + 1}`, "9".repeat(20), "2, 2000", "-1", "1e3"]) {
        expect((await send({ "Content-Length": length })).status, `${name} ${length}`).toBe(413);
      }
      expect((await send({ "Transfer-Encoding": "chunked" })).status, name).toBe(411);
      expect((await send({ Origin: undefined })).status, name).toBe(403);
      expect((await send({ Origin: "https://evil.example" })).status, name).toBe(403);
      const stranger = { ...tailscale, "Tailscale-User-Login": "mallory@example.com" };
      expect((await send(stranger)).status, name).toBe(403);
      expect((await send(tailscale)).status, name).toBe(200);
    }
  });

  test("a file needs its type and its name, and has its own limit", async () => {
    const id = "a1".repeat(16);
    for (const path of [`/api/sessions/${id}/attachments`, "/api/chat/attachments"]) {
      const send = (headers: Record<string, string | undefined>) =>
        post({ "Content-Type": "image/png", "X-Pelen-Filename": "a.png", ...headers }, { path });
      expect((await send({})).status, path).toBe(200);
      for (const headers of [{ "X-Pelen-Filename": undefined }, { "Content-Type": undefined }, { "Content-Type": "png" }]) {
        expect((await send(headers)).status, path).toBe(415);
      }
      expect((await send({ "Content-Length": `${10 * KIB * KIB}` })).status, path).toBe(200);
      expect((await send({ "Content-Length": `${10 * KIB * KIB + 1}` })).status, path).toBe(413);
      expect((await send({ "Transfer-Encoding": "chunked" })).status, path).toBe(411);
      expect((await send({ Origin: "https://evil.example" })).status, path).toBe(403);
      expect((await send({ ...tailscale, "Tailscale-User-Login": "mallory@example.com" })).status, path).toBe(403);
    }
  });

  test("each write takes only its kind of body", async () => {
    for (const [method, path, type] of AI_WRITES) {
      if (type === undefined) continue;
      const wrong = ["text/plain", "multipart/form-data; boundary=x", "application/x-www-form-urlencoded", undefined];
      wrong.push(type === "application/json" ? "audio/webm" : "application/json");
      for (const other of wrong) {
        const response = await post({ "Content-Type": other }, { method, path });
        expect(response.status, `${method} ${path} ${other}`).toBe(415);
      }
    }
  });

  test("deleting or renaming a conversation and everything else stays read-only", async () => {
    const others: [string, string][] = [
      ["PUT", "/api/chat"],
      ["DELETE", "/api/chat"],
      ["POST", "/api/chat/"],
      ["POST", "/api/chat/sessions"],
      ["DELETE", "/api/chat/sessions/1"],
      ["PATCH", "/api/chat/sessions/1"],
      ["PUT", "/api/chat/attachments"],
      ["POST", "/api/chat/attachments/x"],
      ["DELETE", "/api/chat/attachments/x"],
      ["DELETE", "/api/chat/sessions"],
      ["DELETE", "/api/sessions/../attachments/att_x"],
      ["PUT", "/api/epic-launches"],
      ["DELETE", "/api/epic-launches"],
      ["DELETE", "/api/epic-launches/short"],
      ["POST", "/api/projects"],
      ["POST", "/api/ai/settings"],
      ["PUT", "/api/ai/settings"],
      ["DELETE", "/api/ai/settings"],
      ["PUT", "/api/ai/settings/ladder"],
      ["PUT", "/api/ai/settings/voice"],
      ["PUT", "/api/ai/settings/capabilities"],
      ["POST", ACTION],
      ["DELETE", ACTION],
      ["PUT", `${ACTION}/confirm`],
      ["POST", `${ACTION}/confirm/`],
      ["POST", `${ACTION.toUpperCase()}/confirm`],
      ["POST", "/api/ai/actions/b2b2/confirm"],
      ["POST", MESSAGE],
      ["PUT", `${MESSAGE}/confirm`],
      ["POST", `${MESSAGE}/edit`],
      ["POST", `${MESSAGE}/confirm/more`],
      ["POST", "/api/ai/messages/b2b2/confirm"],
      ["PUT", "/api/autopilot"],
      ["POST", "/api/autopilot/settings"],
      ["DELETE", "/api/autopilot/settings"],
      ["PUT", "/api/autopilot/settings/"],
      ["POST", "/api/access"],
    ];
    for (const [method, path] of others) {
      expect((await post({}, { method, path })).status, `${method} ${path}`).toBe(405);
    }
  });

  test("a message to a stuck agent names one node", async () => {
    expect((await post({}, { path: NUDGE.replace("%3A", ":") })).status).toBe(200);
    for (const node of ["issue", "issue%2F43", "issue:43/x", "issue%3A..%2F43", "issue%3A"]) {
      const path = NUDGE.replace("issue%3A43", node);
      expect((await post({}, { path })).status, node).toBe(405);
    }
  });

  test("the host guard still runs first", async () => {
    expect((await post({ Host: "evil.example", Origin: "http://evil.example" })).status).toBe(421);
  });

  test("a proxied request cannot pass as a local one", async () => {
    const app = makeApp([]);
    const proxied: Record<string, string>[] = [
      { Host: TAILNET_HOST },
      { Host: "198.51.100.10:3030" },
      { "X-Forwarded-For": "100.64.0.2" },
      { "X-Forwarded-Host": HOST },
      { "X-Forwarded-Proto": "https" },
      { Forwarded: "for=100.64.0.2" },
      { "Tailscale-User-Login": OPERATOR },
      { "Tailscale-Funnel-Request": "?1" },
    ];
    for (const headers of proxied) {
      expect((await post(headers, { app })).status, JSON.stringify(headers)).toBe(403);
    }
    for (const Host of [HOST, "localhost:3030", "[::1]:3030"]) {
      expect((await post({ Host }, { app })).status, Host).toBe(200);
    }
  });

  test("reading needs neither an Origin nor an operator", async () => {
    const app = makeApp([]);
    for (const method of ["GET", "HEAD"]) {
      const headers = { Host: TAILNET_HOST, "X-Forwarded-For": "100.64.0.2" };
      expect((await app.request(`http://${HOST}/api/epics`, { method, headers })).status).toBe(200);
    }
  });
});

describe("operatorAccess", () => {
  const access = (headers: Record<string, string>, operators: readonly string[] = [OPERATOR]) =>
    operatorAccess(new Headers(headers), operators);

  test("tells a missing login from one that is not listed", () => {
    expect(access({ Host: HOST }, [])).toBe("ok");
    expect(access(tailscale)).toBe("ok");
    expect(access({ ...tailscale, "Tailscale-User-Login": "Alice@Example.com" })).toBe("ok");
    expect(access({ ...tailscale, "Tailscale-User-Login": "" })).toBe(401);
    expect(access({ Host: TAILNET_HOST })).toBe(401);
    expect(access({ Host: HOST, "X-Forwarded-For": "100.64.0.2" })).toBe(401);
    expect(access(tailscale, [])).toBe(403);
    expect(access({ ...tailscale, "Tailscale-User-Login": "mallory@example.com" })).toBe(403);
  });
});

test("only Kaiba itself may use the microphone", async () => {
  const app = new Hono();
  app.use(securityHeaders());
  app.get("*", (c) => c.text("page"));
  const { headers } = await app.request("/");
  expect(headers.get("Permissions-Policy")).toBe("camera=(), microphone=(self), geolocation=()");
  const csp = headers.get("Content-Security-Policy") ?? "";
  expect(csp).not.toMatch(/blob:|data:|http:/);
  // Only the speech models come from elsewhere, and only as data: no script, style, image or frame.
  const elsewhere = csp.split("; ").filter((rule) => rule.includes("https:"));
  expect(elsewhere.map((rule) => rule.split(" ")[0])).toEqual(["connect-src"]);

  // Only the worker of the speech models can run WebAssembly, and it reaches nothing but Kaiba.
  const policyOf = async (path: string) => (await app.request(path)).headers.get("Content-Security-Policy");
  expect(await policyOf("/assets/ort.worker-D4x_z-1.js")).toBe(SPEECH_WORKER_CSP);
  expect(SPEECH_WORKER_CSP).not.toContain("https:");
  for (const path of ["/", "/assets/index-a.js", "/assets/ort.worker-a.js/x", "/x/assets/ort.worker-a.js"]) {
    expect(await policyOf(path)).toBe(csp);
  }
});

describe("loadConfig", () => {
  test("takes the keys of the chat out of the environment of the programs it starts", () => {
    const keys = {
      KAIBA_ANTHROPIC_API_KEY: "canary-a",
      KAIBA_OPENAI_API_KEY: " canary-o ",
      KAIBA_GEMINI_API_KEY: "canary-g",
      KAIBA_OPENCODE_GO_API_KEY: "canary-c",
    };
    const given = { HOME: "/home/user", ANTHROPIC_API_KEY: "generic", ...keys };
    const config = loadConfig(given);
    expect(config.ai.keys).toEqual({
      anthropic: "canary-a",
      openai: "canary-o",
      gemini: "canary-g",
      "opencode-go": "canary-c",
    });
    expect(config.env).toEqual({ HOME: "/home/user", ANTHROPIC_API_KEY: "generic" });
    expect(given).toHaveProperty("KAIBA_OPENAI_API_KEY");
    // A key for an agent is none for the chat.
    const generic = { ANTHROPIC_API_KEY: "x", OPENAI_API_KEY: "x", GEMINI_API_KEY: "x", OPENCODE_API_KEY: "x" };
    expect(loadConfig(generic).ai).toEqual({ keys: {} });
  });

  test("a key with a space or a line break is an error that does not show it", () => {
    for (const key of ["can ary", "can\nary", "canäry"]) {
      let message = "";
      try {
        loadConfig({ KAIBA_OPENAI_API_KEY: key });
      } catch (error) {
        message = String(error);
      }
      expect(message).toContain("KAIBA_OPENAI_API_KEY");
      expect(message).not.toContain("ary");
      expect(message).not.toContain("can");
    }
  });

  test("uses the login of OpenCode and a local model only on request", () => {
    const HOME = "/home/user";
    expect(loadConfig({ HOME, KAIBA_OPENCODE_AUTH: "0" }).ai.openCodeAuthPath).toBeUndefined();
    expect(loadConfig({ HOME, KAIBA_OPENCODE_AUTH: "1" }).ai.openCodeAuthPath).toBe(
      "/home/user/.local/share/opencode/auth.json",
    );
    expect(loadConfig({ HOME, KAIBA_OPENCODE_AUTH: "1", XDG_DATA_HOME: "/data" }).ai.openCodeAuthPath).toBe(
      "/data/opencode/auth.json",
    );
    expect(() => loadConfig({ KAIBA_OPENCODE_AUTH: "yes" })).toThrow("KAIBA_OPENCODE_AUTH");
    expect(loadConfig({ KAIBA_LMSTUDIO_MODEL: "qwen" }).ai.lmstudioModel).toBe("qwen");
  });

  test("launchEnv keeps the keys for a hot reload, but not in the environment of the process", () => {
    const [name] = AI_KEY_NAMES;
    if (!name) throw new Error("There is no key");
    process.env[name] = "canary";
    try {
      expect(launchEnv()[name]).toBe("canary");
      expect(process.env[name]).toBeUndefined();
      expect(launchEnv()[name]).toBe("canary");
    } finally {
      delete process.env[name];
      delete (globalThis as Record<symbol, unknown>)[Symbol.for("kaiba.launchEnv")];
    }
  });

  test("has no operator by default and rejects a malformed one", () => {
    expect(loadConfig({}).operators).toEqual([]);
    expect(loadConfig({ KAIBA_OPERATORS: " " }).operators).toEqual([]);
    expect(loadConfig({ KAIBA_OPERATORS: "alice@example.com, bob@github," }).operators).toEqual([
      "alice@example.com",
      "bob@github",
    ]);
    for (const KAIBA_OPERATORS of ["*", "alice", "alice@example.com bob@github"]) {
      expect(() => loadConfig({ KAIBA_OPERATORS })).toThrow("KAIBA_OPERATORS");
    }
  });

  test("looks for T3 Code only when it is told to", async () => {
    const HOME = await mkdtemp(join(tmpdir(), "kaiba-config-test-"));
    const t3code = (env: Record<string, string>) => loadConfig({ HOME, ...env }).sessionRoots.t3code;
    const folder = join(HOME, ".t3", "userdata");
    try {
      expect(t3code({ KAIBA_T3_SESSIONS: "auto" })).toBeNull();
      await mkdir(folder, { recursive: true });
      expect(t3code({ KAIBA_T3_SESSIONS: "auto" })).toBeNull();
      await writeFile(join(folder, "statev2.sqlite"), "");
      expect(t3code({ KAIBA_T3_SESSIONS: "auto" })).toBe(folder);
      expect(t3code({ KAIBA_T3_SESSIONS: "auto", T3_USERDATA_DIR: join(HOME, "other") })).toBeNull();
      expect(t3code({ KAIBA_T3_SESSIONS: "0" })).toBeNull();
      expect(t3code({})).toBeNull();
    } finally {
      await rm(HOME, { recursive: true, force: true });
    }
  });

  test("asks GitHub only on request", () => {
    expect(loadConfig({}).github).toBe(false);
    expect(loadConfig({ KAIBA_GITHUB: "0" }).github).toBe(false);
    expect(loadConfig({ KAIBA_GITHUB: "1" }).github).toBe(true);
    for (const KAIBA_GITHUB of ["auto", "yes"]) expect(() => loadConfig({ KAIBA_GITHUB })).toThrow("KAIBA_GITHUB");
  });

  test("reads sessions from fixed folders, and from T3 Code only on request", () => {
    expect(loadConfig({ HOME: "/home/user" }).sessionRoots).toEqual({
      claudeAgent: "/home/user/.claude",
      codex: "/home/user/.codex",
      opencode: "/home/user/.local/share/opencode",
      antigravity: "/home/user/.gemini/antigravity-cli",
      t3code: null,
    });
    expect(loadConfig({ HOME: "/home/user", KAIBA_T3_SESSIONS: "1" }).sessionRoots.t3code).toBe(
      "/home/user/.t3/userdata",
    );
    expect(() => loadConfig({ KAIBA_T3_SESSIONS: "yes" })).toThrow("KAIBA_T3_SESSIONS");
  });

  test("reads when a wait counts as long, and sends nothing by itself", () => {
    expect(loadConfig({}).waits).toEqual({
      warnMs: 20 * 60_000,
      stuckMs: 60 * 60_000,
      pollMs: 30_000,
      autoMessage: false,
    });
    const env = {
      KAIBA_WAIT_WARN_MINUTES: "1",
      KAIBA_WAIT_STUCK_MINUTES: "2",
      KAIBA_WAIT_POLL_MS: "100",
      KAIBA_WAIT_AUTO_MESSAGE: "1",
    };
    expect(loadConfig(env).waits).toEqual({
      warnMs: 60_000,
      stuckMs: 120_000,
      pollMs: 100,
      autoMessage: true,
    });
    for (const KAIBA_WAIT_WARN_MINUTES of ["60", "61", "0", "x"]) {
      expect(() => loadConfig({ KAIBA_WAIT_WARN_MINUTES })).toThrow("KAIBA_WAIT_WARN_MINUTES");
    }
    for (const KAIBA_WAIT_AUTO_MESSAGE of ["2", "yes", "true"]) {
      expect(() => loadConfig({ KAIBA_WAIT_AUTO_MESSAGE })).toThrow("KAIBA_WAIT_AUTO_MESSAGE");
    }
  });
});

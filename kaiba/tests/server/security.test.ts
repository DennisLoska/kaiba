import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { allowedHosts, loadConfig } from "../../server/config.ts";
import { hostGuard, originGuard, writeGuard } from "../../server/security.ts";

const HOST = "127.0.0.1:3030";
const TAILNET_HOST = "flux.example.ts.net";
const MESSAGES = `/api/sessions/${"a1".repeat(16)}/messages`;
const INTERRUPT = `/api/sessions/${"a1".repeat(16)}/interrupt`;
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
  return app.request(`http://${HOST}${path}`, { method, headers: sent, body: "{}" });
}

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
        ["POST", path.replace("a1a1", "A1A1")],
        ["POST", path.replace("a1a1", "%611a1")],
        ["POST", path.replace("a1a1", "")],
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

describe("loadConfig", () => {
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

  test("reads sessions from fixed folders, and from T3 Code only on request", () => {
    expect(loadConfig({ HOME: "/home/me" }).sessionRoots).toEqual({
      claudeAgent: "/home/me/.claude",
      codex: "/home/me/.codex",
      opencode: "/home/me/.local/share/opencode",
      antigravity: "/home/me/.gemini/antigravity-cli",
      t3code: null,
    });
    expect(loadConfig({ HOME: "/home/me", KAIBA_T3_SESSIONS: "1" }).sessionRoots.t3code).toBe(
      "/home/me/.t3/userdata",
    );
    expect(() => loadConfig({ KAIBA_T3_SESSIONS: "yes" })).toThrow("KAIBA_T3_SESSIONS");
  });
});

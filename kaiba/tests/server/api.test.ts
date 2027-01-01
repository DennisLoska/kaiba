import { afterEach, describe, expect, test } from "bun:test";
import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SystemSnapshot } from "@pelen/kit/system";
import { type AutopilotSettings, DEFAULT_AUTOPILOT } from "../../src/shared/autopilot.ts";
import type { WorldSnapshot } from "../../src/shared/contracts.ts";
import type { EpicHealth } from "../../src/shared/health.ts";
import type { EpicTruth } from "../../src/shared/truth.ts";
import { createApp } from "../../server/app.ts";
import { loadConfig } from "../../server/config.ts";
import { KaibaDb } from "../../server/db.ts";
import { createLiveIngestor } from "../../server/ingestor.ts";
import { ASSET_CSP, PAGE_CSP } from "../../server/security.ts";
import { SessionService } from "../../server/sessions/service.ts";
import { createSessionStreams } from "../../server/sessions/stream.ts";
import { createStreamHub } from "../../server/stream.ts";
import { createKaibaSystemService } from "../../server/system.ts";
import { createWaitTracker } from "../../server/waits/tracker.ts";
import { FIXTURES, GOLDEN, readJson } from "../fixtures.ts";
import { makeSeams } from "./seams.ts";

const OPERATOR = "alice@example.com";
const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "kaiba-api-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

const MOCK_SYSTEM: SystemSnapshot = {
  timestamp: 1_767_611_700_000,
  platform: "linux",
  uptimeSec: 12_345,
  cpu: { usagePercent: 12, cores: [12], loadAvg: [0.5, 0.4, 0.3], model: "Test CPU" },
  memory: {
    totalBytes: 1024 ** 3,
    usedBytes: 512 * 1024 ** 2,
    freeBytes: 512 * 1024 ** 2,
    cachedBytes: 0,
    swapTotalBytes: 0,
    swapUsedBytes: 0,
  },
  gpus: [],
  disks: [],
};

async function createTestHarness() {
  const root = await makeTempDir();
  const registryDir = join(root, "registry");
  const assetsDir = join(root, "kaiba", "assets");
  const distDir = join(root, "dist");
  const sourceDir = join(root, "golden");
  await cp(GOLDEN, sourceDir, { recursive: true });
  await mkdir(registryDir, { recursive: true });
  await writeFile(
    join(registryDir, "example-app-42.json"),
    JSON.stringify({
      v: 1,
      epic_id: "example-app-42",
      dir: sourceDir,
      repo: "example/app",
      registered_at: "2026-01-05T10:00:00.000Z",
    }),
  );

  await mkdir(join(distDir, "assets"), { recursive: true });
  await writeFile(join(distDir, "index.html"), "<!doctype html><html><body>Kaiba SPA</body></html>");
  await writeFile(join(distDir, "assets", "bundle.js"), "console.log('kaiba');");

  const db = new KaibaDb(join(root, "kaiba", "kaiba.sqlite"));
  const ingestor = createLiveIngestor({ db, registryDir, assetsDir });
  await ingestor.pollOnce();

  const world = (await readJson(`${FIXTURES}/world.json`)) as WorldSnapshot;
  const streamHub = createStreamHub();
  const system = createKaibaSystemService({
    baseProbe: { sample: async () => MOCK_SYSTEM },
    drmDir: join(root, "nonexistent-drm"),
  });

  const sessions = new SessionService({ db, adapters: [] });

  const app = createApp({
    address: { tailnetHost: "flux.example.ts.net", tailnetIp: "198.51.100.10" },
    db,
    assetsDir,
    distDir,
    getWorld: async () => world,
    streamHub,
    system,
    sessions,
    sessionStreams: createSessionStreams(sessions),
    waits: createWaitTracker({
      db,
      sessions,
      readLeases: async () => [],
      readClaims: async () => [],
      readWaits: async () => [],
      publish: () => {},
      settings: loadConfig({}).waits,
    }),
    ...makeSeams(db, sessions),
    operators: [OPERATOR],
    version: "0.1.0-test",
  });

  const request = (path: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    if (!headers.has("Host")) headers.set("Host", "127.0.0.1:3030");
    return app.request(`http://127.0.0.1:3030${path}`, { ...init, headers });
  };

  return { app, request, db, assetsDir, streamHub };
}

describe("security middleware: headers, Host 421, Origin 403, read-only 405", () => {
  test("sets outermost security headers on 200, 404, 405, 421, and 403 responses", async () => {
    const { app, request, db } = await createTestHarness();
    try {
      const checks = [
        { res: await request("/api/health"), status: 200 },
        { res: await request("/api/unknown"), status: 404 },
        { res: await request("/api/epics", { method: "POST" }), status: 405 },
        {
          res: await app.request("http://127.0.0.1:3030/api/health", {
            headers: { Host: "evil.example" },
          }),
          status: 421,
        },
        {
          // Missing Host header must also return 421.
          res: await app.request("http://127.0.0.1:3030/api/health"),
          status: 421,
        },
        {
          res: await request("/api/health", {
            headers: { Host: "127.0.0.1:3030", Origin: "https://evil.example" },
          }),
          status: 403,
        },
      ];

      for (const { res, status } of checks) {
        expect(res.status).toBe(status);
        expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
        expect(res.headers.get("Referrer-Policy")).toBe("no-referrer");
        expect(res.headers.get("X-Frame-Options")).toBe("DENY");
        const csp = res.headers.get("Content-Security-Policy");
        expect(csp).toBe(PAGE_CSP);
        expect(csp).toContain("style-src 'self'");
        expect(csp).toContain("style-src-attr 'unsafe-inline'");
        // For speech on the device: a worker of Kaiba itself, and the two owners of the models.
        expect(csp).not.toContain("unsafe-eval");
        expect(csp).toContain("worker-src 'self';");
        expect(csp).toContain(
          "connect-src 'self' https://huggingface.co/istupakov/ https://huggingface.co/onnx-community/ https://*.hf.co;",
        );
      }
    } finally {
      db.close();
    }
  });

  test("Host guard allows loopback + tailnet host/IP ignoring ports, rejects unknown Host, and ignores X-Forwarded-Host", async () => {
    const { app, db } = await createTestHarness();
    try {
      for (const host of [
        "127.0.0.1:3030",
        "127.0.0.1",
        "localhost:8080",
        "[::1]:3030",
        "flux.example.ts.net:3030",
        "flux.example.ts.net",
        "198.51.100.10:3030",
      ]) {
        const res = await app.request("http://127.0.0.1:3030/api/health", {
          headers: { Host: host },
        });
        expect(res.status).toBe(200);
      }

      // Hostile Host with spoofed X-Forwarded-Host MUST still be rejected with 421.
      const spoofed = await app.request("http://127.0.0.1:3030/api/health", {
        headers: { Host: "attacker.example:3030", "X-Forwarded-Host": "127.0.0.1:3030" },
      });
      expect(spoofed.status).toBe(421);
    } finally {
      db.close();
    }
  });

  test("Origin guard allows matching Origin ignoring scheme and rejects mismatched Origin with 403", async () => {
    const { app, db } = await createTestHarness();
    try {
      // TLS terminates at Tailscale Serve: Origin is https while server sees http.
      const okTailnet = await app.request("http://127.0.0.1:3030/api/epics", {
        headers: {
          Host: "flux.example.ts.net:3030",
          Origin: "https://flux.example.ts.net:3030",
        },
      });
      expect(okTailnet.status).toBe(200);

      const okLocal = await app.request("http://127.0.0.1:3030/api/epics", {
        headers: {
          Host: "127.0.0.1:3030",
          Origin: "http://127.0.0.1:3030",
        },
      });
      expect(okLocal.status).toBe(200);

      for (const badOrigin of [
        "https://evil.example",
        "http://127.0.0.1:9999",
        "null",
        "javascript:alert(1)",
      ]) {
        const res = await app.request("http://127.0.0.1:3030/api/epics", {
          headers: { Host: "127.0.0.1:3030", Origin: badOrigin },
        });
        expect(res.status).toBe(403);
      }
    } finally {
      db.close();
    }
  });

  test("rejects POST, PUT, PATCH, DELETE with 405 and Allow: GET, HEAD", async () => {
    const { request, db } = await createTestHarness();
    try {
      for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
        const res = await request("/api/epics", { method });
        expect(res.status).toBe(405);
        expect(res.headers.get("Allow")).toBe("GET, HEAD");
        expect(await res.json()).toEqual({ error: "Kaiba is read-only" });
      }
    } finally {
      db.close();
    }
  });
});

test("without the chat, its routes are not there", async () => {
  const { request, db } = await createTestHarness();
  try {
    for (const path of ["/api/chat", "/api/chat/sessions", "/api/ai/settings"]) {
      const res = await request(path);
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: "Not found" });
    }
    const headers = { Origin: "http://127.0.0.1:3030", "Content-Type": "application/json" };
    expect((await request("/api/chat", { method: "POST", headers, body: "{}" })).status).toBe(404);
  } finally {
    db.close();
  }
});

describe("who can write, and the autopilot", () => {
  const TAILNET = "flux.example.ts.net";
  const over = (login?: string) => ({
    Host: TAILNET,
    "X-Forwarded-For": "100.64.0.2",
    ...(login === undefined ? {} : { "Tailscale-User-Login": login }),
  });

  test("GET /api/access says it without naming the login", async () => {
    const { request, db } = await createTestHarness();
    try {
      const cases = [
        [{}, { can_write: true, via: "local", reason: null }],
        [over(OPERATOR), { can_write: true, via: "tailnet", reason: null }],
        [over("mallory@example.com"), { can_write: false, via: "tailnet", reason: expect.stringContaining("KAIBA_OPERATORS") }],
        [over(), { can_write: false, via: "tailnet", reason: expect.stringContaining("no Tailscale login") }],
      ] as const;
      for (const [headers, expected] of cases) {
        const response = await request("/api/access", { headers });
        const text = await response.text();
        expect(response.status).toBe(200);
        expect(response.headers.get("Cache-Control")).toBe("no-store");
        expect(JSON.parse(text)).toEqual(expected);
        expect(text).not.toContain("@");
      }
    } finally {
      db.close();
    }
  });

  test("only an operator can read the autopilot", async () => {
    const { request, db } = await createTestHarness();
    try {
      const defaults = { settings: DEFAULT_AUTOPILOT, paused_reason: null, actions: [] };
      for (const headers of [{}, over(OPERATOR)]) {
        const response = await request("/api/autopilot", { headers });
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual(defaults);
      }
      expect((await request("/api/autopilot", { headers: over() })).status).toBe(401);
      expect((await request("/api/autopilot", { headers: over("mallory@example.com") })).status).toBe(403);
      expect((await request("/api/autopilot/settings")).status).toBe(404);
    } finally {
      db.close();
    }
  });

  test("the settings of the autopilot are checked and kept", async () => {
    const { request, db } = await createTestHarness();
    const put = (body: unknown, headers: Record<string, string> = {}) =>
      request("/api/autopilot/settings", {
        method: "PUT",
        headers: { Origin: "http://127.0.0.1:3030", "Content-Type": "application/json", ...headers },
        body: typeof body === "string" ? body : JSON.stringify(body),
      });
    const settings: AutopilotSettings = { ...DEFAULT_AUTOPILOT, enabled: true };
    try {
      const answer = await put(settings);
      expect(answer.status).toBe(200);
      expect(await answer.json()).toEqual({ settings, paused_reason: null, actions: [] });
      expect(await (await request("/api/autopilot")).json()).toMatchObject({ settings });
      expect(await (await put({ enabled: false })).json()).toMatchObject({ settings: { ...settings, enabled: false } });
      for (const bad of ["", "[]", "{}", { ...settings, limit_minutes: 9 }]) expect((await put(bad)).status).toBe(400);
      expect((await put(settings, { Origin: "https://evil.example" })).status).toBe(403);
      const stranger = { ...over("mallory@example.com"), Origin: `https://${TAILNET}` };
      expect((await put(settings, stranger)).status).toBe(403);
    } finally {
      db.close();
    }
  });
});

describe("REST endpoints, assets isolation, and SPA fallback", () => {
  test("serves health, epics, detail, paginated events, summary, world, and system", async () => {
    const { request, db } = await createTestHarness();
    try {
      const health = await request("/api/health");
      expect(health.status).toBe(200);
      expect(await health.json()).toEqual({
        ok: true,
        service: "kaiba",
        version: "0.1.0-test",
        db: "ok",
      });

      const listRes = await request("/api/epics");
      expect(listRes.status).toBe(200);
      const list = (await listRes.json()) as { epics: Array<{ epic_id: string; has_summary: boolean; health: EpicHealth }> };
      expect(list.epics.length).toBe(1);
      expect(list.epics[0]?.epic_id).toBe("example-app-42");
      expect(list.epics[0]?.has_summary).toBe(true);

      const detailRes = await request("/api/epics/example-app-42");
      expect(detailRes.status).toBe(200);
      const detail = (await detailRes.json()) as {
        state: { seq: number };
        hazards: unknown[];
        handoffs: unknown[];
        has_summary: boolean;
        truth: EpicTruth;
        health: EpicHealth;
      };
      expect(detail.has_summary).toBe(true);
      // Without a source, both say what the event log says.
      expect(Object.keys(detail.truth.nodes)).toHaveLength(14);
      expect(detail.truth.nodes["issue:43"]).toEqual({ status: "merged", reason: "event", thread: null, pr: null });
      expect(detail.truth).toMatchObject({ coordinator: null, read_at: null, unread: [] });
      expect(detail.health).toMatchObject({ state: "done", running: 0, blockers: [] });
      expect(list.epics[0]?.health).toEqual(detail.health);
      expect(detail.handoffs.length).toBe(4);

      const page1Res = await request("/api/epics/example-app-42/events?after=0&limit=5");
      expect(page1Res.status).toBe(200);
      const page1 = (await page1Res.json()) as {
        events: Array<{ seq: number }>;
        last_seq: number;
        has_more: boolean;
      };
      expect(page1.events.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5]);
      expect(page1.last_seq).toBe(detail.state.seq);
      expect(page1.has_more).toBe(true);

      // Invalid query params must return 400.
      for (const qs of ["after=-1", "after=abc", "limit=0", "limit=1001", "limit=xyz"]) {
        const bad = await request(`/api/epics/example-app-42/events?${qs}`);
        expect(bad.status).toBe(400);
      }

      expect((await request("/api/epics/missing")).status).toBe(404);
      for (const route of ["", "/events?after=abc", "/summary", "/assets/evil.html"]) {
        const invalidId = await request(`/api/epics/Not-An-Id${route}`);
        expect(invalidId.status).toBe(404);
        expect(invalidId.headers.get("Cache-Control")).toBe("no-store");
        expect(await invalidId.json()).toEqual({ error: "Epic not found" });
      }
      expect((await request("/api/epics/example-app-42/summary")).status).toBe(200);
      expect((await request("/api/world")).status).toBe(200);
      expect((await request("/api/system")).status).toBe(200);
      // Health returns 503 with db: "error" when SQLite cannot be queried.
      db.close();
      const unhealthy = await request("/api/health");
      expect(unhealthy.status).toBe(503);
      expect(await unhealthy.json()).toEqual({
        ok: false,
        service: "kaiba",
        version: "0.1.0-test",
        db: "error",
      });
    } finally {
      db.close();
    }
  });

  test("serves SVG asset with sandboxed CSP, nosniff, no-cache + ETag/304, and rejects path traversal", async () => {
    const { request, db } = await createTestHarness();
    try {
      const svgRes = await request("/api/epics/example-app-42/assets/dashboard-light.svg");
      expect(svgRes.status).toBe(200);
      expect(svgRes.headers.get("Content-Type")).toBe("image/svg+xml");
      expect(svgRes.headers.get("X-Content-Type-Options")).toBe("nosniff");
      expect(svgRes.headers.get("Cache-Control")).toBe("no-cache");
      const etag = svgRes.headers.get("ETag");
      expect(etag).toMatch(/^"[0-9a-f]{64}"$/);
      expect(svgRes.headers.get("Content-Security-Policy")).toBe(ASSET_CSP);
      expect(svgRes.headers.get("Content-Security-Policy")).toContain("sandbox");
      expect(svgRes.headers.get("Content-Security-Policy")).toContain("default-src 'none'");
      expect(await svgRes.text()).toContain("<svg");

      // Matching If-None-Match returns 304 without body while preserving sandboxed CSP.
      const notModified = await request("/api/epics/example-app-42/assets/dashboard-light.svg", {
        headers: { "If-None-Match": etag! },
      });
      expect(notModified.status).toBe(304);
      expect(notModified.headers.get("ETag")).toBe(etag);
      expect(notModified.headers.get("Cache-Control")).toBe("no-cache");
      expect(notModified.headers.get("Content-Security-Policy")).toBe(ASSET_CSP);

      // Mismatched ETag returns 200 with full body.
      const staleEtag = await request("/api/epics/example-app-42/assets/dashboard-light.svg", {
        headers: { "If-None-Match": `"${"0".repeat(64)}"` },
      });
      expect(staleEtag.status).toBe(200);

      // Encoded traversal, dot-dot inside name, and disallowed extension all rejected.
      for (const badName of [
        "..%2F..%2Fetc%2Fpasswd",
        "..%2Fkaiba.sqlite",
        "foo..bar.svg",
        "evil.html",
      ]) {
        const res = await request(`/api/epics/example-app-42/assets/${badName}`);
        expect([400, 404]).toContain(res.status);
      }
    } finally {
      db.close();
    }
  });

  test("serves SPA index.html for every page, static assets with cache headers, and 404 for unknown /api/* or missing asset", async () => {
    const { request, db } = await createTestHarness();
    try {
      for (const path of [
        "/",
        "/resources",
        "/resources/",
        "/epics/example-app-42/canvas",
        "/epics/example-app-42/summary",
        "/chat",
        "/chat/example-app-42/issue:43",
        // Its end looks like that of a file.
        "/chat/example-app-42/release:v1.2.0",
      ]) {
        const res = await request(path);
        expect(res.status).toBe(200);
        expect(res.headers.get("Content-Type")).toContain("text/html");
        expect(await res.text()).toContain("Kaiba SPA");
      }

      const jsRes = await request("/assets/bundle.js");
      expect(jsRes.status).toBe(200);
      expect(jsRes.headers.get("Cache-Control")).toContain("immutable");

      const missingAsset = await request("/assets/does-not-exist.js");
      expect(missingAsset.status).toBe(404);

      const unknownApi = await request("/api/does-not-exist");
      expect(unknownApi.status).toBe(404);
      expect(await unknownApi.json()).toEqual({ error: "Not found" });
    } finally {
      db.close();
    }
  });
});

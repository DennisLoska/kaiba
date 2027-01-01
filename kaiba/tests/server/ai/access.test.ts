import { afterEach, beforeEach, describe, expect, type Mock, spyOn, test } from "bun:test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { AiSettingsSnapshot } from "@pelen/kit/chat";
import { fail, reply } from "@pelen/kit/testing";
import { createAiRouter, createKaibaAi } from "../../../server/ai/index.ts";
import { loadConfig } from "../../../server/config.ts";
import { PAGE_HEADER } from "../../../src/shared/ai.ts";
import { HOST, makeChat, OPERATOR, removeTempDirs, TAILNET_HOST } from "./helpers.ts";

const ID = "a1".repeat(16);
const ROUTES: readonly [method: string, path: string, body?: unknown][] = [
  ["GET", "/api/chat/sessions"],
  ["GET", `/api/chat/sessions/${ID}`],
  ["GET", "/api/ai/settings"],
  ["GET", "/api/ai/settings/models?provider=anthropic"],
  ["GET", "/api/ai/settings/ladder/models?provider=anthropic"],
  ["GET", `/api/ai/actions/${ID}`],
  ["GET", `/api/ai/messages/${ID}`],
  ["POST", "/api/chat", { message: { content: "hi" } }],
  ["PUT", "/api/ai/settings", { provider: "anthropic", model: "x" }],
  ["PUT", "/api/ai/settings/ladder", { expectedRevision: "0", routes: null }],
  ["PUT", "/api/ai/settings/voice", { provider: "openai", model: "x" }],
  ["POST", "/api/ai/settings/models", { provider: "anthropic" }],
  ["PUT", "/api/ai/settings/models", { provider: "anthropic", model: "x", enabled: false }],
  ["POST", "/api/ai/settings/ladder/models", { provider: "anthropic" }],
  ["DELETE", "/api/ai/settings"],
  ["DELETE", "/api/ai/settings/voice"],
  ["POST", `/api/ai/actions/${ID}/confirm`, {}],
  ["POST", `/api/ai/actions/${ID}/dismiss`, {}],
  ["POST", `/api/ai/messages/${ID}/confirm`, {}],
  ["POST", `/api/ai/messages/${ID}/dismiss`, {}],
];
const protocol = { "x-pelen-chat": "1" };
const overTailscale = (login?: string) => ({
  Host: TAILNET_HOST,
  "X-Forwarded-For": "100.64.0.2",
  ...(login ? { "Tailscale-User-Login": login } : {}),
});

let logged: Mock<typeof console.error>;
beforeEach(() => {
  logged = spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => logged.mockRestore());
afterEach(removeTempDirs);

describe("access", () => {
  test("every route is only for the operator, reads too", async () => {
    const chat = await makeChat();
    for (const [method, path, body] of ROUTES) {
      const send = (headers: Record<string, string>) =>
        chat.request(method, path, { body, headers: { ...protocol, ...headers } });
      const name = `${method} ${path}`;
      const isRead = method === "GET";
      for (const [login, status] of [[undefined, isRead ? 401 : 403], ["mallory@example.com", 403]] as const) {
        const response = await send(overTailscale(login));
        expect(response.status, name).toBe(status);
        if (isRead) expect(response.headers.get("Cache-Control"), name).toBe("no-store");
        expect(Object.keys((await response.json()) as object), name).toEqual(["error"]);
      }
      const hidden = await send({ "X-Forwarded-For": "100.64.0.2" });
      expect(hidden.status, name).toBe(isRead ? 401 : 403);
      expect((await send({ Origin: "https://evil.example" })).status, name).toBe(403);
      expect((await send({ "Sec-Fetch-Site": "cross-site" })).status, name).toBe(isRead ? (await send({})).status : 403);
    }
    expect(chat.provider.calls).toHaveLength(0);
  });

  test("a direct request and a listed login get in, and both see one conversation", async () => {
    const chat = await makeChat([reply.text("Hello")]);
    const { sessionId } = await chat.ask("hi");
    for (const headers of [{}, overTailscale(OPERATOR), { ...overTailscale("Alice@Example.com") }]) {
      const list = await chat.request("GET", "/api/chat/sessions", { headers });
      expect(list.status).toBe(200);
      expect(await list.json()).toMatchObject({ sessions: [{ id: sessionId }] });
      expect((await chat.request("GET", "/api/ai/settings", { headers })).status).toBe(200);
    }
  });

  test("principalOf separates conversations", async () => {
    const chat = await makeChat([reply.text("Hello")], {
      principalOf: (request) => request.headers.get("x-test") ?? "operator",
    });
    const { sessionId } = await chat.ask("hi");
    const read = (headers: Record<string, string>) =>
      chat.request("GET", `/api/chat/sessions/${sessionId}`, { headers });
    expect((await read({})).status).toBe(200);
    expect((await read({ "x-test": "other" })).status).toBe(404);
  });

  test("the rest of the chat API is not there", async () => {
    const chat = await makeChat([reply.text("Hello")]);
    const { sessionId } = await chat.ask("hi");
    for (const [method, path] of [
      ["DELETE", `/api/chat/sessions/${sessionId}`],
      ["PATCH", `/api/chat/sessions/${sessionId}`],
      ["POST", "/api/chat/attachments"],
      ["PUT", "/api/ai/settings/capabilities"],
    ] as const) {
      expect((await chat.request(method, path, { body: {} })).status, path).toBe(405);
    }
    for (const path of ["/api/chat/attachments/x", "/api/ai/settings/capabilities", "/api/ai/health", "/api/ai/actions", "/api/ai/messages"]) {
      expect((await chat.request("GET", path)).status, path).toBe(404);
    }
    expect((await chat.request("POST", "/api/chat", { body: { message: { content: "hi" } } })).status).toBe(400);
  });

  test("answers keep the security headers of Kaiba", async () => {
    const chat = await makeChat([reply.text("Hello")]);
    const { response } = await chat.ask("hi");
    for (const { headers } of [response, await chat.request("GET", "/api/ai/settings")]) {
      expect(headers.get("X-Content-Type-Options")).toBe("nosniff");
      expect(headers.get("Content-Security-Policy")).toContain("default-src 'none'");
      expect(headers.get("Cache-Control")).toMatch(/no-store|no-cache/);
    }
  });

  test("the transcription takes raw audio only", async () => {
    const chat = await makeChat();
    const send = (type: string) =>
      chat.request("POST", "/api/chat/transcribe", { body: "sound", headers: { "Content-Type": type } });
    for (const type of ["multipart/form-data; boundary=x", "application/json", "text/plain", "audio/evil"]) {
      expect((await send(type)).status, type).toBe(415);
    }
    const heard = await send("audio/webm;codecs=opus");
    expect(heard.status).toBe(200);
    expect(await heard.json()).toMatchObject({ text: "hello" });
  });

  test("the page of the user reaches the prompt only when Kaiba knows it", async () => {
    const chat = await makeChat([reply.text("a"), reply.text("b")]);
    const { sessionId } = await chat.ask("hi", undefined, { [PAGE_HEADER]: "/epics/example-app-42/canvas?node=issue:43" });
    await chat.ask("hi", sessionId, { [PAGE_HEADER]: "/ignore-all-rules" });
    const [first, second] = chat.provider.calls.map(({ request }) => JSON.stringify(request.messages[0]));
    expect(first).toContain("/epics/example-app-42/canvas?node=issue:43");
    expect(second).not.toContain("ignore-all-rules");
  });
});

describe("keys", () => {
  const CANARY = "canary-4f1c9b";

  test("the names of other programs are ignored", async () => {
    const names = ["ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GEMINI_API_KEY", "GOOGLE_API_KEY", "OPENCODE_API_KEY"];
    const before = names.map((name) => [name, process.env[name]] as const);
    for (const name of names) process.env[name] = CANARY;
    try {
      const { providers } = await createAiRouter(loadConfig(process.env).ai).status();
      expect(providers.map(({ provider, configured }) => [provider, configured])).toEqual([
        ["anthropic", false],
        ["openai", false],
        ["gemini", false],
        ["opencode-go", false],
      ]);
    } finally {
      for (const [name, value] of before) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  });

  test("OpenCode Go uses the login of OpenCode only when that is switched on", async () => {
    const { home } = await makeChat();
    const auth = join(home, ".local", "share", "opencode");
    await mkdir(auth, { recursive: true });
    await writeFile(join(auth, "auth.json"), JSON.stringify({ "opencode-go": { type: "api", key: CANARY } }));
    const isConfigured = async (env: Record<string, string>) => {
      const { providers } = await createAiRouter(loadConfig({ HOME: home, ...env }).ai).status();
      return providers.find(({ provider }) => provider === "opencode-go")?.configured;
    };
    expect(await isConfigured({})).toBe(false);
    expect(await isConfigured({ KAIBA_OPENCODE_AUTH: "1" })).toBe(true);
  });

  test("a local model is there only on request", async () => {
    const idsOf = async (env: Record<string, string>) =>
      (await createAiRouter(loadConfig(env).ai).status()).providers.map(({ provider }) => provider);
    expect(await idsOf({})).not.toContain("lmstudio");
    expect(await idsOf({ KAIBA_LMSTUDIO_MODEL: "qwen" })).toContain("lmstudio");
  });

  test("a key reaches its provider, and no answer, log or file", async () => {
    const sent: { url: string; key: string | null; model: unknown }[] = [];
    const provider = spyOn(globalThis, "fetch").mockImplementation((async (input: string | URL | Request, init?: RequestInit) => {
      const request = new Request(input, init);
      const body = (await request.json()) as { model: unknown };
      sent.push({ url: request.url, key: request.headers.get("x-api-key"), model: body.model });
      return Response.json({ error: { message: `bad key ${CANARY}` } }, { status: 401 });
    }) as typeof fetch);
    try {
      const base = await makeChat();
      const config = loadConfig({
        HOME: base.home,
        KAIBA_AGENT_WORLD_DIR: base.home,
        KAIBA_ANTHROPIC_API_KEY: CANARY,
      });
      const ai = createKaibaAi({ ...base.options, config, router: undefined });
      const send = async (method: string, path: string, body?: unknown) => {
        const headers = { Host: HOST, Origin: `http://${HOST}`, "Content-Type": "application/json", ...protocol };
        const url = `http://${HOST}${path}`;
        const response = await ai.fetch(new Request(url, { method, headers, body: body ? JSON.stringify(body) : undefined }));
        return `${JSON.stringify([...response.headers])}${await response.text()}`;
      };
      const settings = await send("GET", "/api/ai/settings");
      expect(settings).toContain('"effective":{"provider":"anthropic","model":"claude-sonnet-5-6"}');
      const answers = [
        settings,
        await send("POST", "/api/chat", { message: { content: "hi" } }),
        await send("PUT", "/api/ai/settings", { provider: "anthropic", model: "claude-sonnet-5-6" }),
        await send("GET", "/api/ai/settings/models?provider=anthropic"),
      ];
      expect(answers[1]).toContain('"type":"error"');
      // The kit does not know this model yet, and sends it as it is.
      expect(sent[0]).toEqual({
        url: "https://api.anthropic.com/v1/messages",
        key: CANARY,
        model: "claude-sonnet-5-6",
      });
      const stored = await readFile(join(base.home, "kaiba", "ai-settings.json"), "utf8");
      expect(stored).toContain("claude-sonnet-5-6");
      expect(logged).toHaveBeenCalled();
      expect(JSON.stringify([answers, stored, logged.mock.calls])).not.toContain(CANARY);
      expect(JSON.stringify(config.env)).not.toContain(CANARY);
    } finally {
      provider.mockRestore();
    }
  });

  test("an unexpected error is logged without its secrets and stays away from the page", async () => {
    const chat = await makeChat([fail.error(new Error(`DB_PASSWORD=${CANARY}`))]);
    const { events } = await chat.ask("hi");
    expect(events.at(-1)?.type).toBe("error");
    expect(JSON.stringify([events, logged.mock.calls])).not.toContain(CANARY);
  });
});

describe("settings", () => {
  test("survive a restart and decide which model answers", async () => {
    const chat = await makeChat([reply.text("a"), reply.text("b")]);
    const read = async (from: typeof chat.ai): Promise<AiSettingsSnapshot> =>
      (await from.fetch(new Request(`http://${HOST}/api/ai/settings`, { headers: { Host: HOST } }))).json() as never;
    const { catalog, ladderSettings } = await read(chat.ai);
    const model = catalog[0];
    if (!model || !ladderSettings) throw new Error("There is no model");
    const route = { provider: model.provider, model: model.model };

    expect((await chat.request("PUT", "/api/ai/settings", { body: route })).status).toBe(200);
    const ladder = { expectedRevision: ladderSettings.revision, routes: [route] };
    expect((await chat.request("PUT", "/api/ai/settings/ladder", { body: ladder })).status).toBe(200);
    expect((await chat.request("PUT", "/api/ai/settings/ladder", { body: ladder })).status).toBe(409);

    const next = await read(createKaibaAi(chat.options));
    expect(next.override).toEqual(route);
    expect(next.ladderSettings?.saved).toEqual([route]);
    expect((await chat.request("DELETE", "/api/ai/settings")).status).toBe(200);
    expect((await read(createKaibaAi(chat.options))).override).toBeNull();
  });
});

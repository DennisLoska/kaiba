import { afterEach, expect, test } from "bun:test";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createTestRouter, fail, reply, type ScriptOutcome, scriptedProvider } from "@pelen/kit/testing";
import { createKaibaAi } from "../../../server/ai/index.ts";
import { loadConfig } from "../../../server/config.ts";
import { startServer } from "../../../server/main.ts";
import { until } from "../sessions/helpers.ts";
import { fakeStarter, makeTempDir, readText, removeTempDirs } from "./helpers.ts";

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  await removeTempDirs();
});

/** The real server of Kaiba with a model that follows a script. */
async function start(script: ScriptOutcome[]) {
  const home = await makeTempDir();
  const provider = scriptedProvider("anthropic", script, { transcription: () => reply.transcript("hello") });
  const { router } = createTestRouter({ providers: [provider] });
  const config = loadConfig({
    HOME: home,
    PATH: join(home, "bin"),
    KAIBA_DB_PATH: ":memory:",
    KAIBA_PORT: "0",
    KAIBA_AGENT_WORLD_DIR: home,
    KAIBA_DIST_DIR: join(home, "dist"),
    KAIBA_DRM_DIR: join(home, "drm"),
    KAIBA_PROC_DIR: join(home, "proc"),
    KAIBA_QUOTA_LEDGERS: "",
  });
  const server = startServer({
    config,
    startIngestor: false,
    createAi: (options) => createKaibaAi({ ...options, router, starter: fakeStarter().starter }),
  });
  cleanups.push(() => server.stop());
  const post = (path: string, type: string, body: BodyInit, signal?: AbortSignal) =>
    fetch(server.url + path, {
      method: "POST",
      headers: { Origin: server.url, "Content-Type": type, "x-pelen-chat": "1" },
      body,
      signal,
    });
  const ask = (signal?: AbortSignal) =>
    post("/api/chat", "application/json", JSON.stringify({ message: { content: "hi" } }), signal);
  return { provider, post, ask, server };
}

test("only audio can be larger than 64 KiB, also without a length", async () => {
  const { post, provider, server } = await start([]);
  const large = "x".repeat(64 * 1024 + 1);
  expect((await post("/api/chat", "application/json", large)).status).toBe(413);
  const session = `/api/sessions/${"a1".repeat(16)}`;
  for (const path of [`${session}/messages`, `${session}/interrupt`, "/api/epics/example-app-42/nodes/issue:43/nudge"]) {
    expect((await post(path, "application/json", large)).status, path).toBe(413);
  }
  const withBody = await fetch(`${server.url}/api/ai/settings/ladders`, {
    method: "PUT",
    headers: { Origin: server.url, "Content-Type": "application/json" },
    body: large,
  });
  expect(withBody.status).toBe(413);
  expect((await post("/api/chat/transcribe", "audio/webm", new Uint8Array(1024 * 1024))).status).toBe(200);
  expect((await post("/api/chat/transcribe", "audio/webm", new Uint8Array(10 * 1024 * 1024 + 1))).status).toBe(413);

  // The last one, because the client of Bun cannot use the connection again after this answer.
  const chunks = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('{"message":{"content":"hi"}}'));
      controller.close();
    },
  });
  expect((await post("/api/chat", "application/json", chunks)).status).toBe(411);
  expect(provider.calls.filter(({ method }) => method !== "transcribe")).toEqual([]);
});

test("a page that goes away ends the turn", async () => {
  const { ask, provider } = await start([fail.hang()]);
  const abort = new AbortController();
  const response = await ask(abort.signal);
  expect(response.status).toBe(200);
  await until(() => provider.calls.length === 1, "the call of the model");
  expect(provider.calls[0]?.settled).toBe(false);
  abort.abort();
  await until(() => provider.calls[0]?.settled === true, "the end of the turn");
  expect(provider.calls[0]?.aborted).toBe(true);
});

test("a turn stays open while the model is silent for more than 10 seconds", async () => {
  const { ask, provider } = await start([fail.hang()]);
  const abort = new AbortController();
  cleanups.push(() => abort.abort());
  const response = await ask(abort.signal);
  let isOpen = true;
  void (async () => {
    for await (const _chunk of response.body ?? []);
  })()
    .catch(() => {})
    .finally(() => {
      isOpen = false;
    });
  await Bun.sleep(11_000);
  expect(isOpen).toBe(true);
  expect(provider.calls[0]?.settled).toBe(false);
}, 20_000);

test("no program that Kaiba starts gets a key", async () => {
  const home = await makeTempDir();
  const bin = join(home, "bin");
  const out = join(home, "env");
  await mkdir(bin);
  // The probe of the kit starts this with the environment of the process.
  for (const name of ["nvidia-smi", "pg_isready"]) {
    await writeFile(join(bin, name), `#!/bin/sh\n/usr/bin/env > "${out}.$$"\n/bin/mv "${out}.$$" "${out}.${name}"\n`);
    await chmod(join(bin, name), 0o755);
  }
  const server = Bun.spawn([process.execPath, "--no-env-file", "server/main.ts"], {
    cwd: join(import.meta.dirname, "../../.."),
    env: {
      HOME: home,
      PATH: bin,
      KAIBA_DB_PATH: ":memory:",
      KAIBA_PORT: "0",
      KAIBA_AGENT_WORLD_DIR: home,
      KAIBA_PROC_DIR: join(home, "proc"),
      KAIBA_DRM_DIR: join(home, "drm"),
      KAIBA_ANTHROPIC_API_KEY: "canary-a",
      KAIBA_OPENAI_API_KEY: "canary-o",
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  cleanups.push(async () => {
    server.kill();
    await server.exited;
  });
  let printed = "";
  for (const stream of [server.stdout, server.stderr]) {
    void (async () => {
      for await (const chunk of stream.pipeThrough(new TextDecoderStream())) printed += chunk;
    })();
  }
  await until(() => printed.includes("listening on"), "the start of Kaiba");
  const url = /listening on (\S+)/.exec(printed)?.[1] ?? "";
  const settings = await (await fetch(`${url}/api/ai/settings`)).text();
  expect(settings).toContain('"effective":{"provider":"anthropic"');
  await fetch(`${url}/api/system`);
  await fetch(`${url}/api/world`);
  for (const name of ["nvidia-smi", "pg_isready"]) {
    const env = await readText(`${out}.${name}`);
    expect(env).toContain("KAIBA_PORT");
    expect(env).not.toContain("canary");
  }
  expect(settings + printed).not.toContain("canary");
});

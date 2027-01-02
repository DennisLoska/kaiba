import { afterEach, beforeEach, expect, type Mock, spyOn, test } from "bun:test";
import { chmod, readdir, readFile, stat, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createAiSettingsService } from "@pelen/kit/chat/server";
import { createTestRouter, scriptedProvider } from "@pelen/kit/testing";
import { createSettingsStore } from "../../../server/ai/settings-store.ts";
import { makeTempDir, removeTempDirs } from "./helpers.ts";

const A = { provider: "anthropic", model: "a" };
const B = { provider: "openai", model: "b" };

let warn: Mock<typeof console.warn>;
beforeEach(() => {
  warn = spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => warn.mockRestore());
afterEach(removeTempDirs);

const chat = (expectedRevision: string, routes: (typeof A)[] | null) =>
  ({ capability: "chat", expectedRevision, routes }) as const;
const routesOf = async (path: string | null, capability: "chat" | "transcription" = "chat") =>
  (await createSettingsStore(path).readLadder(undefined, capability)).routes;

test("every setting survives a restart in a file that only the user can read", async () => {
  const dir = await makeTempDir();
  const path = join(dir, "ai-settings.json");
  const store = createSettingsStore(path);
  store.setModelDisabled(undefined, A, true);
  store.setModelDisabled(undefined, B, true);
  store.setModelDisabled(undefined, B, true);
  store.setModelDisabled(undefined, A, false);
  expect((await store.saveLadder(undefined, chat("0", [B, A]))).ok).toBe(true);
  await store.saveLadder(undefined, { capability: "transcription", expectedRevision: "0", routes: [A] });

  expect(await createSettingsStore(path).listDisabledModels(undefined)).toEqual([B]);
  expect(await routesOf(path)).toEqual([B, A]);
  expect(await routesOf(path, "transcription")).toEqual([A]);
  expect((await stat(path)).mode & 0o777).toBe(0o600);
  expect(await readdir(dir)).toEqual(["ai-settings.json"]);
  expect(warn).not.toHaveBeenCalled();
});

test("only the latest revision of the ladder can be replaced", async () => {
  const store = createSettingsStore(join(await makeTempDir(), "ai-settings.json"));
  expect((await store.saveLadder(undefined, chat("0", [A]))).ok).toBe(true);
  expect(await store.saveLadder(undefined, chat("0", [B]))).toEqual({ ok: false });
  expect((await store.readLadder(undefined, "chat")).routes).toEqual([A]);
});

test("stores only the known fields", async () => {
  const path = join(await makeTempDir(), "ai-settings.json");
  await createSettingsStore(path).saveLadder(undefined, chat("0", [{ ...A, apiKey: "canary" } as typeof A]));
  expect(await readFile(path, "utf8")).not.toContain("canary");
});

const ONE = { provider: "anthropic", model: "claude-sonnet-5-6" };
const TWO = { provider: "anthropic", model: "claude-haiku-5-5" };
const routerFor = () => createTestRouter({ providers: [scriptedProvider("anthropic", [])] }).router;

test("the ladder and the single model of an older Kaiba become one ladder", async () => {
  const path = join(await makeTempDir(), "ai-settings.json");
  const old = { override: ONE, voice: null, ladder: { revision: "r1", routes: [TWO, ONE] }, disabled: [B] };
  await writeFile(path, JSON.stringify(old));
  const store = createSettingsStore(path, routerFor());
  expect((await store.readLadder(undefined, "chat")).routes).toEqual([ONE, TWO]);
  expect(await store.listDisabledModels(undefined)).toEqual([B]);
  expect(await readFile(path, "utf8")).not.toMatch(/override|voice|"old"/);
});

test("an old model that the router refuses is not kept, and the ladder stays", async () => {
  const path = join(await makeTempDir(), "ai-settings.json");
  const old = { override: { provider: "gone", model: "x" }, ladder: { revision: "r1", routes: [TWO] } };
  await writeFile(path, JSON.stringify(old));
  await createSettingsStore(path, routerFor());
  expect(await createSettingsStore(path).readLadder(undefined, "chat")).toEqual({ revision: "r1", routes: [TWO] });
  expect(await readFile(path, "utf8")).not.toContain("gone");
});

test("a stale step of the saved ladder stays behind the old model, and is skipped", async () => {
  const path = join(await makeTempDir(), "ai-settings.json");
  const gone = { provider: "gone", model: "x" };
  await writeFile(path, JSON.stringify({ override: ONE, ladder: { revision: "r1", routes: [gone, TWO] } }));
  const router = routerFor();
  const store = createSettingsStore(path, router);
  expect(await routesOf(path)).toEqual([ONE, gone, TWO]);
  expect(await createAiSettingsService({ router, store }).routes(undefined, "chat")).toEqual([ONE, TWO]);
});

test("a newer choice replaces an old model that still waits", async () => {
  const path = join(await makeTempDir(), "ai-settings.json");
  await writeFile(path, JSON.stringify({ override: ONE }));
  await createSettingsStore(path).saveLadder(undefined, chat("0", [TWO]));
  createSettingsStore(path, routerFor());
  expect(await routesOf(path)).toEqual([TWO]);
});

test("without a router, an old model waits in the file", async () => {
  const path = join(await makeTempDir(), "ai-settings.json");
  await writeFile(path, JSON.stringify({ override: ONE }));
  createSettingsStore(path).setModelDisabled(undefined, B, true);
  await createSettingsStore(path, routerFor());
  expect(await routesOf(path)).toEqual([ONE]);
});

test("a broken file gives the defaults and one warning without its content", async () => {
  const broken = ["canary{", "[]", '{"override":"canary"}', '{"ladders":{"chat":"canary"}}', `"${"x".repeat(300_000)}"`];
  for (const text of broken) {
    const path = join(await makeTempDir(), "ai-settings.json");
    await writeFile(path, text);
    warn.mockClear();
    const store = createSettingsStore(path);
    expect((await store.readLadder(undefined, "chat")).routes).toBeNull();
    expect(await store.listDisabledModels(undefined)).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls)).not.toContain("canary");
    await store.saveLadder(undefined, chat("0", [A]));
    expect(await routesOf(path)).toEqual([A]);
  }
});

test("a file that cannot be read gives the defaults, and no change replaces it", async () => {
  const path = join(await makeTempDir(), "ai-settings.json");
  createSettingsStore(path).setModelDisabled(undefined, B, true);
  const before = await readFile(path, "utf8");
  await chmod(path, 0o000);
  const store = createSettingsStore(path);
  expect(await store.listDisabledModels(undefined)).toEqual([]);
  for (const change of [
    () => store.setModelDisabled(undefined, A, true),
    () => store.saveLadder(undefined, chat("0", [A])),
  ]) {
    expect(change).toThrow("not readable");
  }
  await chmod(path, 0o600);
  expect(await readFile(path, "utf8")).toBe(before);
  store.setModelDisabled(undefined, A, true);
  expect(await store.listDisabledModels(undefined)).toEqual([B, A]);
});

test("follows no symlink, neither to read nor to write", async () => {
  const dir = await makeTempDir();
  const target = join(dir, "target.json");
  await writeFile(target, JSON.stringify({ disabled: [A] }));
  const path = join(dir, "ai-settings.json");
  await symlink(target, path);
  const store = createSettingsStore(path);
  expect(await store.listDisabledModels(undefined)).toEqual([]);
  expect(() => store.setModelDisabled(undefined, B, true)).toThrow("symlink");
  expect(JSON.parse(await readFile(target, "utf8"))).toEqual({ disabled: [A] });
});

test("without a path, the settings stay in memory", async () => {
  const store = createSettingsStore(null);
  await store.saveLadder(undefined, chat("0", [A]));
  expect((await store.readLadder(undefined, "chat")).routes).toEqual([A]);
  expect(await routesOf(null)).toBeNull();
});

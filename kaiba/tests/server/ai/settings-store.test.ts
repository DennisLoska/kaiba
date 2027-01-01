import { afterEach, beforeEach, expect, type Mock, spyOn, test } from "bun:test";
import { chmod, readdir, readFile, stat, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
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

test("every setting survives a restart in a file that only the user can read", async () => {
  const dir = await makeTempDir();
  const path = join(dir, "ai-settings.json");
  const store = createSettingsStore(path);
  expect(store.getOverride()).toBeNull();
  store.setOverride(A);
  store.setVoice(B);
  store.models.setDisabled(undefined, A, true);
  store.models.setDisabled(undefined, B, true);
  store.models.setDisabled(undefined, B, true);
  store.models.setDisabled(undefined, A, false);
  const first = await store.ladder.read(undefined);
  const saved = await store.ladder.compareAndSet(undefined, { expectedRevision: first.revision, routes: [B, A] });
  expect(saved.ok).toBe(true);

  const next = createSettingsStore(path);
  expect(next.getOverride()).toEqual(A);
  expect(next.getVoice()).toEqual(B);
  expect(next.models.list(undefined)).toEqual([B]);
  expect((await next.ladder.read(undefined)).routes).toEqual([B, A]);
  expect((await stat(path)).mode & 0o777).toBe(0o600);
  expect(await readdir(dir)).toEqual(["ai-settings.json"]);
  next.setOverride(null);
  expect(store.getOverride()).toBeNull();
  expect(warn).not.toHaveBeenCalled();
});

test("only the latest revision of the ladder can be replaced", async () => {
  const store = createSettingsStore(join(await makeTempDir(), "ai-settings.json"));
  const { revision } = await store.ladder.read(undefined);
  const write = { expectedRevision: revision, routes: [A] };
  expect((await store.ladder.compareAndSet(undefined, write)).ok).toBe(true);
  expect(await store.ladder.compareAndSet(undefined, { ...write, routes: [B] })).toEqual({ ok: false });
  expect((await store.ladder.read(undefined)).routes).toEqual([A]);
});

test("stores only the known fields", async () => {
  const path = join(await makeTempDir(), "ai-settings.json");
  createSettingsStore(path).setOverride({ ...A, apiKey: "canary" } as typeof A);
  expect(await readFile(path, "utf8")).not.toContain("canary");
});

test("a broken file gives the defaults and one warning without its content", async () => {
  const broken = ["canary{", "[]", '{"override":"canary"}', '{"override":{"provider":1,"model":"canary"}}', `"${"x".repeat(300_000)}"`];
  for (const text of broken) {
    const path = join(await makeTempDir(), "ai-settings.json");
    await writeFile(path, text);
    warn.mockClear();
    const store = createSettingsStore(path);
    expect(store.getOverride()).toBeNull();
    expect(store.models.list(undefined)).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls)).not.toContain("canary");
    store.setOverride(A);
    expect(createSettingsStore(path).getOverride()).toEqual(A);
  }
});

test("a file that cannot be read gives the defaults, and no change replaces it", async () => {
  const path = join(await makeTempDir(), "ai-settings.json");
  const saved = createSettingsStore(path);
  saved.setVoice(B);
  saved.models.setDisabled(undefined, B, true);
  const before = await readFile(path, "utf8");
  await chmod(path, 0o000);
  const store = createSettingsStore(path);
  expect(store.getVoice()).toBeNull();
  const { revision } = await store.ladder.read(undefined);
  for (const change of [
    () => store.setOverride(A),
    () => store.setVoice(A),
    () => store.models.setDisabled(undefined, A, true),
    () => store.ladder.compareAndSet(undefined, { expectedRevision: revision, routes: [A] }),
    () => store.ladder.compareAndSet(undefined, { expectedRevision: "other", routes: [A] }),
  ]) {
    expect(change).toThrow("not readable");
  }
  await chmod(path, 0o600);
  expect(await readFile(path, "utf8")).toBe(before);
  store.setOverride(A);
  expect(store.getVoice()).toEqual(B);
});

test("follows no symlink, neither to read nor to write", async () => {
  const dir = await makeTempDir();
  const target = join(dir, "target.json");
  await writeFile(target, JSON.stringify({ override: A }));
  const path = join(dir, "ai-settings.json");
  await symlink(target, path);
  const store = createSettingsStore(path);
  expect(store.getOverride()).toBeNull();
  expect(() => store.setOverride(B)).toThrow("symlink");
  expect(JSON.parse(await readFile(target, "utf8"))).toEqual({ override: A });
});

test("without a path, the settings stay in memory", () => {
  const store = createSettingsStore(null);
  store.setOverride(A);
  expect(store.getOverride()).toEqual(A);
  expect(createSettingsStore(null).getOverride()).toBeNull();
});

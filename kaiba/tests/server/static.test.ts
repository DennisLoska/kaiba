import { afterEach, expect, test } from "bun:test";
import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExecutiveSummary } from "../../src/shared/contracts.ts";
import { GOLDEN, readJson } from "../fixtures.ts";

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => {
  await cleanup?.();
  cleanup = undefined;
});

const FILES = Array.from({ length: 12 }, (_, index) => ({
  path: `/assets/chunk-${index}.js`,
  size: 2_000 + index * 35_000,
}));

const EPIC_ID = "example-app-42";
const SUMMARY_IMAGES = FILES.map(({ size }, index) => ({
  path: `/api/epics/${EPIC_ID}/assets/image-${index}.svg`,
  size,
}));

/** Registers the golden epic with a summary that has `SUMMARY_IMAGES`. */
async function registerEpic(root: string): Promise<void> {
  const epic = join(root, "epic");
  await cp(GOLDEN, epic, { recursive: true });
  const summaryPath = join(epic, "summary/executive-summary.json");
  const summary = (await readJson(summaryPath)) as ExecutiveSummary;
  const template = summary.assets[0]!;
  const assets = await Promise.all(
    SUMMARY_IMAGES.map(async ({ size }, index) => {
      const name = `image-${index}.svg`;
      const content = "x".repeat(size);
      await writeFile(join(epic, "summary/assets", name), content);
      const sha256 = new Bun.CryptoHasher("sha256").update(content).digest("hex");
      return { ...template, name, sha256, mime: "image/svg+xml" as const, bytes: size };
    }),
  );
  await writeFile(summaryPath, JSON.stringify({ ...summary, assets, showcase: [] }));
  const registry = join(root, "agent-world/registry");
  await mkdir(registry, { recursive: true });
  await writeFile(
    join(registry, `${EPIC_ID}.json`),
    JSON.stringify({
      v: 1,
      epic_id: EPIC_ID,
      dir: epic,
      repo: "example/app",
      registered_at: "2026-01-05T10:00:00.000Z",
    }),
  );
}

/** The real program, because the server of a test shares its thread with the requests. */
async function start(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "kaiba-static-test-"));
  const dist = join(root, "dist");
  await mkdir(join(dist, "assets"), { recursive: true });
  await writeFile(join(dist, "index.html"), "<!doctype html>");
  for (const { path, size } of FILES) await writeFile(join(dist, path), "x".repeat(size));
  await registerEpic(root);
  const server = Bun.spawn([process.execPath, "--no-env-file", "server/main.ts"], {
    cwd: join(import.meta.dirname, "../.."),
    env: {
      PATH: process.env.PATH,
      HOME: root,
      KAIBA_PORT: "0",
      KAIBA_AGENT_WORLD_DIR: join(root, "agent-world"),
      KAIBA_DIST_DIR: dist,
      KAIBA_DRM_DIR: join(root, "no-drm"),
      KAIBA_PROC_DIR: join(root, "no-proc"),
      KAIBA_QUOTA_LEDGERS: "",
    },
    stdout: "pipe",
  });
  cleanup = async () => {
    server.kill("SIGKILL");
    await server.exited;
    await rm(root, { recursive: true, force: true });
  };
  let output = "";
  for await (const chunk of server.stdout.pipeThrough(new TextDecoderStream())) {
    output += chunk;
    const url = /^kaiba listening on (http:\S+)$/m.exec(output)?.[1];
    if (url) return url;
  }
  throw new Error(`The server stopped with code ${server.exitCode}`);
}

/** Six visitors load `files` five times each, while each of them has both streams open. */
async function expectAnswers(url: string, files: typeof FILES): Promise<void> {
  const wrong: string[] = [];
  const loadPage = async () => {
    const closed = new AbortController();
    const streams = ["/api/stream", "/api/system/stream"].map((path) =>
      fetch(url + path, { signal: closed.signal }),
    );
    await Promise.all(
      files.map(async ({ path, size }) => {
        const answer = await fetch(url + path, { signal: AbortSignal.timeout(3_000) })
          .then((response) => response.text())
          .catch((error: Error) => error.name);
        if (answer.length !== size) wrong.push(`${path}: ${answer.slice(0, 40)}`);
      }),
    );
    closed.abort();
    await Promise.allSettled(streams);
  };
  const visitor = async () => {
    for (let load = 0; load < 5 && wrong.length === 0; load += 1) await loadPage();
  };
  await Promise.all(Array.from({ length: 6 }, visitor));
  expect(wrong).toEqual([]);
}

test("answers every request for a file of the client while the streams are open", async () => {
  await expectAnswers(await start(), FILES);
}, 30_000);

test("answers every request for an image of a summary while the streams are open", async () => {
  const url = await start();
  const summary = `${url}/api/epics/${EPIC_ID}/summary`;
  for (let tries = 0; tries < 100 && !(await fetch(summary)).ok; tries += 1) await Bun.sleep(50);
  expect((await fetch(summary)).status).toBe(200);
  await expectAnswers(url, SUMMARY_IMAGES);
}, 30_000);

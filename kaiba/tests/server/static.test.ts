import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => {
  await cleanup?.();
  cleanup = undefined;
});

const FILES = Array.from({ length: 12 }, (_, index) => ({
  path: `/assets/chunk-${index}.js`,
  size: 2_000 + index * 35_000,
}));

/** The real program, because the server of a test shares its thread with the requests. */
async function start(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "kaiba-static-test-"));
  const dist = join(root, "dist");
  await mkdir(join(dist, "assets"), { recursive: true });
  await writeFile(join(dist, "index.html"), "<!doctype html>");
  for (const { path, size } of FILES) await writeFile(join(dist, path), "x".repeat(size));
  const server = Bun.spawn([process.execPath, "--no-env-file", "server/main.ts"], {
    cwd: join(import.meta.dirname, "../.."),
    env: {
      PATH: process.env.PATH,
      HOME: root,
      KAIBA_PORT: "0",
      KAIBA_AGENT_WORLD_DIR: join(root, "agent-world"),
      KAIBA_DIST_DIR: dist,
      KAIBA_DRM_DIR: join(root, "no-drm"),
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

test("answers every request for a file of the client while the streams are open", async () => {
  const url = await start();
  const wrong: string[] = [];
  const loadPage = async () => {
    const closed = new AbortController();
    const streams = ["/api/stream", "/api/system/stream"].map((path) =>
      fetch(url + path, { signal: closed.signal }),
    );
    await Promise.all(
      FILES.map(async ({ path, size }) => {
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
}, 30_000);

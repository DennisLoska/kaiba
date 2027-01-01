import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// A turn has its own process group, so the signal of a closed terminal reaches only Kaiba.
test.each(["SIGHUP", "SIGTERM"] as const)("%s shuts the server down in order", async (signal) => {
  const root = await mkdtemp(join(tmpdir(), "kaiba-main-test-"));
  const server = Bun.spawn([process.execPath, "--no-env-file", "server/main.ts"], {
    cwd: join(import.meta.dirname, "../.."),
    env: {
      PATH: process.env.PATH,
      HOME: root,
      KAIBA_PORT: "0",
      KAIBA_AGENT_WORLD_DIR: join(root, "agent-world"),
      KAIBA_DIST_DIR: join(root, "dist"),
      KAIBA_DRM_DIR: join(root, "no-drm"),
      KAIBA_PROC_DIR: join(root, "no-proc"),
      KAIBA_QUOTA_LEDGERS: "",
    },
    stdout: "pipe",
    stderr: "ignore",
  });
  try {
    let output = "";
    let url: string | undefined;
    for await (const chunk of server.stdout.pipeThrough(new TextDecoderStream())) {
      output += chunk;
      url = /^kaiba listening on (http:\S+)$/m.exec(output)?.[1];
      if (url) break;
    }
    // It listens for signals only after that line, but before its first answer.
    expect((await fetch(`${url}/api/health`)).status).toBe(200);
    server.kill(signal);
    await server.exited;
    expect({ exitCode: server.exitCode, signalCode: server.signalCode }).toEqual({
      exitCode: 0,
      signalCode: null,
    });
  } finally {
    server.kill("SIGKILL");
    await server.exited;
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);

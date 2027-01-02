import { chmod, cp, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChatEvent } from "@pelen/kit/chat";
import type { SystemSnapshot } from "@pelen/kit/system";
import { createTestRouter, readChatEvents, reply, type Script, scriptedProvider } from "@pelen/kit/testing";
import { createKaibaAi, type KaibaAiOptions } from "../../../server/ai/index.ts";
import type { RunRequest, RunStarter } from "../../../server/ai/runs.ts";
import { createApp } from "../../../server/app.ts";
import { loadConfig } from "../../../server/config.ts";
import { KaibaDb } from "../../../server/db.ts";
import { createLiveIngestor } from "../../../server/ingestor.ts";
import { SessionService } from "../../../server/sessions/service.ts";
import { createSessionStreams } from "../../../server/sessions/stream.ts";
import { createStreamHub } from "../../../server/stream.ts";
import { createKaibaSystemService } from "../../../server/system.ts";
import { createWaitTracker } from "../../../server/waits/tracker.ts";
import type { WorldSnapshot } from "../../../src/shared/contracts.ts";
import { FIXTURES, GOLDEN, readJson } from "../../fixtures.ts";
import { makeSeams } from "../seams.ts";
import { writeLines } from "../sessions/helpers.ts";

export const EPIC = "example-app-42";
export const REPO = "example/app";

const tempDirs: string[] = [];

export async function makeTempDir(): Promise<string> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "kaiba-ai-test-")));
  tempDirs.push(dir);
  return dir;
}

/** For `afterEach` of every file. A hook in here would only run for the first file that imports this one. */
export async function removeTempDirs(): Promise<void> {
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true });
}

/** Runs the real Git without the settings of the user. */
export function git(cwd: string, ...args: string[]): void {
  const env = { PATH: "/usr/bin:/bin", HOME: cwd, GIT_CONFIG_GLOBAL: "/dev/null" };
  const result = Bun.spawnSync(["git", ...args], { cwd, env });
  if (result.exitCode !== 0) throw new Error(result.stderr.toString());
}

/**
 * The golden epic in the Git folder of a real checkout, in a real database. `bin` is the whole PATH: it
 * has Git and no `claude`, so a test cannot start the real one by mistake.
 */
export async function makeWorld(remote = `git@github.com:${REPO}.git`) {
  const home = await makeTempDir();
  const bin = join(home, "bin");
  await mkdir(bin);
  await symlink("/usr/bin/git", join(bin, "git"));
  const folder = join(home, "app");
  await mkdir(folder);
  git(folder, "init", "-q", "-b", "main");
  git(folder, "remote", "add", "origin", remote);
  const epicDir = join(folder, ".git", "info", "epics", EPIC);
  await cp(GOLDEN, epicDir, { recursive: true });
  const registryDir = join(home, "registry");
  await writeLines(join(registryDir, `${EPIC}.json`), [
    { v: 1, epic_id: EPIC, dir: epicDir, repo: REPO, registered_at: "2026-01-05T10:00:00.000Z" },
  ]);
  const dbPath = join(home, "kaiba", "kaiba.sqlite");
  await mkdir(join(home, "kaiba"));
  // Only its folder is used. A file would make every test wait for the disk.
  const db = new KaibaDb(":memory:");
  await createLiveIngestor({ db, registryDir, assetsDir: join(home, "assets") }).pollOnce();
  const env = { PATH: bin, HOME: home };
  return { home, bin, folder, epicDir, registryDir, dbPath, db, env, runsDir: join(home, "kaiba", "runs") };
}

/** A `claude` that is a shell script. It writes what it got to `out`, and then runs `then`. */
export async function fakeClaude(bin: string, out: string, then = ""): Promise<void> {
  const path = join(bin, "claude");
  const script = `#!/bin/sh
for arg in "$@"; do echo "$arg"; done > "${out}.args"
/usr/bin/env > "${out}.env"
pwd > "${out}.cwd"
/bin/cat > "${out}.tmp"
/bin/mv "${out}.tmp" "${out}.stdin"
${then}
`;
  await writeFile(path, script);
  await chmod(path, 0o755);
}

export const readText = (path: string) => readFile(path, "utf8");

/** A starter that starts nothing. `end` ends the run with an exit code. */
export function fakeStarter() {
  const runs: (RunRequest & { end: (code: number | null) => void })[] = [];
  let failure: Error | null = null;
  const starter: RunStarter = async (run) => {
    if (failure) throw failure;
    const { promise, resolve } = Promise.withResolvers<number | null>();
    runs.push({ ...run, end: resolve });
    return { pid: null, exited: promise };
  };
  return {
    starter,
    runs,
    failWith(error: Error | null) {
      failure = error;
    },
  };
}

export const HOST = "127.0.0.1:3030";
export const TAILNET_HOST = "flux.example.ts.net";
export const OPERATOR = "alice@example.com";

/** The app of Kaiba with a chat whose model follows a script. `calls` is what reached the model. */
export async function makeChat(script: Script = [], extra: Partial<KaibaAiOptions> = {}) {
  const world = await makeWorld();
  const { home, db, dbPath, env } = world;
  const fake = fakeStarter();
  const provider = scriptedProvider("anthropic", script, { transcription: () => reply.transcript("hello") });
  const rig = createTestRouter({ providers: [provider] });
  const sessions = new SessionService({ db, adapters: [] });
  const snapshot = (await readJson(`${FIXTURES}/world.json`)) as WorldSnapshot;
  const system = createKaibaSystemService({ baseProbe: { sample: async () => SYSTEM }, drmDir: join(home, "drm") });
  const config = { ai: { keys: {} }, env, dbPath, operators: [OPERATOR], procDir: "/proc" };
  const waits = createWaitTracker({
    db,
    sessions,
    readLeases: async () => [],
    readClaims: async () => [],
    readWaits: async () => [],
    publish: () => {},
    settings: loadConfig({}).waits,
  });
  const { truth, autopilot, icons, refresh, findFile } = makeSeams(db, sessions);
  const options: KaibaAiOptions = {
    config,
    db,
    sessions,
    waits,
    truth,
    autopilot,
    getWorld: async () => snapshot,
    system,
    router: rig.router,
    starter: fake.starter,
    ...extra,
  };
  const ai = createKaibaAi(options);
  const app = createApp({
    address: { tailnetHost: TAILNET_HOST, tailnetIp: null },
    db,
    assetsDir: join(home, "assets"),
    getWorld: options.getWorld,
    streamHub: createStreamHub(),
    system,
    sessions,
    sessionStreams: createSessionStreams(sessions),
    findFile,
    ai,
    waits,
    truth,
    autopilot,
    icons,
    refresh,
    operators: options.config.operators,
  });

  /** A direct request of the page. An undefined header is left out. */
  const request = (
    method: string,
    path: string,
    { body, headers = {} }: { body?: unknown; headers?: Record<string, string | undefined> } = {},
  ): Promise<Response> => {
    const isWrite = method !== "GET" && method !== "HEAD";
    const all: Record<string, string | undefined> = {
      Host: HOST,
      ...(isWrite ? { Origin: `http://${headers.Host ?? HOST}` } : {}),
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      ...headers,
    };
    const sent = Object.entries(all).filter((entry): entry is [string, string] => entry[1] !== undefined);
    const text = body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body);
    return Promise.resolve(app.request(`http://${all.Host}${path}`, { method, headers: sent, body: text }));
  };
  const ask = async (content: string, sessionId?: string, headers: Record<string, string> = {}) => {
    const response = await request("POST", "/api/chat", {
      body: { message: { content }, ...(sessionId ? { sessionId } : {}) },
      headers: { "x-pelen-chat": "1", ...headers },
    });
    const events = response.ok ? await readChatEvents(response) : [];
    const session = events.find((event) => event.type === "session");
    return { response, events, sessionId: session?.sessionId ?? "" };
  };
  return { ...world, ...fake, options, ai, app, rig, provider, request, ask };
}

/** The data of the custom parts of a kind. */
export const partsOf = (events: readonly ChatEvent[], kind: string): unknown[] =>
  events.flatMap((event) => (event.type === "custom" && event.part.kind === kind ? [event.part.data] : []));

export const SYSTEM: SystemSnapshot = {
  timestamp: 1_767_611_700_000,
  platform: "linux",
  uptimeSec: 12_345,
  cpu: { usagePercent: 12, cores: [12, 13], loadAvg: [0.5, 0.4, 0.3], model: "Test CPU" },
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

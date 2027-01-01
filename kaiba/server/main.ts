import { existsSync } from "node:fs";
import { join } from "node:path";
import type { WorldSnapshot } from "../src/shared/contracts.ts";
import { createKaibaAi, type KaibaAi, type KaibaAiOptions } from "./ai/index.ts";
import { type Config, launchEnv, loadConfig } from "./config.ts";
import { KaibaDb } from "./db.ts";
import { createLiveIngestor, type LiveIngestor } from "./ingestor.ts";
import { createApp } from "./app.ts";
import { MAX_AUDIO_BYTES } from "./security.ts";
import { createSessionService, type SessionService } from "./sessions/service.ts";
import { createSessionStreams } from "./sessions/stream.ts";
import { createStreamHub, type StreamHub } from "./stream.ts";
import { createKaibaSystemService, type KaibaSystemService } from "./system.ts";
import { readWorldSnapshot } from "./world.ts";

export interface RunningKaibaServer {
  readonly port: number;
  readonly url: string;
  readonly db: KaibaDb;
  readonly ingestor: LiveIngestor;
  readonly streamHub: StreamHub;
  stop(): Promise<void>;
}

export interface StartKaibaOptions {
  readonly config: Config;
  readonly system?: KaibaSystemService;
  readonly getWorld?: () => Promise<WorldSnapshot>;
  readonly createSessions?: (config: Config, db: KaibaDb) => SessionService;
  readonly createAi?: (options: KaibaAiOptions) => KaibaAi;
  readonly heartbeatMs?: number;
  readonly replayBatchSize?: number;
  readonly startIngestor?: boolean;
}

export function startServer(options: StartKaibaOptions): RunningKaibaServer {
  const {
    config,
    heartbeatMs = 10_000,
    replayBatchSize,
    startIngestor = true,
  } = options;
  const db = new KaibaDb(config.dbPath);
  const streamHub = createStreamHub();
  const system = options.system ?? createKaibaSystemService({ drmDir: config.drmDir });

  const getWorld =
    options.getWorld ??
    (() =>
      readWorldSnapshot({
        leasesDir: config.leasesDir,
        gpuDir: config.gpuDir,
        emuPoolDir: config.emuPoolDir,
        capacities: config.capacities,
        quotaLedgerPaths: config.quotaLedgerPaths,
        homeDir: config.homeDir,
        env: config.env,
        procDir: config.procDir,
        drmDir: config.drmDir,
        nvidiaSmi: config.nvidiaSmi,
      }));

  const ingestor = createLiveIngestor({
    db,
    registryDir: config.registryDir,
    assetsDir: config.assetsDir,
    pollMs: config.pollMs,
    callbacks: {
      onEpicEvents: (rows) => streamHub.publishEvents(rows),
      onEpicChanged: (epicId, lastSeq) => streamHub.publishEpicChanged(epicId, lastSeq),
      onWorldTick: async () => {
        if (streamHub.clientCount() > 0) {
          streamHub.publishWorld(await getWorld());
        }
      },
    },
  });

  const sessions = (options.createSessions ?? createSessionService)(config, db);
  const sessionStreams = createSessionStreams(sessions, { heartbeatMs });
  const ai = (options.createAi ?? createKaibaAi)({ config, db, sessions, getWorld, system });

  const app = createApp({
    address: config,
    db,
    assetsDir: config.assetsDir,
    distDir: config.distDir,
    getWorld,
    streamHub,
    system,
    sessions,
    sessionStreams,
    ai,
    operators: config.operators,
    heartbeatMs,
    replayBatchSize,
  });

  const server = Bun.serve({
    hostname: config.hostname,
    port: config.port,
    // Disable Bun's 10s default idle timeout so long-lived SSE streams never drop.
    idleTimeout: 0,
    // The largest one of any write. `writeGuard` has a smaller limit for all the others.
    maxRequestBodySize: MAX_AUDIO_BYTES,
    fetch: (request, srv) => app.fetch(request, { server: srv }),
  });

  if (startIngestor) ingestor.start();

  const port = server.port ?? config.port;
  const hostDisplay = config.hostname.includes(":") ? `[${config.hostname}]` : config.hostname;

  return {
    port,
    url: `http://${hostDisplay}:${port}`,
    db,
    ingestor,
    streamHub,
    async stop() {
      await ingestor.stop();
      streamHub.closeAll();
      sessionStreams.closeAll();
      await sessions.stop();
      await server.stop(true);
      db.close();
    },
  };
}

const HOT_STOP_KEY = Symbol.for("kaiba.server.hotStop");

if (import.meta.main) {
  const globalStore = globalThis as Record<symbol, (() => Promise<void>) | undefined>;
  const previousStop = globalStore[HOT_STOP_KEY];
  if (previousStop) {
    await previousStop();
    globalStore[HOT_STOP_KEY] = undefined;
  }

  const config = loadConfig(launchEnv());
  if (!existsSync(join(config.distDir, "index.html"))) {
    console.warn(`kaiba: no client build at ${config.distDir} (API-only until \`bun run build\`)`);
  }

  const running = startServer({ config });
  globalStore[HOT_STOP_KEY] = () => running.stop();
  console.log(`kaiba listening on ${running.url}`);

  let shuttingDown = false;
  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    globalStore[HOT_STOP_KEY] = undefined;
    void running.stop().finally(() => process.exit(0));
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
  // The terminal was closed. The turns have process groups of their own, so this does not reach them.
  process.once("SIGHUP", shutdown);
}

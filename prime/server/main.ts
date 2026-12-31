import { existsSync } from "node:fs";
import { join } from "node:path";
import type { WorldSnapshot } from "../src/shared/contracts.ts";
import { type Config, loadConfig } from "./config.ts";
import { PrimeDb } from "./db.ts";
import { createLiveIngestor, type LiveIngestor } from "./ingestor.ts";
import { createApp } from "./app.ts";
import { createStreamHub, type StreamHub } from "./stream.ts";
import { createPrimeSystemService, type PrimeSystemService } from "./system.ts";
import { readWorldSnapshot } from "./world.ts";

export interface RunningPrimeServer {
  readonly port: number;
  readonly url: string;
  readonly db: PrimeDb;
  readonly ingestor: LiveIngestor;
  readonly streamHub: StreamHub;
  stop(): Promise<void>;
}

export interface StartPrimeOptions {
  readonly config: Config;
  readonly system?: PrimeSystemService;
  readonly getWorld?: () => Promise<WorldSnapshot>;
  readonly heartbeatMs?: number;
  readonly replayBatchSize?: number;
  readonly startIngestor?: boolean;
}

export function startServer(options: StartPrimeOptions): RunningPrimeServer {
  const {
    config,
    heartbeatMs = 10_000,
    replayBatchSize,
    startIngestor = true,
  } = options;
  const db = new PrimeDb(config.dbPath);
  const streamHub = createStreamHub();
  const system = options.system ?? createPrimeSystemService({ drmDir: config.drmDir });

  const getWorld =
    options.getWorld ??
    (() =>
      readWorldSnapshot({
        leasesDir: config.leasesDir,
        emuPoolDir: config.emuPoolDir,
        capacities: config.capacities,
        quotaLedgerPaths: config.quotaLedgerPaths,
        homeDir: config.homeDir,
        env: config.env,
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

  const app = createApp({
    address: config,
    db,
    assetsDir: config.assetsDir,
    distDir: config.distDir,
    getWorld,
    streamHub,
    system,
    heartbeatMs,
    replayBatchSize,
  });

  const server = Bun.serve({
    hostname: config.hostname,
    port: config.port,
    // Disable Bun's 10s default idle timeout so long-lived SSE streams never drop.
    idleTimeout: 0,
    maxRequestBodySize: 16 * 1024,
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
      await server.stop(true);
      db.close();
    },
  };
}

const HOT_STOP_KEY = Symbol.for("prime.server.hotStop");

if (import.meta.main) {
  const globalStore = globalThis as Record<symbol, (() => Promise<void>) | undefined>;
  const previousStop = globalStore[HOT_STOP_KEY];
  if (previousStop) {
    await previousStop();
    globalStore[HOT_STOP_KEY] = undefined;
  }

  const config = loadConfig();
  if (!existsSync(join(config.distDir, "index.html"))) {
    console.warn(`prime: no client build at ${config.distDir} (API-only until \`bun run build\`)`);
  }

  const running = startServer({ config });
  globalStore[HOT_STOP_KEY] = () => running.stop();
  console.log(`prime listening on ${running.url}`);

  let shuttingDown = false;
  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    globalStore[HOT_STOP_KEY] = undefined;
    void running.stop().finally(() => process.exit(0));
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}

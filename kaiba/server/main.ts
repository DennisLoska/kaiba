import { existsSync } from "node:fs";
import { join } from "node:path";
import type { WorldSnapshot } from "../src/shared/contracts.ts";
import { createAiRouter, createKaibaAi, type KaibaAi, type KaibaAiOptions } from "./ai/index.ts";
import { createFileFinder } from "./chat-files/find.ts";
import { type Config, launchEnv, loadConfig } from "./config.ts";
import { KaibaDb } from "./db.ts";
import { createLiveIngestor, type LiveIngestor } from "./ingestor.ts";
import { createApp } from "./app.ts";
import { createIconStore } from "./icons.ts";
import { createLaunches, type RunT3 } from "./launches/index.ts";
import { createProjects } from "./projects/index.ts";
import { createUploads } from "./uploads/index.ts";
import { createRefresher } from "./refresh.ts";
import { createAutopilot } from "./autopilot/index.ts";
import { MAX_AUDIO_BYTES } from "./security.ts";
import { createSweeper, type Sweeper } from "./sweeper.ts";
import { createSessionService, type SessionService } from "./sessions/service.ts";
import { createSessionStreams } from "./sessions/stream.ts";
import { createStreamHub, type StreamHub } from "./stream.ts";
import { createKaibaSystemService, type KaibaSystemService } from "./system.ts";
import { createTruth, type Truth } from "./truth/index.ts";
import { trackWaits } from "./waits/host.ts";
import type { WaitTracker } from "./waits/tracker.ts";
import { readWorldSnapshot } from "./world.ts";

/** The first reading of a large T3 Code takes that long when none of it is in memory. */
const MAX_START_MS = 20_000;

export interface RunningKaibaServer {
  readonly port: number;
  readonly url: string;
  readonly db: KaibaDb;
  readonly ingestor: LiveIngestor;
  readonly streamHub: StreamHub;
  readonly waits: WaitTracker;
  readonly sweeper: Sweeper;
  stop(): Promise<void>;
}

export interface StartKaibaOptions {
  readonly config: Config;
  readonly system?: KaibaSystemService;
  readonly getWorld?: () => Promise<WorldSnapshot>;
  readonly createSessions?: (config: Config, db: KaibaDb, truth: Truth) => SessionService;
  readonly createAi?: (options: KaibaAiOptions) => KaibaAi;
  /** Runs `t3` to start the thread of a new epic. */
  readonly runT3?: RunT3;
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
  const userdataDir = config.sessionRoots.t3code;
  const projects = createProjects({ userdataDir, env: config.env });
  const launches = createLaunches({ db, projects, userdataDir, env: config.env, run: options.runT3 });
  const uploads = createUploads({ dir: config.uploadsDir });

  const sweeper = createSweeper({ ...config.sweep, epicGate: config.epicGate, env: config.env });
  const getWorld =
    options.getWorld ??
    (async () => {
      const world = await readWorldSnapshot({
        leasesDir: config.leasesDir,
        gpuDir: config.gpuDir,
        waitsDir: config.waitsDir,
        cpuDir: config.cpuDir,
        emuPoolDir: config.emuPoolDir,
        capacities: config.capacities,
        quotaLedgerPaths: config.quotaLedgerPaths,
        homeDir: config.homeDir,
        env: config.env,
        procDir: config.procDir,
        drmDir: config.drmDir,
        nvidiaSmi: config.nvidiaSmi,
      });
      return { ...world, processes: sweeper.view() };
    });

  const ingestor = createLiveIngestor({
    db,
    registryDir: config.registryDir,
    assetsDir: config.assetsDir,
    pollMs: config.pollMs,
    callbacks: {
      onEpicEvents: (rows) => {
        streamHub.publishEvents(rows);
        for (const epicId of new Set(rows.map(({ event }) => event.epic_id))) waits.check(epicId);
        launches.match();
      },
      onEpicChanged: (epicId, lastSeq) => {
        streamHub.publishEpicChanged(epicId, lastSeq);
        waits.check(epicId);
        launches.match();
      },
      onWorldTick: async () => {
        if (streamHub.clientCount() > 0) {
          streamHub.publishWorld(await getWorld());
        }
      },
    },
  });

  const truth = createTruth({
    config,
    db,
    waits: (state) => waits.view(state).waits,
    publish: (epicId) => streamHub.publishWaitsChanged(epicId),
  });
  const sessions = (options.createSessions ?? createSessionService)(config, db, truth);
  const sessionStreams = createSessionStreams(sessions, { heartbeatMs });
  const waits = trackWaits(config, db, sessions, streamHub, truth, {
    hasAutopilot: () => autopilot.isInCharge(),
    autopilotSentAt: (epicId, node) => autopilot.messagedAt(epicId, node),
  });
  // One for both, so they know about the same limits of the providers.
  const router = createAiRouter(config.ai);
  const autopilot = createAutopilot({
    config,
    db,
    sessions,
    truth,
    waits,
    router,
    publish: (epicId) => streamHub.publishWaitsChanged(epicId),
  });
  const ai = (options.createAi ?? createKaibaAi)({
    config,
    db,
    sessions,
    waits,
    truth,
    autopilot,
    getWorld,
    system,
    router,
    projects,
  });

  const firstReading = Promise.withResolvers<void>();
  const startTimer = setTimeout(firstReading.resolve, MAX_START_MS);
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
    findFile: createFileFinder(config),
    ai,
    waits,
    truth,
    autopilot,
    icons: createIconStore(db),
    projects,
    launches,
    uploads,
    refresh: createRefresher({ db, ingestor, sessions, truth, waits, streamHub }),
    ready: startIngestor ? firstReading.promise : undefined,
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

  if (startIngestor) {
    sweeper.start();
    ingestor.start();
    // Before the first ingest, there is no epic to look at.
    void ingestor.pollOnce().finally(() => {
      truth.start();
      waits.start();
      autopilot.start();
      // The one that has just begun.
      void truth.refresh().finally(firstReading.resolve);
    });
  }

  const port = server.port ?? config.port;
  const hostDisplay = config.hostname.includes(":") ? `[${config.hostname}]` : config.hostname;

  return {
    port,
    url: `http://${hostDisplay}:${port}`,
    db,
    ingestor,
    streamHub,
    waits,
    sweeper,
    async stop() {
      clearTimeout(startTimer);
      firstReading.resolve();
      sweeper.stop();
      await ingestor.stop();
      await autopilot.stop();
      await launches.stop();
      // Both at once, because the waits can be at the same reading of T3 Code that the truth ends.
      await Promise.all([waits.stop(), truth.stop()]);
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

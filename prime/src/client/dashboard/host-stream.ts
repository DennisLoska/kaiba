import {
  type SystemSnapshot,
  type SystemTelemetryClient,
  sseSystemTelemetryClient,
  systemEndpoints,
} from "@pelen/kit/system";

export type HostStatus = "connecting" | "live" | "lost";

export interface HostStreamOptions {
  onStatus: (status: HostStatus) => void;
  client?: SystemTelemetryClient;
  /** The first delay before a new attempt. It doubles up to 30 times itself. */
  retryMs?: number;
  /** The server sends a reading every 2 seconds. After this long without one, it counts as lost. */
  silenceMs?: number;
}

const { snapshot, stream } = systemEndpoints("/api");

/** The client of @pelen/kit gives up when its stream ends. This one connects again until aborted. */
export function hostClient(options: HostStreamOptions): SystemTelemetryClient {
  const { onStatus, retryMs = 1_000, silenceMs = 20_000 } = options;
  const client = options.client ?? sseSystemTelemetryClient(stream, { snapshotEndpoint: snapshot });

  async function* follow(signal?: AbortSignal): AsyncGenerator<SystemSnapshot> {
    let delay = retryMs;
    while (!signal?.aborted) {
      const connection = new AbortController();
      const either = signal ? AbortSignal.any([signal, connection.signal]) : connection.signal;
      let timer = setTimeout(() => connection.abort(), silenceMs);
      try {
        for await (const reading of client.stream?.(either) ?? []) {
          clearTimeout(timer);
          timer = setTimeout(() => connection.abort(), silenceMs);
          delay = retryMs;
          onStatus("live");
          yield withOwnGpuIndexes(reading);
        }
      } catch {
        // Whatever ended the stream, the next attempt is the answer.
      } finally {
        clearTimeout(timer);
        connection.abort();
      }
      if (signal?.aborted) return;
      onStatus("lost");
      await sleep(delay, signal);
      delay = Math.min(delay * 2, retryMs * 30);
    }
  }

  return { snapshot: (signal) => client.snapshot(signal), stream: follow };
}

/**
 * `index` comes from the tool of each vendor, so an NVIDIA and an AMD card can both be 0. The cards of
 * @pelen/kit find the history of a GPU by its index, so here every GPU gets its own.
 */
export function withOwnGpuIndexes(reading: SystemSnapshot): SystemSnapshot {
  return { ...reading, gpus: reading.gpus.map((gpu, index) => ({ ...gpu, index })) };
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done);
  });
}

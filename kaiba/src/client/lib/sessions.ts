import { STREAM_HEARTBEAT_MS } from "../../shared/contracts.ts";
import type {
  AgentSession,
  InterruptRequest,
  InterruptResponse,
  NodeSessionsResponse,
  SendMessageRequest,
  SendMessageResponse,
  SessionDelivery,
  SessionState,
  SessionStreamEvents,
} from "../../shared/sessions.ts";
import type { NudgeRequest, NudgeResponse, WaitMessage } from "../../shared/waits.ts";
import { ApiError } from "./api.ts";
import { createSseParser, sleep } from "./stream.ts";
import { isRecord } from "./util.ts";

export interface SessionApi {
  list(epicId: string, nodeId: string): Promise<AgentSession[]>;
  send(sessionId: string, text: string): Promise<SessionDelivery>;
  /** Takes a waiting message back, or stops the turn that it started. */
  interrupt(sessionId: string, deliveryId: string): Promise<SessionDelivery>;
  /** Sends the offered message of a stuck wait. */
  nudge(epicId: string, nodeId: string, request: NudgeRequest): Promise<WaitMessage>;
}

export function createSessionApi(
  fetcher: (url: string, init?: RequestInit) => Promise<Response> = (url, init) => fetch(url, init),
): SessionApi {
  async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
    // A request that hangs would block the composer, or every later load of the list.
    const response = await fetcher(path, { ...init, signal: AbortSignal.timeout(30_000) });
    if (!response.ok) throw new ApiError(response.status, await errorMessage(response));
    return (await response.json()) as T;
  }

  const post = <T>(path: string, body: SendMessageRequest | InterruptRequest | NudgeRequest) =>
    request<T>(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

  return {
    async list(epicId, nodeId) {
      return (await request<NodeSessionsResponse>(`${nodeUrl(epicId, nodeId)}/sessions`)).sessions;
    },
    async send(sessionId, text) {
      const path = `${sessionUrl(sessionId)}/messages`;
      return (await post<SendMessageResponse>(path, { text })).delivery;
    },
    async interrupt(sessionId, deliveryId) {
      const path = `${sessionUrl(sessionId)}/interrupt`;
      return (await post<InterruptResponse>(path, { deliveryId })).delivery;
    },
    async nudge(epicId, nodeId, request) {
      return (await post<NudgeResponse>(`${nodeUrl(epicId, nodeId)}/nudge`, request)).message;
    },
  };
}

export const sessionApi = createSessionApi();

const nodeUrl = (epicId: string, nodeId: string) =>
  `/api/epics/${encodeURIComponent(epicId)}/nodes/${encodeURIComponent(nodeId)}`;
const sessionUrl = (sessionId: string) => `/api/sessions/${encodeURIComponent(sessionId)}`;

async function errorMessage(response: Response): Promise<string> {
  const body: unknown = await response.json().catch(() => null);
  const message = isRecord(body) ? body.error : undefined;
  return typeof message === "string" ? message : `Kaiba answered with status ${response.status}`;
}

export type SessionStreamStatus = "connecting" | "live" | "lost";

export interface SessionStreamOptions {
  onEntries(update: SessionStreamEvents["session.entries"]): void;
  onState(state: SessionState): void;
  /** Only called with changes. A stream starts as `connecting`. */
  onStatus(status: SessionStreamStatus): void;
  /** A 404, or a stream that ended before its first entries: list the node again. */
  onMissing(): void;
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
  /** The first delay before a new attempt. It doubles up to 30 times itself. */
  retryMs?: number;
  /** After this long without a byte, the connection counts as dead. */
  silenceMs?: number;
}

/**
 * Follows one session until the returned function is called. The server answers 200 before it reads
 * the session and has no event IDs, so only the first entries prove that the stream works.
 */
export function openSessionStream(id: string, options: SessionStreamOptions): () => void {
  const { retryMs = 1_000, silenceMs = 3 * STREAM_HEARTBEAT_MS } = options;
  const fetcher = options.fetch ?? ((url, init) => fetch(url, init));
  const stopped = new AbortController();
  let status: SessionStreamStatus = "connecting";

  const report = (next: SessionStreamStatus) => {
    if (next === status || stopped.signal.aborted) return;
    status = next;
    options.onStatus(next);
  };

  async function connect(): Promise<void> {
    const connection = new AbortController();
    const signal = AbortSignal.any([stopped.signal, connection.signal]);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const heard = () => {
      clearTimeout(timer);
      timer = setTimeout(() => connection.abort(new Error("The stream went silent")), silenceMs);
    };
    heard();
    try {
      const response = await fetcher(`${sessionUrl(id)}/stream`, {
        headers: { Accept: "text/event-stream" },
        cache: "no-store",
        signal,
      });
      const isStream = response.headers.get("Content-Type")?.startsWith("text/event-stream");
      if (!response.ok || !isStream || !response.body) {
        await response.body?.cancel();
        if (response.status === 404 && !signal.aborted) options.onMissing();
        return;
      }
      let hasEntries = false;
      const parse = createSseParser();
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      for (;;) {
        const { done, value } = await reader.read();
        // Closed by its owner, or silent for too long. Neither says that the session is gone.
        if (signal.aborted) return;
        if (done) {
          if (!hasEntries) options.onMissing();
          return;
        }
        heard();
        for (const { event, data } of parse(value)) {
          // A listener may have closed the stream.
          if (signal.aborted) return;
          if (event === "session.entries") {
            const update = parseJson<SessionStreamEvents["session.entries"]>(data);
            if (!update) continue;
            hasEntries = true;
            options.onEntries(update);
            report("live");
          } else if (event === "session.state") {
            const state = parseJson<SessionState>(data);
            if (state) options.onState(state);
          }
        }
      }
    } finally {
      clearTimeout(timer);
      connection.abort();
    }
  }

  async function run(): Promise<void> {
    let delay = retryMs;
    while (!stopped.signal.aborted) {
      const start = Date.now();
      try {
        await connect();
      } catch {
        // Every failure has the same answer: try again. The status tells the user.
      }
      // Only a connection that lasted proves that the server is well.
      if (Date.now() - start > retryMs * 10) delay = retryMs;
      report("lost");
      // Spread out, so that many open tabs do not all return in the same instant.
      await sleep(delay * (0.75 + Math.random() / 2), stopped.signal);
      delay = Math.min(delay * 2, retryMs * 30);
    }
  }

  void run();
  return () => stopped.abort();
}

function parseJson<T>(data: string): T | undefined {
  try {
    return JSON.parse(data) as T;
  } catch {
    return undefined;
  }
}

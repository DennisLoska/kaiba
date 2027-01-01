import type { Database } from "bun:sqlite";
import { dirname, join } from "node:path";
import type { AutopilotFallback } from "../../src/shared/autopilot.ts";
import type { SessionProvider } from "../../src/shared/sessions.ts";
import type { NodeThread } from "../../src/shared/truth.ts";
import { T3_DATABASE } from "../config.ts";
import { asRecord, asString, parseRecord, SendError } from "../sessions/adapter.ts";
import { readDatabase } from "../sessions/database.ts";
import { type Env, findCommand, type RunCli } from "../sessions/processes.ts";
import { resume } from "../sessions/resume.ts";
import type { SessionService } from "../sessions/service.ts";
import { readThreads } from "../sessions/t3-read-process.ts";
import { toThread } from "../truth/status.ts";

export type Capability = "send" | "answer" | "resume" | "switchModel";

/** One that was looked at before, and has to be as it was. */
export interface Expected {
  readonly id: string;
  /** As it was seen. Null for a session, as only its provider knows more about it. */
  readonly thread: NodeThread | null;
  /** The coordinator can do something else meanwhile. It only has to be able to take a message. */
  readonly isHelper: boolean;
}

/**
 * A program that runs agents. Every `id` of an agent is from Kaiba and never from a text. A method that is
 * not in `capabilities` rejects.
 */
export interface HostAdapter {
  readonly id: SessionProvider;
  readonly capabilities: ReadonlySet<Capability>;
  /** Why no message gets to an agent, as long as nobody changes that. Null when one does. */
  unreachable(id: string): Promise<string | null>;
  /**
   * Reads the agents again, right before something is sent. Null when all are as expected, and otherwise
   * what is different. Rejects when they cannot be read.
   */
  check(agents: readonly Expected[]): Promise<string | null>;
  /** Resolves when the agent has the message. */
  send(id: string, text: string, signal: AbortSignal): Promise<void>;
  /** As `send`, for an agent that waits for an answer. */
  answer(id: string, text: string, signal: AbortSignal): Promise<void>;
  /** As `send`, for an agent whose run has ended. */
  resume(id: string, text: string, signal: AbortSignal): Promise<void>;
  /** Its next turn runs with that model. It does not start one. */
  switchModel(id: string, to: AutopilotFallback, signal: AbortSignal): Promise<void>;
  /** What it runs with now, or null when that is unknown. */
  modelOf(id: string): Promise<AutopilotFallback | null>;
}

/** What makes the thread the same as before, also the words of its question. */
export const stateKey = ({ state, since, question }: NodeThread): string => JSON.stringify([state, since, question]);

/** An ID that can never be an option of a program. That of a delegated task is long, and has `%3A` in it. */
const THREAD_ID = /^[A-Za-z0-9][\w:.@/+=%-]{0,499}$/;
export const isThreadId = (id: string | null): id is string => id !== null && THREAD_ID.test(id);

export interface T3HostOptions {
  readonly userdataDir: string;
  readonly env: Env;
  readonly run: RunCli;
  readonly now: () => number;
}

/** T3 Code, through its CLI. Each message goes to stdin. */
export function createT3Host({ userdataDir, env, run, now }: T3HostOptions): HostAdapter {
  const path = join(userdataDir, T3_DATABASE);
  const call = (args: readonly string[], signal: AbortSignal, input?: string) =>
    resume(run, { command: "t3", args, cwd: userdataDir, env, input, signal });
  const base = ["--base-dir", dirname(userdataDir)];
  const send = (id: string, text: string, signal: AbortSignal) => {
    if (!isThreadId(id)) return Promise.reject(new SendError("The thread has an ID that Kaiba does not use"));
    return call(["thread", "send", ...base, id, "-"], signal, text);
  };
  return {
    id: "t3code",
    capabilities: new Set(["send", "answer", "resume", "switchModel"]),
    unreachable: async () => (findCommand("t3", env) ? null : "`t3` is not on the PATH of Kaiba"),
    async check(agents) {
      // Not through the reader of the others: they share a reading for some seconds, its process takes
      // seconds to start on a busy host, and a question can be new by then. Nothing changes after now, so
      // this reads only these threads, which takes some milliseconds.
      let problem: unknown = new Error("There is no database");
      const ids = agents.map(({ id }) => id);
      const threads = await readDatabase(
        path,
        userdataDir,
        (db) => [...readThreads(db, new Date(now()).toISOString(), ids)],
        (error) => {
          problem = error;
        },
      );
      if (!threads) throw problem;
      for (const { id, thread, isHelper } of agents) {
        const found = threads.find((candidate) => candidate.id === id);
        if (!found) return "The thread no longer exists";
        const { shown } = toThread(found, "", "event");
        if (isHelper ? shown.state === "asking" || shown.state === "limited" : !thread || stateKey(shown) !== stateKey(thread)) {
          return "The thread has changed";
        }
      }
      return null;
    },
    send,
    // The CLI gives a message to a thread with an open question as its answer.
    answer: send,
    resume: send,
    async switchModel(id, { provider, model }, signal) {
      if (!isThreadId(id)) throw new SendError("The thread has an ID that Kaiba does not use");
      await call(["thread", "configure", ...base, "--provider", provider, "--model", model, id], signal);
    },
    async modelOf(id) {
      const json = await readDatabase(path, userdataDir, (db: Database) =>
        db
          .query<{ model: string | null }, [string]>(
            `SELECT json_extract(payload_json, '$.modelSelection') AS model
             FROM orchestration_v2_projection_threads WHERE thread_id = ?`,
          )
          .get(id)?.model ?? null,
      );
      const selection = asRecord(json === null ? null : parseRecord(json));
      const [provider, model] = [asString(selection?.instanceId), asString(selection?.model)];
      return provider && model ? { provider, model } : null;
    },
  };
}

/** How long a message may wait in the queue. It was free to take it a moment ago. */
const MAX_QUEUED_MS = 30_000;
/** A turn that runs for so long has taken the message. Its end can be hours away. */
const TAKEN_MS = 20_000;

export type Sessions = Pick<SessionService, "strongMatches" | "state" | "send" | "interrupt">;

/** The sessions of the other providers, which Kaiba resumes. Their IDs are those of `SessionService`. */
export function createSessionHost(
  id: SessionProvider,
  sessions: Sessions,
  waits: { readonly queuedMs?: number; readonly takenMs?: number } = {},
): HostAdapter {
  const { queuedMs = MAX_QUEUED_MS, takenMs = TAKEN_MS } = waits;
  const never = () => Promise.reject(new SendError("Kaiba cannot do this with a session of this program"));
  const send = (session: string, text: string, signal: AbortSignal) =>
    new Promise<void>((resolve, reject) => {
      let isOver = false;
      let isSending = false;
      let taken: ReturnType<typeof setTimeout> | undefined;
      const finish = (error: string | null) => {
        if (isOver) return;
        isOver = true;
        clearTimeout(queued);
        clearTimeout(taken);
        if (error === null) resolve();
        else reject(new SendError(error));
      };
      const queued = setTimeout(() => {
        if (isSending) return;
        // Now or never: everything that was checked before gets old.
        if (delivery) sessions.interrupt(session, delivery.id);
        finish("The session was busy");
      }, queuedMs);
      const delivery = sessions.send(session, text, {
        isWanted: () => !isOver && !signal.aborted,
        onChange: ({ status, error }) => {
          isSending = status === "sending";
          clearTimeout(taken);
          if (isSending) taken = setTimeout(() => finish(null), takenMs);
          if (status === "delivered") finish(null);
          if (status === "failed") finish(error ?? "Sending failed");
          if (status === "stopped") finish("The message was withdrawn");
        },
      });
      if (!delivery) finish("The session takes no more messages now");
    });
  const unreachable = async (session: string): Promise<string | null> => {
    const state = await sessions.state(session);
    if (!state) return "The session no longer exists";
    if (state.sendMode === "unsupported") return state.sendReason ?? "The session takes no messages";
    return state.sendMode === "when-idle" && state.held !== false ? "Another program has the session" : null;
  };
  return {
    id,
    capabilities: new Set(["send", "resume"]),
    unreachable,
    async check(agents) {
      for (const agent of agents) {
        const reason = await unreachable(agent.id);
        if (reason !== null) return reason;
      }
      return null;
    },
    send,
    resume: send,
    answer: never,
    switchModel: never,
    modelOf: async () => null,
  };
}

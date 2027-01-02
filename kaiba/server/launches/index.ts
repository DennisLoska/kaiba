import { readFile } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { withOrigin } from "../../src/shared/origin.ts";
import { DRAFT_ID_PATTERN, type EpicLaunch, PROJECT_ID_PATTERN } from "../../src/shared/projects.ts";
import { isThreadId } from "../autopilot/hosts.ts";
import type { KaibaDb, StoredLaunch } from "../db.ts";
import type { Projects } from "../projects/index.ts";
import { parseRecord, SendError } from "../sessions/adapter.ts";
import { type Env, ExitError, findCommand, type RunCli, runCli } from "../sessions/processes.ts";
import { redactSecrets } from "../sessions/redact.ts";
import { threadIdOf } from "../truth/links.ts";
import { checkEpicName, checkInstructions } from "./check.ts";

/** `t3 thread start` answers after seconds, and then has its thread. */
const START_TIMEOUT_MS = 120_000;
const MAX_STARTING = 3;
const MAX_OUTPUT_CHARS = 64 * 1024;
const MAX_ERROR_CHARS = 400;
const ENVIRONMENT = /^[\w-]{1,64}$/;

/**
 * What `t3` says on stderr when it ends before it asks for a thread, and what a shell says with 126 and 127
 * when it cannot run `t3` at all. After anything else, there can be a thread.
 */
const BEFORE_LAUNCH = /No running T3 Code server uses |No T3 Code project matches |has no t3_(?:project_list|thread_launch) tool/;
const NOT_RUN = [126, 127];

const startedNothing = (error: unknown): boolean =>
  error instanceof ExitError && error.code !== null && (NOT_RUN.includes(error.code) || BEFORE_LAUNCH.test(error.message));

const NO_T3 = "Kaiba does not read T3 Code here. Set KAIBA_T3_SESSIONS";
const MAYBE_STARTED = "Look in T3 Code before you start it again.";
const NOT_SEEN = `Kaiba stopped before T3 Code answered, so there can be a thread. ${MAYBE_STARTED}`;
const NO_THREAD = `T3 Code did not name the thread that it started. ${MAYBE_STARTED}`;

/** Runs `t3` with these arguments and gives what it wrote to stdout. Tests replace it. */
export type RunT3 = (call: {
  readonly args: readonly string[];
  readonly input: string;
  readonly cwd: string;
  readonly signal: AbortSignal;
}) => Promise<string>;

export function createT3Runner(env: Env, run: RunCli = runCli): RunT3 {
  return async ({ args, input, cwd, signal }) => {
    const command = findCommand("t3", env);
    // A relative folder on the PATH would be one of the data of T3 Code.
    if (!command || !isAbsolute(command)) throw new ExitError(127, "`t3` is not on the PATH of Kaiba");
    let out = "";
    const output = (chunk: string) => {
      out = (out + chunk).slice(-MAX_OUTPUT_CHARS);
    };
    await run({ command, args, cwd, env, input, signal, output });
    return out;
  };
}

export type LaunchAnswer =
  | { readonly status: 200 | 202; readonly launch: EpicLaunch }
  | { readonly status: 400 | 404 | 409 | 429 | 503; readonly error: string };

export interface Launches {
  /** Starts the thread of the draft in `body`, an `EpicLaunchRequest`, once. */
  start(body: unknown): Promise<LaunchAnswer>;
  /** Those that are no epic yet, the oldest first. */
  list(): EpicLaunch[];
  get(draftId: string): EpicLaunch | null;
  /** Forgets one. Its thread stays. */
  dismiss(draftId: string): 204 | 404 | 409;
  /** Gives each launch whose epic has appeared its ID, so a later orchestrator does not hide it. */
  match(): void;
  /** Ends the starts that go on. */
  stop(): Promise<void>;
}

export interface LaunchesOptions {
  readonly db: Pick<KaibaDb, "getLaunch" | "listLaunches" | "saveLaunch" | "deleteLaunch" | "orchestratorUrls">;
  readonly projects: Pick<Projects, "find">;
  readonly userdataDir: string | null;
  readonly env: Env;
  readonly run?: RunT3;
  readonly now?: () => number;
}

interface Request {
  readonly draftId: string;
  readonly projectId: string;
  readonly name: string;
  readonly instructions: string;
  readonly origin: "user" | "assistant";
}

/** The epics that were started from Kaiba, each one as one thread of T3 Code. */
export function createLaunches(options: LaunchesOptions): Launches {
  const { db, projects, userdataDir, env, now = Date.now } = options;
  const run = options.run ?? createT3Runner(env);
  const stop = new AbortController();
  /** By draft, so a second click waits for the first one and starts nothing. */
  const inFlight = new Map<string, Promise<LaunchAnswer>>();

  // Nobody waits any more for those that an earlier Kaiba started, and their threads can be there.
  for (const record of db.listLaunches()) {
    if (record.thread_id === null && record.error === null) db.saveLaunch({ ...record, error: NOT_SEEN, retryable: false });
  }

  const match = (): void => {
    const open = db.listLaunches().filter(({ thread_id, epic_id }) => thread_id !== null && epic_id === null);
    if (open.length === 0) return;
    const epics = new Map<string, string>();
    for (const { epic_id, url } of db.orchestratorUrls()) {
      const thread = threadIdOf(url);
      if (thread !== null && !epics.has(thread)) epics.set(thread, epic_id);
    }
    for (const record of open) {
      const epicId = epics.get(record.thread_id ?? "");
      if (epicId !== undefined) db.saveLaunch({ ...record, epic_id: epicId });
    }
  };

  const get = (draftId: string): EpicLaunch | null => {
    match();
    const record = db.getLaunch(draftId);
    return record && toLaunch(record);
  };

  const threadUrl = async (userdata: string, threadId: string): Promise<string> => {
    const named = (await readFile(join(userdata, "environment-id"), "utf8").catch(() => "")).trim();
    return `t3-thread://v2/${ENVIRONMENT.test(named) ? named : "local"}/${encodeURIComponent(threadId)}`;
  };

  const startThread = async (userdata: string, record: StoredLaunch, { instructions, origin }: Request): Promise<StoredLaunch> => {
    const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(START_TIMEOUT_MS)]);
    // The project ID has no dot or slash, and starts with no dash.
    const args = ["thread", "start", record.project_id, "-", "--title", `orchestrator: ${record.name}`, "--json"];
    const input = withOrigin(
      origin,
      `Use the kaiba skill to orchestrate an epic.\n\nEpic name: ${record.name}\n\nInstructions:\n${instructions}`,
    );
    try {
      const out = await Promise.race([
        run({ args: [...args, "--base-dir", dirname(userdata)], input, cwd: userdata, signal }),
        failOn(signal),
      ]);
      const threadId = readThreadId(out);
      if (threadId === null) return { ...record, error: NO_THREAD };
      return { ...record, thread_id: threadId, thread_url: await threadUrl(userdata, threadId) };
    } catch (error) {
      if (!(error instanceof SendError)) console.error("kaiba: a thread of an epic did not start:", error);
      const isSure = !signal.aborted && startedNothing(error);
      const said = error instanceof SendError ? error.message : "Starting the thread failed";
      const why = redactSecrets(said).slice(0, MAX_ERROR_CHARS);
      return { ...record, error: isSure ? why : `${why} ${MAYBE_STARTED}`, retryable: isSure };
    }
  };

  const begin = async (userdata: string, request: Request): Promise<LaunchAnswer> => {
    const { draftId, projectId, name } = request;
    let project: Awaited<ReturnType<Projects["find"]>>;
    try {
      project = await projects.find(projectId);
    } catch (error) {
      console.error("kaiba: the projects of T3 Code could not be read:", error);
      return { status: 503, error: "Kaiba cannot read the projects of T3 Code" };
    }
    if (!project) return { status: 404, error: "T3 Code has no such project" };
    if (stop.signal.aborted) return { status: 503, error: "Kaiba is stopping" };
    const record: StoredLaunch = {
      draft_id: draftId,
      project_id: project.id,
      name,
      created_at: new Date(now()).toISOString(),
      thread_id: null,
      thread_url: null,
      epic_id: null,
      error: null,
      retryable: false,
    };
    // Before the start, so one that Kaiba does not see end is never started again.
    db.saveLaunch(record);
    db.saveLaunch(await startThread(userdata, record, request));
    const launch = get(draftId);
    return launch ? { status: 202, launch } : { status: 404, error: "The launch was removed" };
  };

  return {
    start(body) {
      const request = readRequest(body);
      if ("error" in request) return Promise.resolve({ status: 400, error: request.error });
      if (userdataDir === null) return Promise.resolve({ status: 503, error: NO_T3 });
      const { draftId } = request;
      // Nothing waits between these checks and the entry in `inFlight`.
      const going = inFlight.get(draftId);
      if (going) return going;
      const known = get(draftId);
      if (known && !known.retryable) {
        if (known.state !== "failed") {
          return Promise.resolve({ status: known.state === "created" ? 200 : 202, launch: known });
        }
        return Promise.resolve({ status: 409, error: `${known.error} Dismiss this launch before you start it again.` });
      }
      if (inFlight.size >= MAX_STARTING) {
        return Promise.resolve({ status: 429, error: "Kaiba already starts several epics. Try again in a moment" });
      }
      const started = begin(userdataDir, request).finally(() => inFlight.delete(draftId));
      inFlight.set(draftId, started);
      return started;
    },
    list() {
      match();
      return db
        .listLaunches()
        .filter(({ epic_id }) => epic_id === null)
        .map(toLaunch);
    },
    get,
    dismiss(draftId) {
      if (inFlight.has(draftId)) return 409;
      return db.deleteLaunch(draftId) ? 204 : 404;
    },
    match,
    async stop() {
      stop.abort();
      await Promise.allSettled(inFlight.values());
    },
  };
}

const toLaunch = ({ retryable, ...record }: StoredLaunch): EpicLaunch => ({
  ...record,
  state: record.epic_id !== null ? "created" : record.error !== null ? "failed" : "starting",
  retryable,
});

function readRequest(body: unknown): Request | { readonly error: string } {
  const { draft_id, project_id, name, instructions, drafted_by_assistant = false } = (body ?? {}) as Record<string, unknown>;
  if (typeof draft_id !== "string" || !DRAFT_ID_PATTERN.test(draft_id)) {
    return { error: "draft_id must be an ID of 8 to 64 letters, digits, _ or -" };
  }
  if (typeof project_id !== "string" || !PROJECT_ID_PATTERN.test(project_id)) return { error: "project_id must be the ID of a project" };
  const title = checkEpicName(name);
  if (!title.ok) return { error: title.error };
  const text = checkInstructions(instructions);
  if (!text.ok) return { error: text.error };
  if (typeof drafted_by_assistant !== "boolean") return { error: "drafted_by_assistant must be a boolean" };
  const origin = drafted_by_assistant ? "assistant" : "user";
  return { draftId: draft_id, projectId: project_id, name: title.value, instructions: text.value, origin };
}

/** From the JSON of `t3 thread start --json`. */
function readThreadId(out: string): string | null {
  const text = out.trim();
  const id = (parseRecord(text) ?? parseRecord(text.split("\n").at(-1) ?? ""))?.threadId;
  return typeof id === "string" && isThreadId(id) ? id : null;
}

const failOn = (signal: AbortSignal): Promise<never> =>
  new Promise((_, reject) => {
    const fail = () => reject(new SendError("Starting the thread was stopped or took too long"));
    if (signal.aborted) fail();
    else signal.addEventListener("abort", fail, { once: true });
  });

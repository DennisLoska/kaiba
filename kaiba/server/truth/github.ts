import { execFile } from "node:child_process";
import { normalizeIsoTimestamp } from "../fs-util.ts";
import { asRecord } from "../sessions/adapter.ts";
import { type Env, findCommand } from "../sessions/processes.ts";
import { type PrName, type SeenPr, toChecks, toPrState } from "./pr.ts";

/** Between two requests about one repo. */
const INTERVAL_MS = 60_000;
/** It doubles with each error in a row, up to this. */
const MAX_BACKOFF_MS = 30 * 60_000;
const TIMEOUT_MS = 20_000;
/** GitHub limits the size of a query. */
const MAX_ITEMS = 200;

export interface SeenIssue {
  /** Closed as completed, and not as something that nobody will do. */
  readonly isCompleted: boolean;
  readonly closedAt: string | null;
}

/** Runs `gh` with these arguments and gives its output, also when it ends with an error. */
export type RunGh = (args: readonly string[], signal: AbortSignal) => Promise<string>;

/** The numbers of a repo that somebody wants to know about. */
export interface RepoQuestion {
  readonly prs: Set<number>;
  readonly issues: Set<number>;
}

interface RepoMemory {
  prs: ReadonlyMap<number, SeenPr>;
  issues: ReadonlyMap<number, SeenIssue>;
  /** When it last answered. */
  at: number | null;
  nextAt: number;
  errors: number;
}

export interface GitHubOptions {
  readonly env: Env;
  readonly now: () => number;
  /** How long an answer counts while GitHub gives no other. */
  readonly keepMs: number;
  readonly run?: RunGh;
}

/** What GitHub says about pull requests and issues, through the login of `gh`. */
export class GitHub {
  readonly #options: GitHubOptions;
  readonly #run: RunGh;
  readonly #repos = new Map<string, RepoMemory>();

  constructor(options: GitHubOptions) {
    this.#options = options;
    this.#run = options.run ?? runGh(options.env);
  }

  /** Asks about each repo that is due. What fails is in `isUnread`. */
  async refresh(questions: ReadonlyMap<string, RepoQuestion>, signal: AbortSignal): Promise<void> {
    await Promise.all([...questions].map(([repo, question]) => this.#ask(repo, question, signal)));
  }

  pr({ repo, number }: PrName): SeenPr | null {
    return this.#answer(repo)?.prs.get(number) ?? null;
  }

  issue(repo: string, number: number): SeenIssue | null {
    return this.#answer(repo)?.issues.get(number) ?? null;
  }

  isUnread(repo: string): boolean {
    return (this.#repos.get(repo)?.errors ?? 0) > 0;
  }

  /** When it last answered about one of these repos. */
  readAt(repos: Iterable<string>): number | null {
    const times = [...repos].flatMap((repo) => this.#repos.get(repo)?.at ?? []);
    return times.length > 0 ? Math.max(...times) : null;
  }

  #answer(repo: string): RepoMemory | null {
    const known = this.#repos.get(repo);
    return known && known.at !== null && this.#options.now() - known.at <= this.#options.keepMs ? known : null;
  }

  async #ask(repo: string, { prs, issues }: RepoQuestion, signal: AbortSignal): Promise<void> {
    const now = this.#options.now();
    const known = this.#repos.get(repo) ?? { prs: new Map(), issues: new Map(), at: null, nextAt: 0, errors: 0 };
    this.#repos.set(repo, known);
    if (now < known.nextAt || prs.size + issues.size === 0) return;
    known.nextAt = now + INTERVAL_MS;
    try {
      const output = await this.#run(toArgs(repo, [...prs], [...issues]), signal);
      const answer = parseAnswer(output, new Date(now).toISOString());
      if (!answer) throw new Error("GitHub gave no answer about this repo");
      Object.assign(known, { ...answer, at: now, errors: 0 });
    } catch (error) {
      if (signal.aborted) return;
      known.errors += 1;
      known.nextAt = now + Math.min(INTERVAL_MS * 2 ** known.errors, MAX_BACKOFF_MS);
      if (known.errors === 1) console.error(`kaiba: cannot ask GitHub about ${repo}:`, messageOf(error));
    }
  }
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message.split("\n")[0] : error);

function toArgs(repo: string, prs: readonly number[], issues: readonly number[]): string[] {
  const [owner = "", name = ""] = repo.split("/");
  const fields = [
    ...prs.map(
      (number) =>
        `p${number}: pullRequest(number: ${number}) { state mergedAt commits(last: 1) { nodes { commit { statusCheckRollup { state } } } } }`,
    ),
    ...issues.map((number) => `i${number}: issue(number: ${number}) { state stateReason closedAt }`),
  ].slice(0, MAX_ITEMS);
  const query = `query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { ${fields.join(" ")} } }`;
  return ["api", "graphql", "-f", `owner=${owner}`, "-f", `name=${name}`, "-f", `query=${query}`];
}

/** Null without an answer about the repo. A number that GitHub does not know is only missing. */
function parseAnswer(output: string, syncedAt: string): Pick<RepoMemory, "prs" | "issues"> | null {
  const repository = asRecord(asRecord(asRecord(JSON.parse(output))?.data)?.repository);
  if (!repository) return null;
  const prs = new Map<number, SeenPr>();
  const issues = new Map<number, SeenIssue>();
  for (const [name, value] of Object.entries(repository)) {
    const fields = asRecord(value);
    const number = Number(name.slice(1));
    if (!fields) continue;
    if (name.startsWith("i")) {
      const isCompleted = fields.state === "CLOSED" && fields.stateReason === "COMPLETED";
      issues.set(number, { isCompleted, closedAt: normalizeIsoTimestamp(fields.closedAt) });
      continue;
    }
    const state = toPrState(fields.state);
    if (!state) continue;
    const nodes = asRecord(fields.commits)?.nodes;
    const commit = asRecord(asRecord(Array.isArray(nodes) ? nodes[0] : null)?.commit);
    const checks = toChecks(asRecord(commit?.statusCheckRollup)?.state);
    prs.set(number, { state, checks, mergedAt: normalizeIsoTimestamp(fields.mergedAt), syncedAt });
  }
  return { prs, issues };
}

/** `gh` ends with an error when one number is unknown, and still prints the others. */
const runGh =
  (env: Env): RunGh =>
  (args, signal) =>
    new Promise((resolve, reject) => {
      const command = findCommand("gh", env);
      if (!command) return reject(new Error("`gh` is not on the PATH of Kaiba"));
      const options = { env: { ...env } as NodeJS.ProcessEnv, shell: false, timeout: TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024, signal };
      execFile(command, [...args], options, (error, stdout) => {
        if (stdout.trim().startsWith("{")) resolve(stdout);
        else reject(error ?? new Error("`gh` printed nothing"));
      });
    });

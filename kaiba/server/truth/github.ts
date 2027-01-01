import { execFile } from "node:child_process";
import { normalizeIsoTimestamp } from "../fs-util.ts";
import { asRecord, parseRecord } from "../sessions/adapter.ts";
import { type Env, findCommand } from "../sessions/processes.ts";
import { type PrName, type SeenPr, toChecks, toPrState } from "./pr.ts";

/** Between two requests about one repo. With the time until somebody looks again, an answer is at most a minute old. */
const INTERVAL_MS = 45_000;
/** It doubles with each answer in a row that the limit of GitHub is used up, up to this. */
const MAX_BACKOFF_MS = 15 * 60_000;
const LIMITED = /rate.?limit/i;
const TIMEOUT_MS = 20_000;
/** GitHub limits the size of a query, so more than that are several ones. */
const MAX_ITEMS = 100;

export interface SeenIssue {
  readonly isClosed: boolean;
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

interface RepoAnswer {
  readonly prs: ReadonlyMap<number, SeenPr>;
  readonly issues: ReadonlyMap<number, SeenIssue>;
  /** The pull requests that it was asked about. One that is not in `prs` does not exist. */
  readonly asked: ReadonlySet<number>;
  /** When it was asked. */
  readonly at: number;
}

interface RepoMemory {
  answer: RepoAnswer | null;
  nextAt: number;
  /** In a row. */
  errors: number;
  limits: number;
}

/** Keeps the last answer about each repo over a restart. */
export interface AnswerStore {
  githubAnswers(): { repo: string; answer: string }[];
  saveGithubAnswer(repo: string, answer: string): void;
}

export interface GitHubOptions {
  readonly env: Env;
  readonly now: () => number;
  readonly store?: AnswerStore;
  readonly run?: RunGh;
}

/**
 * What GitHub says about pull requests and issues, through the login of `gh`. Its last answer counts until there
 * is another one, however old it is: `readAt` and `isUnread` say so, and the event log is older still.
 */
export class GitHub {
  readonly #options: GitHubOptions;
  readonly #run: RunGh;
  readonly #repos = new Map<string, RepoMemory>();

  constructor(options: GitHubOptions) {
    this.#options = options;
    this.#run = options.run ?? runGh(options.env);
    for (const { repo, answer } of options.store?.githubAnswers() ?? []) {
      const known = fromText(answer);
      if (known) this.#repos.set(repo, { answer: known, nextAt: 0, errors: 0, limits: 0 });
    }
  }

  /**
   * Asks about each repo that is due, or about all with `isForced`. What fails is in `isUnread`. Says whether
   * any was asked about.
   */
  async refresh(questions: ReadonlyMap<string, RepoQuestion>, signal: AbortSignal, isForced = false): Promise<boolean> {
    const asked = await Promise.all([...questions].map(([repo, question]) => this.#ask(repo, question, signal, isForced)));
    return asked.includes(true);
  }

  pr({ repo, number }: PrName): SeenPr | null {
    return this.#repos.get(repo)?.answer?.prs.get(number) ?? null;
  }

  /** Whether it has said that there is no such pull request. */
  isMissing({ repo, number }: PrName): boolean {
    const answer = this.#repos.get(repo)?.answer;
    return answer != null && answer.asked.has(number) && !answer.prs.has(number);
  }

  issue(repo: string, number: number): SeenIssue | null {
    return this.#repos.get(repo)?.answer?.issues.get(number) ?? null;
  }

  isUnread(repo: string): boolean {
    return (this.#repos.get(repo)?.errors ?? 0) > 0;
  }

  /** How old the oldest answer about these repos is. Those without any are in `isUnread`. */
  readAt(repos: Iterable<string>): number | null {
    const times = [...repos].flatMap((repo) => this.#repos.get(repo)?.answer?.at ?? []);
    return times.length > 0 ? Math.min(...times) : null;
  }

  async #ask(repo: string, question: RepoQuestion, signal: AbortSignal, isForced: boolean): Promise<boolean> {
    const now = this.#options.now();
    const known = this.#repos.get(repo) ?? { answer: null, nextAt: 0, errors: 0, limits: 0 };
    this.#repos.set(repo, known);
    if ((now < known.nextAt && !isForced) || question.prs.size + question.issues.size === 0) return false;
    known.nextAt = now + INTERVAL_MS;
    try {
      const queries = toQueries(repo, question);
      const outputs = await Promise.all(queries.map((args) => this.#run(args, signal)));
      const parts = outputs.map((output) => parseAnswer(output, new Date(now).toISOString()));
      // A forced one can have overtaken this one.
      if (known.answer && known.answer.at > now) return true;
      // GitHub can leave out a number for a moment, and what it said before is still the best answer.
      const answer: RepoAnswer = {
        prs: new Map([...keptOf(known.answer?.prs, question.prs), ...parts.flatMap(({ prs }) => [...prs])]),
        issues: new Map([...keptOf(known.answer?.issues, question.issues), ...parts.flatMap(({ issues }) => [...issues])]),
        asked: question.prs,
        at: now,
      };
      Object.assign(known, { answer, errors: 0, limits: 0 });
      this.#save(repo, answer);
    } catch (error) {
      if (signal.aborted) return true;
      known.errors += 1;
      // Everything else can be over at once, and nobody should see an old answer then.
      known.limits = LIMITED.test(String(error)) ? known.limits + 1 : 0;
      known.nextAt = now + Math.min(INTERVAL_MS * 2 ** known.limits, MAX_BACKOFF_MS);
      if (known.errors === 1) console.error(`kaiba: cannot ask GitHub about ${repo}:`, messageOf(error));
    }
    return true;
  }

  #save(repo: string, answer: RepoAnswer): void {
    try {
      this.#options.store?.saveGithubAnswer(repo, toText(answer));
    } catch (error) {
      console.error(`kaiba: cannot keep the answer of GitHub about ${repo}:`, error);
    }
  }
}

const keptOf = <T>(known: ReadonlyMap<number, T> | undefined, asked: ReadonlySet<number>): [number, T][] =>
  [...(known ?? [])].filter(([number]) => asked.has(number));

const toText = ({ prs, issues, asked, at }: RepoAnswer): string =>
  JSON.stringify({ v: 1, prs: [...prs], issues: [...issues], asked: [...asked], at });

/** Only this file writes them. One of another version is of no use. */
function fromText(text: string): RepoAnswer | null {
  const { v, prs, issues, asked, at } = parseRecord(text) ?? {};
  if (v !== 1 || typeof at !== "number") return null;
  return {
    prs: new Map(prs as [number, SeenPr][]),
    issues: new Map(issues as [number, SeenIssue][]),
    asked: new Set(asked as number[]),
    at,
  };
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message.split("\n")[0] : error);

function toQueries(repo: string, { prs, issues }: RepoQuestion): string[][] {
  const [owner = "", name = ""] = repo.split("/");
  const fields = [
    ...[...prs].map(
      (number) =>
        `p${number}: pullRequest(number: ${number}) { state mergedAt commits(last: 1) { nodes { commit { statusCheckRollup { state } } } } }`,
    ),
    ...[...issues].map((number) => `i${number}: issue(number: ${number}) { state stateReason closedAt }`),
  ];
  return Array.from({ length: Math.ceil(fields.length / MAX_ITEMS) }, (_, index) => {
    const some = fields.slice(index * MAX_ITEMS, (index + 1) * MAX_ITEMS).join(" ");
    const query = `query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { ${some} } }`;
    return ["api", "graphql", "-f", `owner=${owner}`, "-f", `name=${name}`, "-f", `query=${query}`];
  });
}

/** Throws without an answer about the repo. A number that GitHub does not know is only missing. */
function parseAnswer(output: string, syncedAt: string): Pick<RepoAnswer, "prs" | "issues"> {
  const response = asRecord(JSON.parse(output));
  const repository = asRecord(asRecord(response?.data)?.repository);
  if (!repository) {
    const isLimited = LIMITED.test(JSON.stringify([response?.errors, response?.message]));
    throw new Error(isLimited ? "The rate limit of GitHub is used up" : "GitHub gave no answer about this repo");
  }
  const prs = new Map<number, SeenPr>();
  const issues = new Map<number, SeenIssue>();
  for (const [name, value] of Object.entries(repository)) {
    const fields = asRecord(value);
    const number = Number(name.slice(1));
    if (!fields) continue;
    if (name.startsWith("i")) {
      const isClosed = fields.state === "CLOSED";
      const isCompleted = isClosed && fields.stateReason === "COMPLETED";
      issues.set(number, { isClosed, isCompleted, closedAt: normalizeIsoTimestamp(fields.closedAt) });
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

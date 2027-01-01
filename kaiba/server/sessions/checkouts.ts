import { execFile } from "node:child_process";
import { dirname, basename } from "node:path";
import type { Env } from "./processes.ts";

const GIT_TIMEOUT_MS = 3_000;
const SHARED_BRANCHES: ReadonlySet<string> = new Set(["main", "master", "develop", "HEAD"]);

export interface NodeCheckouts {
  readonly worktrees: readonly string[];
  readonly branches: readonly string[];
  readonly checkouts: readonly string[];
  /** Why Git gave no answer. Then, some can be missing. */
  readonly error?: unknown;
}

const NONE: NodeCheckouts = { worktrees: [], branches: [], checkouts: [] };

/** Whether a branch can belong to one node. Many sessions of a repo share the others. */
export function isOwnBranch(branch: string, defaultBranch: string | null): boolean {
  return branch !== defaultBranch && !SHARED_BRANCHES.has(branch);
}

/** `<git dir>/info/epics/<epic>` is where `epic-gate` keeps an epic. */
export function gitDirOf(epicDir: string): string | null {
  const epics = dirname(epicDir);
  const info = dirname(epics);
  return basename(epics) === "epics" && basename(info) === "info" ? dirname(info) : null;
}

/** The branch and the worktree whose latest commit is the head of the PR of a node. */
export async function findCheckouts(
  epicDir: string,
  headSha: string | null,
  defaultBranch: string | null,
  env: Env,
  timeoutMs = GIT_TIMEOUT_MS,
): Promise<NodeCheckouts> {
  const gitDir = gitDirOf(epicDir);
  if (!gitDir) return NONE;
  let error: unknown;
  const git = (...args: string[]) =>
    runGit([`--git-dir=${gitDir}`, ...args], env, timeoutMs).catch((reason) => {
      error = reason;
      return "";
    });
  const isOwn = (branch: string) => isOwnBranch(branch, defaultBranch);

  const [worktreeList, refs] = await Promise.all([
    git("worktree", "list", "--porcelain"),
    headSha
      ? git("for-each-ref", `--points-at=${headSha}`, "--format=%(refname)", "refs/heads", "refs/remotes")
      : "",
  ]);
  const all = worktreeList.split("\n\n").flatMap((block) => {
    const field = (name: string) =>
      block.split("\n").find((line) => line.startsWith(`${name} `))?.slice(name.length + 1) ?? null;
    const path = field("worktree");
    return path
      ? [{ path, head: field("HEAD"), branch: field("branch")?.replace("refs/heads/", "") ?? null }]
      : [];
  });
  return {
    checkouts: all.map(({ path }) => path),
    // Git lists the main checkout first. Many sessions share it.
    worktrees: all
      .slice(1)
      .filter(({ head, branch }) => head !== null && head === headSha && (branch === null || isOwn(branch)))
      .map(({ path }) => path),
    branches: refs
      .split("\n")
      .map((ref) => ref.replace(/^refs\/(?:heads|remotes\/[^/]+)\//, ""))
      .filter((branch) => branch !== "" && isOwn(branch)),
    ...(error === undefined ? {} : { error }),
  };
}

/** Its exit code for wrong arguments, which a commit that it does not know is, too. */
const GIT_USAGE_ERROR = 129;

/** Empty when Git does not know the commit. Rejects without an answer of Git. */
function runGit(args: readonly string[], env: Env, timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      "git",
      [...args],
      { shell: false, timeout: timeoutMs, maxBuffer: 1024 * 1024, env: { PATH: env.PATH } },
      (error, stdout) => {
        if (!error) resolve(stdout);
        else if (error.code === GIT_USAGE_ERROR) resolve("");
        else reject(error);
      },
    );
  });
}

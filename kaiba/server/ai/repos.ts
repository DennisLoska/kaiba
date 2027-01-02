import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { REPO_PATTERN } from "../../src/shared/contracts.ts";
import type { KaibaDb } from "../db.ts";
import { findCheckouts } from "../sessions/checkouts.ts";
import type { Env } from "../sessions/processes.ts";
import type { Checked } from "./goal.ts";

const GIT_TIMEOUT_MS = 3_000;
/** `git@github.com:owner/repo.git`, `https://github.com/owner/repo` and `ssh://git@github.com/owner/repo`. */
const GITHUB_REMOTE =
  /^(?:(?:https|ssh):\/\/(?:[^/@\s]+@)?(?:ssh\.)?github\.com(?::\d+)?\/|(?:[^/@:\s]+@)?github\.com:)([^/\s]+\/[^/\s]+?)(?:\.git)?\/?$/i;

export type RepoDb = Pick<KaibaDb, "listEpics" | "getEpicMeta">;

export interface ResolvedRepo {
  readonly repo: string;
  /** The main checkout. */
  readonly folder: string;
}

/**
 * The main checkout of a repo that Kaiba knows from one of its epics. Its `origin` must be that repo, as
 * the folder of an epic can belong to another one.
 */
export async function resolveRepo(db: RepoDb, env: Env, repo: unknown): Promise<Checked<ResolvedRepo>> {
  const name = typeof repo === "string" ? repo.toLowerCase() : "";
  if (!REPO_PATTERN.test(name)) return { ok: false, error: "The repo must look like owner/name" };
  const epics = db.listEpics().filter((epic) => epic.repo === name);
  if (epics.length === 0) return { ok: false, error: "Kaiba knows no epic of this repo" };
  // All epics of one checkout are in one folder, so one of them is enough.
  const epicDirs = new Map<string, string>();
  for (const { epic_id } of epics) {
    const dir = db.getEpicMeta(epic_id)?.source_dir;
    if (dir) epicDirs.set(dirname(dir), dir);
  }
  for (const epicDir of epicDirs.values()) {
    const [folder] = (await findCheckouts(epicDir, null, null, env)).checkouts;
    // A bare repo is in the list of Git, too, but has no files to work with.
    if (!folder || !existsSync(join(folder, ".git"))) continue;
    if ((await originRepo(folder, env)) === name) return { ok: true, value: { repo: name, folder } };
  }
  return { ok: false, error: "Kaiba has no checkout of this repo whose origin is the repo on GitHub" };
}

/** The repo of a checkout as `owner/name`, when its origin is on GitHub. */
export async function originRepo(folder: string, env: Env): Promise<string | null> {
  const name = GITHUB_REMOTE.exec(await readOrigin(folder, env))?.[1]?.toLowerCase();
  return name && REPO_PATTERN.test(name) ? name : null;
}

/** Empty without a checkout or without an origin. */
function readOrigin(folder: string, env: Env): Promise<string> {
  return new Promise((resolve) => {
    execFile(
      "git",
      ["-C", folder, "remote", "get-url", "origin"],
      { shell: false, timeout: GIT_TIMEOUT_MS, maxBuffer: 64 * 1024, env: { PATH: env.PATH } },
      (error, stdout) => resolve(error ? "" : stdout.trim()),
    );
  });
}

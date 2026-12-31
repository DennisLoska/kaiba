import { expect, test } from "bun:test";
import { mkdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import { findCheckouts } from "../../../server/sessions/checkouts.ts";
import { makeTempDir } from "./helpers.ts";

test("finds the worktree and the branch of the head of a PR", async () => {
  const root = await realpath(await makeTempDir());
  const repo = join(root, "repo");
  await mkdir(repo);
  const env = {
    PATH: process.env.PATH,
    HOME: root,
    GIT_AUTHOR_NAME: "a",
    GIT_AUTHOR_EMAIL: "a@example.com",
    GIT_COMMITTER_NAME: "a",
    GIT_COMMITTER_EMAIL: "a@example.com",
  };
  const git = (cwd: string, ...args: string[]) => {
    const result = Bun.spawnSync(["git", ...args], { cwd, env });
    if (result.exitCode !== 0) throw new Error(result.stderr.toString());
    return result.stdout.toString().trim();
  };
  git(repo, "init", "-q", "-b", "trunk");
  git(repo, "commit", "-q", "--allow-empty", "-m", "one");
  const tree = join(root, "tree");
  git(repo, "worktree", "add", "-q", "-b", "feat/store", tree);
  const shared = git(repo, "rev-parse", "HEAD");
  git(tree, "commit", "-q", "--allow-empty", "-m", "two");
  const head = git(tree, "rev-parse", "HEAD");

  const epicDir = join(repo, ".git", "info", "epics", "example-app-42");
  const find = (sha: string | null) => findCheckouts(epicDir, sha, "trunk", env);
  expect(await find(head)).toEqual({
    worktrees: [tree],
    branches: ["feat/store"],
    checkouts: [repo, tree],
  });
  // The main checkout and the default branch belong to everyone.
  expect(await find(shared)).toMatchObject({ worktrees: [], branches: [] });
  expect(await find("0".repeat(40))).toMatchObject({ worktrees: [], branches: [] });
  expect(await find(null)).toMatchObject({ worktrees: [], branches: [] });
  expect(await findCheckouts(join(root, "epic"), head, "trunk", env)).toEqual({
    worktrees: [],
    branches: [],
    checkouts: [],
  });
});

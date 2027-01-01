import { describe, expect, test } from "bun:test";
import { chmod, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { GitHub, type RunGh } from "../../../server/truth/github.ts";
import { latestPr, parsePrUrl, type SeenPr } from "../../../server/truth/pr.ts";
import { makeTempDir } from "../sessions/helpers.ts";
import { at, iso, MINUTE } from "../waits/helpers.ts";

const signal = new AbortController().signal;
const ask = (prs: number[], issues: number[]) => new Map([["example/app", { prs: new Set(prs), issues: new Set(issues) }]]);
const answer = (repository: unknown) => JSON.stringify({ data: { repository } });

const MERGED = {
  state: "MERGED",
  mergedAt: "2026-01-05T10:05:00Z",
  commits: { nodes: [{ commit: { statusCheckRollup: { state: "SUCCESS" } } }] },
};

function setup(run: RunGh) {
  const clock = { min: 0 };
  const calls: (readonly string[])[] = [];
  const github = new GitHub({
    env: {},
    now: () => at(clock.min),
    keepMs: 10 * MINUTE,
    run: (args, abort) => {
      calls.push(args);
      return run(args, abort);
    },
  });
  return { github, clock, calls };
}

test("asks once for all numbers of a repo, and at most once a minute", async () => {
  const { github, clock, calls } = setup(async () =>
    answer({
      p51: MERGED,
      p52: { state: "OPEN", mergedAt: null, commits: { nodes: [{ commit: { statusCheckRollup: null } }] } },
      p53: null,
      i42: { state: "CLOSED", stateReason: "COMPLETED", closedAt: "2026-01-05T10:06:00Z" },
      i43: { state: "CLOSED", stateReason: "NOT_PLANNED", closedAt: "2026-01-05T10:06:00Z" },
      i44: { state: "OPEN", stateReason: null, closedAt: null },
    }),
  );
  const questions = ask([51, 52, 53], [42, 43, 44]);
  await github.refresh(questions, signal);
  expect(calls).toHaveLength(1);
  const query = calls[0]?.at(-1) ?? "";
  for (const field of ["p51: pullRequest(number: 51)", "i42: issue(number: 42)"]) expect(query).toContain(field);
  expect(calls[0]).toContain("owner=example");
  const pr = (number: number) => github.pr({ repo: "example/app", number });
  expect(pr(51)).toEqual({ state: "merged", checks: "passed", mergedAt: iso(5), syncedAt: iso(0) });
  expect(pr(52)).toMatchObject({ state: "open", checks: "none" });
  expect([pr(53), github.pr({ repo: "example/site", number: 51 })]).toEqual([null, null]);
  const issue = (number: number) => github.issue("example/app", number)?.isCompleted;
  expect([issue(42), issue(43), issue(44), issue(45)]).toEqual([true, false, false, undefined]);
  expect(github.readAt(["example/app"])).toBe(at(0));

  clock.min = 0.9;
  await github.refresh(questions, signal);
  expect(calls).toHaveLength(1);
  clock.min = 1;
  await github.refresh(questions, signal);
  expect(calls).toHaveLength(2);
  await github.refresh(ask([], []), signal);
  expect(calls).toHaveLength(2);
});

test("waits longer after each error, and its last answer counts for ten minutes", async () => {
  let isBroken = false;
  const { github, clock, calls } = setup(async () => {
    if (isBroken) throw new Error("No network");
    return answer({ p51: MERGED });
  });
  const state = () => github.pr({ repo: "example/app", number: 51 })?.state;
  const times: number[] = [];
  const passTo = async (min: number) => {
    for (; clock.min < min; clock.min += 0.5) {
      const before = calls.length;
      await github.refresh(ask([51], []), signal);
      if (calls.length > before) times.push(clock.min);
    }
  };
  await passTo(1);
  isBroken = true;
  await passTo(9);
  expect(times).toEqual([0, 1, 3, 7]);
  expect([github.isUnread("example/app"), state()]).toEqual([true, "merged"]);
  clock.min = 10;
  expect(state()).toBe("merged");
  clock.min = 10.1;
  expect(state()).toBeUndefined();
  isBroken = false;
  clock.min = 15;
  await github.refresh(ask([51], []), signal);
  expect([github.isUnread("example/app"), state()]).toEqual([false, "merged"]);
});

test.each(["", "{}", "not JSON", answer(null), JSON.stringify({ errors: [{ message: "Bad credentials" }] })])(
  "takes %j for no answer",
  async (output) => {
    const { github } = setup(async () => output);
    await github.refresh(ask([51], []), signal);
    expect(github.isUnread("example/app")).toBe(true);
  },
);

describe("the real `gh`", () => {
  async function setupGh(script: string) {
    const bin = await makeTempDir();
    await writeFile(join(bin, "gh"), `#!/bin/sh\n${script}\n`);
    await chmod(join(bin, "gh"), 0o755);
    const github = new GitHub({ env: { PATH: bin }, now: () => at(0), keepMs: MINUTE });
    await github.refresh(ask([51], [7]), signal);
    return [github.isUnread("example/app"), github.pr({ repo: "example/app", number: 51 })?.state];
  }

  test("still counts when it does not know one of the numbers", async () => {
    expect(await setupGh(`echo '${answer({ p51: MERGED, i7: null })}'; echo "gh: no such issue" >&2; exit 1`)).toEqual([false, "merged"]);
  });

  test("fails without a login", async () => {
    expect(await setupGh("echo 'please log in' >&2; exit 4")).toEqual([true, undefined]);
  });

  test("can be missing", async () => {
    const github = new GitHub({ env: { PATH: "/nonexistent" }, now: () => at(0), keepMs: MINUTE });
    await github.refresh(ask([51], []), signal);
    expect(github.isUnread("example/app")).toBe(true);
  });
});

test("the name of a pull request in its URL", () => {
  expect(parsePrUrl("https://github.com/Example/App/pull/51")).toEqual({ repo: "example/app", number: 51 });
  expect(parsePrUrl("https://github.com/example/app/pull/51/files#diff")).toEqual({ repo: "example/app", number: 51 });
  for (const url of ["https://example.com/example/app/pull/51", "https://github.com/example/app/issues/51", ""]) {
    expect(parsePrUrl(url)).toBeNull();
  }
});

test("the latest word about a pull request counts, and a merge for good", () => {
  const seen = (state: SeenPr["state"], min: number): SeenPr => ({ state, checks: "none", mergedAt: null, syncedAt: iso(min) });
  expect(latestPr([seen("open", 1), seen("closed", 2)])?.state).toBe("closed");
  expect(latestPr([seen("merged", 1), seen("open", 2)])?.state).toBe("merged");
  expect(latestPr([])).toBeNull();
});

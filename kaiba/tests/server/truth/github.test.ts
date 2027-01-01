import { describe, expect, test } from "bun:test";
import { chmod, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type AnswerStore, GitHub, type RunGh } from "../../../server/truth/github.ts";
import { latestPr, parsePrUrl, type SeenPr } from "../../../server/truth/pr.ts";
import { makeTempDir } from "../sessions/helpers.ts";
import { at, iso } from "../waits/helpers.ts";

const signal = new AbortController().signal;
const ask = (prs: number[], issues: number[]) => new Map([["example/app", { prs: new Set(prs), issues: new Set(issues) }]]);
const answer = (repository: unknown) => JSON.stringify({ data: { repository } });

const MERGED = {
  state: "MERGED",
  mergedAt: "2026-01-05T10:05:00Z",
  commits: { nodes: [{ commit: { statusCheckRollup: { state: "SUCCESS" } } }] },
};

function setup(run: RunGh, store?: AnswerStore) {
  const clock = { min: 0 };
  const calls: (readonly string[])[] = [];
  const github = new GitHub({
    env: {},
    now: () => at(clock.min),
    store,
    run: (args, abort) => {
      calls.push(args);
      return run(args, abort);
    },
  });
  return { github, clock, calls };
}

test("asks once for all numbers of a repo, and at least once a minute", async () => {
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

  clock.min = 0.7;
  await github.refresh(questions, signal);
  expect(calls).toHaveLength(1);
  clock.min = 0.75;
  await github.refresh(questions, signal);
  expect(calls).toHaveLength(2);
  await github.refresh(ask([], []), signal);
  expect(calls).toHaveLength(2);
});

/** Asks every half a minute until `min`, and says when it was really asked. */
async function timesOf({ github, clock, calls }: ReturnType<typeof setup>, min: number): Promise<number[]> {
  const times: number[] = [];
  for (; clock.min < min; clock.min += 0.5) {
    const before = calls.length;
    await github.refresh(ask([51], []), signal);
    if (calls.length > before) times.push(clock.min);
  }
  return times;
}

test("keeps its last answer for as long as there is no other, and says how old it is", async () => {
  let isBroken = false;
  const rig = setup(async () => {
    if (isBroken) throw new Error("No network");
    return answer({ p51: MERGED });
  });
  const { github } = rig;
  const state = () => github.pr({ repo: "example/app", number: 51 })?.state;
  expect(await timesOf(rig, 1)).toEqual([0]);
  isBroken = true;
  // The network can be back at any time.
  expect(await timesOf(rig, 4)).toEqual([1, 2, 3]);
  await timesOf(rig, 600);
  expect([github.isUnread("example/app"), state(), github.readAt(["example/app"])]).toEqual([true, "merged", at(0)]);
  isBroken = false;
  await timesOf(rig, 601);
  expect([github.isUnread("example/app"), state(), github.readAt(["example/app"])]).toEqual([false, "merged", at(600)]);
});

test.each([
  ["as an error", () => Promise.reject(new Error("Command failed: gh api graphql\ngh: API rate limit exceeded for user"))],
  ["as an answer", async () => JSON.stringify({ errors: [{ type: "RATE_LIMITED", message: "Wait" }] })],
])("waits longer each time that its limit is used up, %s, and a forced one does not wait", async (_how, run) => {
  const rig = setup(run);
  expect(await timesOf(rig, 30)).toEqual([0, 1.5, 4.5, 10.5, 22.5]);
  await rig.github.refresh(ask([51], []), signal, true);
  expect(rig.calls).toHaveLength(6);
});

test("the oldest answer of several repos counts", async () => {
  const { github, clock } = setup(async () => answer({ p51: MERGED }));
  await github.refresh(ask([51], []), signal);
  clock.min = 0.5;
  await github.refresh(new Map([["example/site", { prs: new Set([51]), issues: new Set<number>() }]]), signal);
  expect(github.readAt(["example/app", "example/site", "example/new"])).toBe(at(0));
  expect(github.readAt(["example/new"])).toBeNull();
});

test("leaves out no number, and knows which ones do not exist", async () => {
  const numbers = Array.from({ length: 250 }, (_, index) => index + 1);
  const { github, calls } = setup(async (args) => {
    const asked = [...(args.at(-1) ?? "").matchAll(/p(\d+):/g)].map(([, number]) => Number(number));
    return answer(Object.fromEntries(asked.map((number) => [`p${number}`, number === 7 ? null : MERGED])));
  });
  await github.refresh(ask(numbers, []), signal);
  expect(calls).toHaveLength(3);
  const names = numbers.map((number) => ({ repo: "example/app", number }));
  expect(names.filter((name) => github.pr(name) === null).map(({ number }) => number)).toEqual([7]);
  expect(names.filter((name) => github.isMissing(name)).map(({ number }) => number)).toEqual([7]);
  expect(github.isMissing({ repo: "example/app", number: 251 })).toBe(false);
});

test("a number that is missing for once keeps its last answer", async () => {
  let pr: unknown = MERGED;
  const { github } = setup(async () => answer({ p51: pr }));
  await github.refresh(ask([51], []), signal);
  pr = null;
  await github.refresh(ask([51], []), signal, true);
  const name = { repo: "example/app", number: 51 };
  expect([github.pr(name)?.state, github.isMissing(name)]).toEqual(["merged", false]);
});

test("its answers are there after a restart", async () => {
  const saved = new Map<string, string>([["example/broken", "{}"]]);
  const store: AnswerStore = {
    githubAnswers: () => [...saved].map(([repo, answer]) => ({ repo, answer })),
    saveGithubAnswer: (repo, answer) => void saved.set(repo, answer),
  };
  const i7 = { state: "CLOSED", stateReason: "COMPLETED", closedAt: "2026-01-05T10:06:00Z" };
  await setup(async () => answer({ p51: MERGED, i7 }), store).github.refresh(ask([51], [7]), signal);
  const { github } = setup(() => Promise.reject(new Error("No network")), store);
  expect(github.pr({ repo: "example/app", number: 51 })).toMatchObject({ state: "merged", mergedAt: iso(5) });
  expect(github.issue("example/app", 7)).toEqual({ isClosed: true, isCompleted: true, closedAt: iso(6) });
  expect(github.readAt(["example/app", "example/broken"])).toBe(at(0));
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
    const github = new GitHub({ env: { PATH: bin }, now: () => at(0) });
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
    const github = new GitHub({ env: { PATH: "/nonexistent" }, now: () => at(0) });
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

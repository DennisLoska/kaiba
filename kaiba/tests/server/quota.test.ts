import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { ledgerFileStat, regularDirStat, regularFileStat } from "../../server/fs-util.ts";
import { discoverQuotaLedgerPaths, parseConfiguredPools, readQuota } from "../../server/quota.ts";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "kaiba-quota-test-"));
  tempDirs.push(dir);
  return dir;
}

async function write(path: string, text: string): Promise<string> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
  return path;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

const PROVIDERS = `# Profile

| role | rung | provider | model | effort | family | privacy |
| --- | --- | --- | --- | --- | --- | --- |
| scout | primary | antigravity | gemini-helium | thought_level=low | google | ok |
| tester | primary | codex | gpt-6-luna | reasoningEffort=medium | openai | ok |
| patch | last-resort | opencode | go/model-1 | - | other | ok |
| driver | primary | - | - | - | - | ok |

## Quota pools

| pool | provider | models | window | soft-cap | reserve |
| --- | --- | --- | --- | --- | --- |
| claude-code | claudeAgent | * | 5h | - | - |
| antigravity-gemini | antigravity | gemini-* | 5h | - | - |
| codex | codex | * | 5h | - | - |

## Backup ladder

| order | roles | provider | model | effort | family | privacy |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | scout | backup-only | model-2 | - | other | ok |
`;
const HEADER = "pool\tprovider\texhausted_at\tretry_after\tsource_role\tnote\n";
/** The row that Kaiba still showed as "Back since Dec 29" two days later. */
const DEC_29_ROW =
  "codex\tcodex\t2026-12-28T22:51:07+01:00\t2026-12-29T01:31:00+01:00\ttester\tusage limit reached, resets Dec 29 01:31 Europe/Berlin\n";
const DEC_29_BACK = Date.parse("2026-12-29T00:31:00.000Z");
const HOUR = 3_600_000;

const available = (pool: string, provider: string) =>
  ({ pool, provider, exhausted_at: null, retry_after: null, note: "", state: "available" }) as const;

/** A home with one harness root, `.codex`. */
async function makeHome(files: { providers?: string; ledger?: string }) {
  const homeDir = await makeTempDir();
  const root = join(homeDir, ".codex");
  if (files.providers !== undefined) await write(join(root, "PROVIDERS.md"), files.providers);
  if (files.ledger !== undefined) await write(join(root, "state/quota-ledger.tsv"), files.ledger);
  return {
    homeDir,
    root,
    read: async (nowMs: number) =>
      readQuota({ ledgerPaths: await discoverQuotaLedgerPaths(homeDir), nowMs, homeDir }),
  };
}

describe("parseConfiguredPools", () => {
  test("lists the pools, and a pool for each rung that none of them matches", () => {
    expect(parseConfiguredPools(PROVIDERS)).toEqual([
      { pool: "claude-code", provider: "claudeAgent" },
      { pool: "antigravity-gemini", provider: "antigravity" },
      { pool: "codex", provider: "codex" },
      { pool: "opencode/go/model-1", provider: "opencode" },
    ]);
  });

  test("matches a rung by provider and by the whole model glob", () => {
    const pools = (models: string, model: string) =>
      parseConfiguredPools(
        `| scout | primary | p | ${model} | - | f | ok |\n## Quota pools\n| pool-1 | p | ${models} | 5h | - | - |`,
      ).map(({ pool }) => pool);
    expect(pools("gemini-*", "gemini-4")).toEqual(["pool-1"]);
    expect(pools("*-4*", "gemini-4-neon")).toEqual(["pool-1"]);
    expect(pools("gemini-4", "gemini-4")).toEqual(["pool-1"]);
    expect(pools("gemini-4", "gemini-4-neon")).toEqual(["pool-1", "p/gemini-4-neon"]);
    expect(pools("ab*ba", "aba")).toEqual(["pool-1", "p/aba"]);
    expect(pools("other-*", "gemini-4")).toEqual(["pool-1", "p/gemini-4"]);
  });

  test("ignores fences, other sections and malformed rows", () => {
    const text = [
      "```",
      "| scout | primary | fenced | model | - | f | ok |",
      "```",
      "| scout | sometimes | bad-rung | model | - | f | ok |",
      "| scout | primary | too-short | model |",
      "| reviewer-esc | primary | retired | model | - | f | ok |",
      "| scout | primary | bad provider | model | - | f | ok |",
      "| scout | primary | good | model | - | f | ok |",
      "## Quota pools",
      "| Bad Pool | p | * | 5h | - | - |",
      "| no-window | p | * | soon | - | - |",
      "| short | p |",
      "## Project management",
      "| scout | primary | pm | model | - | f | ok |",
    ].join("\r\n");
    expect(parseConfiguredPools(text)).toEqual([{ pool: "good/model", provider: "good" }]);
    expect(parseConfiguredPools("")).toEqual([]);
    expect(parseConfiguredPools("| | | |\n##\n```")).toEqual([]);
  });
});

describe("readQuota", () => {
  test("shows the Codex row of Dec 29 for one hour, and then Codex as available", async () => {
    const { read } = await makeHome({ providers: PROVIDERS, ledger: HEADER + DEC_29_ROW });
    const codex = async (nowMs: number) => (await read(nowMs)).find(({ pool }) => pool === "codex");
    const row = {
      pool: "codex",
      provider: "codex",
      exhausted_at: "2026-12-28T21:51:07.000Z",
      retry_after: "2026-12-29T00:31:00.000Z",
      note: "usage limit reached, resets Dec 29 01:31 Europe/Berlin",
    };
    expect(await codex(DEC_29_BACK - 1)).toEqual({ ...row, state: "exhausted" });
    expect(await codex(DEC_29_BACK)).toEqual({ ...row, state: "recovered" });
    expect(await codex(DEC_29_BACK + HOUR - 1)).toEqual({ ...row, state: "recovered" });
    expect(await codex(DEC_29_BACK + HOUR)).toEqual(available("codex", "codex"));
    expect(await codex(Date.parse("2026-12-31T18:00:00.000Z"))).toEqual(
      available("codex", "codex"),
    );
  });

  test("reports a healthy provider without a ledger row, or without any ledger", async () => {
    const pools = [
      available("antigravity-gemini", "antigravity"),
      available("claude-code", "claudeAgent"),
      available("codex", "codex"),
      available("opencode/go/model-1", "opencode"),
    ];
    const withoutLedger = await makeHome({ providers: PROVIDERS });
    expect(await withoutLedger.read(DEC_29_BACK)).toEqual(pools);
    const withLedger = await makeHome({ providers: PROVIDERS, ledger: HEADER + DEC_29_ROW });
    expect(
      (await withLedger.read(DEC_29_BACK - 1)).map(({ pool, state }) => [pool, state]),
    ).toEqual(pools.map(({ pool }) => [pool, pool === "codex" ? "exhausted" : "available"]));
  });

  test("keeps the rows of the ledger when PROVIDERS.md is missing, malformed or a directory", async () => {
    const missing = await makeHome({ ledger: DEC_29_ROW });
    const malformed = await makeHome({ ledger: DEC_29_ROW, providers: "\0| ## |\n|||||||\n```" });
    const directory = await makeHome({ ledger: DEC_29_ROW });
    await mkdir(join(directory.root, "PROVIDERS.md"));
    for (const { read } of [missing, malformed, directory]) {
      expect((await read(DEC_29_BACK)).map(({ pool, state }) => [pool, state])).toEqual([
        ["codex", "recovered"],
      ]);
      // Without a configuration, nothing says that the pool still exists.
      expect(await read(DEC_29_BACK + HOUR)).toEqual([]);
    }
  });

  test("reads one ledger that every host links to, by file or by directory", async () => {
    const homeDir = await makeTempDir();
    const shared = join(homeDir, "shared/state");
    await write(join(shared, "quota-ledger.tsv"), HEADER + DEC_29_ROW);
    await mkdir(join(homeDir, ".codex/state"), { recursive: true });
    await symlink(
      join(shared, "quota-ledger.tsv"),
      join(homeDir, ".codex/state/quota-ledger.tsv"),
    );
    await mkdir(join(homeDir, ".claude"));
    await symlink(shared, join(homeDir, ".claude/state"));

    for (const root of [".codex", ".claude"]) {
      const ledgerPaths = [join(homeDir, root, "state/quota-ledger.tsv")];
      const quota = await readQuota({ ledgerPaths, nowMs: DEC_29_BACK - 1 });
      expect(quota).toMatchObject([{ pool: "codex", state: "exhausted" }]);
    }
  });
});

describe("ledgerFileStat", () => {
  test("follows a symlink only to a regular file of limited size with the name of a ledger", async () => {
    const root = await makeTempDir();
    const ledger = await write(join(root, "real/quota-ledger.tsv"), HEADER);
    const secret = await write(join(root, "secret.txt"), "secret");
    const big = await write(join(root, "big/quota-ledger.tsv"), "x".repeat(256 * 1024 + 1));
    await mkdir(join(root, "directory/quota-ledger.tsv"), { recursive: true });
    const link = async (name: string, target: string) => {
      await mkdir(join(root, name));
      const path = join(root, name, "quota-ledger.tsv");
      await symlink(target, path);
      return path;
    };

    expect((await ledgerFileStat(ledger))?.size).toBe(HEADER.length);
    expect((await ledgerFileStat(await link("good", ledger)))?.size).toBe(HEADER.length);
    expect(await ledgerFileStat(await link("other-name", secret))).toBeNull();
    expect(await ledgerFileStat(await link("dangling", join(root, "nothing")))).toBeNull();
    expect(await ledgerFileStat(await link("to-big", big))).toBeNull();
    expect(await ledgerFileStat(big)).toBeNull();
    expect(await ledgerFileStat(secret)).toBeNull();
    expect(await ledgerFileStat(join(root, "directory/quota-ledger.tsv"))).toBeNull();
  });

  test("does not change that the other checks reject every symlink", async () => {
    const root = await makeTempDir();
    const file = await write(join(root, "file"), "");
    await symlink(file, join(root, "file-link"));
    await symlink(root, join(root, "directory-link"));
    expect(await regularFileStat(file)).not.toBeNull();
    expect(await regularFileStat(join(root, "file-link"))).toBeNull();
    expect(await regularDirStat(root)).not.toBeNull();
    expect(await regularDirStat(join(root, "directory-link"))).toBeNull();
  });
});

describe("Codex usage", () => {
  const NOW = Date.parse("2026-12-31T18:00:00.000Z");
  const seconds = (iso: string) => Date.parse(iso) / 1000;
  const primary = {
    used_percent: 66,
    window_minutes: 300,
    resets_at: seconds("2026-12-31T20:40:28.000Z"),
  };
  const secondary = {
    used_percent: 41.5,
    window_minutes: 10080,
    resets_at: seconds("2027-01-06T01:27:16.000Z"),
  };
  const shown = [
    { used_percent: 66, window_minutes: 300, resets_at: "2026-12-31T20:40:28.000Z" },
    { used_percent: 41.5, window_minutes: 10080, resets_at: "2027-01-06T01:27:16.000Z" },
  ];
  const tokenCount = (rateLimits: unknown, timestamp = "2026-12-31T17:39:29.199Z") =>
    JSON.stringify({
      timestamp,
      type: "event_msg",
      payload: { type: "token_count", info: {}, rate_limits: rateLimits },
    });
  const limits = (change: object = {}) => ({ limit_id: "codex", primary, secondary, ...change });

  /** Each rollout is one hour older than the one before it. */
  async function usageOf(...rollouts: string[][]) {
    const { homeDir, root, read } = await makeHome({ providers: PROVIDERS });
    for (const [index, lines] of rollouts.entries()) {
      const path = join(root, `sessions/2026/12/${31 - index}/rollout-${index}.jsonl`);
      await write(path, `${lines.join("\n")}\n`);
      const written = new Date(NOW - index * HOUR);
      await utimes(path, written, written);
    }
    const quota = await read(NOW);
    for (const row of quota) if (row.provider !== "codex") expect(row).not.toHaveProperty("usage");
    return { homeDir, root, read, usage: quota.find(({ pool }) => pool === "codex")?.usage };
  }

  test("is the last reading, and only for the Codex pools", async () => {
    const older = tokenCount(limits({ primary: { ...primary, used_percent: 12 } }));
    const { usage } = await usageOf([older, tokenCount(limits()), '{"type":"response_item"}']);
    expect(usage).toEqual(shown);
  });

  test("ignores null windows and other limits, and takes an older rollout instead", async () => {
    const premium = tokenCount({ limit_id: "premium", primary: null, secondary: null });
    const otherLimit = tokenCount(limits({ limit_id: "other-model" }));
    expect((await usageOf([premium], [otherLimit], [tokenCount(limits())])).usage).toEqual(shown);
    expect((await usageOf([tokenCount(limits({ primary: null }))])).usage).toEqual(shown.slice(1));
  });

  test("is left out instead of zero when nothing usable is reported", async () => {
    expect((await usageOf()).usage).toBeUndefined();
    const lines = [
      tokenCount(null),
      tokenCount(limits({ primary: null, secondary: null })),
      tokenCount(limits({ primary: { used_percent: null }, secondary: "none" })),
      tokenCount(limits({ primary: { ...primary, resets_at: 1e300 }, secondary: null })),
      '{"rate_limits": broken',
    ];
    for (const line of lines) expect((await usageOf([line])).usage).toBeUndefined();
  });

  test("does not trust a message that quotes a token count", async () => {
    const quoted = JSON.stringify({
      timestamp: "2026-12-31T17:59:00.000Z",
      type: "response_item",
      payload: { type: "message", rate_limits: limits({ primary: null }), text: "secret" },
    });
    const { usage } = await usageOf([tokenCount(limits()), quoted]);
    expect(usage).toEqual(shown);
    expect(JSON.stringify(usage)).not.toContain("secret");
  });

  test("finds the reading behind the start of a long rollout, and not behind a symlink", async () => {
    const filler = JSON.stringify({ type: "response_item", text: "x".repeat(300_000) });
    expect((await usageOf([filler, tokenCount(limits())])).usage).toEqual(shown);

    const { root, homeDir, read } = await makeHome({ providers: PROVIDERS });
    const outside = await write(join(homeDir, "outside.jsonl"), tokenCount(limits()));
    await mkdir(join(root, "sessions/2026/12/31"), { recursive: true });
    await symlink(outside, join(root, "sessions/2026/12/31/rollout-1.jsonl"));
    expect((await read(NOW)).find(({ pool }) => pool === "codex")).not.toHaveProperty("usage");
  });

  test("drops a window once it has reset, also from the cache", async () => {
    const { root, read, usage } = await usageOf([tokenCount(limits())]);
    expect(usage).toEqual(shown);
    const reset = Date.parse("2026-12-31T20:40:28.000Z");
    const codex = async (nowMs: number) =>
      (await read(nowMs)).find(({ pool }) => pool === "codex")?.usage;
    expect(await codex(reset - 1)).toEqual(shown);
    await rm(join(root, "sessions"), { recursive: true });
    expect(await codex(reset)).toEqual(shown.slice(1));
  });

  test("changes at most once per minute", async () => {
    const { root, read } = await usageOf([tokenCount(limits())]);
    await write(
      join(root, "sessions/2026/12/31/rollout-0.jsonl"),
      tokenCount(limits({ primary: { ...primary, used_percent: 70 } })),
    );
    const percent = async (nowMs: number) =>
      (await read(nowMs)).find(({ pool }) => pool === "codex")?.usage?.[0]?.used_percent;
    expect(await percent(NOW + 59_999)).toBe(66);
    expect(await percent(NOW + 60_000)).toBe(70);
  });
});

import { describe, expect, test } from "bun:test";
import { appendFile, chmod, mkdir, symlink, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseClaudeHead, parseClaudeLine } from "../../../server/sessions/claude.ts";
import { TranscriptIndex } from "../../../server/sessions/files.ts";
import { tailTranscript } from "../../../server/sessions/transcript.ts";
import { appendLine, claudeUser, makeTempDir, uuid, writeLines } from "./helpers.ts";

const FILE = /^([0-9a-f-]{36})\.jsonl$/;

async function makeIndex() {
  const base = await makeTempDir();
  const root = join(base, "projects");
  await mkdir(join(root, "app"), { recursive: true });
  const clock = { now: 1_000_000 };
  const index = new TranscriptIndex({
    root,
    levels: [/^[^.]/],
    file: FILE,
    parseHead: parseClaudeHead,
    now: () => clock.now,
  });
  const path = (n: number, dir = "app") => join(root, dir, `${uuid(n)}.jsonl`);
  return { base, root, index, path, clock };
}

const ids = (files: readonly { id: string }[]) => files.map(({ id }) => id).sort();

describe("TranscriptIndex", () => {
  test("reads the head of each file once, and only those of new files later", async () => {
    const { index, path, clock } = await makeIndex();
    for (const n of [1, 2, 3]) await writeLines(path(n), [claudeUser(`prompt ${n}`, { cwd: "/repo" })]);
    expect(ids(await index.recent(0))).toEqual([uuid(1), uuid(2), uuid(3)]);
    expect(index.headReads).toBe(3);

    await appendLine(path(1), claudeUser("later"));
    await writeLines(path(4), [claudeUser("prompt 4", { cwd: "/repo" })]);
    clock.now += 120_000;
    const files = await index.recent(0);
    expect(files).toHaveLength(4);
    expect(index.headReads).toBe(4);
    expect(files.find(({ id }) => id === uuid(1))?.prompt).toBe("prompt 1");
  });

  test("finds an old session behind thousands of newer ones", async () => {
    const { root, index, path } = await makeIndex();
    const line = `${JSON.stringify(claudeUser("new", { cwd: "/repo" }))}\n`;
    const others = Array.from({ length: 2_000 }, (_, n) => join(root, "app", `${uuid(n + 10)}.jsonl`));
    await Promise.all(others.map((file) => writeFile(file, line)));
    await writeLines(path(1), [claudeUser("old", { cwd: "/repo" })]);
    await utimes(path(1), 5_000, 5_000);
    const files = await index.recent(1_000_000);
    expect(files).toHaveLength(2_001);
    expect(files.find(({ id }) => id === uuid(1))?.prompt).toBe("old");
  });

  test("does not read files that are too old", async () => {
    const { index, path } = await makeIndex();
    await writeLines(path(1), [claudeUser("old", { cwd: "/repo" })]);
    await utimes(path(1), 1_000, 1_000);
    expect(await index.recent(2_000_000)).toEqual([]);
    expect(index.headReads).toBe(0);
  });

  test("reads a head again while it is incomplete", async () => {
    const { index, path, clock } = await makeIndex();
    await writeLines(path(1), [{ type: "custom-title", customTitle: "Store" }]);
    expect(await index.recent(0)).toMatchObject([{ title: "Store", prompt: "", cwd: null }]);
    await appendLine(path(1), claudeUser("prompt", { cwd: "/repo", gitBranch: "feat/store" }));
    clock.now += 120_000;
    expect(await index.recent(0)).toMatchObject([
      { title: "Store", prompt: "prompt", cwd: "/repo", branch: "feat/store" },
    ]);
  });

  test("finds a head behind a line that is longer than one read", async () => {
    const { index, path } = await makeIndex();
    await writeLines(path(1), [{ type: "x", text: "y".repeat(200_000) }, claudeUser("far", { cwd: "/r" })]);
    expect(await index.recent(0)).toMatchObject([{ prompt: "far" }]);
  });

  test("says what it cannot read, and still finds the rest", async () => {
    const { root, index, path, clock } = await makeIndex();
    await writeLines(path(1), [claudeUser("one", { cwd: "/repo" })]);
    await writeLines(path(2), [claudeUser("two", { cwd: "/repo" })]);
    await writeLines(path(3, "other"), [claudeUser("three", { cwd: "/repo" })]);
    const recent = async () => {
      const problems: unknown[] = [];
      clock.now += 10_000;
      const files = await index.recent(0, (error) => problems.push(error));
      return { ids: ids(files), problems: problems.length };
    };
    await chmod(path(2), 0);
    await chmod(join(root, "other"), 0);
    expect(await recent()).toEqual({ ids: [uuid(1)], problems: 2 });
    await chmod(path(2), 0o600);
    await chmod(join(root, "other"), 0o700);
    // Also although no folder has changed.
    expect(await recent()).toEqual({ ids: [uuid(1), uuid(2), uuid(3)], problems: 0 });
  });

  test("a missing root is no problem", async () => {
    const { base } = await makeIndex();
    const problems: unknown[] = [];
    const index = new TranscriptIndex({
      root: join(base, "missing"),
      levels: [/^[^.]/],
      file: /^(.*)\.jsonl$/,
      parseHead: parseClaudeHead,
    });
    expect(await index.recent(0, (error) => problems.push(error))).toEqual([]);
    expect(problems).toEqual([]);
  });

  test("follows no symlink, neither to a file nor to a folder", async () => {
    const { base, root, index, path } = await makeIndex();
    const outside = join(base, "outside");
    await writeLines(join(outside, `${uuid(8)}.jsonl`), [claudeUser("secret", { cwd: "/repo" })]);
    await symlink(join(outside, `${uuid(8)}.jsonl`), path(9));
    await symlink(outside, join(root, "linked"));
    expect(await index.recent(0)).toEqual([]);
    expect(await index.find(uuid(8))).toBeNull();
    expect(await index.find(uuid(9))).toBeNull();
    expect(index.headReads).toBe(0);
  });

  test("a file that becomes a symlink is no longer read", async () => {
    const { base, index, path } = await makeIndex();
    await writeLines(path(1), [claudeUser("mine", { cwd: "/repo" })]);
    expect(await index.find(uuid(1))).not.toBeNull();
    const secret = join(base, "secret.jsonl");
    await writeLines(secret, [claudeUser("secret", { cwd: "/repo" })]);
    await Bun.file(path(1)).delete();
    await symlink(secret, path(1));
    expect(await index.find(uuid(1))).toBeNull();
    expect(await tailTranscript(path(1), index.root, null, parseClaudeLine)).toBeNull();
  });

  test("only takes names of transcripts, and no name of a client as a path", async () => {
    const { root, index } = await makeIndex();
    for (const name of [".env", "auth.json", "notes.jsonl", `${uuid(1)}.jsonl.bak`]) {
      await writeFile(join(root, "app", name), '{"a":1}\n');
    }
    expect(await index.recent(0)).toEqual([]);
    for (const id of ["../../.ssh/id", ".env", "auth", ""]) expect(await index.find(id)).toBeNull();
  });
});

describe("tailTranscript", () => {
  const tail = (path: string, root: string, cursor: unknown = null) =>
    tailTranscript(path, root, cursor, parseClaudeLine);
  const texts = (result: Awaited<ReturnType<typeof tail>>) => result?.entries.map(({ text }) => text);

  test("sends new complete lines once", async () => {
    const root = await makeTempDir();
    const path = join(root, "a.jsonl");
    await writeLines(path, [claudeUser("one")]);
    const first = await tail(path, root);
    expect(first).toMatchObject({ reset: true, entries: [{ role: "user", text: "one" }] });

    const line = `${JSON.stringify(claudeUser("two"))}\n`;
    await appendFile(path, line.slice(0, 20));
    const second = await tail(path, root, first?.cursor);
    expect(second).toMatchObject({ reset: false, entries: [] });
    await appendFile(path, line.slice(20));
    const third = await tail(path, root, second?.cursor);
    expect(texts(third)).toEqual(["two"]);
    expect(texts(await tail(path, root, third?.cursor))).toEqual([]);
  });

  test("starts again when the file was replaced by a shorter one", async () => {
    const root = await makeTempDir();
    const path = join(root, "a.jsonl");
    await writeLines(path, [claudeUser("one"), claudeUser("two")]);
    const first = await tail(path, root);
    await writeLines(path, [claudeUser("new")]);
    expect(await tail(path, root, first?.cursor)).toMatchObject({
      reset: true,
      entries: [{ text: "new" }],
    });
  });

  test("starts with the end of a large file and skips a line that is too long", async () => {
    const root = await makeTempDir();
    const path = join(root, "a.jsonl");
    await writeLines(path, [claudeUser(`first ${"x".repeat(1_100_000)}`), claudeUser("last")]);
    const first = await tail(path, root);
    expect(texts(first)).toEqual(["last"]);

    await appendLine(path, claudeUser("y".repeat(1_500_000)));
    await appendLine(path, claudeUser("after"));
    const second = await tail(path, root, first?.cursor);
    expect(texts(second)).toEqual([]);
    expect(texts(await tail(path, root, second?.cursor))).toEqual(["after"]);
  });
});

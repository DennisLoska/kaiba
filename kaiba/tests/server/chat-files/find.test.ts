import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createFileFinder, MAX_FILE_BYTES, MAX_VIDEO_BYTES, type SessionPlaces } from "../../../server/chat-files/find.ts";

const PNG = Buffer.from("89504e470d0a1a0a", "hex");
const ID = "00000000-0000-4000-8000-000000000001";
const THREAD = "7143664b-212c-4408-ad81-b85a5d6811a8";
const FILE_ID = "261fca82-eb75-4247-a65c-43023d41769e";

const tempDirs: string[] = [];
afterEach(async () => {
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function write(path: string, content: string | Buffer = PNG): Promise<string> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, content);
  return path;
}

/** A home with a checkout, a linked worktree, and the folders of T3 Code, Claude Code and `epic-gate`. */
async function setup() {
  const home = await realpath(await mkdtemp(join(tmpdir(), "kaiba-files-test-")));
  tempDirs.push(home);
  const repo = join(home, "work/app");
  const worktree = join(home, ".t3/worktrees/app/feat-a");
  await mkdir(join(repo, ".git"), { recursive: true });
  await write(join(worktree, ".git"), `gitdir: ${repo}/.git/worktrees/feat-a\n`);
  const find = createFileFinder({
    homeDir: home,
    agentWorldDir: join(home, "world"),
    sessionRoots: { t3code: join(home, ".t3/userdata") },
    env: { CLAUDE_CODE_TMPDIR: join(home, "tmp") },
  });
  const places = (change: Partial<SessionPlaces> = {}): SessionPlaces => ({
    sessions: [{ provider: "claudeAgent", nativeId: ID, cwd: worktree }],
    nodes: [],
    ...change,
  });
  const typeOf = async (path: string, given = places()) => (await find(path, [given]))?.type ?? null;
  return { home, repo, worktree, find, places, typeOf };
}

describe("what a session can show", () => {
  test("images and HTML files of its checkout, by absolute, relative and home path", async () => {
    const { home, worktree, find, places, typeOf } = await setup();
    for (const [name, type] of [
      ["a.png", "image/png"],
      ["b.JPG", "image/jpeg"],
      ["c.jpeg", "image/jpeg"],
      ["d.gif", "image/gif"],
      ["e.webp", "image/webp"],
      ["f.svg", "image/svg+xml"],
      ["g.html", "text/html; charset=utf-8"],
      ["h.htm", "text/html; charset=utf-8"],
    ] as const) {
      const path = await write(join(worktree, "docs", name));
      expect(await typeOf(path)).toBe(type);
    }
    expect(await typeOf("docs/a.png")).toBe("image/png");
    expect(await typeOf("./docs/../docs/a.png")).toBe("image/png");
    expect(await typeOf(`~${worktree.slice(home.length)}/docs/a.png`)).toBe("image/png");
    expect(Buffer.from((await find("docs/a.png", [places()]))?.bytes ?? [])).toEqual(PNG);
  });

  test("videos of its checkout, which can be larger than images", async () => {
    const { worktree, typeOf } = await setup();
    for (const [name, type] of [
      ["a.mp4", "video/mp4"],
      ["b.m4v", "video/mp4"],
      ["c.WEBM", "video/webm"],
      ["d.mov", "video/quicktime"],
      ["e.ogv", "video/ogg"],
    ] as const) {
      await write(join(worktree, name));
      expect(await typeOf(name)).toBe(type);
    }
    await write(join(worktree, "long.mp4"), Buffer.alloc(MAX_FILE_BYTES + 1));
    await write(join(worktree, "huge.mp4"), Buffer.alloc(MAX_VIDEO_BYTES + 1));
    expect(await typeOf("long.mp4")).toBe("video/mp4");
    expect(await typeOf("huge.mp4")).toBeNull();
  });

  test("the whole checkout of a session that started in one of its folders", async () => {
    const { worktree, places, typeOf } = await setup();
    await write(join(worktree, "shot.png"));
    await write(join(worktree, "app/inner.png"));
    const inside = places({ sessions: [{ provider: "codex", nativeId: ID, cwd: join(worktree, "app") }] });
    expect(await typeOf("inner.png", inside)).toBe("image/png");
    expect(await typeOf("shot.png", inside)).toBe("image/png");
    expect(await typeOf("../shot.png", inside)).toBe("image/png");
  });

  test("the folder that a tool for screenshots writes to, although it is hidden", async () => {
    const { worktree, typeOf } = await setup();
    await write(join(worktree, "demo/.verify/runs/1/after.png"));
    expect(await typeOf("demo/.verify/runs/1/after.png")).toBe("image/png");
  });

  test("the temp folder of Claude Code for this session, and not that of another one", async () => {
    const { home, worktree, typeOf } = await setup();
    const slug = worktree.replace(/[^A-Za-z0-9]/g, "-");
    const root = join(home, "tmp", `claude-${process.getuid?.()}`, slug);
    expect(await typeOf(await write(join(root, ID, "scratchpad/a.png")))).toBe("image/png");
    expect(await typeOf(await write(join(root, "another", "scratchpad/a.png")))).toBeNull();
  });

  test("the temp folder that `epic-gate` gave to its issue, and not that of another one", async () => {
    const { home, places, typeOf } = await setup();
    const mine = await write(join(home, "world/tmp/example-app-42/43/a.png"));
    const other = await write(join(home, "world/tmp/example-app-42/44/a.png"));
    const node = places({ nodes: [{ epicId: "example-app-42", issue: "43" }] });
    expect(await typeOf(mine, node)).toBe("image/png");
    expect(await typeOf(other, node)).toBeNull();
    expect(await typeOf(mine)).toBeNull();
  });

  test("the attachments of its own thread in T3 Code", async () => {
    const { home, places, typeOf } = await setup();
    const folder = join(home, ".t3/userdata/attachments");
    const mine = await write(join(folder, `${THREAD}-${FILE_ID}.png`));
    const page = await write(join(folder, `${THREAD}-${FILE_ID}-html.html`));
    // T3 Code puts the type of some files before the extension as well.
    const clip = await write(join(folder, `${THREAD}-${FILE_ID}-mp4.mp4`));
    const recording = await write(join(folder, `${THREAD}-${FILE_ID}.m4v`));
    const other = await write(join(folder, `${ID}-${FILE_ID}.png`));
    const longer = await write(join(folder, `${THREAD}-x-${FILE_ID}.png`));
    const thread = places({ sessions: [{ provider: "t3code", nativeId: THREAD, cwd: null }] });
    expect(await typeOf(mine, thread)).toBe("image/png");
    expect(await typeOf(page, thread)).toBe("text/html; charset=utf-8");
    expect(await typeOf(clip, thread)).toBe("video/mp4");
    expect(await typeOf(recording, thread)).toBe("video/mp4");
    expect(await typeOf(other, thread)).toBeNull();
    expect(await typeOf(longer, thread)).toBeNull();
    expect(await typeOf(mine)).toBeNull();
    // T3 Code writes the ID of such a thread with other characters in the name of a file.
    const launched = await write(join(folder, `mcp-launch-0d-${FILE_ID}.png`));
    expect(await typeOf(launched, places({ sessions: [{ provider: "t3code", nativeId: "mcp:launch:0d", cwd: null }] }))).toBe("image/png");
  });
});

describe("what no session can show", () => {
  test("a path that leads out of the checkout", async () => {
    const { home, repo, worktree, typeOf } = await setup();
    await write(join(home, "outside.png"));
    await write(join(repo, "main.png"));
    await write(`${worktree}-b/a.png`);
    for (const path of [
      "../../../../outside.png",
      `${worktree}/../../../../outside.png`,
      `${worktree}/docs/../../../../../outside.png`,
      join(home, "outside.png"),
      "~/outside.png",
      join(repo, "main.png"),
      `${worktree}-b/a.png`,
      "/etc/passwd.png",
      "..%2f..%2foutside.png",
      `file://${home}/outside.png`,
      "https://example.com/a.png",
      "//example.com/a.png",
      "a.png\0.txt",
      "",
      "/",
      ".",
    ]) {
      expect([path, await typeOf(path)]).toEqual([path, null]);
    }
  });

  test("what a symlink leads to outside of it, whether it is a file or a folder", async () => {
    const { home, worktree, typeOf } = await setup();
    await write(join(home, "private/id.png"), "a key");
    await symlink(join(home, "private/id.png"), join(worktree, "link.png"));
    await symlink(join(home, "private"), join(worktree, "folder"));
    await symlink("../../../../private/id.png", join(worktree, "relative.png"));
    for (const path of ["link.png", "folder/id.png", "relative.png"]) {
      expect([path, await typeOf(path)]).toEqual([path, null]);
    }
  });

  test("what a symlink in the place of a temp folder leads to", async () => {
    const { home, worktree, places, typeOf } = await setup();
    const file = await write(join(home, "pictures/a.png"));
    const claude = join(home, "tmp", `claude-${process.getuid?.()}`, worktree.replace(/[^A-Za-z0-9]/g, "-"));
    await mkdir(claude, { recursive: true });
    await symlink(home, join(claude, ID));
    await mkdir(join(home, "world/tmp"), { recursive: true });
    await symlink(home, join(home, "world/tmp/example-app-42"));
    await mkdir(join(home, "43"));
    await write(join(home, "43/a.png"));
    const node = places({ nodes: [{ epicId: "example-app-42", issue: "43" }] });
    expect(await typeOf(file, node)).toBeNull();
    expect(await typeOf(join(home, "43/a.png"), node)).toBeNull();
  });

  test("a file of another type behind a link with the name of an image", async () => {
    const { worktree, typeOf } = await setup();
    await write(join(worktree, "settings.json"), "{}");
    await symlink("settings.json", join(worktree, "settings.png"));
    expect(await typeOf("settings.png")).toBeNull();
  });

  test("hidden files, hidden folders and folders for secrets", async () => {
    const { worktree, typeOf } = await setup();
    await write(join(worktree, ".ssh/id.png"));
    for (const path of [
      ".hidden.png",
      ".env.png",
      ".git/a.png",
      ".ssh/id.png",
      ".config/a.html",
      ".verify/.auth/a.png",
      "secrets/a.png",
      "app/Secret/a.png",
      "credentials/a.png",
    ]) {
      await write(join(worktree, path)).catch(() => {});
      expect([path, await typeOf(path)]).toEqual([path, null]);
    }
    await symlink(".ssh", join(worktree, "keys"));
    expect(await typeOf("keys/id.png")).toBeNull();
  });

  test("other types, folders, empty files and files that are too large", async () => {
    const { worktree, typeOf } = await setup();
    for (const name of ["a.txt", "a.ts", "a.pdf", "a.mkv", "a.xhtml", "a.svgz", "a.html.bak", "png"]) {
      await write(join(worktree, name));
      expect([name, await typeOf(name)]).toEqual([name, null]);
    }
    await mkdir(join(worktree, "folder.png"));
    await write(join(worktree, "empty.png"), "");
    await write(join(worktree, "large.png"), Buffer.alloc(MAX_FILE_BYTES + 1));
    await write(join(worktree, "full.png"), Buffer.alloc(MAX_FILE_BYTES));
    for (const name of ["folder.png", "empty.png", "large.png"]) {
      expect([name, await typeOf(name)]).toEqual([name, null]);
    }
    expect(await typeOf("full.png")).toBe("image/png");
  });

  test("anything of a folder that is no checkout, or of a checkout that is the home folder", async () => {
    const { home, places, typeOf } = await setup();
    const at = (cwd: string) => places({ sessions: [{ provider: "claudeAgent", nativeId: ID, cwd }] });
    await write(join(home, "notes/a.png"));
    expect(await typeOf("a.png", at(join(home, "notes")))).toBeNull();
    // Some people keep their dotfiles in a repo like this.
    await mkdir(join(home, ".git"));
    await write(join(home, "a.png"));
    expect(await typeOf("a.png", at(home))).toBeNull();
    expect(await typeOf("a.png", at(join(home, "notes")))).toBeNull();
    expect(await typeOf("a.png", at("/"))).toBeNull();
    expect(await typeOf("a.png", at(join(home, "gone")))).toBeNull();
  });

  test("a folder of T3 Code without `KAIBA_T3_SESSIONS`", async () => {
    const { home, places } = await setup();
    const find = createFileFinder({ homeDir: home, agentWorldDir: join(home, "world"), sessionRoots: { t3code: null }, env: {} });
    const file = await write(join(home, ".t3/userdata/attachments", `${THREAD}-${FILE_ID}.png`));
    expect(await find(file, [places({ sessions: [{ provider: "t3code", nativeId: THREAD, cwd: null }] })])).toBeNull();
  });
});

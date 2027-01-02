import { afterEach, describe, expect, test } from "bun:test";
import { cp, mkdir, readdir, readFile, stat, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { uploadChatAttachment } from "@pelen/kit/chat";
import { loadConfig } from "../../server/config.ts";
import { startServer } from "../../server/main.ts";
import type { CliCall, RunCli } from "../../server/sessions/processes.ts";
import { createSessionService } from "../../server/sessions/service.ts";
import { createUploads } from "../../server/uploads/index.ts";
import type { NodeSessionsResponse } from "../../src/shared/sessions.ts";
import {
  MAX_UPLOAD_BYTES,
  type UploadResponse,
} from "../../src/shared/uploads.ts";
import { GOLDEN } from "../fixtures.ts";
import { claudeUser, makeHost, makeTempDir, until, uuid, writeLines } from "./sessions/helpers.ts";

const EPIC = "example-app-42";
const HOST = "flux.example.ts.net";
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

/** The real server with two Claude Code sessions of issue 43, whose turns only are recorded. */
async function start() {
  const home = await makeTempDir();
  const host = await makeHost(home);
  const repo = join(home, "repo");
  await mkdir(join(repo, ".git"), { recursive: true });
  await mkdir(join(home, ".claude", "sessions"), { recursive: true });
  for (const n of [1, 2]) {
    await writeLines(join(home, ".claude", "projects", "-repo", `${uuid(n)}.jsonl`), [
      claudeUser("Implement issue #43 of epic #42", { cwd: repo }),
    ]);
  }
  const epicDir = join(home, "epic");
  await cp(GOLDEN, epicDir, { recursive: true });
  await writeLines(join(home, "world", "registry", `${EPIC}.json`), [
    { v: 1, epic_id: EPIC, dir: epicDir, repo: "example/app", registered_at: "2026-01-05T10:00:00.000Z" },
  ]);
  const config = loadConfig({
    HOME: home,
    PATH: host.bin,
    KAIBA_PORT: "0",
    KAIBA_AGENT_WORLD_DIR: join(home, "world"),
    KAIBA_DIST_DIR: join(home, "dist"),
    KAIBA_DRM_DIR: join(home, "drm"),
    KAIBA_PROC_DIR: host.options.procDir,
    KAIBA_QUOTA_LEDGERS: "",
    KAIBA_TAILNET_HOST: HOST,
  });
  const calls: CliCall[] = [];
  const run: RunCli = async (call) => {
    calls.push(call);
  };
  const server = startServer({
    config,
    startIngestor: false,
    createSessions: (given, db) => createSessionService(given, db, { run, delivery: { retryMs: 20 } }),
  });
  cleanups.push(() => server.stop());
  await server.ingestor.pollOnce();
  const url = server.url;
  const listed = (await (await fetch(`${url}/api/epics/${EPIC}/nodes/issue:43/sessions`)).json()) as NodeSessionsResponse;
  const [first, second] = listed.sessions.map(({ id }) => id);
  if (!first || !second) throw new Error("No sessions");
  const upload = (
    session: string,
    name: string,
    bytes: Uint8Array | string,
    { type = "image/png", headers = {} }: { type?: string; headers?: Record<string, string | undefined> } = {},
  ) => {
    const all: Record<string, string | undefined> = {
      Origin: url,
      "Content-Type": type,
      "X-Pelen-Filename": encodeURIComponent(name),
      ...headers,
    };
    const sent = Object.entries(all).filter((entry): entry is [string, string] => entry[1] !== undefined);
    return fetch(`${url}/api/sessions/${session}/attachments`, { method: "POST", headers: sent, body: bytes as BodyInit });
  };
  const ref = async (...args: Parameters<typeof upload>) => (await (await upload(...args)).json()) as UploadResponse;
  const post = (session: string, body: unknown) =>
    fetch(`${url}/api/sessions/${session}/messages`, {
      method: "POST",
      headers: { Origin: url, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  const inputs = () => calls.map(({ input }) => input ?? "");
  return { home, config, repo, url, first, second, upload, ref, post, calls, inputs };
}

describe("a file for the agent of a session", () => {
  test("is stored privately and its path goes with the message", async () => {
    const { ref, post, first, config, inputs, url } = await start();
    const shot = await ref(first, "a shot (1).png", PNG);
    expect(shot).toEqual({
      id: expect.stringMatching(/^att_[0-9a-f]{32}$/),
      name: "a shot (1).png",
      mimeType: "image/png",
      size: PNG.length,
      url: `/api/sessions/${first}/attachments/${shot.id}`,
    });
    const notes = await ref(first, "notes.txt", "some notes", { type: "text/plain" });
    const response = await post(first, { text: "Look at these", attachments: [shot.id, notes.id] });
    expect(response.status).toBe(202);
    const shotPath = join(config.uploadsDir, first, shot.id, "a_shot_1_.png");
    const notesPath = join(config.uploadsDir, first, notes.id, "notes.txt");
    await until(() => inputs().length === 1, "the message");
    expect(inputs()[0]).toBe(
      `[From the user, sent via Kaiba]\nLook at these\n\n[Attached image "a_shot_1_.png" is saved at: ${shotPath}]` +
        `\n\n[Attached file "notes.txt" is saved at: ${notesPath}]`,
    );
    expect(new Uint8Array(await readFile(shotPath))).toEqual(PNG);
    for (const [path, mode] of [
      [config.uploadsDir, 0o700],
      [join(config.uploadsDir, first), 0o700],
      [join(config.uploadsDir, first, shot.id), 0o700],
      [shotPath, 0o600],
    ] as const) {
      expect((await stat(path)).mode & 0o777, path).toBe(mode);
    }
    // The chat shows the picture from its path.
    const shown = await fetch(`${url}/api/sessions/${first}/file?path=${encodeURIComponent(shotPath)}`);
    expect([shown.status, shown.headers.get("Content-Type")]).toEqual([200, "image/png"]);
  });

  test("can go alone, without a text", async () => {
    const { ref, post, first, inputs } = await start();
    const { id } = await ref(first, "a.png", PNG);
    expect((await post(first, { text: "", attachments: [id] })).status).toBe(202);
    await until(() => inputs().length === 1, "the message");
    expect(inputs()[0]).toStartWith('[From the user, sent via Kaiba]\n[Attached image "a.png" is saved at: ');
    for (const body of [{ text: "" }, { text: "", attachments: [] }, { text: "  ", attachments: [] }]) {
      expect((await post(first, body)).status, JSON.stringify(body)).toBe(400);
    }
  });

  test("belongs to its session only, and a wrong ID sends nothing", async () => {
    const { ref, post, first, second, inputs, url } = await start();
    const { id } = await ref(first, "a.png", PNG);
    expect((await post(second, { text: "Hi", attachments: [id] })).status).toBe(404);
    for (const attachments of [[`att_${"0".repeat(32)}`], [id, `att_${"1".repeat(32)}`]]) {
      expect((await post(first, { text: "Hi", attachments })).status).toBe(404);
    }
    for (const attachments of [["../../x"], [id, id], "x", [12], Array.from({ length: 5 }, () => id)]) {
      expect((await post(first, { text: "Hi", attachments })).status, JSON.stringify(attachments)).toBe(400);
    }
    expect((await fetch(`${url}/api/sessions/${second}/attachments/${id}`)).status).toBe(404);
    await Bun.sleep(50);
    expect(inputs()).toEqual([]);
  });

  test("never gets a name or a place that the client chose", async () => {
    const { upload, first, config, home } = await start();
    for (const name of ["../../../etc/passwd", "..", ".", "a/b.png", "a\\b.png", "a\u0000.png", "a\nb.png", "", "x".repeat(256)]) {
      expect((await upload(first, name, PNG)).status, JSON.stringify(name)).toBe(400);
    }
    for (const header of ["%", "%ZZ", "%C0%AF"]) {
      expect((await upload(first, "a", PNG, { headers: { "X-Pelen-Filename": header } })).status, header).toBe(400);
    }
    const hidden = (await (await upload(first, ".ssh-key", PNG)).json()) as UploadResponse;
    expect(await readdir(join(config.uploadsDir, first, hidden.id))).toEqual(["ssh-key"]);
    const long = (await (await upload(first, `${"é".repeat(120)}.png`, PNG)).json()) as UploadResponse;
    const [stored] = await readdir(join(config.uploadsDir, first, long.id));
    expect(Buffer.byteLength(stored ?? "")).toBeLessThanOrEqual(200);
    expect(stored).toEndWith(".png");
    expect((await readdir(home)).includes("passwd")).toBe(false);
  });

  test("has a size limit and needs bytes", async () => {
    const { upload, ref, post, first, inputs } = await start();
    expect((await upload(first, "a.png", new Uint8Array(0))).status).toBe(400);
    expect((await upload(first, "a.png", new Uint8Array(MAX_UPLOAD_BYTES + 1))).status).toBe(413);
    const ids: string[] = [];
    for (let n = 0; n < 3; n++) ids.push((await ref(first, `${n}.bin`, new Uint8Array(MAX_UPLOAD_BYTES), { type: "application/octet-stream" })).id);
    expect((await post(first, { text: "Too much", attachments: ids })).status).toBe(413);
    expect((await post(first, { text: "Fine", attachments: ids.slice(0, 2) })).status).toBe(202);
    await until(() => inputs().length === 1, "the message");
  });

  test("needs the operator, the Origin of Kaiba, the name header and a known session", async () => {
    const { upload, first, url } = await start();
    const over = (headers: Record<string, string | undefined>) => upload(first, "a.png", PNG, { headers });
    expect((await over({ Host: HOST, Origin: `https://${HOST}` })).status).toBe(403);
    expect((await over({ Origin: "https://evil.example.com" })).status).toBe(403);
    expect((await over({ Origin: undefined })).status).toBe(403);
    expect((await over({ "X-Pelen-Filename": undefined })).status).toBe(415);
    expect((await over({ "Content-Type": "nonsense" })).status).toBe(415);
    expect((await upload("0".repeat(32), "a.png", PNG)).status).toBe(404);
    expect((await upload(uuid(1), "a.png", PNG)).status).toBe(405);
    const chunks = new ReadableStream({
      start(controller) {
        controller.enqueue(PNG);
        controller.close();
      },
    });
    const streamed = await fetch(`${url}/api/sessions/${first}/attachments`, {
      method: "POST",
      headers: { Origin: url, "Content-Type": "image/png", "X-Pelen-Filename": "a.png" },
      body: chunks,
    });
    expect(streamed.status).toBe(411);
  });

  test("can be removed again, and a picture of it read by the operator", async () => {
    const { ref, post, first, second, url } = await start();
    const shot = await ref(first, "a.png", PNG);
    const read = await fetch(url + shot.url);
    expect([read.status, read.headers.get("Content-Type"), read.headers.get("X-Content-Type-Options")]).toEqual([200, "image/png", "nosniff"]);
    expect(read.headers.get("Content-Security-Policy")).toContain("sandbox");
    expect(read.headers.get("Cross-Origin-Resource-Policy")).toBe("same-origin");
    expect(new Uint8Array(await read.arrayBuffer())).toEqual(PNG);
    expect((await fetch(url + shot.url, { headers: { Host: HOST } })).status).toBe(401);
    const svg = await ref(first, "a.svg", "<svg onload='x'/>", { type: "image/svg+xml" });
    expect((await fetch(url + svg.url)).status).toBe(404);

    const remove = (path: string, headers: Record<string, string> = { Origin: url }) => fetch(url + path, { method: "DELETE", headers });
    expect((await remove(shot.url, {})).status).toBe(403);
    expect((await remove(`/api/sessions/${second}/attachments/${shot.id}`)).status).toBe(404);
    expect((await remove(shot.url)).status).toBe(204);
    expect((await remove(shot.url)).status).toBe(404);
    expect((await post(first, { text: "Hi", attachments: [shot.id] })).status).toBe(404);
  });

  test("works with the upload helper of @pelen/kit", async () => {
    const { first, url } = await start();
    const file = new File([PNG], "shot é.png", { type: "image/png" });
    const ref = await uploadChatAttachment(file, {
      url: `${url}/api/sessions/${first}/attachments`,
      headers: { Origin: url },
    });
    expect(ref).toMatchObject({ name: "shot é.png", size: PNG.length });
  });
});

describe("the store", () => {
  const session = "a".repeat(32);

  test("has a limit for everything in it, and forgets old files", async () => {
    const home = await makeTempDir();
    let now = Date.now();
    const uploads = createUploads({ dir: join(home, "uploads"), maxTotalBytes: 25, now: () => now });
    const save = () => uploads.save(session, { name: "a.png", type: "image/png", bytes: PNG });
    const first = save();
    expect(first.ok).toBe(true);
    expect(save().ok).toBe(true);
    expect(save()).toMatchObject({ ok: false, status: 507 });
    now += 8 * 24 * 60 * 60_000;
    const later = save();
    expect(later.ok).toBe(true);
    expect(uploads.find(session, first.ok ? first.value.id : "")).toBeNull();
  });

  test("follows no symlink out of its folder and takes only its own IDs", async () => {
    const home = await makeTempDir();
    const dir = join(home, "uploads");
    await mkdir(dir);
    await writeFile(join(home, "secret.png"), "secret");
    const uploads = createUploads({ dir });
    await symlink(home, join(dir, session));
    expect(() => uploads.save(session, { name: "a.png", type: "image/png", bytes: PNG })).toThrow("symlink");
    expect(uploads.find(session, `att_${"0".repeat(32)}`)).toBeNull();
    const other = "b".repeat(32);
    const saved = uploads.save(other, { name: "a.png", type: "image/png", bytes: PNG });
    const id = saved.ok ? saved.value.id : "";
    expect(uploads.find("../b", id)).toBeNull();
    expect(uploads.find(other, "../x")).toBeNull();
    expect(uploads.remove("..", id)).toBe(false);
    await symlink(join(home, "secret.png"), join(dir, other, id, "b.png"));
    expect(uploads.find(other, id)?.name).not.toBe("b.png");
  });
});

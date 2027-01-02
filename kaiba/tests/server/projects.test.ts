import { afterEach, expect, test } from "bun:test";
import { mkdir, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Hono } from "hono";
import { createProjects } from "../../server/projects/index.ts";
import { projectRoutes } from "../../server/projects/route.ts";
import { ASSET_CSP, securityHeaders } from "../../server/security.ts";
import type { ProjectsResponse } from "../../src/shared/projects.ts";
import { parse, projectSchema } from "../../src/shared/schemas.ts";
import { makeCheckout, makeTempDir, makeUserdata, removeTempDirs, writeProjects } from "./launches/helpers.ts";

afterEach(removeTempDirs);

const SVG = '<svg xmlns="http://www.w3.org/2000/svg"/>';

async function setup() {
  const home = await makeTempDir();
  const userdata = await makeUserdata(home);
  const app = await makeCheckout(join(home, "work", "app"), "git@github.com:Example/App.git");
  await writeFile(join(app, "icon-512.png"), "png of the app");
  const plain = await makeCheckout(join(home, "work", "plain"), "https://gitlab.com/example/plain.git");
  await mkdir(join(plain, "public"));
  await writeFile(join(plain, "public", "favicon.svg"), SVG);
  const bare = join(home, "work", "bare");
  await mkdir(bare);
  const outside = join(home, "secret.svg");
  await writeFile(outside, "<svg>secret</svg>");
  writeProjects(userdata, [
    { id: "app", title: "App", folder: app, favicon: join(app, "icon-512.png") },
    { id: "mcp:plain-1", title: "plain", folder: plain },
    { id: "bare", title: "bare", folder: bare },
    { id: "gone", title: "gone", folder: join(home, "work", "gone") },
    { id: "deleted", title: "deleted", folder: app, deletedAt: "2026-01-05T10:00:00.000Z" },
    { id: "archived", title: "archived", folder: app, archivedAt: "2026-01-05T10:00:00.000Z" },
    // Rows that T3 Code would not write, and that must not get out.
    { id: "../x", title: "bad id", folder: app },
    { id: "relative", title: "relative", folder: "work/app" },
  ]);
  const env = { PATH: "/usr/bin:/bin", HOME: home };
  let now = 1_000_000;
  const projects = createProjects({ userdataDir: userdata, env, now: () => now });
  const server = new Hono();
  server.use(securityHeaders());
  server.route("/", projectRoutes(projects));
  const get = (path: string, headers: Record<string, string> = {}) => server.request(path, { headers });
  const list = async () => (await (await get("/api/projects")).json()) as ProjectsResponse;
  return { home, userdata, app, plain, bare, outside, env, get, list, projects, later: (ms: number) => void (now += ms) };
}

test("lists the projects of T3 Code with their repo on GitHub and whether they have a logo", async () => {
  const { app, plain, bare, home, list } = await setup();
  const { projects, unavailable } = await list();
  expect(unavailable).toBeNull();
  expect(projects).toEqual([
    { id: "app", title: "App", folder: app, repo: "example/app", icon_url: "/api/projects/app/icon" },
    { id: "bare", title: "bare", folder: bare, repo: null, icon_url: null },
    { id: "gone", title: "gone", folder: join(home, "work", "gone"), repo: null, icon_url: null },
    { id: "mcp:plain-1", title: "plain", folder: plain, repo: null, icon_url: "/api/projects/mcp%3Aplain-1/icon" },
  ]);
  for (const project of projects) parse(projectSchema, project);
});

test("serves the logo of a project, under a policy that runs no SVG", async () => {
  const { get } = await setup();
  const app = await get("/api/projects/app/icon");
  expect([app.status, app.headers.get("Content-Type"), await app.text()]).toEqual([200, "image/png", "png of the app"]);
  const plain = await get("/api/projects/mcp%3Aplain-1/icon");
  expect([plain.status, plain.headers.get("Content-Type"), await plain.text()]).toEqual([200, "image/svg+xml", SVG]);
  expect(plain.headers.get("Content-Security-Policy")).toBe(ASSET_CSP);
  expect(plain.headers.get("X-Content-Type-Options")).toBe("nosniff");
  const again = await get("/api/projects/mcp%3Aplain-1/icon", { "If-None-Match": plain.headers.get("ETag") ?? "" });
  expect(again.status).toBe(304);
});

test("no logo leads out of the checkout of its project", async () => {
  const { home, userdata, outside, env } = await setup();
  const escape = async (name: string, prepare: (folder: string) => Promise<string | null>) => {
    const folder = join(home, "escapes", name);
    await mkdir(folder, { recursive: true });
    const favicon = await prepare(folder);
    writeProjects(userdata, [{ id: name, title: name, folder, favicon }]);
    const projects = createProjects({ userdataDir: userdata, env });
    expect(await projects.icon(name), name).toBeNull();
    expect((await projects.list()).projects.find(({ id }) => id === name)?.icon_url, name).toBeNull();
  };
  await escape("absolute", async () => outside);
  await escape("dots", async () => "../../secret.svg");
  await escape("link", async (folder) => {
    await symlink(outside, join(folder, "favicon.svg"));
    return "favicon.svg";
  });
  await escape("folder-link", async (folder) => {
    await symlink(home, join(folder, "public"));
    await writeFile(join(home, "favicon.svg"), "<svg>outside</svg>");
    return "public/favicon.svg";
  });
  await escape("no-image", async (folder) => {
    await writeFile(join(folder, ".env"), "SECRET=1");
    return ".env";
  });
  await escape("too-large", async (folder) => {
    await writeFile(join(folder, "big.png"), new Uint8Array(513 * 1024));
    return "big.png";
  });
});

test("an unknown project, a deleted one and a path as the ID get 404", async () => {
  const { get } = await setup();
  for (const id of ["nothing", "deleted", "archived", "..%2Fapp", "%2Fetc%2Fpasswd", "gone", "bare"]) {
    expect((await get(`/api/projects/${id}/icon`)).status, id).toBe(404);
  }
});

test("says why there are no projects", async () => {
  const off = createProjects({ userdataDir: null, env: {} });
  expect(await off.list()).toEqual({ projects: [], unavailable: "Kaiba does not read T3 Code here. Set KAIBA_T3_SESSIONS" });
  expect(await off.find("app")).toBeNull();
  const home = await makeTempDir();
  const userdata = await makeUserdata(home);
  await writeFile(join(userdata, "statev2.sqlite"), "no database");
  const broken = createProjects({ userdataDir: userdata, env: {} });
  expect(await broken.list()).toEqual({ projects: [], unavailable: "Kaiba cannot read the projects of T3 Code" });
});

test("does not ask Git again for a while", async () => {
  const { list, app, later } = await setup();
  const repoOf = async () => (await list()).projects.find(({ id }) => id === "app")?.repo;
  expect(await repoOf()).toBe("example/app");
  Bun.spawnSync(["/usr/bin/git", "remote", "set-url", "origin", "git@github.com:example/other.git"], { cwd: app });
  expect(await repoOf()).toBe("example/app");
  later(10 * 60_000);
  expect(await repoOf()).toBe("example/other");
});

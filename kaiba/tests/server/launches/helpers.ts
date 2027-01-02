import { Database } from "bun:sqlite";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const tempDirs: string[] = [];

export async function makeTempDir(): Promise<string> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "kaiba-projects-test-")));
  tempDirs.push(dir);
  return dir;
}

/** For `afterEach` of every file. */
export async function removeTempDirs(): Promise<void> {
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true });
}

export interface ProjectRow {
  id: string;
  title: string;
  folder: string;
  favicon?: string | null;
  deletedAt?: string;
  archivedAt?: string;
  pinnedAt?: string;
}

/** The table of T3 Code, as far as Kaiba reads it. */
export function writeProjects(userdata: string, rows: readonly ProjectRow[]): void {
  const db = new Database(join(userdata, "statev2.sqlite"), { create: true });
  db.exec(`CREATE TABLE IF NOT EXISTS projection_projects (project_id TEXT PRIMARY KEY, title TEXT NOT NULL,
    workspace_root TEXT NOT NULL, deleted_at TEXT, favicon_path TEXT, pinned_at TEXT, archived_at TEXT)`);
  const insert = db.query("INSERT INTO projection_projects VALUES (?, ?, ?, ?, ?, ?, ?)");
  for (const row of rows) {
    insert.run(row.id, row.title, row.folder, row.deletedAt ?? null, row.favicon ?? null, row.pinnedAt ?? null, row.archivedAt ?? null);
  }
  db.close();
}

/** A real Git checkout with this origin, or with none. */
export async function makeCheckout(folder: string, origin: string | null): Promise<string> {
  await mkdir(folder, { recursive: true });
  const env = { PATH: "/usr/bin:/bin", HOME: folder, GIT_CONFIG_GLOBAL: "/dev/null" };
  const git = (...args: string[]) => {
    const result = Bun.spawnSync(["git", ...args], { cwd: folder, env });
    if (result.exitCode !== 0) throw new Error(result.stderr.toString());
  };
  git("init", "-q", "-b", "main");
  if (origin) git("remote", "add", "origin", origin);
  return folder;
}

export async function makeUserdata(home: string): Promise<string> {
  const userdata = join(home, "t3", "userdata");
  await mkdir(userdata, { recursive: true });
  await writeFile(join(userdata, "environment-id"), "env-1\n");
  return userdata;
}

import { Database } from "bun:sqlite";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { T3_DATABASE } from "../../server/config.ts";
import { KaibaDb } from "../../server/db.ts";
import { createLaunches, type Launches } from "../../server/launches/index.ts";
import { createProjects } from "../../server/projects/index.ts";
import { ExitError } from "../../server/sessions/processes.ts";
import type { EpicState } from "../../src/shared/contracts.ts";

/**
 * The projects of a fake T3 Code, and epics that are "started" without one. By its name, an epic is soon the
 * golden one ("created soon"), fails ("cannot start"), or stays starting.
 */
export async function fixtureLaunches({ epic_id, epic }: EpicState, home: string, env: Record<string, string>, checkout: string) {
  const userdataDir = join(home, "t3", "userdata");
  await mkdir(userdataDir, { recursive: true });
  await writeFile(join(userdataDir, "environment-id"), "example\n");
  const db = new Database(join(userdataDir, T3_DATABASE), { create: true });
  db.exec(`CREATE TABLE projection_projects (project_id TEXT PRIMARY KEY, title TEXT NOT NULL,
    workspace_root TEXT NOT NULL, deleted_at TEXT, favicon_path TEXT, pinned_at TEXT, archived_at TEXT)`);
  const insert = db.query("INSERT INTO projection_projects VALUES (?, ?, ?, NULL, ?, NULL, NULL)");
  insert.run("project-example", "Example app", checkout, "logo.svg");
  insert.run("project-notes", "Notes", dirname(checkout), null);
  db.close();
  await writeFile(
    join(checkout, "logo.svg"),
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><circle cx="4" cy="4" r="4" fill="teal"/></svg>',
  );
  const projects = createProjects({ userdataDir, env });
  const url = epic.orchestrator_url ?? "";
  const all = new Map<string, Launches>();
  /** One per test, as with the chats. */
  const launchesOf = (name: string): Launches => {
    const known = all.get(name);
    if (known) return known;
    const store = new KaibaDb(":memory:");
    const launches = createLaunches({
      db: {
        getLaunch: (id) => store.getLaunch(id),
        listLaunches: () => store.listLaunches(),
        saveLaunch: (launch) => store.saveLaunch(launch),
        deleteLaunch: (id) => store.deleteLaunch(id),
        orchestratorUrls: () => [{ epic_id, url }],
      },
      projects,
      userdataDir,
      env,
      async run({ args }) {
        const title = args[args.indexOf("--title") + 1] ?? "";
        if (title.includes("cannot start")) throw new ExitError(1, "`t3` ended with code 1");
        // The thread of the golden epic.
        return JSON.stringify({ threadId: title.includes("created soon") ? "42" : "thread-fixture" });
      },
    });
    all.set(name, launches);
    return launches;
  };
  return { projects, launchesOf };
}

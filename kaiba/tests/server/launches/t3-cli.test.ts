import { afterEach, describe, expect, test } from "bun:test";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { KaibaDb } from "../../../server/db.ts";
import { createLaunches } from "../../../server/launches/index.ts";
import { makeTempDir, makeUserdata, removeTempDirs } from "./helpers.ts";

afterEach(removeTempDirs);

/** A real `t3` on the PATH, which writes down what it got and then runs `then`. */
async function setup(then: string) {
  const home = await makeTempDir();
  const userdata = await makeUserdata(home);
  const bin = join(home, "bin");
  await mkdir(bin);
  await writeFile(join(bin, "t3"), `#!/bin/sh
for arg in "$@"; do echo "$arg"; done > "${home}/args"
/bin/cat > "${home}/stdin"
${then}
`);
  await chmod(join(bin, "t3"), 0o755);
  const launches = createLaunches({
    db: new KaibaDb(":memory:"),
    projects: { find: async (id) => ({ id, title: "App", folder: home, repo: null, icon_url: null }) },
    userdataDir: userdata,
    env: { PATH: bin, HOME: home },
  });
  const start = () => launches.start({ draft_id: "draft-0001", project_id: "app-1", name: "Offline", instructions: "Do it" });
  return { home, userdata, start };
}

describe("the start of a thread through `t3`", () => {
  test("gets the arguments and the message, and gives the thread ID from stdout", async () => {
    const { home, start } = await setup(`echo '{"threadId":"thread-7","projectId":"app-1","runId":null}'`);
    expect(await start()).toMatchObject({ status: 202, launch: { state: "starting", thread_id: "thread-7" } });
    expect((await readFile(join(home, "args"), "utf8")).split("\n").slice(0, 7)).toEqual([
      "thread", "start", "app-1", "-", "--title", "orchestrator: Offline", "--json",
    ]);
    expect(await readFile(join(home, "stdin"), "utf8")).toContain("Use the kaiba skill");
  });

  test("can try again only when stderr says that no thread was asked for", async () => {
    const before = await setup(`echo "No running T3 Code server uses /x. Start T3 Code, then retry." >&2; exit 1`);
    expect(await before.start()).toMatchObject({ launch: { state: "failed", retryable: true } });
    const after = await setup(`echo "The server sent an unexpected t3_thread_launch result." >&2; exit 1`);
    expect(await after.start()).toMatchObject({ launch: { state: "failed", retryable: false } });
  });
});

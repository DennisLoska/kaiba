import { expect, test } from "bun:test";
import { mkdir, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { createIconStore, findIcon } from "../../server/icons.ts";
import { makeTempDir } from "./sessions/helpers.ts";

const put = async (path: string, text = "<svg/>") => {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
};

test("takes what scales first, and then the one that is nearest to the root", async () => {
  const root = await makeTempDir();
  expect(await findIcon(root)).toBeNull();
  await put(join(root, "apps/web/public/favicon.ico"));
  expect(await findIcon(root)).toEqual({ path: join(root, "apps/web/public/favicon.ico"), type: "image/x-icon" });
  await put(join(root, "app/public/icon-192.png"));
  await put(join(root, "public/icon-192.png"));
  expect(await findIcon(root)).toEqual({ path: join(root, "public/icon-192.png"), type: "image/png" });
  await put(join(root, "docs/assets/logo.svg"));
  expect(await findIcon(root)).toEqual({ path: join(root, "docs/assets/logo.svg"), type: "image/svg+xml" });
});

test("follows no link, and takes no empty or huge file", async () => {
  const root = await makeTempDir();
  const other = await makeTempDir();
  await put(join(other, "favicon.svg"), "secret");
  await put(join(other, "logo.svg"), "secret");
  await symlink(join(other, "favicon.svg"), join(root, "favicon.svg"));
  await symlink(other, join(root, "public"));
  await put(join(root, "logo.png"), "");
  await put(join(root, "icon.png"), "x".repeat(512 * 1024 + 1));
  await mkdir(join(root, "app-icon.svg"));
  expect(await findIcon(root)).toBeNull();
});

test("an imported epic has the logo of another epic of its repo, and the file is checked again", async () => {
  const root = await makeTempDir();
  const other = await makeTempDir();
  const icon = join(root, "app/favicon.svg");
  await put(icon, "<svg>1</svg>");
  const clock = { now: 0 };
  const dirs: Record<string, string[]> = {
    "example/app": ["/imported/example-app-1", join(root, "app/.git/info/epics/example-app-42")],
    "example/site": ["/imported/example-site-1"],
  };
  const store = createIconStore({ epicDirs: (repo) => dirs[repo] ?? [] }, () => clock.now);
  expect(store.has("example/app")).toBe(false);
  await store.look(["example/app", "example/site", "example/app"]);
  expect([store.has("example/app"), store.has("example/site")]).toEqual([true, false]);
  const found = await store.read("example/app");
  expect([new TextDecoder().decode(found?.bytes), found?.type]).toEqual(["<svg>1</svg>", "image/svg+xml"]);
  expect(await store.read("example/site")).toBeNull();

  await Bun.file(icon).delete();
  await put(join(other, "x.svg"), "secret");
  await symlink(join(other, "x.svg"), icon);
  expect(await store.read("example/app")).toBeNull();
  await store.look(["example/app"]);
  expect(store.has("example/app")).toBe(false);
});

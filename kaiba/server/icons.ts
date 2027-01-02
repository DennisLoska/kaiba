import { readFile } from "node:fs/promises";
import { basename, dirname, extname, join, resolve } from "node:path";
import type { KaibaDb } from "./db.ts";
import { listDir, regularFileStat, verifyRegularFileInside } from "./fs-util.ts";
import { gitDirOf } from "./sessions/checkouts.ts";

/** An icon of an app with 1024 pixels fits. Anything larger is a picture and no logo. */
const MAX_ICON_BYTES = 512 * 1024;
/** A logo changes rarely, and a repo without one is looked at again after this. */
const TTL_MS = 10 * 60_000;

const TYPES: Readonly<Record<string, string>> = {
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
};
/** The best first: what scales, then what is large enough for a card. */
const NAMES = [
  "favicon.svg",
  "logo.svg",
  "app-icon.svg",
  "icon.svg",
  "logo.png",
  "app-icon.png",
  "icon-192.png",
  "icon.png",
  "icon-512.png",
  "apple-touch-icon.png",
  "logo.webp",
  "favicon.png",
  "favicon-32x32.png",
  "favicon.ico",
];
const APPS = ["", "app", "web", "client", "frontend", "site", "apps/web", "apps/app", "packages/app", "packages/web", "admin/web"];
const ASSETS = ["", "public", "static", "assets", "assets/images", "src/assets", "docs/assets"];
/** Nearer to the root is better, so an app in a folder does not stand for the whole repo. */
const DIRS = APPS.flatMap((app) => ASSETS.map((assets) => join(app, assets)));

export interface Icon {
  readonly path: string;
  readonly type: string;
}

export interface IconStore {
  /** Finds the icons of these repos, so that `has` knows them. */
  look(repos: Iterable<string>): Promise<void>;
  /** Whether the last look found one. */
  has(repo: string): boolean;
  read(repo: string): Promise<{ readonly bytes: Uint8Array<ArrayBuffer>; readonly type: string } | null>;
}

/** The first logo in a fixed list of places of a checkout. No link leads out of it. */
export async function findIcon(checkout: string): Promise<Icon | null> {
  const listed = await Promise.all(DIRS.map(async (dir) => ({ dir, names: new Set(await listDir(join(checkout, dir))) })));
  for (const name of NAMES) {
    for (const { dir, names } of listed) {
      const path = join(checkout, dir, name);
      const type = TYPES[extname(name)];
      if (!names.has(name) || !type || !(await verifyIcon(path, checkout))) continue;
      return { path, type };
    }
  }
  return null;
}

/**
 * The logo of a project: the one that T3 Code shows, if it is an image in the folder of the project, and
 * else the first of the usual places there. No link or path leads out of the folder.
 */
export async function findProjectIcon(folder: string, favicon: string | null): Promise<Icon | null> {
  if (favicon) {
    const path = resolve(folder, favicon);
    const type = TYPES[extname(path).toLowerCase()];
    if (type && (await verifyIcon(path, folder))) return { path, type };
  }
  return findIcon(folder);
}

/** Checked again, as the file can be another one by now. */
export async function readIcon(icon: Icon, folder: string): Promise<{ bytes: Uint8Array<ArrayBuffer>; type: string } | null> {
  const path = await verifyIcon(icon.path, folder);
  const bytes = path && (await readFile(path).catch(() => null));
  return bytes && bytes.length <= MAX_ICON_BYTES ? { bytes: new Uint8Array(bytes), type: icon.type } : null;
}

async function verifyIcon(path: string, checkout: string): Promise<string | null> {
  const stat = await regularFileStat(path);
  return stat && stat.size > 0 && stat.size <= MAX_ICON_BYTES ? verifyRegularFileInside(path, checkout) : null;
}

export function createIconStore(db: Pick<KaibaDb, "epicDirs">, now: () => number = Date.now): IconStore {
  const known = new Map<string, { readonly at: number; readonly found: Promise<(Icon & { checkout: string }) | null> }>();
  const ready = new Map<string, boolean>();

  /** An imported epic has no checkout, and another one of the same repo can have it. */
  const search = async (repo: string) => {
    const checkouts = new Set(db.epicDirs(repo).flatMap((dir) => checkoutOf(dir) ?? []));
    for (const checkout of checkouts) {
      const icon = await findIcon(checkout);
      if (icon) return { ...icon, checkout };
    }
    return null;
  };
  const find = (repo: string) => {
    const before = known.get(repo);
    const age = before ? now() - before.at : Number.POSITIVE_INFINITY;
    if (before && age >= 0 && age < TTL_MS) return before.found;
    const found = search(repo).catch((error) => {
      console.error(`kaiba: cannot look for the logo of ${repo}:`, error);
      return null;
    });
    known.set(repo, { at: now(), found });
    return found;
  };

  return {
    async look(repos) {
      await Promise.all([...new Set(repos)].map(async (repo) => ready.set(repo, (await find(repo)) !== null)));
    },
    has: (repo) => ready.get(repo) ?? false,
    async read(repo) {
      const icon = await find(repo);
      const read = icon && (await readIcon(icon, icon.checkout));
      if (!read) known.delete(repo);
      return read;
    },
  };
}

/** The main checkout that has this epic in its Git directory. */
function checkoutOf(epicDir: string): string | null {
  const gitDir = gitDirOf(epicDir);
  return gitDir && basename(gitDir) === ".git" ? dirname(gitDir) : null;
}

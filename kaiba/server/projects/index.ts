import { existsSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { PROJECT_ID_PATTERN, type Project, type ProjectsResponse } from "../../src/shared/projects.ts";
import { originRepo } from "../ai/repos.ts";
import { T3_DATABASE } from "../config.ts";
import { findProjectIcon, type Icon, readIcon } from "../icons.ts";
import { readDatabase } from "../sessions/database.ts";
import type { Env } from "../sessions/processes.ts";

const OFF = "Kaiba does not read T3 Code here. Set KAIBA_T3_SESSIONS";
const UNREADABLE = "Kaiba cannot read the projects of T3 Code";
/** A repo and a logo change rarely, and each look costs a program and many folders. */
const TTL_MS = 5 * 60_000;
const MAX_TITLE_CHARS = 200;

interface Row {
  readonly id: string;
  readonly title: string;
  readonly folder: string;
  readonly favicon: string | null;
}

interface Details {
  readonly repo: string | null;
  readonly icon: Icon | null;
}

/** T3 Code has a database that Kaiba cannot read now. */
export class ProjectsError extends Error {
  override name = "ProjectsError";
}

export interface Projects {
  list(): Promise<ProjectsResponse>;
  /** Null without such a project, or without T3 Code. Throws a `ProjectsError` when that cannot be told. */
  find(id: string): Promise<Project | null>;
  icon(id: string): Promise<{ bytes: Uint8Array<ArrayBuffer>; type: string } | null>;
}

export interface ProjectsOptions {
  /** The data folder of T3 Code, or null when Kaiba does not read it. */
  readonly userdataDir: string | null;
  readonly env: Env;
  readonly now?: () => number;
}

/** The projects of T3 Code on this host. A client only names their IDs, never a folder. */
export function createProjects({ userdataDir, env, now = Date.now }: ProjectsOptions): Projects {
  const known = new Map<string, { readonly at: number; readonly key: string; readonly details: Promise<Details> }>();

  const rows = async (): Promise<readonly Row[] | null> => {
    if (userdataDir === null) return [];
    const found = await readDatabase(join(userdataDir, T3_DATABASE), userdataDir, (db) =>
      db
        .query<Row, []>(
          `SELECT project_id AS id, title, workspace_root AS folder, favicon_path AS favicon FROM projection_projects
           WHERE deleted_at IS NULL AND archived_at IS NULL
           ORDER BY pinned_at IS NULL, title COLLATE NOCASE, project_id`,
        )
        .all(),
    );
    return (
      found?.filter(
        ({ id, title, folder }) =>
          PROJECT_ID_PATTERN.test(id) && typeof title === "string" && typeof folder === "string" && isAbsolute(folder),
      ) ?? null
    );
  };

  const detailsOf = ({ id, folder, favicon }: Row): Promise<Details> => {
    const key = JSON.stringify([folder, favicon]);
    const before = known.get(id);
    const age = before ? now() - before.at : Number.POSITIVE_INFINITY;
    if (before && before.key === key && age >= 0 && age < TTL_MS) return before.details;
    const details = Promise.all([
      // Only a checkout of its own: Git would also answer for a folder inside any other one.
      existsSync(join(folder, ".git")) ? originRepo(folder, env) : null,
      findProjectIcon(folder, favicon),
    ]).then(
      ([repo, icon]) => ({ repo, icon }),
      (error) => {
        console.error(`kaiba: cannot look at the project ${id}:`, error);
        known.delete(id);
        return { repo: null, icon: null };
      },
    );
    known.set(id, { at: now(), key, details });
    return details;
  };

  const toProject = async (row: Row): Promise<Project> => {
    const { repo, icon } = await detailsOf(row);
    const { id, title, folder } = row;
    const iconUrl = icon ? `/api/projects/${encodeURIComponent(id)}/icon` : null;
    return { id, title: title.slice(0, MAX_TITLE_CHARS), folder, repo, icon_url: iconUrl };
  };

  const rowOf = async (id: string): Promise<Row | null> => {
    const found = await rows();
    if (!found) throw new ProjectsError(UNREADABLE);
    return found.find((row) => row.id === id) ?? null;
  };

  return {
    async list() {
      if (userdataDir === null) return { projects: [], unavailable: OFF };
      const found = await rows();
      if (!found) return { projects: [], unavailable: UNREADABLE };
      return { projects: await Promise.all(found.map(toProject)), unavailable: null };
    },
    async find(id) {
      const row = await rowOf(id);
      return row && toProject(row);
    },
    async icon(id) {
      const row = await rowOf(id).catch(() => null);
      if (!row) return null;
      const { icon } = await detailsOf(row);
      const read = icon && (await readIcon(icon, row.folder));
      if (!read) known.delete(id);
      return read;
    },
  };
}

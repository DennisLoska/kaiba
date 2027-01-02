/**
 * The projects of T3 Code on this host, and the epics that were started from Kaiba. The page and the server
 * both import this file.
 *
 * - `GET /api/projects` answers with `ProjectsResponse`.
 * - `GET /api/projects/:id/icon` serves the logo of a project, or 404.
 * - `POST /api/epic-launches` takes `EpicLaunchRequest` and answers with `EpicLaunchResponse`: 202 while
 *   the launch is `starting` or `failed`, 200 once it is `created`. It is idempotent per `draft_id`: the
 *   same draft never starts a second thread. Only a failed launch with `retryable` starts again. It
 *   needs the operator, like every other write.
 * - `GET /api/epic-launches` answers with `EpicLaunchesResponse`: every launch that is not an epic yet,
 *   the oldest first.
 * - `GET /api/epic-launches/:draft_id` answers with `EpicLaunchResponse`, also for one that is an epic by now.
 * - `DELETE /api/epic-launches/:draft_id` forgets a launch and answers 204. It does not touch its thread.
 */

import type { EpicLaunch, Project } from "./schemas.ts";

export type { EpicLaunch, EpicLaunchRequest, Project } from "./schemas.ts";
export { LAUNCH_STATES, type LaunchState } from "./launch.ts";
export {
  DRAFT_ID_PATTERN,
  MAX_EPIC_NAME_CHARS,
  MAX_INSTRUCTIONS_CHARS,
  PROJECT_ID_PATTERN,
} from "./launch.ts";

export interface ProjectsResponse {
  projects: Project[];
  /** Why the list can be empty or old, or null. */
  unavailable: string | null;
}

export interface EpicLaunchResponse {
  launch: EpicLaunch;
}

export interface EpicLaunchesResponse {
  launches: EpicLaunch[];
}

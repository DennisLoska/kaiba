/** The limits of a launch. Apart, because `schemas.ts` needs them and `projects.ts` needs the schemas. */

/** An ID of T3 Code, such as a UUID or `mcp:<UUID>`. No dot or slash, so it is never a path. */
export const PROJECT_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9:_-]{0,127}$/;
/** The page makes one for each draft, best with `crypto.randomUUID()`. */
export const DRAFT_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{7,63}$/;
export const MAX_EPIC_NAME_CHARS = 120;
export const MAX_INSTRUCTIONS_CHARS = 8_000;

/**
 * `starting` from the request until an epic has the thread as its orchestrator, which is `created`.
 * `failed` when T3 Code did not start a thread, or did not say whether it did.
 */
export const LAUNCH_STATES = ["starting", "created", "failed"] as const;
export type LaunchState = (typeof LAUNCH_STATES)[number];

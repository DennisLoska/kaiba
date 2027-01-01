/** The start of a commit message in a title is no role. */
const COMMIT_TYPES: ReadonlySet<string> = new Set([
  "build", "chore", "ci", "docs", "feat", "fix", "perf", "refactor", "revert", "style", "test",
]);
/** Titles from before the rule about names had these with a capital letter. */
const KNOWN_ROLES: ReadonlySet<string> = new Set([
  "orchestrator", "implementer", "implementer-deep", "tester", "scout", "patch", "reviewer", "designer", "planner",
]);

/** The role of an agent from the title of its session, which is `<role>: <subject>`. Null for any other title. */
export function roleOf(title: string | null): string | null {
  const word = /^\s*([a-z][a-z0-9-]{1,31}):\s+\S/i.exec(title ?? "")?.[1];
  const role = word?.toLowerCase();
  if (!role || COMMIT_TYPES.has(role)) return null;
  return word === role || KNOWN_ROLES.has(role) ? role : null;
}

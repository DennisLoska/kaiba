import type { Alert } from "./alerts.ts";

/** What a screen reader says about alerts that just appeared. */
export function announcement(fresh: readonly Alert[]): string {
  const titles = fresh.map(({ title }) => title).join("; ");
  if (fresh.length === 0) return "";
  return fresh.length === 1 ? `New alert: ${titles}` : `${fresh.length} new alerts: ${titles}`;
}

/** What the page has seen so far. */
export interface Heard {
  sources: ReadonlySet<Alert["source"]>;
  /** By the id of the alert. */
  signatures: ReadonlyMap<string, string>;
}
export const NOTHING_HEARD: Heard = { sources: new Set(), signatures: new Map() };

/**
 * Compares the alerts with those before. The first alerts of a source are not new, because they were
 * there when the page was opened. One that nobody can judge right now counts as still there.
 */
export function hear(
  before: Heard,
  present: readonly Alert[],
  sources: readonly Alert["source"][],
  isKnown: (id: string) => boolean,
): { heard: Heard; fresh: Alert[]; isAnyGone: boolean } {
  const fresh = present.filter(
    ({ id, source, signature }) =>
      before.sources.has(source) && before.signatures.get(id) !== signature,
  );
  const signatures = new Map(present.map(({ id, signature }) => [id, signature]));
  let isAnyGone = false;
  for (const [id, signature] of before.signatures) {
    if (signatures.has(id)) continue;
    if (isKnown(id)) isAnyGone = true;
    else signatures.set(id, signature);
  }
  return {
    heard: { sources: new Set([...before.sources, ...sources]), signatures },
    fresh,
    isAnyGone,
  };
}

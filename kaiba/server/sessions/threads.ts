import { MATCH_TYPES } from "../../src/shared/sessions.ts";
import type { SessionAdapter } from "./adapter.ts";
import type { FoundSession } from "./service.ts";

/**
 * Makes one entry of a thread in T3 Code and the sessions of other providers that it consists of. Its log
 * is that of the latest of them, as only that one shows the tools. Messages go through T3 Code.
 */
export function joinThreads(found: readonly FoundSession[]): FoundSession[] {
  const byId = new Map(found.map((entry) => [`${entry.adapter.provider}:${entry.session.nativeId}`, entry]));
  const joined = new Set<FoundSession>();
  const threads = new Map(
    found.flatMap((thread) => {
      const own = (thread.session.natives ?? []).flatMap((id) => byId.get(id) ?? []);
      for (const entry of own) joined.add(entry);
      return own[0] ? [[thread, join(thread, own[0], own)] as const] : [];
    }),
  );
  return found.filter((entry) => !joined.has(entry)).map((entry) => threads.get(entry) ?? entry);
}

function join(thread: FoundSession, shown: FoundSession, all: readonly FoundSession[]): FoundSession {
  const sessions = [thread, ...all].map(({ session }) => session);
  const { session } = thread;
  return {
    adapter: withLogOf(thread.adapter, shown),
    session: {
      ...session,
      branch: session.branch ?? shown.session.branch,
      matchType: MATCH_TYPES.find((type) => sessions.some(({ matchType }) => matchType === type)) ?? session.matchType,
      parts: all.map(({ adapter, session: { nativeId, cwd } }) => ({ provider: adapter.provider, nativeId, cwd })),
      updatedMs: Math.max(...sessions.map(({ updatedMs }) => updatedMs).filter(Number.isFinite)),
    },
  };
}

/** `cursor` belongs to the adapter that gave it. */
interface JoinedCursor {
  readonly of: SessionAdapter;
  readonly cursor: unknown;
}

function withLogOf(thread: SessionAdapter, { adapter, session: { nativeId } }: FoundSession): SessionAdapter {
  const tailOf = async (source: SessionAdapter, id: string, cursor: unknown, onlyLast?: boolean) => {
    const before = cursor as JoinedCursor | null;
    const tail = await source.tail(id, before?.of === source ? before.cursor : null, onlyLast);
    return tail && { ...tail, cursor: { of: source, cursor: tail.cursor } satisfies JoinedCursor };
  };
  return {
    ...thread,
    tail: async (id, cursor, onlyLast) => {
      const tail = await tailOf(adapter, nativeId, cursor, onlyLast);
      // The texts of T3 Code are for a page when the transcript is gone. They show no tools, so they are no
      // answer to somebody who looks for a question, and no replacement for a log that is already shown.
      if (tail || onlyLast || (cursor as JoinedCursor | null)?.of === adapter) return tail;
      return tailOf(thread, id, cursor);
    },
  };
}

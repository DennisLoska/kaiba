import type { UiMessage } from "@pelen/kit/chat";
import { isRecord } from "../lib/util.ts";

export interface SavedChat {
  id: string;
  messages: UiMessage[];
}

/**
 * The conversation that somebody used last, also on another device, or `undefined` without one. Kaiba
 * keeps them in memory, so there is none after a restart.
 */
export async function loadLatestChat(
  fetcher: (url: string) => Promise<Response> = (url) => fetch(url, { signal: AbortSignal.timeout(30_000) }),
): Promise<SavedChat | undefined> {
  const list: unknown = await read(await fetcher("/api/chat/sessions"));
  const sessions = isRecord(list) && Array.isArray(list.sessions) ? list.sessions : [];
  // The latest one is the first.
  const id: unknown = sessions[0]?.id;
  if (typeof id !== "string") return undefined;
  const saved = await read(await fetcher(`/api/chat/sessions/${encodeURIComponent(id)}`));
  if (!isRecord(saved) || !Array.isArray(saved.messages)) return undefined;
  return { id, messages: saved.messages as UiMessage[] };
}

/** A conversation that is gone by now is none. */
async function read(response: Response): Promise<unknown> {
  if (response.status === 404) return undefined;
  if (!response.ok) throw new Error(`Kaiba answered with status ${response.status}`);
  return response.json();
}

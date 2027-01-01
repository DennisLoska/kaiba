import type { UiMessage } from "@pelen/kit/chat";
import { isRecord } from "../lib/util.ts";

export interface SavedChat {
  id: string;
  messages: UiMessage[];
}

export interface ChatSummary {
  id: string;
  title: string;
  /** In milliseconds since 1970. */
  updatedAt: number;
}

type Fetcher = (url: string) => Promise<Response>;
const fetchInTime: Fetcher = (url) => fetch(url, { signal: AbortSignal.timeout(30_000) });

/** The saved conversations, the latest first. Kaiba keeps them in memory, so a restart ends them. */
export async function listChats(fetcher: Fetcher = fetchInTime): Promise<ChatSummary[]> {
  const list: unknown = await read(await fetcher("/api/chat/sessions"));
  const sessions: unknown[] = isRecord(list) && Array.isArray(list.sessions) ? list.sessions : [];
  return sessions.flatMap((each): ChatSummary[] => {
    if (!isRecord(each) || typeof each.id !== "string") return [];
    const { id, title, updatedAt } = each;
    return [
      {
        id,
        title: typeof title === "string" && title.trim() !== "" ? title : "Untitled chat",
        updatedAt: typeof updatedAt === "number" ? updatedAt : 0,
      },
    ];
  });
}

/** `undefined` for a conversation that is gone by now. */
export async function loadChat(id: string, fetcher: Fetcher = fetchInTime): Promise<SavedChat | undefined> {
  const saved = await read(await fetcher(`/api/chat/sessions/${encodeURIComponent(id)}`));
  if (!isRecord(saved) || !Array.isArray(saved.messages)) return undefined;
  return { id, messages: saved.messages as UiMessage[] };
}

/** The conversation that somebody used last, also on another device. */
export async function loadLatestChat(fetcher: Fetcher = fetchInTime): Promise<SavedChat | undefined> {
  const [latest] = await listChats(fetcher);
  return latest && loadChat(latest.id, fetcher);
}

/** A conversation that is gone by now is none. */
async function read(response: Response): Promise<unknown> {
  if (response.status === 404) return undefined;
  if (!response.ok) throw new Error(`Kaiba answered with status ${response.status}`);
  return response.json();
}

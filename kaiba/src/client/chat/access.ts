import type { AiSettingsSnapshot } from "@pelen/kit/chat";
import { createSignal } from "solid-js";
import { isRecord } from "../lib/util.ts";

export type Access =
  | { kind: "loading" }
  | { kind: "ready"; settings: AiSettingsSnapshot }
  /** No provider has a key, or can do without one. */
  | { kind: "setup"; settings: AiSettingsSnapshot }
  /** `isAnonymous` when Kaiba got no login at all, and not one that it does not know. */
  | { kind: "no-access"; isAnonymous: boolean }
  | { kind: "error"; message: string };

type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;

/** Asks the server whether this browser can use the chat. It never rejects. */
export async function loadAccess(fetcher: Fetcher = fetch): Promise<Access> {
  try {
    const response = await fetcher("/api/ai/settings", { signal: AbortSignal.timeout(30_000) });
    const { status } = response;
    if (status === 401 || status === 403) return { kind: "no-access", isAnonymous: status === 401 };
    if (!response.ok) return { kind: "error", message: `Kaiba answered with status ${status}` };
    const body: unknown = await response.json();
    if (!isRecord(body) || !Array.isArray(body.providers)) throw new Error("This is no answer of the chat");
    const settings = body as unknown as AiSettingsSnapshot;
    return { kind: settings.providers.some(isUsable) ? "ready" : "setup", settings };
  } catch (error) {
    return { kind: "error", message: error instanceof Error ? error.message : String(error) };
  }
}

/** One that has to wait has a key all the same. */
const isUsable = ({ state }: { state: string }) => state !== "unconfigured";

/** Whether a provider can turn speech into text. Those for the chat alone cannot. */
export const canTranscribe = (settings: AiSettingsSnapshot): boolean =>
  settings.capabilities.transcription?.providers.some(isUsable) ?? false;

export function createAccess() {
  const [access, setAccess] = createSignal<Access>({ kind: "loading" });
  const load = async () => {
    setAccess({ kind: "loading" });
    const answer = await loadAccess();
    setAccess(answer);
    return answer;
  };
  return { access, load };
}

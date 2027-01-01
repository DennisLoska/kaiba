import { ACTION_ID_PATTERN, type ActionState, type ActionView } from "../../shared/ai.ts";
import { isRecord } from "../lib/util.ts";

const STATES: readonly ActionState[] = [
  "pending",
  "starting",
  "running",
  "finished",
  "failed",
  "ended",
  "dismissed",
  "expired",
];
const POLL_MS = 3_000;

/** The action in a part of the chat or in an answer, or null when it is none. */
export function parseAction(value: unknown): ActionView | null {
  if (!isRecord(value)) return null;
  const { id, kind, repo, folder, goal, state, expiresAt, sessionId, error } = value;
  if (typeof id !== "string" || !ACTION_ID_PATTERN.test(id)) return null;
  if (kind !== "kaiba" && kind !== "oneshot") return null;
  if (typeof repo !== "string" || typeof folder !== "string" || typeof goal !== "string") return null;
  if (!STATES.includes(state as ActionState)) return null;
  if (typeof expiresAt !== "string" || Number.isNaN(Date.parse(expiresAt))) return null;
  return {
    id,
    kind,
    repo,
    folder,
    goal,
    state: state as ActionState,
    expiresAt,
    ...(typeof sessionId === "string" ? { sessionId } : {}),
    ...(typeof error === "string" ? { error } : {}),
  };
}

export type ActionAnswer =
  | { ok: true; action: ActionView }
  /** The status is 0 when there was no answer. */
  | { ok: false; status: number; error: string };

export type Failure = Extract<ActionAnswer, { ok: false }>;

/** What a card has to say about its requests after `answer`, when it said `before` until then. */
export function nextProblem(before: Failure | undefined, answer: ActionAnswer): Failure | undefined {
  // The card has words of its own for a run that Kaiba does not know.
  if (!answer.ok) return answer.status === 404 ? before : answer;
  // The card reads its action right after a click. That must not hide why Kaiba refused it, or that the
  // click of a card that still waits was lost.
  const isRefusal = before?.status === 409 || before?.status === 429;
  return isRefusal || answer.action.state === "pending" ? before : undefined;
}

type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;

/** The requests of a card. None of them rejects. */
export function createActionApi(fetcher: Fetcher = (url, init) => fetch(url, init)) {
  const request = async (path: string, init?: RequestInit): Promise<ActionAnswer> => {
    let response: Response;
    try {
      // A start waits for its process, which takes a moment on a busy host.
      response = await fetcher(`/api/ai/actions/${path}`, { ...init, signal: AbortSignal.timeout(30_000) });
    } catch {
      return { ok: false, status: 0, error: "Kaiba does not answer" };
    }
    const { status } = response;
    const body: unknown = await response.json().catch(() => null);
    const action = response.ok ? parseAction(body) : null;
    if (action) return { ok: true, action };
    const error = isRecord(body) && typeof body.error === "string" ? body.error : undefined;
    return { ok: false, status, error: error ?? `Kaiba answered with status ${status}` };
  };
  const post = (path: string) =>
    request(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
  return {
    read: (id: string) => request(id),
    confirm: (id: string) => post(`${id}/confirm`),
    dismiss: (id: string) => post(`${id}/dismiss`),
  };
}

/** In how many milliseconds a card has to look at its action again, if at all. */
export function nextLook({ state, expiresAt }: ActionView, now: number): number | undefined {
  if (state === "starting" || state === "running") return POLL_MS;
  // A little later, because the clock of this device can differ from that of the server.
  if (state === "pending") return Math.max(Date.parse(expiresAt) - now, 0) + POLL_MS;
  return undefined;
}

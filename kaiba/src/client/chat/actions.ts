import { ACTION_ID_PATTERN, type ActionState, type ActionView, type MessageState, type MessageView } from "../../shared/ai.ts";
import { SESSION_PROVIDERS, type SessionProvider } from "../../shared/sessions.ts";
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
const MESSAGE_STATES: readonly MessageState[] = [
  "pending",
  "queued",
  "sending",
  "delivered",
  "failed",
  "stopped",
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

/** The message in a part of the chat or in an answer, or null when it is none. */
export function parseMessage(value: unknown): MessageView | null {
  if (!isRecord(value) || !isRecord(value.session)) return null;
  const { id, epicId, epicTitle, nodeId, nodeLabel, text, state, expiresAt, needsClick, error } = value;
  const { id: sessionId, provider, title } = value.session;
  if (typeof id !== "string" || !ACTION_ID_PATTERN.test(id)) return null;
  if (typeof epicId !== "string" || typeof epicTitle !== "string") return null;
  if (typeof nodeId !== "string" || typeof nodeLabel !== "string" || typeof text !== "string") return null;
  if (typeof sessionId !== "string" || !SESSION_PROVIDERS.includes(provider as SessionProvider)) return null;
  if (!MESSAGE_STATES.includes(state as MessageState)) return null;
  if (typeof expiresAt !== "string" || Number.isNaN(Date.parse(expiresAt))) return null;
  return {
    id,
    epicId,
    epicTitle,
    nodeId,
    nodeLabel,
    session: { id: sessionId, provider: provider as SessionProvider, title: typeof title === "string" ? title : null },
    text,
    state: state as MessageState,
    expiresAt,
    // Without a clear answer, it needs one.
    needsClick: needsClick === null ? null : typeof needsClick === "string" ? needsClick : "It needs your click.",
    ...(typeof error === "string" ? { error } : {}),
  };
}

/** What a card is about: a run or a message. */
export type CardView = ActionView | MessageView;
export type CardAnswer<T extends CardView> =
  | { ok: true; action: T }
  /** The status is 0 when there was no answer. */
  | { ok: false; status: number; error: string };
export type ActionAnswer = CardAnswer<ActionView>;

export type Failure = Extract<ActionAnswer, { ok: false }>;

/** What a card has to say about its requests after `answer`, when it said `before` until then. */
export function nextProblem(before: Failure | undefined, answer: CardAnswer<CardView>): Failure | undefined {
  // The card has words of its own for one that Kaiba does not know.
  if (!answer.ok) return answer.status === 404 ? before : answer;
  // The card reads its action right after a click. That must not hide why Kaiba refused it, or that the
  // click of a card that still waits was lost.
  const isRefusal = before?.status === 409 || before?.status === 429;
  return isRefusal || answer.action.state === "pending" ? before : undefined;
}

type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;

const fetchIt: Fetcher = (url, init) => fetch(url, init);

/** The requests of a card about `name`. None of them rejects. */
function createCardApi<T extends CardView>(name: "actions" | "messages", parse: (value: unknown) => T | null, fetcher: Fetcher) {
  const request = async (path: string, init?: RequestInit): Promise<CardAnswer<T>> => {
    let response: Response;
    try {
      // A start waits for its process, which takes a moment on a busy host.
      response = await fetcher(`/api/ai/${name}/${path}`, { ...init, signal: AbortSignal.timeout(30_000) });
    } catch {
      return { ok: false, status: 0, error: "Kaiba does not answer" };
    }
    const { status } = response;
    const body: unknown = await response.json().catch(() => null);
    const action = response.ok ? parse(body) : null;
    if (action) return { ok: true, action };
    const error = isRecord(body) && typeof body.error === "string" ? body.error : undefined;
    return { ok: false, status, error: error ?? `Kaiba answered with status ${status}` };
  };
  // The server has the rest. What the page shows is never sent back.
  const post = (path: string, body: object = {}) =>
    request(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  return {
    read: (id: string) => request(id),
    confirm: (id: string) => post(`${id}/confirm`),
    /** Confirms without a click, so the agent does not read it as the word of the user. */
    autoConfirm: (id: string) => post(`${id}/confirm`, { automatic: true }),
    dismiss: (id: string) => post(`${id}/dismiss`),
  };
}

export type CardApi<T extends CardView> = ReturnType<typeof createCardApi<T>>;
export const createActionApi = (fetcher = fetchIt): CardApi<ActionView> => createCardApi("actions", parseAction, fetcher);
export const createMessageApi = (fetcher = fetchIt): CardApi<MessageView> => createCardApi("messages", parseMessage, fetcher);

/** In how many milliseconds a card has to look at its action again, if at all. */
export function nextLook({ state, expiresAt }: Pick<CardView, "state" | "expiresAt">, now: number): number | undefined {
  if (state === "starting" || state === "running" || state === "queued" || state === "sending") return POLL_MS;
  // A little later, because the clock of this device can differ from that of the server.
  if (state === "pending") return Math.max(Date.parse(expiresAt) - now, 0) + POLL_MS;
  return undefined;
}

/** A prepared message that nobody stops goes out so long after its card has appeared. */
export const AUTO_SEND_SECONDS = 5;
/** A card that appears later than this after its message shows an old one. */
const ARRIVAL_MS = 3_000;
/** A page that slept for so long between two ticks was seen by nobody. */
const MAX_TICK_MS = 2_500;

/** When each prepared message came in over the live answer, until its first card has asked for it. */
const arrivals = new Map<string, number>();

/** Only the live connection of the chat calls this, and nothing that loads an old conversation. */
export function noteArrival(id: string, now = Date.now()): void {
  for (const [each, at] of arrivals) if (now - at > ARRIVAL_MS) arrivals.delete(each);
  arrivals.set(id, now);
}

/** Whether the message of `id` has just arrived. Only the first card that asks gets a yes. */
export function takeArrival(id: string, now = Date.now()): boolean {
  const at = arrivals.get(id);
  arrivals.delete(id);
  return at !== undefined && now - at <= ARRIVAL_MS;
}

/** The time until a message goes out. */
export interface Countdown {
  readonly left: number;
  readonly at: number;
}

export const startCountdown = (now: number): Countdown => ({ left: AUTO_SEND_SECONDS * 1_000, at: now });

/** The countdown a moment later, `over` at its end, or `stopped` when the page has slept meanwhile. */
export function tick({ left, at }: Countdown, now: number): Countdown | "over" | "stopped" {
  const passed = now - at;
  if (passed < 0 || passed > MAX_TICK_MS) return "stopped";
  return passed >= left ? "over" : { left: left - passed, at: now };
}

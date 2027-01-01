import { createSignal } from "solid-js";
import {
  type DeliveryStatus,
  MAX_MESSAGE_CHARS,
  type SendMode,
  type SessionDelivery,
} from "../../shared/sessions.ts";
import { ApiError } from "../lib/api.ts";

export interface ComposerState {
  draft: string;
  /** The text of the request that runs now. */
  posting: string | null;
  /**
   * Delivery ID to text. Nothing is pruned when the server forgets a delivery: after a restart its list
   * is empty, and the text of a message that never arrived would be lost.
   */
  sent: Readonly<Record<string, string>>;
  /** Failed deliveries whose text waits for the user, because there was a draft in the way. */
  offered: readonly string[];
  error: string | null;
}

export const EMPTY: ComposerState = { draft: "", posting: null, sent: {}, offered: [], error: null };

/** Does nothing while a request runs, because `accept` clears the draft. */
export function edit(s: ComposerState, draft: string): ComposerState {
  return s.posting === null ? { ...s, draft, error: null } : s;
}

export function begin(s: ComposerState): ComposerState {
  return { ...s, posting: s.draft, error: null };
}

export function accept(s: ComposerState, delivery: SessionDelivery): ComposerState {
  if (s.posting === null) return s;
  return { ...s, draft: "", posting: null, sent: { ...s.sent, [delivery.id]: s.posting } };
}

export function refuse(s: ComposerState, error: string): ComposerState {
  return { ...s, posting: null, error };
}

/**
 * Brings back the text of failed deliveries, each one once. It returns `s` itself when nothing
 * changes, because it runs in an effect that a new object would start again.
 */
export function settle(s: ComposerState, all: readonly SessionDelivery[]): ComposerState {
  // The draft is still the text of the request, so it is not free for another one.
  if (s.posting !== null) return s;
  let next = s;
  for (const { id, status } of all) {
    const text = next.sent[id];
    if (status !== "failed" || text === undefined || next.offered.includes(id)) continue;
    next = isBlank(next.draft)
      ? { ...forget(next, id), draft: text }
      : { ...next, offered: [...next.offered, id] };
  }
  return next;
}

/** Does nothing while a request runs, like `edit`. */
export function putBack(s: ComposerState, id: string): ComposerState {
  const text = s.sent[id];
  if (text === undefined || s.posting !== null) return s;
  return { ...forget(s, id), draft: insertSteering(s.draft, text) };
}

export function discard(s: ComposerState, id: string): ComposerState {
  return s.sent[id] === undefined ? s : forget(s, id);
}

export function insertSteering(draft: string, text: string): string {
  if (isBlank(draft)) return text;
  // Only as a paragraph of its own: "this looks ok" does not yet say "ok".
  const isThere = draft === text || draft.endsWith(`\n\n${text}`);
  return isThere ? draft : `${draft}\n\n${text}`;
}

export function canSend({ draft, posting }: ComposerState): boolean {
  return posting === null && !isBlank(draft) && draft.length <= MAX_MESSAGE_CHARS;
}

export function sendFailure(error: unknown): string {
  if (!(error instanceof ApiError)) {
    return "No answer from Kaiba. The message may have arrived. Check the log before you send it again.";
  }
  return error.status === 404 ? "Kaiba has restarted. Send it again." : error.message;
}

export interface DeliveryRow {
  id: string;
  status: DeliveryStatus;
  error: string | null;
  /** Only known if this page sent it. */
  text: string | undefined;
  offered: boolean;
}

/** Every queued, sending or offered delivery, and the latest one. Oldest first. */
export function deliveryRows(s: ComposerState, all: readonly SessionDelivery[]): DeliveryRow[] {
  const row = ({ id, status, error }: Omit<SessionDelivery, "createdAt">): DeliveryRow => ({
    id,
    status,
    error,
    text: s.sent[id],
    offered: s.offered.includes(id),
  });
  const listed = new Set(all.map(({ id }) => id));
  const dropped = s.offered.filter((id) => !listed.has(id));
  return [
    ...dropped.map((id) => row({ id, status: "failed", error: null })),
    ...all
      .map(row)
      .filter(
        ({ status, offered }, index) =>
          status === "queued" || status === "sending" || offered || index === all.length - 1,
      ),
  ];
}

/** What happens to a message now, or why there can be none. The first reason that holds counts. */
export function sendHint(facts: {
  sendMode: SendMode;
  sendReason: string | null;
  held: boolean | null;
  isSending: boolean;
  needsConsent: boolean;
}): string {
  if (facts.needsConsent) return "This session only mentions the node.";
  if (facts.sendMode === "unsupported") return facts.sendReason ?? "This session takes no messages";
  // Before `held`, because the turn that Kaiba runs holds the session too.
  if (facts.isSending) return "Waits until the current turn ends.";
  if (facts.sendMode === "live") return "The agent gets this at once.";
  return facts.held
    ? "Waits until the other program closes this session. It does not reach the running turn."
    : "Kaiba resumes the session with this message.";
}

// Outside of the components, so a draft survives a change of node or tab. Not a store: setStore merges
// objects, which would keep the deleted keys of `sent`.
const [composers, setComposers] = createSignal<Readonly<Record<string, ComposerState>>>({});

export function composerOf(sessionId: string) {
  return {
    state: (): ComposerState => composers()[sessionId] ?? EMPTY,
    update(change: (s: ComposerState) => ComposerState): void {
      setComposers((all) => {
        const before = all[sessionId] ?? EMPTY;
        const after = change(before);
        return after === before ? all : { ...all, [sessionId]: after };
      });
    },
  };
}

const isBlank = (text: string) => text.trim() === "";

function forget(s: ComposerState, id: string): ComposerState {
  const { [id]: _, ...sent } = s.sent;
  return { ...s, sent, offered: s.offered.filter((each) => each !== id) };
}

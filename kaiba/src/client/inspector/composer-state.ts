import { createSignal } from "solid-js";
import {
  type DeliveryStatus,
  MAX_MESSAGE_CHARS,
  type SendMode,
  type SessionDelivery,
  type SessionEntry,
} from "../../shared/sessions.ts";
import { ApiError } from "../lib/api.ts";

export interface ComposerState {
  draft: string;
  /** The text of the request that runs now. */
  posting: string | null;
  /** When it began, in milliseconds since 1970. */
  postingSince: number;
  /**
   * Delivery ID to text. Nothing is pruned when the server forgets a delivery: after a restart its list
   * is empty, and the text of a message that never arrived would be lost.
   */
  sent: Readonly<Record<string, string>>;
  /** Failed deliveries whose text waits for the user, because there was a draft in the way. */
  offered: readonly string[];
  error: string | null;
}

export const EMPTY: ComposerState = { draft: "", posting: null, postingSince: 0, sent: {}, offered: [], error: null };

export const edit = (s: ComposerState, draft: string): ComposerState => ({ ...s, draft, error: null });

/** The message leaves the field at once, so the user can go on with the next one. */
export function begin(s: ComposerState, now = Date.now()): ComposerState {
  return { ...s, draft: "", posting: s.draft, postingSince: now, error: null };
}

export function accept(s: ComposerState, delivery: SessionDelivery): ComposerState {
  if (s.posting === null) return s;
  return { ...s, posting: null, sent: { ...s.sent, [delivery.id]: s.posting } };
}

/** The text comes back, in front of what was written since. */
export function refuse(s: ComposerState, error: string): ComposerState {
  if (s.posting === null) return { ...s, error };
  const draft = isBlank(s.draft) ? s.posting : `${s.posting}\n\n${s.draft}`;
  return { ...s, draft, posting: null, error };
}

/**
 * Brings back the text of failed deliveries, each one once. It returns `s` itself when nothing
 * changes, because it runs in an effect that a new object would start again.
 */
export function settle(s: ComposerState, all: readonly SessionDelivery[]): ComposerState {
  // The request can still bring its own text back.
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

/** Does nothing while a request runs, which can still bring its own text back. */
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

/** A message that the log does not have yet, with what has become of it. */
export interface OutboxRow extends Omit<DeliveryRow, "status"> {
  /** `posting`: Kaiba has not answered yet. */
  status: DeliveryStatus | "posting";
}

/** The clock of an agent can be a little behind. */
const CLOCK_SLACK_MS = 5_000;

/**
 * What the log shows after its last entry, oldest first. The log of the agent is the better proof, so a
 * message that it has is in no row, unless something is left to do about it.
 */
export function outbox(
  s: ComposerState,
  all: readonly SessionDelivery[],
  entries: readonly Pick<SessionEntry, "role" | "text" | "ts" | "truncated">[],
): OutboxRow[] {
  const byId = new Map(all.map((delivery) => [delivery.id, delivery]));
  /** Without a text, any message since then. */
  const hasArrived = (since: number, text: string | undefined) =>
    entries.some(
      (entry) =>
        entry.role === "user" &&
        entry.ts !== null &&
        Date.parse(entry.ts) >= since &&
        (text === undefined || isSameText(entry, text)),
    );
  const rows: OutboxRow[] = deliveryRows(s, all).filter((row) => {
    const delivery = byId.get(row.id);
    if (!delivery || row.status === "failed" || row.status === "stopped") return true;
    // Nobody here wrote it, so its state says nothing.
    if (row.status === "delivered" && row.text === undefined) return false;
    // Without its text, a message that waits cannot be found in the log.
    if (row.status === "queued" && row.text === undefined) return true;
    const since = Date.parse(delivery.createdAt) - (row.text === undefined ? 0 : CLOCK_SLACK_MS);
    return !hasArrived(since, row.status === "delivered" ? undefined : row.text);
  });
  // The log can be faster than the answer to the request.
  if (s.posting !== null && !hasArrived(s.postingSince - CLOCK_SLACK_MS, s.posting)) {
    rows.push({ id: "posting", status: "posting", error: null, text: s.posting, offered: false });
  }
  return rows;
}

const isSameText = (entry: Pick<SessionEntry, "text" | "truncated">, text: string) =>
  entry.truncated ? text.trim().startsWith(entry.text.trim()) : entry.text.trim() === text.trim();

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

/** Spoken words go on where the draft ends. */
export const insertWords = (draft: string, words: string): string =>
  isBlank(draft) ? words : `${draft.trimEnd()} ${words}`;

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

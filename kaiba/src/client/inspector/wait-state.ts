import type { NodeWait, WaitMessage, WaitOffer, WaitTarget } from "../../shared/waits.ts";
import { ApiError } from "../lib/api.ts";

/** What the page knows about the message to a stuck agent before the server says it. */
export interface NudgeState {
  /** The wait that a request runs for now. */
  posting: string | null;
  sent: WaitMessage | null;
  refusal: { waitId: string; text: string } | null;
}

export const NOT_SENT: NudgeState = { posting: null, sent: null, refusal: null };

export const begin = (s: NudgeState, waitId: string): NudgeState => ({
  ...s,
  posting: waitId,
  refusal: null,
});
export const succeed = (sent: WaitMessage): NudgeState => ({ ...NOT_SENT, sent });
export const refuse = (waitId: string, text: string): NudgeState => ({
  ...NOT_SENT,
  refusal: { waitId, text },
});

/** The offer of the server, until the page knows that its message was sent. */
export const offerOf = (s: NudgeState, wait: NodeWait | undefined): WaitOffer | undefined =>
  wait?.offer && s.sent?.wait_id !== wait.id ? wait.offer : undefined;

export const canNudge = (s: NudgeState, wait: NodeWait | undefined): boolean =>
  s.posting === null && (offerOf(s, wait)?.targets.length ?? 0) > 0;

/** It stays when the wait ends, which is often the reason for it. */
export const refusalOf = ({ refusal }: NudgeState, wait: NodeWait | undefined) =>
  refusal && (!wait || wait.id === refusal.waitId) ? refusal.text : undefined;

export function nudgeFailure(error: unknown): string {
  return error instanceof ApiError
    ? error.message
    : "No answer from Kaiba. The message may have been sent.";
}

/** The best match comes first. */
export const targetOf = (targets: readonly WaitTarget[], chosen: string | undefined) =>
  targets.find(({ sessionId }) => sessionId === chosen) ?? targets[0];

/** The server knows more about a message than the answer that it gave right after sending. */
export function latestMessage(
  { sent }: NudgeState,
  known: WaitMessage | undefined,
): WaitMessage | undefined {
  if (!sent || !known) return known ?? sent ?? undefined;
  return Date.parse(known.sent_at) >= Date.parse(sent.sent_at) ? known : sent;
}

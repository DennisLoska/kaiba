/**
 * Every message that Kaiba delivers to an agent starts with one line that says who it is from, as the
 * agent gets it through the tools of T3 Code or a resumed session. The chat log leaves the line out.
 */

export const ORIGIN_LINES = {
  /** Typed or dictated by the user in Kaiba, with their attachments, and the instructions of a new epic. */
  user: "[From the user, sent via Kaiba]",
  /** Proposed by the assistant and confirmed by the click of the user. */
  assistant: "[From the user via Kaiba: drafted by the Kaiba assistant, confirmed by the user]",
  /** Everything that Kaiba sends by itself, also what it has written for a click. */
  automatic: "[Automatic message from Kaiba, not typed by the user]",
} as const;

export type MessageOrigin = keyof typeof ORIGIN_LINES;

/** Always the first line, so no text after it can pass for another origin. */
export const withOrigin = (origin: MessageOrigin, text: string): string => `${ORIGIN_LINES[origin]}\n${text}`;

const LINES = Object.values(ORIGIN_LINES)
  .map((line) => line.replace(/[[\]]/g, "\\$&"))
  .join("|");
/**
 * What can stand before the line: a note of T3 Code, or the skill of a run of the chat, also in the form
 * in which Claude Code keeps it.
 */
const LEAD = /(?:\[T3 Code:[^\n]*\](?:\r?\n)+|\/(?:kaiba|oneshot) |<command-[\s\S]{0,300}?<command-args>)?/;
const FIRST = new RegExp(`^(${LEAD.source})(?:${LINES})(?:\\r?\\n|$)`);

/** A message without the line that Kaiba put first. A second one stays, as the user has typed it. */
export const withoutOrigin = (text: string): string => text.replace(FIRST, "$1");

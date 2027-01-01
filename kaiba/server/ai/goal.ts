import { MAX_GOAL_CHARS } from "../../src/shared/ai.ts";

/** A checked value, or an error that the model and the page may see. */
export type Checked<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: string };

/**
 * Characters that a card does not show as they are: controls, bidirectional overrides, zero-width and
 * other invisible characters, and halves of a surrogate pair. They could hide a part of the text from
 * the user who confirms it.
 */
const HIDDEN = /(?![\n\t])[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/u;

export const checkGoal = (goal: unknown): Checked<string> => checkText("goal", goal, MAX_GOAL_CHARS);

/** A text that the user confirms on a card. `name` is what an error calls it. */
export function checkText(name: string, value: unknown, maxChars: number): Checked<string> {
  const text = typeof value === "string" ? value.trim() : "";
  if (text === "" || text.length > maxChars) {
    return { ok: false, error: `The ${name} must be a text of 1 to ${maxChars} characters` };
  }
  if (HIDDEN.test(text)) {
    return {
      ok: false,
      error: `The ${name} has a control character or an invisible one. Only line breaks and tabs are allowed`,
    };
  }
  return { ok: true, value: text };
}

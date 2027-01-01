import { MAX_GOAL_CHARS } from "../../src/shared/ai.ts";

/** A checked value, or an error that the model and the page may see. */
export type Checked<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: string };

/**
 * Characters that a card does not show as they are: controls, bidirectional overrides, zero-width and
 * other invisible characters, and halves of a surrogate pair. They could hide a part of the goal from
 * the user who confirms it.
 */
const HIDDEN = /(?![\n\t])[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/u;

export function checkGoal(goal: unknown): Checked<string> {
  const text = typeof goal === "string" ? goal.trim() : "";
  if (text === "" || text.length > MAX_GOAL_CHARS) {
    return { ok: false, error: `The goal must be a text of 1 to ${MAX_GOAL_CHARS} characters` };
  }
  if (HIDDEN.test(text)) {
    return {
      ok: false,
      error: "The goal has a control character or an invisible one. Only line breaks and tabs are allowed",
    };
  }
  return { ok: true, value: text };
}

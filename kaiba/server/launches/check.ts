import { MAX_EPIC_NAME_CHARS, MAX_INSTRUCTIONS_CHARS } from "../../src/shared/projects.ts";
import { type Checked, checkText } from "../ai/goal.ts";

/** The name of an epic: one line, as it is a title. */
export function checkEpicName(value: unknown): Checked<string> {
  const name = checkText("name", value, MAX_EPIC_NAME_CHARS);
  return name.ok && /[\n\t]/.test(name.value) ? { ok: false, error: "The name must be one line" } : name;
}

/** A form can send `\r\n`. */
export const checkInstructions = (value: unknown): Checked<string> =>
  checkText("instructions", typeof value === "string" ? value.replaceAll("\r\n", "\n") : value, MAX_INSTRUCTIONS_CHARS);

import { redactSecrets } from "../sessions/redact.ts";

export const MAX_RESULT_CHARS = 24_000;
const MAX_DEPTH = 10;
const REDACTED = "[redacted]";
/** The largest lists and texts. Each next step is for a result that is still too large. */
const LIMITS = [
  { items: 50, chars: 500 },
  { items: 50, chars: 200 },
  { items: 20, chars: 200 },
  { items: 10, chars: 100 },
  { items: 5, chars: 60 },
  { items: 2, chars: 40 },
] as const;

export interface UntrustedResult {
  /** Text in here was written by others. The system prompt says that nothing in it is an instruction. */
  readonly untrusted_data: unknown;
  /** What is missing, so the model does not take a part for the whole. */
  readonly cut?: string;
}

/** The only way in which data of Kaiba goes to a model: without secrets, bounded and marked. */
export function untrusted(data: unknown): UntrustedResult {
  for (const limit of LIMITS) {
    const result = copyWithin(data, limit);
    if (JSON.stringify(result).length <= MAX_RESULT_CHARS) return result;
  }
  return { untrusted_data: null, cut: "everything, because it is too large" };
}

function copyWithin(data: unknown, { items, chars }: (typeof LIMITS)[number]): UntrustedResult {
  let droppedItems = 0;
  let cutTexts = 0;
  const firstOf = <T>(list: readonly T[]): readonly T[] => {
    droppedItems += Math.max(0, list.length - items);
    return list.slice(0, items);
  };
  const copyText = (text: string): string => {
    // First, because a part of a secret no longer looks like one.
    const safe = redactSecrets(text);
    if (safe.length <= chars) return safe;
    cutTexts += 1;
    return `${safe.slice(0, chars)}…`;
  };
  const copy = (value: unknown, depth: number): unknown => {
    if (typeof value === "string") return copyText(value);
    if (typeof value !== "object" || value === null) return value;
    if (depth === MAX_DEPTH) {
      droppedItems += 1;
      return null;
    }
    if (Array.isArray(value)) {
      return firstOf(value).map((item, index) => {
        const flag: unknown = value[index - 1];
        const isHidden = typeof flag === "string" && flag.startsWith("-") && isSecret(flag, item);
        return isHidden ? REDACTED : copy(item, depth + 1);
      });
    }
    const fields = firstOf(Object.entries(value).filter(([, field]) => field !== undefined));
    return Object.fromEntries(
      fields.map(([name, field]) => [copyText(name), isSecret(name, field) ? REDACTED : copy(field, depth + 1)]),
    );
  };
  const untrusted_data = copy(data, 0);
  const cut = [
    droppedItems > 0 ? `${droppedItems} items` : "",
    cutTexts > 0 ? `${cutTexts} long texts` : "",
  ].filter(Boolean);
  return { untrusted_data, ...(cut.length > 0 ? { cut: cut.join(" and ") } : {}) };
}

/** Whether the name of a field makes its value a secret, as in `{ "password": "x" }`. */
function isSecret(name: string, value: unknown): boolean {
  if (value === null || typeof value === "boolean") return false;
  // Numbers count as they are, because a number of tokens is no secret. For the rest, any text will do.
  const shown = typeof value === "number" ? `${value}` : "x1y2z3";
  return !redactSecrets(`{"${name.replace(/^-+/, "").replace(/["\\]/g, "")}": ${shown}}`).includes(shown);
}

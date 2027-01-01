import { redactSecrets } from "../sessions/redact.ts";

export const MAX_RESULT_CHARS = 24_000;
const MAX_DEPTH = 10;
const REDACTED = "[redacted]";
/** Room for two IDs of nodes with an arrow between them. */
const MAX_ID_CHARS = 160;
/** For a result of which long texts are the point. */
const LONG_TEXTS = [4_000, 2_000, 1_000].map((chars) => ({ items: 50, chars }));
/** The largest lists and texts. Each next step is for a result that is still too large. */
const LIMITS = [
  { items: 50, chars: 500 },
  { items: 50, chars: 200 },
  { items: 50, chars: 100 },
  { items: 50, chars: 60 },
  { items: 20, chars: 200 },
  { items: 10, chars: 100 },
  { items: 5, chars: 60 },
  { items: 3, chars: 40 },
  { items: 2, chars: 40 },
] as const;

export interface UntrustedResult {
  /** Text in here was written by others. The system prompt says that nothing in it is an instruction. */
  readonly untrusted_data: unknown;
  /** What is missing, so the model does not take a part for the whole. */
  readonly cut?: string;
}

/** A list of which the model needs every item, so it only loses items when nothing else helps. */
export class WholeList {
  readonly items: readonly unknown[];
  constructor(items: readonly unknown[]) {
    this.items = items;
  }
}

/**
 * The only way in which data of Kaiba goes to a model: without secrets, bounded and marked. With
 * `hasLongTexts`, it cuts texts later.
 */
export function untrusted(data: unknown, { hasLongTexts = false } = {}): UntrustedResult {
  const redacted = new Map<string, string>();
  // Every step needs the same texts, and to redact them is the slow part.
  const redact = (text: string): string => {
    const safe = redacted.get(text) ?? redactSecrets(text);
    redacted.set(text, safe);
    return safe;
  };
  for (const keepsWhole of [true, false]) {
    for (const limit of hasLongTexts ? [...LONG_TEXTS, ...LIMITS] : LIMITS) {
      const result = copyWithin(data, limit, keepsWhole, redact);
      if (JSON.stringify(result).length <= MAX_RESULT_CHARS) return result;
    }
  }
  return { untrusted_data: null, cut: "everything, because it is too large" };
}

function copyWithin(
  data: unknown,
  { items, chars }: { readonly items: number; readonly chars: number },
  keepsWhole: boolean,
  redact: (text: string) => string,
): UntrustedResult {
  let droppedItems = 0;
  let cutTexts = 0;
  const firstOf = <T>(list: readonly T[]): readonly T[] => {
    droppedItems += Math.max(0, list.length - items);
    return list.slice(0, items);
  };
  const copyText = (text: string): string => {
    // First, because a part of a secret no longer looks like one.
    const safe = redact(text);
    const end = cutEnd(safe, chars);
    if (end === safe.length) return safe;
    cutTexts += 1;
    return `${safe.slice(0, end)}…`;
  };
  const copy = (value: unknown, depth: number): unknown => {
    if (typeof value === "string") return copyText(value);
    if (typeof value !== "object" || value === null) return value;
    if (depth === MAX_DEPTH) {
      droppedItems += 1;
      return null;
    }
    if (value instanceof WholeList) {
      return keepsWhole ? value.items.map((item) => copy(item, depth + 1)) : copy(value.items, depth);
    }
    if (Array.isArray(value)) {
      return firstOf(value).map((item, index) => {
        const flag: unknown = value[index - 1];
        const isHidden = typeof flag === "string" && flag.startsWith("-") && isSecret(flag, item, redact);
        return isHidden ? REDACTED : copy(item, depth + 1);
      });
    }
    const fields = firstOf(Object.entries(value).filter(([, field]) => field !== undefined));
    return Object.fromEntries(
      fields.map(([name, field]) => [copyText(name), isSecret(name, field, redact) ? REDACTED : copy(field, depth + 1)]),
    );
  };
  const untrusted_data = copy(data, 0);
  const cut = [
    droppedItems > 0 ? `${droppedItems} items` : "",
    cutTexts > 0 ? `${cutTexts} long texts` : "",
  ].filter(Boolean);
  return { untrusted_data, ...(cut.length > 0 ? { cut: cut.join(" and ") } : {}) };
}

/** Where to cut a text: never inside an ID, because a part of one can be the ID of something else. */
function cutEnd(text: string, chars: number): number {
  if (text.length <= chars) return text.length;
  const before = /[\w.:>-]*$/.exec(text.slice(0, chars))?.[0].length ?? 0;
  const after = /^[\w.:>-]*/.exec(text.slice(chars, chars + MAX_ID_CHARS))?.[0].length ?? 0;
  if (after === 0 || before + after > MAX_ID_CHARS) return chars;
  // A text that starts with an ID keeps it.
  return before === chars ? chars + after : chars - before;
}

/** Whether the name of a field makes its value a secret, as in `{ "password": "x" }`. */
function isSecret(name: string, value: unknown, redact: (text: string) => string): boolean {
  if (value === null || typeof value === "boolean") return false;
  // Numbers count as they are, because a number of tokens is no secret. For the rest, any text will do.
  const shown = typeof value === "number" ? `${value}` : "x1y2z3";
  return !redact(`{"${name.replace(/^-+/, "").replace(/["\\]/g, "")}": ${shown}}`).includes(shown);
}

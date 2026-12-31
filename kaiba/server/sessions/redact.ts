const REDACTED = "[redacted]";

/** Every repetition is bounded or cannot overlap its neighbor, so hostile text stays cheap. */
const PRIVATE_KEY =
  /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----|$)/g;

const KNOWN_TOKENS = new RegExp(
  `(?<![A-Za-z0-9])(?:${[
    "sk-[A-Za-z0-9_-]{16,}",
    "gh[pousr]_[A-Za-z0-9]{20,}",
    "github_pat_\\w{20,}",
    "glpat-[\\w-]{16,}",
    "xox[a-z]-[\\w-]{10,}",
    "(?:AKIA|ASIA)[A-Z0-9]{16}",
    "AIza[\\w-]{30,}",
    "ya29\\.[\\w-]{20,}",
    "npm_\\w{30,}",
    "hf_\\w{20,}",
    "tskey-[\\w-]{10,}",
    "[srp]k_(?:live|test)_\\w{10,}",
    "whsec_\\w{16,}",
    "lin_(?:api|oauth)_\\w{20,}",
    "AGE-SECRET-KEY-1\\w{20,}",
    "eyJ[\\w-]{8,}\\.[\\w-]{8,}(?:\\.[\\w-]*)?",
  ].join("|")})`,
  "g",
);

const BEARER = /\b(bearer\s{1,8})[\w.~+/=-]{16,}/gi;
const URL_USERINFO =
  /\b([a-z][a-z0-9+.-]{1,20}:\/\/)(?:[^\s/:@"']{0,256}:[^\s/@"']{1,256}|[^\s/:@"']{20,256})@/gi;
/** `DB_PASSWORD=`, `"api_key": `, `\"token\": ` and `secret := `, up to the start of the value. A shell can escape the sign. */
const ASSIGNED_NAME = /([\w.-]{1,128})\\{0,3}["']?\s{0,8}\\{0,7}([:=]{1,3}>?)\s{0,8}/g;
/** `--password `, up to the start of the value. */
const FLAG_NAME = /(?<![\w-])(--?[\w-]{1,64})\s{1,8}(?!-)/g;

const SECRET_PART =
  /secret|token|passwd|password|passphrase|credential|api[_-]?key|access[_-]?key|private[_-]?key/i;
/** Their values have spaces and quotes, so everything up to the end of the header counts. */
const HEADER_NAME = /(?:^|[-_.])(?:authorization|cookie)$/i;
const SECRET_WORDS: ReadonlySet<string> = new Set(["pass", "passcode", "pwd", "creds"]);
/** Keys that a database or a program shows openly. Every other `<word>_KEY` counts as a secret. */
const OPEN_KEYS: ReadonlySet<string> = new Set([
  "primary",
  "foreign",
  "public",
  "partition",
  "sort",
  "cache",
  "object",
  "issue",
]);

function isSecretName(name: string): boolean {
  if (SECRET_PART.test(name) || HEADER_NAME.test(name)) return true;
  const words = name
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/([A-Z])([A-Z][a-z])/g, "$1_$2")
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter(Boolean);
  return words.some((word, index) => {
    const before = words[index - 1];
    return SECRET_WORDS.has(word) || (word === "key" && !!before && !OPEN_KEYS.has(before));
  });
}

/** Values that a program or a type annotation has next to such a name, and never a secret. */
const HARMLESS_VALUE = /^(?:true|false|null|undefined|string|number|boolean)[;,:)\]}]*$/i;

function isHarmless(name: string, sign: string, value: string): boolean {
  if (/tokens$/i.test(name) && /^\d+[;,)\]}]*$/.test(value)) return true;
  // The shell keeps the current folder in PWD, and a review starts with "PASS: ".
  if (/^(?:OLD)?PWD$/.test(name) && value.startsWith("/")) return true;
  if (name === "PASS" && sign === ":") return true;
  return HARMLESS_VALUE.test(value);
}

/** Each step only looks at a short part of the text, so a long one does not take long. */
const MAX_VALUE_CHARS = 4_096;
const CLOSING: Readonly<Record<string, string>> = { "{": "}", "[": "]", "(": ")" };
/** A quote with the backslashes that it has inside of a JSON text. */
const QUOTE = /\\{0,3}["'`]/y;

function quoteAt(text: string, at: number): string {
  QUOTE.lastIndex = at;
  return QUOTE.exec(text)?.[0] ?? "";
}

/**
 * Whether a quote behind `found` backslashes ends a text that began behind `opening` of them. A text
 * inside of JSON has one more level of escaping, in which every two backslashes stand for one.
 */
function isClosing(found: number, opening: number): boolean {
  if (opening === 0) return found % 2 === 0;
  return found % 2 === 1 && isClosing((found - 1) / 2, Math.floor((opening - 1) / 2));
}

/** Behind the quoted text that starts at `start`, or `limit` when it has no end before that. */
function quotedEnd(text: string, start: number, quote: string, limit: number): number {
  const first = start + quote.length;
  const char = quote.slice(-1);
  for (let end = text.indexOf(char, first); end !== -1 && end < limit; end = text.indexOf(char, end + 1)) {
    let from = end;
    while (from > first && text[from - 1] === "\\") from -= 1;
    const found = end - from;
    const opening = quote.length - 1;
    // In single quotes, a backslash is text for a shell and an escape for JavaScript. And a quote with
    // fewer backslashes ends the text around this one. The end is unknown in both cases.
    if ((char !== '"' && found + opening > 0) || (opening > 0 && (found % 2 === 0 || found < opening))) {
      return limit;
    }
    if (isClosing(found, opening)) return end + 1;
  }
  return limit;
}

/** Behind the bracket that closes the first one of `text`, or null without it. */
function groupEnd(text: string): number | null {
  const closing: string[] = [];
  let line = lineEnd(text, 0);
  for (let at = 0; at < text.length; ) {
    if (at > line) line = lineEnd(text, at);
    const quote = quoteAt(text, at);
    if (quote !== "") {
      at = quotedEnd(text, at, quote, line);
      continue;
    }
    const char = text[at] ?? "";
    at += 1;
    if (CLOSING[char]) closing.push(CLOSING[char]);
    else if (char === closing.at(-1)) closing.pop();
    if (closing.length === 0) return at;
  }
  return null;
}

const LINE_BREAK = /[\r\n]/g;

function lineEnd(text: string, start: number): number {
  LINE_BREAK.lastIndex = start;
  return LINE_BREAK.exec(text)?.index ?? text.length;
}

/** What can follow a value that has ended. */
const DELIMITER = /^(?:$|[\s,;:)\]}])/;

/**
 * The length of the value at the start of `text`: an object, a list, a quoted text or a bare word. When
 * a value could go on in a way that only a shell understands, it takes the rest of the line.
 *
 * `before` is the line up to the value.
 */
function valueLength(text: string, before: string): number {
  const line = lineEnd(text, 0);
  // An open bracket in a sentence hides its line, and an object that was cut hides everything.
  if (text[0] === "(") return groupEnd(text.slice(0, line)) ?? line;
  if (CLOSING[text[0] ?? ""]) return groupEnd(text) ?? text.length;
  const quote = quoteAt(text, 0);
  if (quote !== "") {
    const end = quotedEnd(text, 0, quote, line);
    return DELIMITER.test(text.slice(end, end + 1)) ? end : line;
  }
  const end = text.search(/[\s\\"'`]/);
  if (end === -1 || end >= line || /\s/.test(text[end] ?? "")) return end === -1 ? line : end;
  // `"token: abc" ` ends with the quote that opened before the name.
  const outer = quoteAt(text, end);
  const next = end + outer.length;
  const isOuter = outer !== "" && isInside(before, outer) && DELIMITER.test(text.slice(next, next + 1));
  return isOuter ? end : line;
}

/** Whether `quote` has opened in `line` and not closed again. */
function isInside(line: string, quote: string): boolean {
  let count = 0;
  for (const [found] of line.matchAll(/\\*["'`]/g)) if (found === quote) count += 1;
  return count % 2 === 1;
}

/**
 * The end of a header value: the quote that closes the text around the header, as in
 * `-H "Cookie: a=b"`, or the end of the line. Null for a value that shows its own end, as in JSON.
 */
function headerEnd(text: string, nameStart: number, sign: string, start: number): number | null {
  const line = lineEnd(text, start);
  const isKey = /["']/.test(sign);
  const outer = isKey ? "" : (/\\{0,3}["'`]$/.exec(text.slice(Math.max(0, nameStart - 4), nameStart))?.[0] ?? "");
  if (outer !== "") {
    // The word can go on behind the quote, as in `'Cookie: a='\''b'`.
    const word = text.slice(nameStart - outer.length, line).slice(0, MAX_VALUE_CHARS);
    const length = valueLength(word, "");
    if (length === MAX_VALUE_CHARS) return line;
    const end = nameStart - outer.length + length;
    return text.endsWith(outer, end) ? end - outer.length : end;
  }
  // An object or a list, or a value with its own quotes.
  return CLOSING[text[start] ?? ""] || quoteAt(text, start) !== "" ? null : line;
}

function redactValues(text: string, names: RegExp): string {
  let result = "";
  let copied = 0;
  names.lastIndex = 0;
  for (let match = names.exec(text); match; match = names.exec(text)) {
    const [all, name = "", sign = ""] = match;
    if (!isSecretName(name)) continue;
    const start = names.lastIndex;
    if (sign !== "" && HEADER_NAME.test(name)) {
      const end = headerEnd(text, match.index, all.slice(name.length), start);
      if (end !== null) {
        if (end <= start) continue;
        result += text.slice(copied, start) + REDACTED;
        copied = end;
        names.lastIndex = end;
        continue;
      }
    }
    const near = text.slice(start, start + MAX_VALUE_CHARS);
    const lineStart = Math.max(text.lastIndexOf("\n", start - 1) + 1, start - MAX_VALUE_CHARS);
    const isEscaped = all.slice(name.length).includes(`\\${sign}`) && sign !== "";
    const length = isEscaped ? lineEnd(near, 0) : valueLength(near, text.slice(lineStart, start));
    // A longer value goes on to the end of its line.
    const isLong = length === MAX_VALUE_CHARS;
    const whole = isLong ? text.slice(start, lineEnd(text, start + length)) : near.slice(0, length);
    // Keeps the quotes around a value, so JSON still looks like JSON.
    const quote = quoteAt(whole, 0);
    const isQuoted = quote !== "" && quotedEnd(whole, 0, quote, whole.length) === whole.length;
    const isClosed = isQuoted && whole.length >= 2 * quote.length && whole.endsWith(quote);
    const from = isQuoted ? quote.length : 0;
    const to = whole.length - (isClosed ? quote.length : 0);
    const value = whole.slice(from, to);
    if (value === "" || isHarmless(name, sign, value)) continue;
    result += text.slice(copied, start + from) + REDACTED;
    copied = start + to;
    names.lastIndex = copied;
  }
  return result + text.slice(copied);
}

/** Replaces everything that looks like a credential. It prefers to hide too much. */
export function redactSecrets(text: string): string {
  const plain = text
    .replace(PRIVATE_KEY, REDACTED)
    .replace(URL_USERINFO, `$1${REDACTED}@`);
  return redactValues(redactValues(plain, ASSIGNED_NAME), FLAG_NAME)
    .replace(BEARER, `$1${REDACTED}`)
    .replace(KNOWN_TOKENS, REDACTED);
}

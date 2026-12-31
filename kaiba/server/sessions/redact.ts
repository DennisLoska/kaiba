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
/**
 * `DB_PASSWORD=`, `"api_key": `, `\"token\": `, `secret := ` and `**Password:** `, up to the start of
 * the value. A shell can escape the sign, and a type can stand before it. `API key: ` is one name, and
 * the comma counts in `set("token", "`.
 */
const ASSIGNED_NAME =
  /(?<![\w.-])((?:[\w.-]{1,40} (?=key))?[\w.-]+)\\{0,3}(?:["'`]\]?\*{0,3}|\*{1,3})?\s{0,8}\\{0,7}(:?\s{0,2}(?:&|\w{1,20}\[|(?:none|null|undefined)\s?\|\s?)?str(?:ing)?\]?(?:\s?\|\s?[\w[\]]{1,20}){0,4}\s{0,2}=|[!+?|]{0,2}[:=]{1,3}>?|->|(?<=["'`]),(?=\s{0,8}\\{0,3}["'`]))[*_]{0,3}\s{0,8}/gi;
/** `--password `, up to the start of the value. */
const FLAG_NAME = /(?<=^|[^\w-]|\\[nrt])(--?[\w-]{1,64})\s{1,8}(?!-)/g;

/** The cell behind a name in a Markdown table. */
const TABLE_CELL =
  /(?<=\|[ \t*`]{0,8}([\w.-]{1,64}(?: [\w.-]{1,30}){0,4})[ \t*`:]{0,8}\|[ \t]{0,8})[^\s|][^|\r\n]{0,4000}/gi;
/** The text of an XML element. */
const ELEMENT = /<([\w:.-]{1,64})(?:\s[^<>]{0,200})?>([^<]{1,4000})/g;

const SECRET_PART =
  /secret|token|passwd|password|passphrase|credential|api[ _-]?key|access[ _-]?key|private[ _-]?key/i;
/** Their values have spaces and quotes, so everything up to the end of the header counts. */
const HEADER_NAME = /(?:^|[-_.])(?:authorization|cookies?)_{0,2}$/i;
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
/** Words before a separate `key` in a sentence, as in `press any key: `. A label in a table is no sentence. */
const PROSE_OPEN_KEYS: ReadonlySet<string> = new Set(
  "a an and any arrow by each hot is no of on one or per press same that the this to unique which with".split(
    " ",
  ),
);

function isSecretName(name: string, isProse = true): boolean {
  if (SECRET_PART.test(name) || HEADER_NAME.test(name)) return true;
  const words = name
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/([A-Z])([A-Z][a-z])/g, "$1_$2")
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter(Boolean);
  const proseIndex = isProse && /\skey$/i.test(name) ? words.length - 1 : -1;
  return words.some((word, index) => {
    if (SECRET_WORDS.has(word)) return true;
    const before = words[index - 1];
    if (word !== "key" || !before || OPEN_KEYS.has(before)) return false;
    return index !== proseIndex || !PROSE_OPEN_KEYS.has(before);
  });
}

/** Values that a program or a type annotation has next to such a name, and never a secret. */
const HARMLESS_VALUE = /^(?:true|false|null|undefined|string|number|boolean)[;,:)\]}]*$/i;

function isHarmless(name: string, value: string): boolean {
  if (/tokens$/i.test(name) && /^\d+[;,)\]}]*$/.test(value)) return true;
  // The shell keeps the current folder in PWD.
  if (/^(?:OLD)?PWD$/.test(name) && value.startsWith("/")) return true;
  return HARMLESS_VALUE.test(value);
}

/** Each step only looks at a short part of the text, so a long one does not take long. */
const MAX_VALUE_CHARS = 4_096;
const MAX_CALL_CHARS = 2_048;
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

/** Behind the quoted text that starts at `start`, or null when it has no clear end before `limit`. */
function quotedEnd(text: string, start: number, quote: string, limit: number): number | null {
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
      return null;
    }
    if (isClosing(found, opening)) return end + 1;
  }
  return null;
}

/** Behind the bracket that closes the first one of `text`, or null without it. */
function groupEnd(text: string): number | null {
  const closing: string[] = [];
  let line = -1;
  for (let at = 0; at < text.length; ) {
    const quote = quoteAt(text, at);
    if (quote !== "") {
      if (at > line) line = lineEnd(text, at);
      // A text can only go on over lines in backticks. Any other open quote makes the end unknown.
      const end = quotedEnd(text, at, quote, quote === "`" ? text.length : line);
      if (end === null) return null;
      at = end;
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

function lineEnd(text: string, start: number): number {
  const feed = text.indexOf("\n", start);
  const line = feed === -1 ? text.length : feed;
  const cr = text.indexOf("\r", start);
  return cr === -1 ? line : Math.min(cr, line);
}

/** The end of a line. A backslash at its end continues a line of a shell. */
function commandEnd(text: string, start: number): number {
  let end = lineEnd(text, start);
  while (text[end - 1] === "\\" && end < text.length) {
    end = lineEnd(text, end + (text.startsWith("\r\n", end) ? 2 : 1));
  }
  return end;
}

/** What can follow a value that has ended. */
const DELIMITER = /^(?:$|[\s,;)\]}])/;
/** Brackets around several lines, as in a list of a shell script. */
const OPEN_LIST = /^\((?:[^\r\n]{0,400}["'`,+\\(])?[ \t]{0,8}[\r\n]/;
const TRIPLE_QUOTE = /^[bfru]{0,2}("""|'''|```)/i;
/** A sign that adds a second part to a value, as in `env.TOKEN || "abc"` and `token: name = abc`. */
const CONTINUED = /^\s{0,3}(?:\+|\|\||\?|:|=)/;

/**
 * The length of the value at the start of `text`: an object, a list, a quoted text or a bare word. When
 * a value could go on in a way that only a shell understands, it takes the rest of the line.
 *
 * `outer` is the quote directly before the name, which can also end the value.
 */
function valueLength(text: string, outer: string): number {
  // An object that was cut hides everything.
  if (/[[{]/.test(text[0] ?? "") || OPEN_LIST.test(text)) {
    const end = groupEnd(text) ?? text.length;
    return hasEnded(text, end) ? end : lineEnd(text, end);
  }
  const line = commandEnd(text, 0);
  const whole = (end: number | null) => (end !== null && (end > line || hasEnded(text, end)) ? end : line);
  // An open bracket in a sentence hides its line.
  if (text[0] === "(") return whole(groupEnd(text.slice(0, line)));
  const triple = TRIPLE_QUOTE.exec(text);
  if (triple) {
    const end = text.indexOf(triple[1] ?? "", triple[0].length);
    return end === -1 ? text.length : lineEnd(text, end);
  }
  const quote = quoteAt(text, 0);
  // Only a text in backticks goes on over lines. Without an end, it is a stray one.
  const last = quote === "`" ? text.indexOf("`", 1) : -1;
  if (last > line) return lineEnd(text, last);
  if (quote !== "") return whole(quotedEnd(text, 0, quote, line));
  const end = text.search(/[\s\\"'`]/);
  if (end === -1) return line;
  const word = text.slice(0, end);
  const isHarmlessWord = HARMLESS_VALUE.test(word);
  if (isHarmlessWord && /[;,)\]}]$/.test(word)) return end;
  // `$(cat file)` goes on behind the space, and so does `password: token: abc`.
  if (hasOpenBracket(word)) {
    // A call can go on over lines.
    const rest = OPEN_LIST.test(text.slice(end - 1, end + 420)) ? groupEnd(text.slice(end - 1, end + MAX_CALL_CHARS)) : null;
    return rest === null ? line : lineEnd(text, end - 1 + rest);
  }
  if (end >= line || (/[:=]$/.test(word) && !isHarmlessWord)) return line;
  // The header in `KEY=abc,Authorization:Basic def` goes on behind the space, so it counts on its own.
  if (/\s/.test(text[end] ?? "")) return adjacentHeader(word) ?? whole(end);
  // `"token=abc" ` ends with the quote that opened before the name.
  const isOuter = outer !== "" && quoteAt(text, end) === outer && hasEnded(text, end + outer.length);
  return isOuter ? end : line;
}

/** The separator before a header in a bare word, or null without one. */
function adjacentHeader(word: string): number | null {
  for (const match of word.matchAll(/[,;](?=([\w.-]{1,64})[:=])/g)) {
    if (HEADER_NAME.test(match[1] ?? "")) return match.index;
  }
  return null;
}

function hasEnded(text: string, end: number): boolean {
  const next = text.slice(end, end + 8);
  return DELIMITER.test(next) && !CONTINUED.test(next);
}

function hasOpenBracket(word: string): boolean {
  let open = 0;
  for (const char of word) {
    if (CLOSING[char]) open += 1;
    else if (/[)\]}]/.test(char) && open > 0) open -= 1;
  }
  return open > 0;
}

/**
 * The end of a value on the lines below its name: a code block, or every line that is indented deeper
 * than the name, or a list, or else everything up to an empty line. `start` for `NAME=` without a value.
 */
function blockEnd(text: string, nameStart: number, start: number, sign: string): number {
  if (/^(?:```|~~~)/.test(text.slice(start, start + 3))) {
    const fence = text.indexOf(text.slice(start, start + 3), start + 3);
    return fence === -1 ? text.length : lineEnd(text, fence);
  }
  const indent = indentAt(text, text.lastIndexOf("\n", nameStart - 1) + 1);
  const isNested = indentAt(text, text.lastIndexOf("\n", start - 1) + 1) > indent;
  const isList = LIST_ITEM.test(text.slice(start, start + 8));
  if (!isNested && sign.includes("=") && VARIABLE.test(text.slice(start, start + 80))) return start;
  let end = lineEnd(text, start);
  while (end < text.length) {
    const next = end + (text.startsWith("\r\n", end) ? 2 : 1);
    const nextEnd = lineEnd(text, next);
    const line = text.slice(next, Math.min(nextEnd, next + 200)).trim();
    const isInBlock = line === "" || indentAt(text, next) > indent || (isList && LIST_ITEM.test(line));
    if (isNested || isList ? !isInBlock : line === "") break;
    end = nextEnd;
  }
  return end;
}

const LIST_ITEM = /^(?:[-*+]|\d{1,3}[.)])\s/;
/** Another variable, and not the padding of a base64 text. */
const VARIABLE = /^(?![\w.-]{16,}={1,2}(?:\s|$))(?:export )?[A-Za-z_][\w.-]{0,63} ?=(?!=)/;
const INDENT = /[ \t]{0,200}/y;

function indentAt(text: string, line: number): number {
  INDENT.lastIndex = line;
  return INDENT.exec(text)?.[0].length ?? 0;
}

/** The quote that opens directly before a name. */
function outerQuote(text: string, nameStart: number): string {
  const before = text.slice(Math.max(0, nameStart - 5), nameStart);
  return /(?:^|[\s([{=,:])(\\{0,3}["'`])$/.exec(before)?.[1] ?? "";
}

/**
 * The end of a header or of the text behind a label: the quote that closes the text around it, as in
 * `-H "Cookie: a=b"`, or the end of the line. Null for a value that shows its own end, as in JSON.
 */
function labelEnd(text: string, nameStart: number, start: number, isHeader: boolean): number | null {
  const line = commandEnd(text, start);
  const isGroup = CLOSING[text[start] ?? ""] !== undefined;
  // `Cookie: "a"; b=c` goes on behind the quotes, and an object can go on over lines.
  if (isHeader ? isGroup && groupEnd(text.slice(start, line)) === null : isGroup || quoteAt(text, start) !== "") {
    return null;
  }
  const outer = outerQuote(text, nameStart);
  if (outer === "") return line;
  // The word can go on behind the quote, as in `'Cookie: a='\''b'`.
  const word = text.slice(nameStart - outer.length, line).slice(0, MAX_VALUE_CHARS);
  const length = valueLength(word, "");
  if (length === MAX_VALUE_CHARS) return line;
  const end = nameStart - outer.length + length;
  return text.endsWith(outer, end) ? end - outer.length : end;
}

/** A value that starts on the next line, or a block of lines in YAML. */
const BLOCK_START = /^[ \t]*(?:[|>](?:[+-]\d?|\d[+-]?)?[ \t]*)?(?:\r?\n[ \t]*)+/;

/** A quoted value on the next line, with nothing but the end of it behind. */
const QUOTED_VALUE = /^\\{0,3}(["'])[^"'\r\n]{0,400}["']\s{0,8}(?:[,;}\])]|$)/;

/** The name that counts as secret, or null. In `\nPASS=`, the first letter belongs to the line break. */
function secretName(text: string, at: number, name: string): string | null {
  if (text[at - 1] === "\\" && /^[nrt]/.test(name) && isSecretName(name.slice(1))) return name.slice(1);
  return isSecretName(name) ? name : null;
}

function redactValues(text: string, names: RegExp): string {
  let result = "";
  let copied = 0;
  const hide = (from: number, to: number) => {
    result += text.slice(copied, from) + REDACTED;
    copied = to;
    names.lastIndex = to;
  };
  names.lastIndex = 0;
  for (let match = names.exec(text); match; match = names.exec(text)) {
    const [all, found = "", sign = ""] = match;
    const name = secretName(text, match.index, found);
    if (name === null) continue;
    const start = names.lastIndex;
    const between = all.slice(found.length);
    const isKey = /["'`]/.test(between);
    // A review starts with "PASS: " and a sentence.
    const isFirst = match.index === 0 || text[match.index - 1] === "\n";
    if (name === "PASS" && between === ": " && isFirst && REVIEW.test(text.slice(start, start + 200))) continue;

    const below = match.index + all.trimEnd().length;
    const block = sign === "" ? null : BLOCK_START.exec(text.slice(below, start + 16));
    const isValue = CLOSING[text[start] ?? ""]
      ? isKey || !HEADING.test(text.slice(start, start + 120))
      : isKey && QUOTED_VALUE.test(text.slice(start, start + 420));
    if (block && (/[|>]/.test(block[0]) || !isValue)) {
      const from = below + block[0].length;
      const end = blockEnd(text, match.index, from, sign);
      if (end > from) hide(from, end);
      continue;
    }

    const isHeader = sign !== "" && HEADER_NAME.test(name);
    const word = /^\S{0,40}/.exec(text.slice(start, start + 40))?.[0] ?? "";
    const isLabel = !/["']/.test(between) && sign === ":" && !isHarmless(name, word);
    if (isHeader || isLabel) {
      const end = labelEnd(text, isKey ? start : match.index, start, isHeader && !isKey);
      if (end === start) continue;
      if (end !== null && end > start) {
        hide(start, end);
        continue;
      }
    }

    // A value over several lines is read once: it is skipped, or everything behind it is hidden.
    const isLines = /^[[{`]/.test(text[start] ?? "") || TRIPLE_QUOTE.test(text.slice(start, start + 5)) || OPEN_LIST.test(text.slice(start, start + 420));
    const near = isLines ? text.slice(start) : text.slice(start, start + MAX_VALUE_CHARS);
    const isEscaped = sign !== "" && between.includes(`\\${sign}`);
    const length = isEscaped ? lineEnd(near, 0) : valueLength(near, outerQuote(text, match.index));
    // A longer value goes on to the end of its line.
    const isLong = !isLines && length === MAX_VALUE_CHARS;
    const whole = isLong ? text.slice(start, lineEnd(text, start + length)) : near.slice(0, length);
    // Keeps the quotes around a value, so JSON still looks like JSON.
    const quote = quoteAt(whole, 0);
    const isClosed = quote !== "" && quotedEnd(whole, 0, quote, whole.length) === whole.length;
    const value = isClosed ? whole.slice(quote.length, -quote.length) : whole;
    if (value === "" || (!isLong && isHarmless(name, value))) continue;
    const from = start + (isClosed ? quote.length : 0);
    hide(from, from + value.length);
  }
  return result + text.slice(copied);
}

/** A line such as `[production]`, with more lines below it. */
const HEADING = /^[[(][^\r\n]{0,100}[\])][ \t]*\r?\n[ \t]*[^\s]/;
/** The first two words of a sentence. */
const REVIEW = /^[\w./-]+ +[\w(]/;

/** Whether the text of a table cell or an XML element can stay. */
function isShown(name: string, value: string): boolean {
  return !isSecretName(name, false) || isHarmless(name, value.trim()) || /^["'`*\s]*(?:\[redacted\]["'`*\s]*)?$/.test(value);
}

/** Replaces everything that looks like a credential. It prefers to hide too much. */
export function redactSecrets(text: string): string {
  const plain = text
    .replace(PRIVATE_KEY, REDACTED)
    .replace(URL_USERINFO, `$1${REDACTED}@`);
  return redactValues(redactValues(plain, ASSIGNED_NAME), FLAG_NAME)
    .replace(TABLE_CELL, (value: string, name: string) => (isShown(name, value) ? value : `${REDACTED} `))
    .replace(ELEMENT, (all: string, name: string, value: string) =>
      isShown(name, value) ? all : all.slice(0, -value.length) + REDACTED,
    )
    .replace(BEARER, `$1${REDACTED}`)
    .replace(KNOWN_TOKENS, REDACTED);
}

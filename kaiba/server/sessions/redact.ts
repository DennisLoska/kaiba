const REDACTED = "[redacted]";

/** Every repetition is bounded or cannot overlap its neighbor, so hostile text costs linear time. */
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

const SECRET_HEADER =
  /\b((?:proxy-)?authorization|(?:set-)?cookie)(\\{0,3}["']?\s{0,8}[:=]\s{0,8}\\{0,3}["']?)[^\r\n"']+/gi;
const BEARER = /\b(bearer\s{1,8})[\w.~+/=-]{16,}/gi;
const URL_USERINFO =
  /\b([a-z][a-z0-9+.-]{1,20}:\/\/)(?:[^\s/:@"']{0,256}:[^\s/@"']{1,256}|[^\s/:@"']{20,256})@/gi;
/** `DB_PASSWORD=`, `"api_key": ` and `\"token\": `, up to the start of the value. */
const ASSIGNED_NAME = /([\w.-]{1,128})\\{0,3}["']?\s{0,8}[:=]\s{0,8}/g;
/** `--password `, up to the start of the value. */
const FLAG_NAME = /(--?[\w-]{1,64})\s{1,8}(?!-)/g;

const SECRET_PART =
  /secret|token|passwd|password|passphrase|credential|api[_-]?key|access[_-]?key|private[_-]?key/i;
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
  if (SECRET_PART.test(name)) return true;
  const words = name
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter(Boolean);
  if (words.some((word) => SECRET_WORDS.has(word))) return true;
  const key = words.findIndex((word, index) => index > 0 && word === "key");
  return key !== -1 && !OPEN_KEYS.has(words[key - 1] ?? "");
}

/** Values that a program or a type annotation has next to such a name, and never a secret. */
const HARMLESS_VALUE = /^(?:true|false|null|undefined|string|number|boolean)[;,:)\]}]*$/i;

function isHarmless(name: string, value: string): boolean {
  if (/tokens$/i.test(name) && /^\d+[;,)\]}]*$/.test(value)) return true;
  // The shell keeps the current folder in PWD.
  if (/^(?:OLD)?PWD$/.test(name) && value.startsWith("/")) return true;
  return HARMLESS_VALUE.test(value);
}

/** The value at `start`: up to its own closing quote or the end of the line, or up to a space. */
function valueAt(text: string, start: number): { quote: string; value: string } {
  const rest = /[^\r\n]*/y;
  rest.lastIndex = start;
  const line = rest.exec(text)?.[0] ?? "";
  const quote = /^\\{0,3}["'`]/.exec(line)?.[0] ?? "";
  if (quote === "") return { quote, value: /^\S*/.exec(line)?.[0] ?? "" };
  let end = line.indexOf(quote, quote.length);
  // A backslash before it makes it a part of the value.
  while (end > quote.length && line[end - 1] === "\\") end = line.indexOf(quote, end + 1);
  return { quote, value: line.slice(quote.length, end === -1 ? undefined : end) };
}

function redactValues(text: string, names: RegExp): string {
  let result = "";
  let copied = 0;
  names.lastIndex = 0;
  for (let match = names.exec(text); match; match = names.exec(text)) {
    const name = match[1] ?? "";
    if (!isSecretName(name)) continue;
    const { quote, value } = valueAt(text, names.lastIndex);
    if (value === "" || isHarmless(name, value)) continue;
    const start = names.lastIndex + quote.length;
    result += text.slice(copied, start) + REDACTED;
    copied = start + value.length;
    names.lastIndex = copied;
  }
  return result + text.slice(copied);
}

/** Replaces everything that looks like a credential. It prefers to hide too much. */
export function redactSecrets(text: string): string {
  const plain = text
    .replace(PRIVATE_KEY, REDACTED)
    .replace(URL_USERINFO, `$1${REDACTED}@`)
    .replace(SECRET_HEADER, `$1$2${REDACTED}`);
  return redactValues(redactValues(plain, ASSIGNED_NAME), FLAG_NAME)
    .replace(BEARER, `$1${REDACTED}`)
    .replace(KNOWN_TOKENS, REDACTED);
}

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
const SECRET_NAME =
  "secret|token|passwd|password|passphrase|api[_-]?key|access[_-]?key|private[_-]?key|credential";
const ASSIGNMENT = new RegExp(
  `(?<![\\w-])([\\w.-]{0,64}(?:${SECRET_NAME})[\\w.-]{0,64})(\\\\{0,3}["']?\\s{0,8}[:=]\\s{0,8})` +
    "(?:(\\\\{0,3}[\"'`])([^\"'`\\r\\n]+)|([^\\s\"'`]+))",
  "gi",
);
const FLAG = new RegExp(`(--?[\\w-]{0,32}(?:${SECRET_NAME})[\\w-]{0,32}\\s{1,8})(?!-)[^\\s]+`, "gi");

/** Values that a program or a type annotation has next to such a name, and never a secret. */
const HARMLESS_VALUE = /^(?:true|false|null|undefined|string|number|boolean)[;,:)\]}]*$/i;

/** Replaces everything that looks like a credential. It prefers to hide too much. */
export function redactSecrets(text: string): string {
  return text
    .replace(PRIVATE_KEY, REDACTED)
    .replace(URL_USERINFO, `$1${REDACTED}@`)
    .replace(SECRET_HEADER, `$1$2${REDACTED}`)
    .replace(
      ASSIGNMENT,
      (whole, name: string, sign: string, quote = "", quoted?: string, bare?: string) => {
        const value = quoted ?? bare ?? "";
        const isCount = /tokens$/i.test(name) && /^\d+[;,)\]}]*$/.test(value);
        return isCount || HARMLESS_VALUE.test(value) ? whole : `${name}${sign}${quote}${REDACTED}`;
      },
    )
    .replace(FLAG, `$1${REDACTED}`)
    .replace(BEARER, `$1${REDACTED}`)
    .replace(KNOWN_TOKENS, REDACTED);
}

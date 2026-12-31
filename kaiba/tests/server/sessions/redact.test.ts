import { describe, expect, test } from "bun:test";
import { toEntry, toolText } from "../../../server/sessions/adapter.ts";
import { redactSecrets } from "../../../server/sessions/redact.ts";

// Built from parts, so no scanner takes this file for a leak.
const join = (...parts: string[]) => parts.join("");
const letters = "Ab3dEf6hIj9kLm2nOp5qRs8tUv1wXy4z";

const SECRETS: Record<string, [text: string, secret: string]> = {
  "Anthropic key": [`key is ${join("sk-", "ant-api03-", letters)}.`, letters],
  "GitHub token": [`git clone with ${join("gh", "p_", letters)}`, letters],
  "fine-grained GitHub token": [join("github", "_pat_", letters), letters],
  "AWS key ID": [join("AKIA", "ABCDEFGHIJKLMNOP"), "ABCDEFGHIJKLMNOP"],
  "Slack token": [join("xox", "b-1234567890-", letters), letters],
  "Google key": [join("AI", "za", letters), letters],
  "Tailscale key": [join("tskey", "-auth-", letters), letters],
  JWT: [join("ey", "J", letters, ".", letters, ".", letters), letters],
  "bearer token": [`-H "Accept: x" bearer ${letters}`, letters],
  "authorization header": ["Authorization: Basic dXNlcjpwYXNz", "dXNlcjpwYXNz"],
  cookie: ["Cookie: sid=abc123; theme=dark", "abc123"],
  "env file": ["DB_HOST=db\nDB_PASSWORD=hunter2\nPORT=1", "hunter2"],
  "numeric password": ["password=123456", "123456"],
  "quoted value with spaces": ["password: 'correct horse battery'", "horse"],
  JSON: ['{"api_key": "hunter2", "a": 1}', "hunter2"],
  "escaped JSON": [String.raw`"{\"client_secret\": \"hunter2 and more\"}"`, "hunter2"],
  flag: ["mysql --password hunter2 -u me", "hunter2"],
  "short names": ["SMTP_PASS=hunter2", "hunter2"],
  "camel case name": ['{"smtpPass":"hunter2"}', "hunter2"],
  "database password": ["MYSQL_PWD=hunter2 mysql", "hunter2"],
  "encryption key": ["ENCRYPTION_KEY=hunter2", "hunter2"],
  "signing key": ["signing-key: hunter2", "hunter2"],
  "other quote in the value": [`PASSWORD="abc'hunter2"`, "hunter2"],
  "escaped quote in the value": [String.raw`{"password":"abc\"hunter2"}`, "hunter2"],
  "escaped quote in escaped JSON": [String.raw`"{\"password\":\"abc\\\"hunter2\"}"`, "hunter2"],
  "query string": ["https://x.example/?a=1&access_token=hunter2", "hunter2"],
  "flag with two words": [`gpg --passphrase "correct horse battery"`, "battery"],
  "URL with a password": ["postgres://me:hunter2@db/app", "hunter2"],
  "URL with a token": [`https://${letters}@github.com/a/b`, letters],
  "private key": [
    `x\n${join("-----BEGIN OPENSSH ", "PRIVATE KEY-----")}\nabc\ndef\n${join("-----END OPENSSH ", "PRIVATE KEY-----")}\ny`,
    "def",
  ],
  "cut private key": [`${join("-----BEGIN ", "PRIVATE KEY-----")}\nabc`, "abc"],
};

describe("redactSecrets", () => {
  for (const [name, [text, secret]] of Object.entries(SECRETS)) {
    test(`hides a planted secret: ${name}`, () => {
      const redacted = redactSecrets(text);
      expect(redacted).not.toContain(secret);
      expect(redacted).toContain("[redacted]");
    });
  }

  test("keeps the text around a secret", () => {
    expect(redactSecrets("DB_HOST=db\nDB_PASSWORD=hunter2\nPORT=1")).toBe(
      "DB_HOST=db\nDB_PASSWORD=[redacted]\nPORT=1",
    );
  });

  test("keeps ordinary text, code and links", () => {
    for (const text of [
      "The token count went down, and the basic understanding is good.",
      "function check(token: string, password: string): boolean {",
      "max_tokens: 4096, input_tokens=12",
      "PWD=/home/me and key: value, primary_key: id, passed=12, compass: north",
      "run --keyword store --passed 3",
      "https://github.com/example/app/pull/51 and git@github.com:example/app.git",
      "commit 7726b0e1e645f66dafdb24b1290915cff551945f",
      "t3-thread://v2/example/43",
    ]) {
      expect(redactSecrets(text)).toBe(text);
    }
  });

  test("stays fast on hostile text", () => {
    const start = performance.now();
    for (const part of ["a-", "token", "secret.", "://a:", "-----BEGIN PRIVATE KEY-----", "eyJaaaaaaaa.", " ", "\\", "pass='", "a='", "--pass "]) {
      redactSecrets(part.repeat(Math.ceil(64_000 / part.length)));
    }
    expect(performance.now() - start).toBeLessThan(2_000);
  });
});

describe("entries", () => {
  test("a secret at the cut does not get through in part", () => {
    const text = `${"x ".repeat(3_995)}password=${letters}`;
    const entry = toEntry("1", "user", text, null);
    expect(entry?.text).not.toContain(letters.slice(0, 4));
    expect(toEntry("1", "user", "y".repeat(9_000), null)).toMatchObject({ truncated: true });
    expect(toEntry("1", "user", "  ", null)).toBeNull();
  });

  test("a tool entry has one short field and never the content of a file", () => {
    const input = { file_path: "/repo/a.ts", content: "whole file", new_string: "whole file" };
    expect(toolText("Write", input)).toBe("Write: /repo/a.ts");
    expect(toolText("Custom", { content: "whole file" })).toBe("Custom");
    const text = toolText("Bash", { command: `curl -H "Authorization: Bearer ${letters}"` });
    expect(toEntry("1", "tool", text, null)?.text).not.toContain(letters);
  });
});

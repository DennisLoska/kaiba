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
  "a sign that a shell escaped": [
    String.raw`{"text":"{\"text\":\"curl -H Cookie\\\\:\\\\ hunter2 https://x\"}"}`,
    "hunter2",
  ],
  "a value with an escaped quote before a quoted one": [
    String.raw`{"text":"DB_PASS=\\\"x run DB_PASSWORD=\"\\\"),hunter2\""}`,
    "hunter2",
  ],
  "YAML below a secret name": ["credentials:\n  password: hunter2\n  user: me", "hunter2"],
  "a YAML map of keys": ["secrets:\n  first: a\n\n  second: hunter2\nport: 1", "hunter2"],
  "a YAML list": ["secrets:\n- a\n- hunter2", "hunter2"],
  "a YAML block": ["private_key: |\n  abc\n  hunter2\nport: 1", "hunter2"],
  "a value on the next line": ["Password:\nhunter2", "hunter2"],
  "a name below a heading": ["Here are the credentials:\n\nPassword: hunter2\nUser: me", "hunter2"],
  "a name behind a name": ["password: token: hunter2", "hunter2"],
  "a bold label": ["**User:** admin\n**Password:** hunter2", "hunter2"],
  "a bold name": ["- **Password**: `hunter2`", "hunter2"],
  "a name in backticks": ["`password`: `hunter2` and `Cookie`: `hunter2`", "hunter2"],
  "PASS in JSON": ['{"env":{"USER":"me","PASS":"hunter2"}}', "hunter2"],
  "PASS in YAML": ["env:\n  PASS: hunter2\n  USER: me", "hunter2"],
  "a long object": [
    `{"credentials": {${Array.from({ length: 400 }, (_, i) => `"service${i}": "abcdef"`).join(", ")}, "x": "hunter2"}, "a": 1}`,
    "hunter2",
  ],
  "text behind a list": ["Cookie: [a]hunter2", "hunter2"],
  "a command as the value": ['AUTH_TOKEN=$(echo -n "me:hunter2" | base64)', "hunter2"],
  "a default value": ['const JWT_SECRET = process.env.JWT_SECRET || "hunter2";', "hunter2"],
  "a value in two parts": ['{"Authorization": "Basic " + "hunter2"}', "hunter2"],
  "a comparison": ['if (password != "hunter2") {', "hunter2"],
  "an appended value": ["PASSWORD += hunter2", "hunter2"],
  "a typed constant": ['const password: string = "hunter2"', "hunter2"],
  "an item of the environment": ['os.environ["DB_PASSWORD"] = "hunter2"', "hunter2"],
  "a flag behind an escaped line break": [String.raw`{"cmd":"mysql \\\n--password hunter2"}`, "hunter2"],
  "a name behind an escaped line break": [String.raw`{"text":"a\npwd: hunter2"}`, "hunter2"],
  "an LDAP hash": ["userPassword: {SSHA}hunter2/BfQ=", "hunter2"],
  "text behind a bracket": ["mysql --password (abc)hunter2 -u me", "hunter2"],
  "a long object on many lines": [
    `{\n  "credentials": {\n    "cert": "${"A".repeat(4_100)}",\n    "x": "hunter2"\n  }\n}`,
    "hunter2",
  ],
  "a long list that was cut": [`tokens: [\n${'  "abcdef",\n'.repeat(500)}  "hunter2`, "hunter2"],
  "PASS in code": ['const env = { USER: "root", PASS: "hunter2" };', "hunter2"],
  "a word that goes on behind an apostrophe": [`echo "don't" DB_PASSWORD=a' hunter2' ./deploy.sh`, "hunter2"],
  "a header with a line break": ['"Cookie:\nsid=hunter2"', "hunter2"],
  "a shell list": ['TOKENS=(\n  "first"\n  "hunter2"\n)', "hunter2"],
  "an object with a template": ['credentials = {\n  a: `if (x) {\n}\n`,\n  db: "hunter2"\n}', "hunter2"],
  "a name of two words": ["**API key:** hunter2", "hunter2"],
  "an italic label": ["_Password:_ hunter2", "hunter2"],
  "a code block below its label": ["Here is the password:\n\n```\nuser: hunter2\n```\nDone", "hunter2"],
  "a cell of a table": ["| User | me |\n| **Password** | hunter2 |", "hunter2"],
  "an XML element": ["<password>hunter2</password>", "hunter2"],
  "an argument behind the name": [`localStorage.setItem("token", "hunter2")`, "hunter2"],
  "an arrow": ["token -> hunter2", "hunter2"],
  "a list of cookies": ['{"cookies": [{"value": "hunter2"}]}', "hunter2"],
  "a login below its label": ["Here are the credentials:\n\nadmin:hunter2x\nroot: hunter2", "hunter2"],
  "a base64 value below its label": ["The secret:\r\n\r\nhunter2Wm3RbYx7LdPn2Aw==\r\nhunter2", "hunter2"],
  "PASS with two words in YAML": ["env:\r\n  PASS: hunter2 two words", "hunter2"],
  "a Python type": ['password: Optional[str] = "hunter2"\npassword: str | None = "hunter2"', "hunter2"],
  "a Go type": ['var password string = "hunter2"', "hunter2"],
  "a template on two lines": ["const token = `a\nhunter2`", "hunter2"],
  "a text in triple quotes": ['TOKEN = """\na\n\nhunter2\n"""', "hunter2"],
  "brackets on two lines": ['password = ("a"\n  "hunter2")', "hunter2"],
  "a value behind a continued line": ["mysql --password \\\n  hunter2 \\\n  -u me", "hunter2"],
  "a header behind an escaped line break": [
    String.raw`{"http":"GET /\r\nCookie: theme=dark; sid=hunter2\r\nHost: x"}`,
    "hunter2",
  ],
  "a login behind its label": ["Credentials:\nadmin:hunter2", "hunter2"],
  "a link below its label": ["WEBHOOK_SECRET:\nhttps://hooks.example/T00/hunter2", "hunter2"],
  "PASS above its value": ["PASS:\nhunter2 (prod)", "hunter2"],
  "a quoted key above a YAML map": ['"secrets":\n  "a": "x"\n  "b": "hunter2"\nport: 1', "hunter2"],
  "a quoted key above a YAML block": ['"private_key": |\n  abc\n  hunter2\nport: 1', "hunter2"],
  "a variable behind a label": ["credentials: password = hunter2", "hunter2"],
  "a passphrase": ["Password: correct hunter2 battery", "hunter2"],
  "a quote that stays open in an object": ['credentials = {\n  a: "\n}\n  db: "hunter2"\n}', "hunter2"],
  "a second object": ['const credentials = {} || { db: "hunter2" }', "hunter2"],
  "two quoted parts": ['const s = "DB_PASSWORD=abc" + "hunter2"', "hunter2"],
  "a call in a call": ['const password = fn(getEnv(), "hunter2")', "hunter2"],
  "a header behind quotes": ['Cookie: "a"; sid=hunter2', "hunter2"],
  "a secret key": ["- **Access Key:** a\n- **Secret Key:** hunter2\nClient Secret Key: hunter2", "hunter2"],
  "any other key": ["SSH key: hunter2\nDeploy Key: hunter2\n\"License Key\": \"hunter2\"", "hunter2"],
  "a JSON key of a registry": ["GCR_JSON_KEY=hunter2", "hunter2"],
  "a new key": ["NEW_KEY=hunter2", "hunter2"],
  "a new key in JSON": ['{"new_key": "hunter2"}', "hunter2"],
  "a new key before a harmless one": ["| NEW_KEY or new key | hunter2 |", "hunter2"],
  "a table cell with a new key": ["| New key | hunter2 |", "hunter2"],
  "a table cell with a JSON key": ["| JSON key | hunter2 |", "hunter2"],
  "a table cell with a second key": ["| Second key | hunter2 |", "hunter2"],
  "a header behind the comma of an assignment": ["NEW_KEY=abc,Authorization:Basic dXNlcjpwYXNz", "dXNlcjpwYXNz"],
  "a table cell with a longer name": ["| Secret Access Key | hunter2 |\n| Admin password | hunter2 |", "hunter2"],
  "a heading below a label": ["Here are the credentials:\n\n[staging]\nadmin:hunter2", "hunter2"],
  "a call on several lines": ['const token = decrypt(\n  "hunter2",\n);', "hunter2"],
  "a code block with tildes": ["Password:\n~~~\na\n\nhunter2\n~~~", "hunter2"],
  "an italic label of two words": [String.raw`_API Key:_ hunter2 {"text":"line1\nAPI Key: hunter2"}`, "hunter2"],
  "a default behind null": ['const password = null || "hunter2";\nlet token = undefined ?? "hunter2"', "hunter2"],
  "a choice": ['const password = true ? "hunter2" : "x";', "hunter2"],
  "a continued line with CRLF": ["mysql --password \\\r\n  hunter2 \\\r\n  -u me", "hunter2"],
  "a table cell with several values": ["| Credentials | user=admin, pass=a, key=hunter2 |", "hunter2"],
  "an XML element with several values": ["<credentials>https://u:p@host backup=hunter2</credentials>", "hunter2"],
  "a union type": ['const password: string | Buffer | null = "hunter2"\nlet token: null | string = "hunter2"', "hunter2"],
  "a passphrase behind backticks": ["`Password`: correct horse hunter2", "hunter2"],
  "a YAML block with an indent": ["secrets: |2-\n  hunter2", "hunter2"],
  "a Python text": ['TOKEN = f"""\na\nhunter2\n"""', "hunter2"],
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
  "nested object": ['{"credentials": {"password": "hunter2"}}', "hunter2"],
  "object with an open name": [`secrets = {"db": "hunter2", 'x': 1}`, "hunter2"],
  "object over several lines": ['credentials: {\n  "db": "hunter2"\n}', "hunter2"],
  "bracket inside of a value": ['{"secrets": {"db": "a}hunter2"}}', "hunter2"],
  "object that is cut": ['{"credentials": {"password": "a", "db": "hunter2', "hunter2"],
  "list of tokens": ['tokens: ["a b", "hunter2"]', "hunter2"],
  "escaped nested object": [String.raw`"{\"credentials\": {\"db\": \"hunter2\"}}"`, "hunter2"],
  "compact JSON with a space": ['{"credentials":{"password":"a hunter2"}}', "hunter2"],
  "object that is cut after a line": ['credentials: {\n  "db": "hunter2",\n  "x": "', "hunter2"],
  "very long value": [`password='${"x ".repeat(4_000)}hunter2'`, "hunter2"],
  "shell quote in a flag": [`mysql --password 'a'\\''hunter2' -u me`, "hunter2"],
  "shell quote in an assignment": [`DB_PASSWORD='a'\\''b hunter2' run`, "hunter2"],
  "joined quotes": [`DB_PASSWORD="a b"'hunter2' run`, "hunter2"],
  "quotes behind a bare part": [`DB_PASSWORD=a'b hunter2' run`, "hunter2"],
  "double sign": ['password := "hunter2"', "hunter2"],
  comparison: ['if (password == "hunter2") {', "hunter2"],
  "Ruby hash": [`{ :password => "hunter2" }`, "hunter2"],
  "value that ends in a backslash": [String.raw`PASSWORD="abc\\" DB_PASS="hunter2"`, "hunter2"],
  "flag that ends in a backslash": [String.raw`cmd --password "abc\\" --api-key "hunter2"`, "hunter2"],
  "Windows folder before a secret": [String.raw`PASSWORD="c:\\a\" DB_PASS="hunter2"`, "hunter2"],
  "backslash in escaped JSON": [String.raw`"{\"password\":\"a\\\\\",\"db_pass\":\"hunter2\"}"`, "hunter2"],
  "quoted header": [`Authorization: "abc'hunter2"`, "hunter2"],
  "cookie variable": [`COOKIE="abc'hunter2"`, "hunter2"],
  "quoted cookie": ['Set-Cookie: sid="hunter2"; HttpOnly', "hunter2"],
  "cookie in JSON": [String.raw`{"cookie":"sid=\"hunter2\""}`, "hunter2"],
  "digest header": ['Authorization: Digest username="u", response="hunter2"', "hunter2"],
  "digest header of curl": [`curl -H 'Authorization: Digest username="u", response="hunter2"' x`, "hunter2"],
  "cookie flag": ['curl --cookie "sid=a b hunter2" x', "hunter2"],
  "acronym before a name": ['{"SMTPPass":"hunter2"}', "hunter2"],
  "acronym before a key": ["SSHKey: hunter2", "hunter2"],
  "second key": ["primary_key_signing_key=hunter2", "hunter2"],
  "upper case pass": ["PASS=hunter2", "hunter2"],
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

  test("keeps the lines behind a nested value", () => {
    expect(redactSecrets("a: 1\nsecrets:\n  x: abc\n  y: def\nport: 1")).toBe("a: 1\nsecrets:\n  [redacted]\nport: 1");
    expect(redactSecrets("Password: abc\nUser: me")).toBe("Password: [redacted]\nUser: me");
  });

  test("hides an assignment and the header behind its comma on their own", () => {
    expect(redactSecrets("NEW_KEY=abc,Authorization:Basic dXNlcjpwYXNz\nPORT=1")).toBe(
      "NEW_KEY=[redacted],Authorization:[redacted]\nPORT=1",
    );
  });

  test("keeps the variables behind an empty one", () => {
    expect(redactSecrets("DB_PASSWORD=\nPORT=1\nHOST=db")).toBe("DB_PASSWORD=\nPORT=1\nHOST=db");
  });

  test("keeps the shape of JSON and of a command", () => {
    for (const [text, expected] of [
      ['{"password": "hunter2", "a": 1}', '{"password": "[redacted]", "a": 1}'],
      ['{"password":null,"token":"","a":"b"}', '{"password":null,"token":"","a":"b"}'],
      ['{"password": "", "a": "b"}', '{"password": "", "a": "b"}'],
      ['{"credentials": {"db": "x"}, "a": 1}', '{"credentials": [redacted], "a": 1}'],
      ['curl -H "token: abc" https://x.example -d "y"', 'curl -H "token: [redacted]" https://x.example -d "y"'],
      ['curl -H "Cookie: a=b; c=d" https://x.example', 'curl -H "Cookie: [redacted]" https://x.example'],
      ['{"cookie": "a=b", "n": 1}', '{"cookie": "[redacted]", "n": 1}'],
      [String.raw`"-H \"Authorization: Basic abc\" x"`, String.raw`"-H \"Authorization: [redacted]\" x"`],
      [`mysql --password 'a'\\''b' -u me`, "mysql --password [redacted]"],
    ] as const) {
      expect(redactSecrets(text)).toBe(expected);
    }
  });

  test("keeps ordinary text, code and links", () => {
    for (const text of [
      "The token count went down, and the basic understanding is good.",
      "function check(token: string, password: string): boolean {",
      "max_tokens: 4096, input_tokens=12",
      "PWD=/home/user and key: value, primary_key: id, passed=12, compass: north",
      "run --keyword store --passed 3",
      "Press any key: it goes on, and the key: value pair has a primary key: id",
      "PASS: F3 fixed, and a first-pass review",
      "The access-token expired, so a multi-pass compiler has a non-secret 'quoted phrase'.",
      "https://github.com/example/app/pull/51 and git@github.com:example/app.git",
      "commit 7726b0e1e645f66dafdb24b1290915cff551945f",
      "t3-thread://v2/example/43",
    ]) {
      expect(redactSecrets(text)).toBe(text);
    }
  });

  test("stays fast on hostile text", () => {
    const start = performance.now();
    for (const part of ["a-", "token", "secret.", "://a:", "-----BEGIN PRIVATE KEY-----", "eyJaaaaaaaa.", " ", "\\", "pass='", "a='", "--pass ", "secret={", "secret=[\"", "token='a'", "secret=(a\n", "pass={} ", '"password":null,', "pass=x ", "cookie='", "\\\\'", "\"Cookie: "]) {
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
    const yaml = toolText("Bash", { command: "cat <<E\nenv:\n  PASS: hunter2\nsecrets:\n  - abc\n  - hunter2\nE" });
    expect(toEntry("1", "tool", yaml, null)?.text).not.toContain("hunter2");
  });
});

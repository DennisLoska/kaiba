import { expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createAntigravityAdapter } from "../../../server/sessions/antigravity.ts";
import { createClaudeAdapter } from "../../../server/sessions/claude.ts";
import { createCodexAdapter } from "../../../server/sessions/codex.ts";
import { createOpenCodeAdapter } from "../../../server/sessions/opencode.ts";
import { createT3CodeAdapter } from "../../../server/sessions/t3code.ts";
import { appendLine, claudeAssistant, claudeUser, makeHost, makeTempDir, uuid, writeDatabase, writeLines } from "./helpers.ts";
import { T3Database } from "./t3-database.ts";

const said = (model: string, extra: Record<string, unknown> = {}) => {
  const line = claudeAssistant({ type: "text", text: "ok" });
  return { ...line, message: { ...line.message, model }, ...extra };
};

test("the model of Claude Code follows a switch and skips what no model wrote", async () => {
  const root = await makeTempDir();
  const path = join(root, "projects", "-repo", `${uuid(1)}.jsonl`);
  await writeLines(path, [claudeUser("Hi", { cwd: root }), said("claude-sonnet-5-6")]);
  const { options } = await makeHost(root);
  const adapter = createClaudeAdapter(root, options);
  expect(await adapter.model!(uuid(1))).toBe("claude-sonnet-5-6");
  await appendLine(path, said("claude-haiku-5-5", { isSidechain: true }));
  await appendLine(path, said("<synthetic>"));
  await appendLine(path, claudeUser("x".repeat(100_000)));
  expect(await adapter.model!(uuid(1))).toBe("claude-sonnet-5-6");
  await appendLine(path, said("claude-opus-5-6"));
  expect(await adapter.model!(uuid(1))).toBe("claude-opus-5-6");
  expect(await adapter.model!(uuid(2))).toBeNull();
  await writeLines(join(root, "projects", "-repo", `${uuid(3)}.jsonl`), [claudeUser("Hi", { cwd: root })]);
  expect(await adapter.model!(uuid(3))).toBeNull();
});

test("the model of Codex is that of its last turn", async () => {
  const root = await makeTempDir();
  const path = join(root, "sessions/2026/01/05", `rollout-2026-01-05T10-00-00-${uuid(2)}.jsonl`);
  const turn = (model: string) => ({ type: "turn_context", payload: { model, cwd: root } });
  await writeLines(path, [{ type: "session_meta", payload: { id: uuid(2), cwd: root } }, turn("gpt-6.2-sol")]);
  const { options } = await makeHost(root);
  const adapter = createCodexAdapter(root, options);
  expect(await adapter.model!(uuid(2))).toBe("gpt-6.2-sol");
  await appendLine(path, turn("gpt-6.2-mini"));
  expect(await adapter.model!(uuid(2))).toBe("gpt-6.2-mini");
});

test("the model of OpenCode is the chosen one, or that of its last answer", async () => {
  const root = await makeTempDir();
  const answer = JSON.stringify({ model: { id: "glm-5.4", providerID: "opencode-go" } });
  writeDatabase(
    join(root, "opencode.db"),
    `CREATE TABLE session_v2 (id TEXT, model TEXT);
     CREATE TABLE session_message (id TEXT, session_id TEXT, type TEXT, seq INTEGER, data TEXT);`,
    [
      ["INSERT INTO session_v2 VALUES ('a', NULL)"],
      ["INSERT INTO session_v2 VALUES ('b', ?)", JSON.stringify({ id: "kimi-k3", providerID: "x" })],
      ["INSERT INTO session_message VALUES ('m', 'a', 'assistant', 1, ?)", answer],
      ["INSERT INTO session_message VALUES ('n', 'b', 'assistant', 1, ?)", answer],
    ],
  );
  const { options } = await makeHost(root);
  const adapter = createOpenCodeAdapter(root, options);
  expect([await adapter.model!("a"), await adapter.model!("b"), await adapter.model!("c")]).toEqual(["glm-5.4", "kimi-k3", null]);
});

test("the model of T3 Code is the one of the thread", async () => {
  const userdata = join(await makeTempDir(), "userdata");
  await mkdir(userdata);
  new T3Database(userdata)
    .thread("t1", { modelSelection: { instanceId: "claudeAgent", model: "claude-opus-5-6" } })
    .thread("t2")
    .close();
  const { options } = await makeHost(userdata);
  const adapter = createT3CodeAdapter(userdata, options);
  expect([await adapter.model!("t1"), await adapter.model!("t2"), await adapter.model!("t3")]).toEqual(["claude-opus-5-6", null, null]);
});

test("Antigravity says nothing about its model", async () => {
  const root = await makeTempDir();
  await writeFile(join(root, "x"), "");
  const { options } = await makeHost(root);
  expect(await createAntigravityAdapter(root, options).model!(uuid(1))).toBeNull();
});

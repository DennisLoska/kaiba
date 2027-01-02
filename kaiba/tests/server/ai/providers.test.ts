import { afterEach, expect, spyOn, test } from "bun:test";
import { createAiRouter } from "../../../server/ai/index.ts";

let mock: ReturnType<typeof spyOn> | undefined;
afterEach(() => mock?.mockRestore());

const answer = (model: string) =>
  Response.json({
    id: "x",
    object: "chat.completion",
    created: 0,
    model,
    choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: "hi" } }],
  });

test("a first step that hits its limit does not stop the next model of the same provider", async () => {
  const asked: string[] = [];
  const send = async (_input: unknown, init?: RequestInit) => {
    const { model } = JSON.parse(String(init?.body)) as { model: string };
    asked.push(model);
    return model === "muse-ember-1.1" ? new Response("{}", { status: 429, headers: { "retry-after": "600" } }) : answer(model);
  };
  mock = spyOn(globalThis, "fetch").mockImplementation(send as typeof fetch);
  const router = createAiRouter({ keys: { "opencode-go": "test-key" } });
  const ladder = [
    { provider: "opencode-go", model: "muse-ember-1.1" },
    { provider: "opencode-go", model: "deepseek-v4.1-flash" },
  ];
  const ask = () => router.complete({ messages: [{ role: "user", content: "hi" }], ladder });
  expect((await ask()).route.model).toBe("deepseek-v4.1-flash");
  // The first one waits now, and the second one still answers.
  expect((await ask()).route.model).toBe("deepseek-v4.1-flash");
  expect(asked.at(-1)).toBe("deepseek-v4.1-flash");
});

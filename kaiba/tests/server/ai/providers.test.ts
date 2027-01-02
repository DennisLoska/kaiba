import { afterEach, expect, spyOn, test } from "bun:test";
import { createAiSettingsService } from "@pelen/kit/chat/server";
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

test("the same holds for the models of Anthropic", async () => {
  const asked: string[] = [];
  const send = async (_input: unknown, init?: RequestInit) => {
    const { model } = JSON.parse(String(init?.body)) as { model: string };
    asked.push(model);
    if (model === "claude-sonnet-5-6") return new Response("{}", { status: 429, headers: { "retry-after": "600" } });
    const content = [{ type: "text", text: "hi" }];
    return Response.json({ id: "x", type: "message", role: "assistant", model, content, stop_reason: "end_turn" });
  };
  mock = spyOn(globalThis, "fetch").mockImplementation(send as typeof fetch);
  const router = createAiRouter({ keys: { anthropic: "test-key" } });
  const ladder = [
    { provider: "anthropic", model: "claude-sonnet-5-6" },
    { provider: "anthropic", model: "claude-haiku-5-5" },
  ];
  const ask = () => router.complete({ messages: [{ role: "user", content: "hi" }], ladder });
  expect((await ask()).route.model).toBe("claude-haiku-5-5");
  expect((await ask()).route.model).toBe("claude-haiku-5-5");
  expect(asked.at(-1)).toBe("claude-haiku-5-5");
});

test("the settings take Gemini 3.8 for speech to text, also before there is a key", async () => {
  const service = createAiSettingsService({ router: createAiRouter({ keys: {} }) });
  const before = (await service.get(undefined)).capabilities.transcription?.routes ?? [];
  expect(before.map(({ model }) => model)).toEqual(["gpt-4o-mini-transcribe", "gemini-3.8-flash"]);
  const routes = [
    { provider: "gemini", model: "gemini-3.8-flash" },
    { provider: "openai", model: "gpt-4o-mini-transcribe" },
  ];
  await service.saveLadder(undefined, { capability: "transcription", expectedRevision: "0", routes });
  expect(await service.routes(undefined, "transcription")).toEqual(routes);
});

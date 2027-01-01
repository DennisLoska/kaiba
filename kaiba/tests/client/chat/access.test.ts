import { expect, test } from "bun:test";
import type { AiSettingsSnapshot } from "@pelen/kit/chat";
import { canTranscribe, loadAccess } from "../../../src/client/chat/access.ts";

type State = "ready" | "cooldown" | "unconfigured";
const snapshot = (states: State[], voice: State[] = []) =>
  ({
    effective: null,
    providers: states.map((state, index) => ({ id: `p${index}`, state })),
    voiceSettings: { providers: voice.map((state, index) => ({ id: `v${index}`, state })) },
  }) as unknown as AiSettingsSnapshot;
const answering = (response: Response) => () => Promise.resolve(response);
const kindOf = async (response: Response) => (await loadAccess(answering(response))).kind;

test("the chat is ready with one usable provider, also while it has to wait", async () => {
  expect(await kindOf(Response.json(snapshot(["unconfigured", "ready"])))).toBe("ready");
  expect(await kindOf(Response.json(snapshot(["unconfigured", "cooldown"])))).toBe("ready");
});

test("without any key it needs its setup", async () => {
  expect(await kindOf(Response.json(snapshot(["unconfigured", "unconfigured"])))).toBe("setup");
  expect(await kindOf(Response.json(snapshot([])))).toBe("setup");
});

test.each([
  [401, true],
  [403, false],
])("%p is no access and no missing key", async (status, isAnonymous) => {
  expect(await loadAccess(answering(Response.json({ error: "x" }, { status })))).toEqual({
    kind: "no-access",
    isAnonymous,
  });
});

test("everything else is an error, and not a missing key", async () => {
  const failed = await loadAccess(answering(Response.json({ error: "Broken" }, { status: 500 })));
  expect(failed).toEqual({ kind: "error", message: "Kaiba answered with status 500" });
  expect(await kindOf(new Response("<html>"))).toBe("error");
  expect(await kindOf(Response.json({}))).toBe("error");
  expect((await loadAccess(() => Promise.reject(new TypeError("Failed to fetch")))).kind).toBe("error");
});

test("speech goes to a provider only when one that transcribes has a key", () => {
  expect(canTranscribe(snapshot(["ready"], ["unconfigured", "ready"]))).toBe(true);
  expect(canTranscribe(snapshot(["ready"], ["unconfigured"]))).toBe(false);
  expect(canTranscribe({ ...snapshot(["ready"]), voiceSettings: undefined })).toBe(false);
});

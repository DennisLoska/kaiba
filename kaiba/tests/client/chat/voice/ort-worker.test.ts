import { afterAll, beforeAll, expect, mock, test } from "bun:test";

/** What the fake runtimes were asked to do, by build. */
const calls: string[] = [];
/** The runs that have started and not ended, each with the way to end it. */
const running: (() => void)[] = [];
const replies: { id: number; ok: boolean }[] = [];

const runtime = (build: string) => () => ({
  Tensor: class {},
  InferenceSession: {
    create: async (_model: Uint8Array, { executionProviders }: { executionProviders: string[] }) => {
      calls.push(`${build}:${executionProviders.join(",")}`);
      return {
        inputNames: [],
        outputNames: [],
        inputMetadata: [],
        run: () => new Promise((resolve) => running.push(() => resolve({}))),
      };
    },
  },
});
const worker = {
  name: "",
  onmessage: null as ((event: unknown) => void) | null,
  postMessage: (reply: (typeof replies)[number]) => void replies.push(reply),
};
const send = (data: object) => worker.onmessage?.({ data });
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

const self = Object.getOwnPropertyDescriptor(globalThis, "self");
beforeAll(async () => {
  mock.module("onnxruntime-web", runtime("jsep"));
  mock.module("onnxruntime-web/webgpu", runtime("native"));
  Object.defineProperty(globalThis, "self", { value: worker, configurable: true });
  await import("../../../../src/client/chat/voice/ort.worker.ts");
});
afterAll(() => {
  if (self) Object.defineProperty(globalThis, "self", self);
});

// The default build of onnxruntime-web runs WebGPU through JSEP, which computes the encoder of Whisper
// Base FP16 wrong: every word comes out as ">>". The build with the native WebGPU backend does not.
test("the speech models run on the native WebGPU build of the runtime", async () => {
  send({ id: 1, type: "create", model: new Uint8Array(), options: { executionProviders: ["webgpu", "wasm"] } });
  await settle();
  expect(calls).toEqual(["native:webgpu,wasm"]);
  expect(replies).toMatchObject([{ id: 1, ok: true }]);
});

// Such as after "Cancel" while a recording turns into text, and a new one right away. A second run while
// the first waits for the graphics processor broke that build until the page was loaded anew.
test("one run ends before the next begins", async () => {
  send({ id: 2, type: "run", session: 1, feeds: {} });
  send({ id: 3, type: "run", session: 1, feeds: {} });
  await settle();
  expect(running).toHaveLength(1);
  running[0]?.();
  await settle();
  expect(running).toHaveLength(2);
  running[1]?.();
  await settle();
  expect(replies.slice(1)).toMatchObject([{ id: 2, ok: true }, { id: 3, ok: true }]);
});

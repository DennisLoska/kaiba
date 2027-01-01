import { expect, test } from "bun:test";
import type { LocalVoiceModel } from "@pelen/kit/ui";
import { allModels, defaultModel, formatSize, modelName, modelsFor } from "../../../../src/client/chat/voice/models.ts";

const model = (id: string, totalBytes: number, architecture = "whisper") =>
  ({ id, label: id, architecture, totalBytes, languages: [], files: [], config: { maxTokens: 448 } }) as unknown as LocalVoiceModel;
const CATALOG = [
  model("parakeet-v2-int8", 646e6, "parakeet-tdt"),
  model("whisper-base-int8", 79e6),
  model("whisper-base-fp16", 145e6),
  model("whisper-tiny-int8", 43e6),
];
const ids = (models: readonly LocalVoiceModel[]) => models.map(({ id }) => id);

test("a device gets the models that it can run, the smallest first", () => {
  expect(ids(modelsFor(CATALOG, { isPhone: false, hasWebGpu: false }))).toEqual([
    "whisper-tiny-int8",
    "whisper-base-int8",
    "parakeet-v2-int8",
  ]);
  expect(ids(modelsFor(CATALOG, { isPhone: false, hasWebGpu: true }))).toEqual(["whisper-base-fp16"]);
  expect(ids(modelsFor(CATALOG, { isPhone: true, hasWebGpu: true }))).toEqual(["whisper-tiny-int8", "whisper-base-int8"]);
});

test("the one to begin with is Whisper Base", () => {
  expect(defaultModel(modelsFor(CATALOG, { isPhone: false, hasWebGpu: false }))?.id).toBe("whisper-base-int8");
  expect(defaultModel([])).toBeUndefined();
});

test("no model can talk on for minutes", () => {
  for (const { config } of allModels(CATALOG)) expect((config as { maxTokens: number }).maxTokens).toBeLessThan(200);
});

test("names and sizes are for people", () => {
  expect(modelName({ label: "Whisper Base (INT8)" })).toBe("Whisper Base");
  expect(formatSize(78_994_184)).toBe("79 MB");
  expect(formatSize(1_429_191_434)).toBe("1.4 GB");
});

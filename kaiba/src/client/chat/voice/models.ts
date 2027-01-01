import type { LocalVoiceModel } from "@pelen/kit/ui";

/** What this device can do. */
export interface Device {
  isPhone: boolean;
  hasWebGpu: boolean;
}

/** Enough for half a minute of speech, which is what Whisper takes at once. Without a limit, it can go on
 * for minutes over nothing but noise. */
const MAX_TOKENS = 128;

/** The catalog of the kit, with that limit. */
export const allModels = (catalog: readonly LocalVoiceModel[]): LocalVoiceModel[] =>
  catalog.map((model) =>
    "maxTokens" in model.config ? { ...model, config: { ...model.config, maxTokens: MAX_TOKENS } } : model,
  );

/**
 * The models to offer, the smallest first. A graphics processor takes the ones with half precision, and
 * everything else the ones with whole numbers, which are smaller.
 */
export function modelsFor(catalog: readonly LocalVoiceModel[], { isPhone, hasWebGpu }: Device): LocalVoiceModel[] {
  const kind = hasWebGpu && !isPhone ? "fp16" : "int8";
  return allModels(catalog)
    // Parakeet needs about 2 GB of memory while it runs, which is too much for a phone.
    .filter(({ id, architecture }) => id.endsWith(`-${kind}`) && !(isPhone && architecture === "parakeet-tdt"))
    .toSorted((a, b) => a.totalBytes - b.totalBytes);
}

/** Whisper Base knows many languages and is still quick. */
export const defaultModel = (models: readonly LocalVoiceModel[]): LocalVoiceModel | undefined =>
  models.find(({ id }) => id.startsWith("whisper-base")) ?? models[0];

/** "Whisper Base (INT8)" says nothing more to most people. */
export const modelName = ({ label }: Pick<LocalVoiceModel, "label">): string =>
  label.replace(/\s*\((?:INT8|FP16|ONNX)[^)]*\)\s*$/i, "");

export const describeModel = ({ id, languages }: Pick<LocalVoiceModel, "id" | "languages">): string => {
  if (id.startsWith("parakeet")) return "The most accurate one, English only";
  const range = languages.length === 1 && languages[0] === "en" ? "English only" : "Many languages";
  return id.includes("tiny") ? `${range}, the smallest and least accurate one` : `${range}, a good start`;
};

/** 78994184 becomes "79 MB", and 1429191434 becomes "1.4 GB". */
export const formatSize = (bytes: number): string =>
  bytes < 1e9 ? `${Math.round(bytes / 1e6)} MB` : `${(bytes / 1e9).toFixed(1)} GB`;

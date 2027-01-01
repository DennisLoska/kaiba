import {
  createDefaultModelStore,
  createLocalWebGpuEngine,
  createWorkerOnnxRuntime,
  DEFAULT_LOCAL_MODEL_CACHE_NAME,
  deleteLocalModel,
  detectLocalVoiceRuntime,
  downloadLocalModel,
  LOCAL_VOICE_MODELS,
  type LocalModelStore,
  type LocalVoiceModel,
  type LocalWebGpuEngine,
  type OnnxWorkerLike,
} from "@pelen/kit/ui";
import { createSignal } from "solid-js";
import { setSpeechModel, speechLanguage, speechModel } from "../preferences.ts";
import { allModels, defaultModel, modelsFor } from "./models.ts";
import type { ModelState } from "./plan.ts";

export interface Download {
  model: LocalVoiceModel;
  loadedBytes: number;
  percent: number;
}

const CATALOG = allModels(LOCAL_VOICE_MODELS);

/**
 * Speech recognition on this device. Its model comes from Hugging Face after a click that names its
 * size, and stays in the cache of this browser. Everything else, such as its runtime, is from Kaiba.
 */
export function createLocalSpeech() {
  const store = createStore();
  /** Those that fit this device, empty until `detect`. */
  const [models, setModels] = createSignal<readonly LocalVoiceModel[]>([]);
  const [installed, setInstalled] = createSignal<ReadonlySet<string>>();
  const [canRun, setCanRun] = createSignal(typeof WebAssembly === "object");
  const [download, setDownload] = createSignal<Download>();
  const [error, setError] = createSignal<string>();
  let stop: AbortController | undefined;

  const isInstalled = (id: string) => installed()?.has(id) ?? false;
  /** The one that the user has loaded or chosen, else the one to offer. */
  const model = (): LocalVoiceModel | undefined => {
    const chosen = CATALOG.find(({ id }) => id === speechModel());
    return chosen && isInstalled(chosen.id) ? chosen : (CATALOG.find(({ id }) => isInstalled(id)) ?? defaultModel(models()));
  };
  const state = (): ModelState => {
    if (!canRun()) return "impossible";
    if (!installed()) return "unknown";
    return isInstalled(model()?.id ?? "") ? "installed" : "missing";
  };

  const look = async () => {
    const found = await Promise.all(
      CATALOG.map(async ({ id, files }) => {
        for (const { url } of files) if (!(await store.has(url))) return [];
        return [id];
      }),
    );
    setInstalled(new Set(found.flat()));
  };
  let looking: Promise<void> | undefined;
  /** What this browser has already. */
  const prepare = () => {
    // Such as a private window without a cache. The other ways still work.
    looking ??= look().catch(() => void setCanRun(false));
    return looking;
  };
  let detecting: Promise<void> | undefined;
  /** What this device could run. Not before somebody asks, as that wakes the graphics processor. */
  const detect = () => {
    detecting ??= (async () => {
      const [{ executionProvider }] = await Promise.all([detectLocalVoiceRuntime(), prepare()]);
      const isPhone = window.matchMedia("(pointer: coarse) and (width < 64rem)").matches;
      if (executionProvider === "none") setCanRun(false);
      setModels(modelsFor(LOCAL_VOICE_MODELS, { isPhone, hasWebGpu: executionProvider === "webgpu" }));
    })();
    return detecting;
  };

  const fetchModel = async (target: LocalVoiceModel): Promise<boolean> => {
    stop?.abort();
    const mine = new AbortController();
    stop = mine;
    setError();
    setDownload({ model: target, loadedBytes: 0, percent: 0 });
    try {
      await downloadLocalModel(target, {
        store,
        signal: mine.signal,
        onProgress: ({ loadedBytes, percent }) => {
          if (stop === mine) setDownload({ model: target, loadedBytes, percent });
        },
      });
      await look();
      setSpeechModel(target.id);
      return true;
    } catch (cause) {
      if (!mine.signal.aborted) setError(downloadProblem(cause));
      return false;
    } finally {
      if (stop === mine) {
        stop = undefined;
        setDownload();
      }
    }
  };

  let engine: LocalWebGpuEngine | undefined;
  /** It loads its model with the first words. */
  const engineOf = (target: LocalVoiceModel): LocalWebGpuEngine => {
    engine ??= createLocalWebGpuEngine({ model: target, store, loadOrt: async () => createWorkerOnnxRuntime(spawn) });
    if (engine.getModel().id !== target.id) engine.setModel(target);
    return engine;
  };

  return {
    state,
    models,
    model,
    isInstalled,
    prepare,
    detect,
    download,
    error,
    fetchModel,
    cancelDownload: () => stop?.abort(),
    async remove(target: LocalVoiceModel) {
      if (engine?.getLoadedModelId() === target.id) await engine.unload();
      await deleteLocalModel(target, { store });
      await look();
    },
    async transcribe(audio: Blob | Float32Array, signal: AbortSignal): Promise<string> {
      const target = model();
      if (!target) throw new Error("This device has no speech model");
      // The tests have no model. Vite leaves this out of every other build.
      if (import.meta.env.MODE === "e2e") return "Words of this device";
      return (await engineOf(target).transcribe(audio, { signal, language: speechLanguage() })).text;
    },
  };
}

const spawn = (): OnnxWorkerLike =>
  new Worker(new URL("./ort.worker.ts", import.meta.url), { type: "module" }) as unknown as OnnxWorkerLike;

function downloadProblem(cause: unknown): string {
  if (cause instanceof DOMException && cause.name === "QuotaExceededError") {
    return "This browser has no room for the model.";
  }
  return cause instanceof TypeError
    ? "huggingface.co does not answer. Check the connection, then try again."
    : `The model could not be loaded: ${cause instanceof Error ? cause.message : String(cause)}`;
}

const PIECE_BYTES = 16 * 1024 * 1024;

/**
 * The store of the kit, which writes a file in one piece. Chromium can fail at that with one of several
 * hundred megabytes, but not with the same bytes as a stream.
 */
function createStore(): LocalModelStore {
  const store = createDefaultModelStore();
  if (store.kind !== "cache-storage") return store;
  return {
    ...store,
    async put(url, bytes, contentType = "application/octet-stream") {
      let offset = 0;
      const pieces = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (offset < bytes.byteLength) controller.enqueue(bytes.slice(offset, (offset += PIECE_BYTES)));
          if (offset >= bytes.byteLength) controller.close();
        },
      });
      const headers = { "content-type": contentType, "content-length": String(bytes.byteLength) };
      const cache = await caches.open(DEFAULT_LOCAL_MODEL_CACHE_NAME);
      await cache.put(url, new Response(pieces, { headers }));
    },
  };
}

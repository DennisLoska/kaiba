import { transcribeChatAudio } from "@pelen/kit/chat";
import {
  createVoiceController,
  detectBrowserSpeechSupport,
  type LocalWebGpuEngine,
  type OpenVadMicrophone,
} from "@pelen/kit/ui";
import { type Accessor, createEffect, createMemo, createSignal, on, untrack } from "solid-js";
import { isRecord } from "../../lib/util.ts";
import {
  allowBrowserSpeech,
  hasConsent,
  sensitivity,
  setSpeechChoice,
  speechChoice,
  speechLanguage,
} from "../preferences.ts";
import { createSoundGate } from "./gate.ts";
import { createLocalSpeech } from "./local-speech.ts";
import { type VoicePlan, voicePlan, voiceProblem } from "./plan.ts";
import { createVoiceTargets, type VoiceTarget } from "./targets.ts";
import { createTranscriptQueue } from "./transcripts.ts";
// As a file of the build, because the CSP blocks the "data:" address of a small asset.
import workletUrl from "./vad-worklet.js?url&no-inline";

/**
 * What one composer does with the microphone. The first two are push-to-talk. The last three are
 * listening: for a voice, to a voice, and turning it into text.
 */
export type VoiceActivity = "off" | "recording" | "transcribing" | "listening" | "speech" | "writing";

export type Voice = ReturnType<typeof createVoice>;

/**
 * The one microphone of the page, for all of its composers. Nothing opens it before a click or the
 * shortcut. Words go to the composer that the user spoke to. While Kaiba listens, that changes only when
 * the user goes to another one.
 */
export function createVoice(options: {
  /** Whether a provider of the chat can transcribe. */
  canTranscribe: Accessor<boolean>;
  /** Looks for what `canTranscribe` needs. */
  prepare: () => Promise<void>;
  onError: (message: string, target: VoiceTarget | undefined) => void;
}) {
  const local = createLocalSpeech();
  const targets = createVoiceTargets();
  /** The composer that gets the words. It stays known after it is gone, for words on their way. */
  const [bound, setBound] = createSignal<VoiceTarget>();
  const [error, setError] = createSignal<{ target: string | undefined; message: string }>();
  /** What the user wanted when Kaiba first had to ask how. */
  const [setup, setSetup] = createSignal<{ target: string; wants: "talk" | "listen" }>();
  /** The user has gone there while the words for `bound` were still on their way. */
  let next: VoiceTarget | undefined;
  /** Goes up when the user wants something else, so a start that still waits never opens the microphone. */
  let turn = 0;
  /** Looks for what this browser and Kaiba can do, without asking the user for anything. */
  const prepare = () => Promise.all([options.prepare(), local.prepare()]);

  const plan = createMemo(
    (): VoicePlan =>
      voicePlan({
        choice: speechChoice(),
        hasMicrophone: navigator.mediaDevices !== undefined,
        canTranscribe: options.canTranscribe(),
        model: local.state(),
        hasBrowserSpeech: HAS_BROWSER_SPEECH,
        hasConsent: hasConsent(),
      }),
  );
  // A memo, as a new plan with the same way must not end what runs.
  const mode = createMemo(() => {
    const current = plan();
    return current.kind === "ready" ? current.mode : undefined;
  });

  const fail = (message: string) => {
    setError({ target: untrack(bound)?.id, message });
    options.onError(message, untrack(bound));
  };
  const queue = createTranscriptQueue({
    isIdle: () => bound()?.isIdle?.() ?? false,
    send: (text) => bound()?.send?.(text),
    toComposer(text) {
      bound()?.reveal?.();
      bound()?.write(text);
    },
  });
  const gate = createSoundGate(() => next !== undefined && controller.vadState() === "transcribing");
  const controller = createVoiceController({
    // `plan` decides, as it also knows what the user has agreed to.
    persistMode: false,
    defaultMode: "provider",
    localEngine: {
      ...NO_ENGINE,
      transcribe: async (audio: Blob | Float32Array, { signal }: { signal: AbortSignal }) => ({
        text: await local.transcribe(audio, signal),
      }),
    } as unknown as LocalWebGpuEngine,
    language: speechLanguage(),
    vadSensitivity: sensitivity(),
    openVadMicrophone(events, signal) {
      gate.open(events.onSamples);
      return openMicrophone({ ...events, onSamples: gate.push }, signal);
    },
    // Without a language, because that of the browser is often not the one that somebody speaks.
    async transcribeAudio(audio, { signal }) {
      const { text } = await transcribeChatAudio(audio, { apiBase: "/api", mode: "raw", signal });
      return { text };
    },
    onTranscript: (text) => bound()?.write(text),
    onVadTranscript(text) {
      // Nothing waits for a pause when the user sends it anyway.
      if (bound()?.send) queue.add(text);
      else bound()?.write(text);
    },
    onError(message, cause) {
      // The browser stops when nobody speaks for a while, and the kit then starts it again.
      if (isRecord(cause) && cause.error === "no-speech") return;
      // It would also do that after a failure, which then comes back several times a second.
      if (controller.vadActive() && controller.mode() === "browser") controller.stopVad();
      fail(voiceProblem(message, cause));
    },
  });

  const isBusy = () => controller.vadActive() || controller.state() !== "idle";
  createEffect(on(speechLanguage, controller.setLanguage, { defer: true }));
  createEffect(on(sensitivity, controller.setVadSensitivity, { defer: true }));
  // Such as a choice in another place of the page. Words must not go another way than the one agreed to.
  createEffect(on(mode, () => isBusy() && controller.cancel(), { defer: true }));

  const bind = (target: VoiceTarget) => {
    // Pieces that still wait for a pause belong to the composer before.
    if (bound() !== target) queue.stop();
    next = undefined;
    setBound(target);
  };
  /** Goes on to the next composer as soon as nothing for the one before is on its way. */
  const moveOn = () => {
    if (!next || !controller.vadActive()) return;
    if (targets.get(next.id) !== next) next = undefined;
    else if (controller.vadState() === "listening" && controller.interimTranscript().trim() === "") bind(next);
  };
  createEffect(
    on(controller.vadState, (state) => {
      if (state === "off") {
        next = undefined;
        queue.stop();
      } else if (state === "listening") {
        queue.resume();
        moveOn();
      } else queue.hold();
    }),
  );
  // The kit says nothing about the voice in the way of the browser, except for these words.
  const isDictating = createMemo(() => controller.vadActive() && controller.interimTranscript().trim() !== "");
  createEffect(
    on(
      isDictating,
      (dictating) => {
        if (dictating) return queue.hold();
        // The final words arrive right after the others are gone.
        queueMicrotask(() => {
          if (!controller.vadActive()) return;
          if (controller.vadState() === "listening") queue.resume();
          moveOn();
        });
      },
      { defer: true },
    ),
  );

  /** Starts the microphone for `target`, or says what is missing for that. */
  const begin = async (target: VoiceTarget, wants: "talk" | "listen") => {
    setError();
    bind(target);
    const mine = ++turn;
    // Before that, a worse way could look like the only one.
    await prepare();
    if (mine !== turn || targets.get(target.id) !== target) return;
    const current = plan();
    if (current.kind === "off") return fail(current.reason);
    if (current.kind === "setup") {
      void local.detect();
      setSetup({ target: target.id, wants });
      return;
    }
    if (controller.requestedMode() !== current.mode) controller.setMode(current.mode);
    await (wants === "talk" ? controller.start() : controller.startVad());
  };
  /** A recording is never thrown away for the next one. It is written down first. */
  const isWritingDown = (id: string): boolean => {
    if (controller.vadActive() || controller.state() === "idle") return false;
    if (controller.state() === "recording") void controller.stop();
    setError({ target: id, message: "Kaiba still writes down what you said before. Try again in a moment." });
    return true;
  };
  const cancel = () => {
    turn++;
    controller.cancel();
  };
  const isBound = (id: string) => bound()?.id === id;

  return {
    plan,
    local,
    setup,
    error: (id: string) => (error()?.target === id ? error()?.message : undefined),
    clearError: () => setError(),
    isListening: controller.vadActive,
    state: controller.vadState,
    /** How loud it is, from 0 to 1. */
    level: () => (controller.vadActive() ? controller.vadLevel() : Math.max(0, ...controller.levels())),
    elapsedMs: controller.elapsedMs,
    /** What the browser has understood so far. The other ways only know it at the end. */
    interim: controller.interimTranscript,

    activity(id: string): VoiceActivity {
      if (!isBound(id)) return "off";
      const state = controller.vadState();
      if (state !== "off") return state === "transcribing" ? "writing" : state;
      const recording = controller.state();
      return recording === "idle" ? "off" : recording;
    },
    prepare: () => void prepare(),
    /** Push-to-talk: starts to record for the composer, or writes down what it has. */
    talk(id: string) {
      const target = targets.get(id);
      if (!target) return;
      if (isBound(id) && controller.state() === "recording") return void controller.stop();
      if (isBound(id) && controller.state() === "transcribing") return;
      if (isWritingDown(id)) return;
      if (isBusy()) cancel();
      void begin(target, "talk");
    },
    /** Listens for the composer until the next call. Without an ID, for the one that was used last. */
    listen(id?: string) {
      const target = id === undefined ? targets.current() : targets.get(id);
      if (!target) return;
      if (controller.vadActive() && (id === undefined || isBound(id))) return controller.stopVad();
      if (isWritingDown(target.id)) return;
      if (isBusy()) cancel();
      void begin(target, "listen");
    },
    /** Ends everything that `id` does with the microphone. Only a recording that is being written down goes on. */
    leave: (id: string) =>
      untrack(() => {
        if (next?.id === id) next = undefined;
        if (setup()?.target === id) setSetup();
        if (!isBound(id)) return;
        turn++;
        if (controller.vadActive()) controller.stopVad();
        else if (controller.state() !== "transcribing") controller.cancel();
      }),
    /** Throws away what was recorded. */
    cancel,
    /** Only for as long as the user can see the composer, or a button for it. */
    add: targets.add,
    /** The user has gone to this composer, so their next words are for it. */
    use(id: string) {
      targets.use(id);
      const target = targets.get(id);
      if (!target || !controller.vadActive()) return;
      next = isBound(id) ? undefined : target;
      moveOn();
    },
    /** The composer that a shortcut is for, without a change for the one that Kaiba listens for. */
    prefer: targets.use,
    /** The user has agreed to a way in the dialog, so what they wanted goes on. */
    agree(way: "browser" | "local") {
      const wanted = setup();
      if (way === "browser") allowBrowserSpeech();
      // A choice for this device stays one, also when a provider comes later.
      if (speechChoice() !== "auto" || way === "local") setSpeechChoice(way);
      setSetup();
      const target = wanted && targets.get(wanted.target);
      if (target && wanted) void begin(target, wanted.wants);
    },
    closeSetup: () => setSetup(),
  };
}

const HAS_BROWSER_SPEECH = detectBrowserSpeechSupport().supported;

/** `local` has the engine, as only that one knows whether its model is there. */
const NO_ENGINE = {
  detectRuntime: () => Promise.resolve({ executionProvider: "wasm", statusMessage: "" }),
  getModel: () => undefined,
  setModel: () => {},
  getLoadedModelId: () => null,
  getActiveExecutionProvider: () => null,
  downloadModel: () => Promise.resolve(),
  unload: () => Promise.resolve(),
  dispose: () => Promise.resolve(),
};

/** Like the one of the kit, which makes its worklet from a "blob:" that the CSP blocks. */
const openMicrophone: OpenVadMicrophone = async (events, signal) => {
  const context = new AudioContext();
  let stream: MediaStream | undefined;
  let isClosed = false;
  const close = () => {
    if (isClosed) return;
    isClosed = true;
    signal.removeEventListener("abort", close);
    for (const track of stream?.getTracks() ?? []) track.stop();
    void context.close();
  };
  signal.addEventListener("abort", close);
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
    });
    // The user can have stopped it while the browser asked for the permission.
    signal.throwIfAborted();
    await context.audioWorklet.addModule(workletUrl);
    signal.throwIfAborted();
    stream.getAudioTracks()[0]?.addEventListener("ended", () => {
      if (!isClosed) events.onLost();
    });
    const capture = new AudioWorkletNode(context, "kaiba-capture", { channelCount: 1 });
    capture.port.onmessage = ({ data }: MessageEvent<Float32Array>) => {
      if (!isClosed) events.onSamples(data);
    };
    // A node runs only on a way to the speakers. This one stays silent, as the worklet puts nothing out.
    context.createMediaStreamSource(stream).connect(capture).connect(context.destination);
    await context.resume();
    return { sampleRate: context.sampleRate, close };
  } catch (error) {
    for (const track of stream?.getTracks() ?? []) track.stop();
    close();
    throw error;
  }
};

import { transcribeChatAudio } from "@pelen/kit/chat";
import {
  createVoiceController,
  detectBrowserSpeechSupport,
  detectLocalVoiceRuntime,
  type LocalWebGpuEngine,
  type OpenVadMicrophone,
} from "@pelen/kit/ui";
import { type Accessor, createEffect, createMemo, createSignal, on, untrack } from "solid-js";
import { isRecord } from "../../lib/util.ts";
import {
  allowBrowserSpeech,
  canDictate,
  canHandsFree,
  chatSettings,
  hasConsent,
  isSpeechOnDevice,
  sensitivity,
  setSpeechChoice,
  setSpeechLanguage,
  setSpeechModel,
  setSpeechOnDevice,
  speechChoice,
  speechLanguage,
} from "../preferences.ts";
import { createLocalSpeech } from "./local-speech.ts";
import { type VoicePlan, voicePlan, voiceProblem } from "./plan.ts";
import { createVoiceTargets, type VoiceTarget } from "./targets.ts";
import { createTranscriptQueue } from "./transcripts.ts";
// As a file of the build, because the CSP blocks the "data:" address of a small asset.
import workletUrl from "./vad-worklet.js?url&no-inline";

/**
 * What one composer does with the microphone. While it is `starting`, the microphone is still closed. Then
 * come the two of push-to-talk, and those of listening: for a voice, to a voice, and turning it into text.
 * The end of both is `transcribing`, when the microphone is closed already.
 */
export type VoiceActivity = "off" | "starting" | "recording" | "transcribing" | "listening" | "speech" | "writing";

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
  /** Until the microphone is open. Before that, the words for the composer before have to arrive. */
  const [starting, setStarting] = createSignal<{ target: string; wants: "talk" | "listen" }>();
  /** Goes up when the user wants something else, so a start that still waits never opens the microphone. */
  let turn = 0;
  /** The last words are on their way, and the microphone is closed already. */
  const [isEnding, setEnding] = createSignal(false);
  /** The kit opens the microphone. It can start again only after that, also when the user has cancelled it. */
  let opening: Promise<void> | undefined;
  /** Of the sound that is being turned into text. The kit does not say so while somebody speaks. */
  let writing: AbortSignal | undefined;
  const write = async (signal: AbortSignal, text: Promise<string>) => {
    writing = signal;
    try {
      return { text: await text };
    } finally {
      if (writing === signal) writing = undefined;
    }
  };
  let microphone: { close: () => void; endSentence: () => void } | undefined;
  /** What the browser has written of a recording. It sends all of it again with every new piece. */
  let written = "";
  /** Whether words that were not sent may open their chat. */
  let canReveal = true;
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
    isIdle: () => !isEnding() && (bound()?.isIdle?.() ?? false),
    send: (text) => bound()?.send?.(text),
    toComposer(text) {
      if (canReveal) bound()?.reveal?.();
      bound()?.write(text);
    },
  });
  const controller = createVoiceController({
    // Turning a setting off releases the microphone.
    settings: chatSettings,
    localModels: local.options,
    // `plan` decides, as it also knows what the user has agreed to.
    persistMode: false,
    defaultMode: "provider",
    localEngine: {
      ...NO_ENGINE,
      getLoadedModelId: local.loadedModelId,
      unload: local.unload,
      transcribe: (audio: Blob | Float32Array, { signal }: { signal: AbortSignal }) =>
        write(signal, local.transcribe(audio, signal)),
    } as unknown as LocalWebGpuEngine,
    language: speechLanguage(),
    processLocally: isSpeechOnDevice(),
    vadSensitivity: sensitivity(),
    async openVadMicrophone(events, signal) {
      const opened = await openMicrophone(events, signal);
      // The detector ends a sentence only after a silence.
      const silence = () => events.onSamples(new Float32Array(Math.round(opened.sampleRate * END_SECONDS)));
      microphone = { close: opened.close, endSentence: silence };
      return opened;
    },
    // Without a language, because that of the browser is often not the one that somebody speaks.
    transcribeAudio: (audio, { signal }) =>
      write(
        signal,
        transcribeChatAudio(audio, { apiBase: "/api", mode: "raw", signal }).then(({ text }) => text),
      ),
    onTranscript(text, way) {
      const isMore = way === "browser" && written !== "" && text.startsWith(written);
      const fresh = isMore ? text.slice(written.length).trim() : text;
      written = text;
      if (fresh !== "") bound()?.write(fresh);
    },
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

  local.attach(controller.localModels);
  // The list of the kit marks the model in use, and its "Use" changes it.
  createEffect(() => {
    const model = local.model();
    if (model) controller.setLocalModelId(model);
  });
  createEffect(
    on(
      controller.localModelId,
      (id) => {
        if (local.isUsable(id)) return void (local.isInstalled(id) && setSpeechModel(id));
        // Its list can also "Use" a model that this device does not, so the mark goes back.
        const used = local.model();
        if (used) controller.setLocalModelId(used);
      },
      { defer: true },
    ),
  );
  createEffect(on(controller.language, setSpeechLanguage, { defer: true }));
  createEffect(on(controller.processLocally, setSpeechOnDevice, { defer: true }));
  createEffect(on(speechLanguage, controller.setLanguage, { defer: true }));
  createEffect(on(sensitivity, controller.setVadSensitivity, { defer: true }));
  // Such as a choice in another place of the page. Words must not go another way than the one agreed to.
  createEffect(on(mode, () => controller.cancel(), { defer: true }));

  createEffect(
    on(controller.vadState, (state) => {
      if (state === "off") {
        microphone = undefined;
        queue.stop();
        setEnding(false);
      } else if (state !== "listening") queue.hold();
      else if (isEnding()) controller.stopVad();
      else queue.resume();
    }),
  );
  // The kit says nothing about the voice in the way of the browser, except for these words.
  const isDictating = createMemo(() => controller.vadActive() && controller.interimTranscript().trim() !== "");
  createEffect(on(isDictating, (dictating) => (dictating ? queue.hold() : queue.resume()), { defer: true }));

  /** Stops to listen. The microphone closes at once, and the sentence that somebody was at still arrives. */
  const endListening = () => {
    if (!controller.vadActive() || isEnding()) return;
    if (controller.mode() === "browser") {
      setEnding(true);
      // It always ends, as the kit waits for two seconds at most.
      void controller.browserSpeech.stop().finally(() => isEnding() && controller.stopVad());
      return;
    }
    // The browser can still be asking for the permission.
    if (!microphone) return controller.stopVad();
    setEnding(true);
    microphone.close();
    microphone.endSentence();
    // Otherwise it ends when nothing is left to write.
    if (!writing || writing.aborted) controller.stopVad();
  };
  /** Ends what the microphone is used for, without a word getting lost. */
  const end = () => {
    if (controller.vadActive()) endListening();
    else if (controller.state() === "recording") void controller.stop();
    else if (controller.state() === "idle") controller.cancel();
  };
  const isBusy = createMemo(() => controller.vadActive() || controller.state() !== "idle");
  let waiting: (() => void)[] = [];
  createEffect(() => {
    if (isBusy()) return;
    for (const go of waiting.splice(0)) go();
  });
  const whenFree = () => (isBusy() ? new Promise<void>((resolve) => waiting.push(resolve)) : undefined);

  /** Starts the microphone for `target`, or says what is missing for that. */
  const begin = async (target: VoiceTarget, wants: "talk" | "listen") => {
    if (wants === "talk" ? !canDictate() : !canHandsFree()) return;
    const mine = ++turn;
    setError();
    setStarting({ target: target.id, wants });
    end();
    // Before that, a worse way could look like the only one.
    await prepare();
    await opening;
    await whenFree();
    if (mine !== turn) return;
    if (targets.get(target.id) !== target) return void setStarting();
    setBound(target);
    canReveal = true;
    written = "";
    const current = plan();
    if (current.kind !== "ready") setStarting();
    if (current.kind === "off") return fail(current.reason);
    if (current.kind === "setup") {
      void local.detect();
      setSetup({ target: target.id, wants });
      return;
    }
    if (controller.requestedMode() !== current.mode) controller.setMode(current.mode);
    // The browser can ask for the permission now, or wake a headset.
    const run = wants === "talk" ? controller.start() : controller.startVad();
    opening = run;
    await run;
    if (opening === run) opening = undefined;
    if (mine === turn) setStarting();
  };
  const cancelStart = () => {
    turn++;
    setStarting();
    if (opening) controller.cancel();
  };
  // The kit releases its microphone. A start that still waits for it must not open it after that.
  createEffect(
    on(
      () => (starting()?.wants === "listen" ? canHandsFree() : canDictate()),
      (allowed) => !allowed && starting() !== undefined && cancelStart(),
      { defer: true },
    ),
  );
  const isOff = () => isEnding() || starting() !== undefined;
  const isListening = () => controller.vadActive() && !isOff();
  const isBound = (id: string) => bound()?.id === id;

  return {
    plan,
    local,
    /** For the blocks of the kit in the settings. */
    controller,
    setup,
    error: (id: string) => (error()?.target === id ? error()?.message : undefined),
    clearError: () => setError(),
    isListening,
    state: () => (isOff() ? "off" : controller.vadState()),
    /** How loud it is, from 0 to 1. */
    level: () => (isOff() ? 0 : controller.vadActive() ? controller.vadLevel() : Math.max(0, ...controller.levels())),
    elapsedMs: controller.elapsedMs,
    /** What the browser has understood so far. The other ways only know it at the end. */
    interim: controller.interimTranscript,

    activity(id: string): VoiceActivity {
      if (starting()?.target === id) return "starting";
      if (!isBound(id)) return "off";
      if (isEnding()) return "transcribing";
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
      if (starting()?.target === id && starting()?.wants === "talk") return cancelStart();
      if (isBound(id) && controller.state() === "recording") return void controller.stop();
      if (isBound(id) && controller.state() === "transcribing") return;
      void begin(target, "talk");
    },
    /** Listens for the composer until the next call. Without an ID, for the one that was used last. */
    listen(id?: string) {
      const isMine = (other: string | undefined) => id === undefined || id === other;
      if (starting()?.wants === "listen" && isMine(starting()?.target)) return cancelStart();
      if (isListening() && isMine(bound()?.id)) return endListening();
      const target = id === undefined ? targets.current() : targets.get(id);
      if (target) void begin(target, "listen");
    },
    cancelStart,
    /** Closes the microphone of `id`. What was said until then still arrives in its draft. */
    leave: (id: string) =>
      untrack(() => {
        if (starting()?.target === id) cancelStart();
        if (setup()?.target === id) setSetup();
        if (!isBound(id)) return;
        canReveal = false;
        end();
      }),
    /** Throws away what was recorded, also while it is turned into text. A start that waits for it goes on. */
    cancel: () => controller.cancel(),
    /** Only for as long as the user can see the composer, or a button for it. */
    add: targets.add,
    /** The user has gone to this composer, so their next words are for it. */
    use(id: string) {
      targets.use(id);
      const target = targets.get(id);
      const wanted = starting() ?? (isListening() ? { target: bound()?.id, wants: "listen" } : undefined);
      if (target && wanted?.wants === "listen" && wanted.target !== id) void begin(target, "listen");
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

/** More than the silence that the detector of the kit waits for. */
const END_SECONDS = 1.5;

const HAS_BROWSER_SPEECH = detectBrowserSpeechSupport().supported;

/** `local` has the engine, as only that one knows whether its model is there. */
const NO_ENGINE = {
  detectRuntime: () => detectLocalVoiceRuntime(),
  getModel: () => undefined,
  setModel: () => {},
  getActiveExecutionProvider: () => null,
  downloadModel: () => Promise.resolve(),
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

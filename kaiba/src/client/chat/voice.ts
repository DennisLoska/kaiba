import { transcribeChatAudio } from "@pelen/kit/chat";
import { createVoiceController, type LocalWebGpuEngine, type OpenVadMicrophone } from "@pelen/kit/ui";
import { createEffect, on } from "solid-js";
import { isRecord } from "../lib/util.ts";
import { canListen, speechMode } from "./preferences.ts";
import { createTranscriptQueue } from "./transcripts.ts";
// As a file of the build, because the CSP blocks the "data:" address of a small asset.
import workletUrl from "./vad-worklet.js?url&no-inline";

/**
 * Push-to-talk, which writes into the composer, and listening all the time, which sends what was said.
 * Nothing opens the microphone before a click or the shortcut.
 */
export function createVoice(options: {
  isIdle: () => boolean;
  send: (text: string) => void;
  /** Text of what somebody said while Kaiba listened, when it cannot be sent. */
  toComposer: (text: string) => void;
  /** Text of push-to-talk. It can arrive long after the click. */
  toDraft: (text: string) => void;
  onError: (message: string) => void;
}) {
  const queue = createTranscriptQueue(options);
  const voice = createVoiceController({
    // The preferences keep the mode, as the one of the kit could be a local model.
    persistMode: false,
    defaultMode: speechMode(),
    fallbackOrder: ["provider"],
    localEngine: NO_LOCAL_ENGINE,
    openVadMicrophone: openMicrophone,
    // Without a language, because that of the browser is often not the one that somebody speaks.
    async transcribeAudio(audio, { signal }) {
      const { text } = await transcribeChatAudio(audio, { apiBase: "/api", mode: "raw", signal });
      return { text };
    },
    onTranscript: options.toDraft,
    onVadTranscript: queue.add,
    onError(message, cause) {
      // The browser stops when nobody speaks for a while, and the kit then starts it again.
      if (isRecord(cause) && cause.error === "no-speech") return;
      // It would also do that after a failure, which then comes back several times a second.
      if (voice.vadActive() && voice.mode() === "browser") voice.stopVad();
      options.onError(message);
    },
  });

  createEffect(on(speechMode, voice.setMode, { defer: true }));
  createEffect(() => {
    if (!canListen() && voice.vadActive()) voice.stopVad();
  });
  createEffect(
    on(voice.vadState, (state) => {
      if (state === "off") queue.stop();
      else if (state === "listening") queue.resume();
      else queue.hold();
    }),
  );
  return voice;
}

/** The kit would load local models from another host, which the CSP blocks. */
const NO_LOCAL_ENGINE = {
  detectRuntime: () =>
    Promise.resolve({
      webgpuSupported: false,
      webgpuAdapterAvailable: false,
      wasmSupported: false,
      executionProvider: "none",
      statusMessage: "Kaiba has no local speech models",
    }),
  getModel: () => undefined,
  setModel: () => {},
  getLoadedModelId: () => null,
  getActiveExecutionProvider: () => null,
  downloadModel: () => Promise.reject(new Error("Kaiba has no local speech models")),
  transcribe: () => Promise.reject(new Error("Kaiba has no local speech models")),
  unload: () => Promise.resolve(),
  dispose: () => Promise.resolve(),
} as unknown as LocalWebGpuEngine;

/** Like the one of the kit, which makes its worklet from a "blob:" that the CSP blocks. */
const openMicrophone: OpenVadMicrophone = async (events, signal) => {
  if (!navigator.mediaDevices) throw new Error("This page gets no microphone. It needs HTTPS or localhost");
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
    await context.audioWorklet.addModule(workletUrl);
    // The user can have stopped it while the browser asked for the permission.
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

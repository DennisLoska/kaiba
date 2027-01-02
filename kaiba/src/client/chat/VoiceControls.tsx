import { cn, formatElapsed } from "@pelen/kit/ui";
import AudioLines from "lucide-solid/icons/audio-lines";
import LoaderCircle from "lucide-solid/icons/loader-circle";
import Mic from "lucide-solid/icons/mic";
import Square from "lucide-solid/icons/square";
import { createEffect, createMemo, createSignal, Index, Match, on, onCleanup, Show, Switch } from "solid-js";
import { useAssistant } from "./ChatProvider.tsx";
import { ROUND, ROUND_GHOST } from "./Composer.tsx";
import { canDictate, canHandsFree, chatSettings } from "./preferences.ts";
import type { VoiceActivity } from "./voice/controller.ts";

const LISTENING: readonly VoiceActivity[] = ["listening", "speech", "writing"];

/** Push-to-talk, and listening until the next click. Both say what the next click does. */
export function VoiceButtons(props: { target: string }) {
  const { voice } = useAssistant();
  const activity = () => voice.activity(props.target);
  const isListening = () => LISTENING.includes(activity());
  const listenLabel = () => {
    if (!isListening()) return "Start voice activity detection";
    return activity() === "speech" ? "Hearing you, stop voice activity detection" : "Stop voice activity detection";
  };
  const shortcut = () => (chatSettings.vadShortcut() ? ` (${chatSettings.vadShortcut()})` : "");
  return (
    <div class="flex shrink-0 items-center gap-1" role="group" aria-label="Voice">
      <Show when={canHandsFree()}>
      <button
        type="button"
        data-vad-button=""
        data-vad-state={isListening() ? activity() : "off"}
        aria-label={listenLabel()}
        title={`${isListening() ? "Stop listening" : "Listen hands-free"}${shortcut()}`}
        aria-pressed={isListening()}
        onClick={() => voice.listen(props.target)}
        class={cn(isListening() ? cn(ROUND, "voice-live bg-primary text-primary-foreground") : ROUND_GHOST)}
        style={{ "--level": isListening() ? voice.level().toFixed(2) : "0" }}
      >
        <AudioLines class="size-4.5" aria-hidden="true" />
      </button>
      </Show>
      <Show when={canDictate()}>
      <Switch
        fallback={
          <button
            type="button"
            aria-label="Start voice input"
            title="Speak"
            onClick={() => voice.talk(props.target)}
            class={ROUND_GHOST}
          >
            <Mic class="size-4.5" aria-hidden="true" />
          </button>
        }
      >
        <Match when={activity() === "starting"}>
          <button
            type="button"
            aria-label="Cancel voice input"
            title="Cancel"
            onClick={voice.cancelStart}
            class={ROUND_GHOST}
          >
            <LoaderCircle class="size-4.5 motion-safe:animate-spin" aria-hidden="true" />
          </button>
        </Match>
        <Match when={activity() === "recording"}>
          <button
            type="button"
            aria-label="Stop recording"
            title="Write it down"
            onClick={() => voice.talk(props.target)}
            class={cn(ROUND, "voice-live bg-destructive text-destructive-foreground")}
            style={{ "--level": voice.level().toFixed(2) }}
          >
            <Square class="size-3.5 fill-current" aria-hidden="true" />
          </button>
        </Match>
        <Match when={activity() === "transcribing"}>
          <span class={cn(ROUND, "text-muted-foreground")} role="status" aria-label="Transcribing">
            <LoaderCircle class="size-4.5 motion-safe:animate-spin" aria-hidden="true" />
          </span>
        </Match>
      </Switch>
      </Show>
    </div>
  );
}

const WORDS: Record<Exclude<VoiceActivity, "off">, string> = {
  starting: "One moment, the microphone is still off",
  recording: "Recording",
  transcribing: "Writing it down",
  listening: "Listening",
  speech: "Hearing you",
  writing: "Writing it down",
};

/** Above the text while the microphone is on: what it hears, and what happens with that. */
export function VoiceBar(props: { target: string; listens: string }) {
  const { voice } = useAssistant();
  const activity = () => voice.activity(props.target);
  const active = createMemo(() => (activity() === "off" ? undefined : (activity() as keyof typeof WORDS)));
  const isListening = () => LISTENING.includes(activity());
  return (
    <>
      <Show when={voice.error(props.target)}>
        {(error) => (
          <p role="alert" class="voice-error">
            <span class="min-w-0 flex-1">{error()}</span>
            <button
              type="button"
              class="shrink-0 rounded-sm font-medium underline underline-offset-2 outline-none focus-visible:ring-2 focus-visible:ring-ring"
              onClick={voice.clearError}
            >
              Dismiss
            </button>
          </p>
        )}
      </Show>
      <Show when={active()}>
        {(now) => (
          <div
            role="group"
            aria-label={isListening() ? "Listening" : now() === "starting" ? "Starting" : "Voice recording"}
            class="voice-bar"
            data-tone={now() === "recording" ? "talk" : "listen"}
          >
            <Waves isQuiet={!["recording", "listening", "speech"].includes(now())} />
            <p class="min-w-0 flex-1 truncate" aria-live="polite">
              <span class="font-medium text-foreground">{WORDS[now()]}</span>
              <Show
                when={voice.interim().trim()}
                fallback={
                  <Show when={isListening()}>
                    <span class="text-muted-foreground"> · {props.listens}</span>
                  </Show>
                }
              >
                {(words) => <span class="text-muted-foreground italic"> {words()}</span>}
              </Show>
            </p>
            <Show when={now() === "recording"}>
              <span class="shrink-0 font-mono text-muted-foreground tabular-nums">
                {formatElapsed(voice.elapsedMs())}
              </span>
            </Show>
            <Show when={now() === "recording" || now() === "transcribing"}>
              <button
                type="button"
                class="shrink-0 rounded-md px-1.5 py-0.5 font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring max-md:min-h-9"
                onClick={voice.cancel}
              >
                Cancel
              </button>
            </Show>
          </div>
        )}
      </Show>
    </>
  );
}

const BARS = 22;
const STEP_MS = 55;

/** The last second of sound, which moves to the left. */
function Waves(props: { isQuiet: boolean }) {
  const { voice } = useAssistant();
  const [levels, setLevels] = createSignal<readonly number[]>(Array.from({ length: BARS }, () => 0));
  createEffect(
    on(
      () => props.isQuiet,
      () => {
        const timer = setInterval(() => {
          const level = props.isQuiet ? 0 : voice.level();
          setLevels((before) => [...before.slice(1), level]);
        }, STEP_MS);
        onCleanup(() => clearInterval(timer));
      },
    ),
  );
  return (
    <span class="voice-waves" aria-hidden="true">
      <Index each={levels()}>{(level) => <i style={{ "--bar": level().toFixed(2) }} />}</Index>
    </span>
  );
}

import {
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  DEFAULT_VOICE_LANGUAGES,
  ProgressBar,
  RadioGroup,
  RadioGroupItem,
  Select,
  Slider,
  Switch,
} from "@pelen/kit/ui";
import { For, onMount, Show } from "solid-js";
import { AUTO_SEND_SECONDS } from "../chat/actions.ts";
import { useAssistant } from "../chat/ChatProvider.tsx";
import {
  canListen,
  sendsByItself,
  sensitivity,
  setCanListen,
  setSendsByItself,
  setSensitivity,
  setSpeechChoice,
  setSpeechLanguage,
  setSpeechModel,
  speechChoice,
  speechLanguage,
} from "../chat/preferences.ts";
import { describeModel, formatSize, modelName } from "../chat/voice/models.ts";
import type { SpeechChoice } from "../chat/voice/plan.ts";

/** Firefox, for example, has none. */
const HAS_BROWSER_SPEECH = "SpeechRecognition" in window || "webkitSpeechRecognition" in window;
const AGREES_TO = "The browser can send what you say to its vendor, for example Google for Chrome. Kaiba has no control over that.";

/** How this browser turns speech into text. */
export function VoiceCard(props: { canTranscribe: boolean }) {
  const { local } = useAssistant().voice;
  onMount(() => void local.detect());
  /** With the one of this browser, which the list may not have. */
  const languages = () => {
    const isKnown = DEFAULT_VOICE_LANGUAGES.some(({ value }) => value === speechLanguage());
    const known = DEFAULT_VOICE_LANGUAGES.map(({ value, label }) => ({ value, label }));
    return isKnown ? known : [{ value: speechLanguage(), label: nameOf(speechLanguage()) }, ...known];
  };
  return (
    <Card>
      <CardHeader>
        <CardTitle>Voice</CardTitle>
        <CardDescription>Speak to every chat. These settings are only for this browser.</CardDescription>
      </CardHeader>
      <CardContent class="space-y-6">
        <RadioGroup
          label="Who turns speech into text"
          value={speechChoice()}
          onChange={(choice) => setSpeechChoice(choice as SpeechChoice)}
        >
          <RadioGroupItem
            value="auto"
            label="Automatic"
            description="A provider if there is one, then the model on this device, and then this browser. Kaiba asks before it uses the last two for the first time."
          />
          <RadioGroupItem
            value="provider"
            label="A provider, through Kaiba"
            description={
              props.canTranscribe
                ? "Kaiba sends the recording to the model for transcription that is set above."
                : "This needs a key for OpenAI or Google Gemini."
            }
          />
          <RadioGroupItem
            value="local"
            label="This device"
            disabled={local.state() === "impossible"}
            description={
              local.state() === "impossible"
                ? "This browser cannot run a speech model."
                : "What you say never leaves it. Needs one of the models below."
            }
          />
          <RadioGroupItem
            value="browser"
            label="This browser"
            disabled={!HAS_BROWSER_SPEECH}
            description={HAS_BROWSER_SPEECH ? AGREES_TO : "This browser cannot do it."}
          />
        </RadioGroup>

        <Show when={local.state() !== "impossible" && local.models().length > 0}>
          <section aria-labelledby="speech-models">
            <h3 id="speech-models" class="text-sm font-medium">
              Models for this device
            </h3>
            <p class="mt-0.5 text-sm text-muted-foreground">
              They come from huggingface.co after a click, and stay in this browser.
            </p>
            <ul class="mt-2 divide-y divide-border rounded-lg border border-border">
              <For each={local.models()}>
                {(model) => {
                  const loading = () => (local.download()?.model.id === model.id ? local.download() : undefined);
                  const isUsed = () => local.model()?.id === model.id && local.isInstalled(model.id);
                  return (
                    <li class="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2.5 text-sm">
                      <div class="min-w-40 flex-1">
                        <p class="font-medium">
                          {modelName(model)}{" "}
                          <span class="font-normal text-muted-foreground tabular-nums">
                            {formatSize(model.totalBytes)}
                          </span>
                        </p>
                        <p class="text-xs text-muted-foreground">{describeModel(model)}</p>
                      </div>
                      <Show
                        when={loading()}
                        fallback={
                          <Show
                            when={local.isInstalled(model.id)}
                            fallback={
                              <Button
                                variant="outline"
                                size="sm"
                                disabled={local.download() !== undefined}
                                aria-label={`Load ${modelName(model)}, ${formatSize(model.totalBytes)}`}
                                onClick={() => void local.fetchModel(model)}
                              >
                                Load {formatSize(model.totalBytes)}
                              </Button>
                            }
                          >
                            <div class="flex items-center gap-1">
                              <Show
                                when={!isUsed()}
                                fallback={<span class="px-2 text-xs font-medium text-success">In use</span>}
                              >
                                <Button variant="outline" size="sm" onClick={() => setSpeechModel(model.id)}>
                                  Use
                                </Button>
                              </Show>
                              <Button
                                variant="ghost"
                                size="sm"
                                aria-label={`Delete ${modelName(model)}`}
                                onClick={() => void local.remove(model)}
                              >
                                Delete
                              </Button>
                            </div>
                          </Show>
                        }
                      >
                        {(now) => (
                          <div class="flex w-full items-end gap-3">
                            <div class="min-w-0 flex-1">
                              <ProgressBar size="sm" value={now().percent} max={100} showValue label="Loading" />
                            </div>
                            <Button variant="outline" size="sm" onClick={local.cancelDownload}>
                              Cancel
                            </Button>
                          </div>
                        )}
                      </Show>
                    </li>
                  );
                }}
              </For>
            </ul>
            <Show when={local.error()}>
              {(error) => (
                <p role="alert" class="mt-2 text-sm text-destructive">
                  {error()}
                </p>
              )}
            </Show>
          </section>
        </Show>

        <div class="grid gap-5 sm:grid-cols-2">
          <div class="space-y-1.5">
            <p class="text-sm font-medium">Language you speak</p>
            <Select
              aria-label="Language you speak"
              options={languages()}
              value={speechLanguage()}
              onChange={(tag) => tag && setSpeechLanguage(tag)}
            />
            <p class="text-xs text-muted-foreground">For this device and this browser. A provider finds out itself.</p>
          </div>
          <div class="space-y-1.5">
            <Slider
              label="Sensitivity of listening"
              min={0}
              max={1}
              step={0.05}
              value={[sensitivity()]}
              onChange={([value]) => value !== undefined && setSensitivity(value)}
            />
            <p class="text-xs text-muted-foreground">Higher also hears whispers, and more of the noise around you.</p>
          </div>
        </div>

        <div class="space-y-1.5">
          <Switch
            label="Listen button on every page"
            checked={canListen()}
            onChange={setCanListen}
            aria-describedby="listen-help"
          />
          <p id="listen-help" class="text-sm text-muted-foreground">
            Every chat can listen hands-free. This adds a button for the assistant to all other pages. Kaiba then
            sends it what you say after a short pause. Alt+V turns it on and off.
          </p>
        </div>

        <div class="space-y-1.5">
          <Switch
            label="Send messages to agents without a click"
            checked={sendsByItself()}
            onChange={setSendsByItself}
            aria-describedby="auto-send-help"
          />
          <p id="auto-send-help" class="text-sm text-muted-foreground">
            For hands-free use. When you ask the assistant to tell an agent something, its card sends the message after{" "}
            {AUTO_SEND_SECONDS} seconds. Cancel it there, or say or type something to stop it. It always waits for your
            click once the assistant has read what agents wrote, until you start a new chat.
          </p>
        </div>
      </CardContent>
    </Card>
  );
}

function nameOf(tag: string): string {
  try {
    return new Intl.DisplayNames([tag], { type: "language" }).of(tag) ?? tag;
  } catch {
    return tag;
  }
}

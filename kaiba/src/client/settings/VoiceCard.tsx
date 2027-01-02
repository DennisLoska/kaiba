import {
  BrowserSpeechSettings,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  ChatPreferences,
  LocalVoiceModels,
  RadioGroup,
  RadioGroupItem,
  Slider,
  Switch,
  VadSettings,
} from "@pelen/kit/ui";
import { onMount, Show } from "solid-js";
import { AUTO_SEND_SECONDS } from "../chat/actions.ts";
import { useAssistant } from "../chat/ChatProvider.tsx";
import {
  chatSettings,
  sendsByItself,
  sensitivity,
  setSendsByItself,
  setSensitivity,
  setSpeechChoice,
  speechChoice,
} from "../chat/preferences.ts";
import type { SpeechChoice } from "../chat/voice/plan.ts";

/** Firefox, for example, has none. */
const HAS_BROWSER_SPEECH = "SpeechRecognition" in window || "webkitSpeechRecognition" in window;
const AGREES_TO = "The browser can send what you say to its vendor, for example Google for Chrome. Kaiba has no control over that.";

/** How this browser turns speech into text. */
export function VoiceCard(props: { canTranscribe: boolean }) {
  const { voice } = useAssistant();
  const { local } = voice;
  onMount(() => void local.detect());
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
            <p class="mt-0.5 mb-2 text-sm text-muted-foreground">
              They come from huggingface.co after a click, and stay in this browser.
            </p>
            <LocalVoiceModels controller={voice.controller} />
          </section>
        </Show>

        <Show when={speechChoice() !== "provider"}>
          <BrowserSpeechSettings controller={voice.controller} />
        </Show>

        <ChatPreferences settings={chatSettings} fields={["speechToText"]} />

        <div class="space-y-1.5">
          <VadSettings settings={chatSettings} fields={["enabled", "floatingButton", "shortcut"]} />
          <p class="text-sm text-muted-foreground">
            Every chat can listen hands-free. The floating button is for the assistant on all other pages. Kaiba then
            sends it what you say after a short pause.
          </p>
        </div>

        <Slider
          label="Sensitivity of listening"
          min={0}
          max={1}
          step={0.05}
          value={[sensitivity()]}
          onChange={([value]) => value !== undefined && setSensitivity(value)}
        />
        <p class="text-xs text-muted-foreground">Higher also hears whispers, and more of the noise around you.</p>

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

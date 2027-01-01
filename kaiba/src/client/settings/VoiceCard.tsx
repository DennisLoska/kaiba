import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  RadioGroup,
  RadioGroupItem,
  Switch,
} from "@pelen/kit/ui";
import { Show } from "solid-js";
import { canListen, type SpeechMode, setCanListen, setSpeechMode, speechMode } from "../chat/preferences.ts";

/** Firefox, for example, has none. */
const HAS_BROWSER_SPEECH = "SpeechRecognition" in window || "webkitSpeechRecognition" in window;

/**
 * How this browser turns speech into text. It is no card of the kit, as that one always offers models
 * that load from another host, which the CSP of Kaiba blocks.
 */
export function VoiceCard(props: { canTranscribe: boolean }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Voice</CardTitle>
        <CardDescription>Speak to the chat. These settings are only for this browser.</CardDescription>
      </CardHeader>
      <CardContent class="space-y-5">
        <RadioGroup
          label="Who turns speech into text"
          value={speechMode()}
          onChange={(mode) => setSpeechMode(mode as SpeechMode)}
        >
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
            value="browser"
            label="This browser"
            disabled={!HAS_BROWSER_SPEECH}
            description={
              HAS_BROWSER_SPEECH
                ? "The browser can send what you say to its vendor, for example Google for Chrome. Kaiba has no control over that."
                : "This browser cannot do it."
            }
          />
        </RadioGroup>
        <div class="space-y-1.5">
          <Switch
            label="Offer hands-free listening"
            checked={canListen()}
            onChange={setCanListen}
            aria-describedby="listen-help"
          />
          <p id="listen-help" class="text-sm text-muted-foreground">
            Adds a button that keeps the microphone on. Kaiba then sends what you say after a short pause,
            without another click. Alt+V turns it on and off.
          </p>
          <Show when={canListen() && speechMode() === "provider" && !props.canTranscribe}>
            <p class="text-sm text-warning">The button appears once a provider can transcribe.</p>
          </Show>
        </div>
      </CardContent>
    </Card>
  );
}

import {
  ActiveRoute,
  AiSettingsAlert,
  AiSettingsProvider,
  CapabilityLabel,
  Card,
  CardContent,
  CardHeader,
  FallbackLadderEditor,
  ModelManager,
  ModelPicker,
  ProviderStatusList,
} from "@pelen/kit/ui";
import { For } from "solid-js";

/** Those whose routes the server of Kaiba follows itself. */
const CAPABILITIES = ["chat", "transcription"] as const;

/** The models of the chat and of speech to text, each with the order in which they take over. */
export function AiModels() {
  return (
    <AiSettingsProvider apiBase="/api">
      <AiSettingsAlert />
      <For each={CAPABILITIES}>
        {(capability) => (
          <Card>
            <CardHeader>
              <CapabilityLabel capability={capability} as="h2" description />
            </CardHeader>
            <CardContent class="grid grid-cols-1 gap-5">
              <ActiveRoute capability={capability} />
              <ModelPicker capability={capability} />
              <FallbackLadderEditor capability={capability} />
            </CardContent>
          </Card>
        )}
      </For>
      <Card>
        <CardContent class="grid grid-cols-1 gap-6 pt-6">
          <ProviderStatusList />
          <ModelManager />
        </CardContent>
      </Card>
    </AiSettingsProvider>
  );
}

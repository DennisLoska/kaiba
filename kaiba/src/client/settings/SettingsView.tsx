import { AiSettingsPanel, PageHeader, Skeleton } from "@pelen/kit/ui";
import { Match, Switch } from "solid-js";
import { AccessNotice } from "../chat/AccessNotice.tsx";
import { canTranscribe, createAccess } from "../chat/access.ts";
import { AutopilotCard } from "./AutopilotCard.tsx";
import { VoiceCard } from "./VoiceCard.tsx";

/** The models of the chat, how to speak to it, and the autopilot. */
export default function SettingsView() {
  const { access, load } = createAccess();
  void load();
  /** Without a key, the list of the providers still says what Kaiba knows. */
  const settings = () => {
    const current = access();
    return current.kind === "ready" || current.kind === "setup" ? current.settings : undefined;
  };
  return (
    <div class="mx-auto w-full max-w-4xl space-y-6 px-4 py-6 md:px-6">
      <PageHeader title="Settings" description="The models of the chat, how to speak to it, and the autopilot." />
      <AccessNotice access={access()} onRetry={() => void load()} />
      <Switch>
        <Match when={access().kind === "loading"}>
          <div class="space-y-6" aria-busy="true" aria-label="Loading the settings">
            <Skeleton class="h-64 w-full rounded-lg" />
            <Skeleton class="h-64 w-full rounded-lg" />
          </div>
        </Match>
        <Match when={settings()}>
          {(current) => (
            <>
              <AiSettingsPanel apiBase="/api" capabilities={["chat", "transcription"]} />
              <VoiceCard canTranscribe={canTranscribe(current())} />
            </>
          )}
        </Match>
      </Switch>
      <AutopilotCard />
    </div>
  );
}

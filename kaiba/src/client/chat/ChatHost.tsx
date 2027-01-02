import { ChatSettingsProvider, FloatingVadButton, Toaster } from "@pelen/kit/ui";
import { Show } from "solid-js";
import { useAssistant } from "./ChatProvider.tsx";
import { chatSettings } from "./preferences.ts";
import { VoiceSetup } from "./VoiceSetup.tsx";

/** What the voice needs besides the composers: its setup, its messages, and its keyboard shortcut. */
export default function ChatHost() {
  const { voice, page } = useAssistant();
  return (
    <>
      {/* The composer of the chat has a button of its own. Hidden, this one holds the keyboard shortcut. */}
      <Show when={page() === "node-chat"}>
        <ChatSettingsProvider settings={chatSettings}>
          <FloatingVadButton state={voice.state()} level={voice.level()} onToggle={voice.listen} hidden />
        </ChatSettingsProvider>
      </Show>
      <VoiceSetup />
      {/* Long enough for somebody who speaks and does not look. */}
      <Toaster duration={10_000} />
    </>
  );
}

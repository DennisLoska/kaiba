import { ChatLauncher, FloatingVadButton, Toaster } from "@pelen/kit/ui";
import { Show } from "solid-js";
import { createMediaQuery } from "../inspector/motion.ts";
import { AssistantChat } from "./AssistantChat.tsx";
import { ChatFrame } from "./ChatFrame.tsx";
import { useAssistant } from "./ChatProvider.tsx";
import { canListen } from "./preferences.ts";
import { VoiceSetup } from "./VoiceSetup.tsx";

/** The button of the chat and its sidebar, on every page that is no chat itself. */
export default function ChatHost() {
  const { newChat, isReady, voice, canSpeak, isOpen, open, close, page } = useAssistant();
  const isPhone = createMediaQuery("(width < 48rem)");
  // Next to a narrower page there is no room for the chat, so it covers a part of it.
  const isWide = createMediaQuery("(width >= 80rem)");
  const isShown = () => isOpen() && page() === undefined;

  return (
    <>
      <Show when={page() === undefined}>
        <ChatLauncher open={isOpen()} onOpen={open} storageKey="kaiba:chat:button" class="chat-button" />
      </Show>
      <Show when={page() !== undefined || (canListen() && canSpeak() && voice.plan().kind === "ready")}>
        {/* A chat page has a button in its composer. Hidden, this one is still there for its shortcut. */}
        <FloatingVadButton
          state={voice.state()}
          level={voice.level()}
          onToggle={voice.listen}
          hidden={isOpen() || page() !== undefined}
          position="above-chat"
          respectSettings={false}
          class="chat-button is-listen"
        />
      </Show>
      <ChatFrame
        isOpen={isShown()}
        isCovering={!isWide()}
        onClose={close}
        onNewChat={isReady() ? newChat : undefined}
      >
        <AssistantChat
          variant="drawer"
          isShown={isShown()}
          // The chat of a phone covers the page that somebody wants to see.
          onLeave={() => isPhone() && close()}
        />
      </ChatFrame>
      <VoiceSetup />
      {/* Long enough for somebody who speaks and does not look. */}
      <Toaster duration={10_000} />
    </>
  );
}

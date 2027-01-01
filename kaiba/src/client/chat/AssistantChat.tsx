import { ChatPanel, type ChatPanelProps, Markdown, Spinner } from "@pelen/kit/ui";
import { createEffect, Show } from "solid-js";
import { createMediaQuery } from "../inspector/motion.ts";
import { AccessNotice } from "./AccessNotice.tsx";
import { useAssistant } from "./ChatProvider.tsx";
import { createCards } from "./cards.tsx";
import { withoutImages } from "./markdown.ts";
import { canListen } from "./preferences.ts";

const SUGGESTIONS = ["What needs my attention?", "What are the agents doing?", "How busy is this computer?"];

/** The conversation with the assistant and its composer, for the sidebar and for the chat page. */
export function AssistantChat(props: {
  variant: ChatPanelProps["variant"];
  /** Whether the user can see it. Then the composer gets the focus. */
  isShown: boolean;
  /** Called when a card leads to another page. */
  onLeave?: () => void;
}) {
  const { chat, access, isReady, prepare, draft, setDraft, voice, canSpeak } = useAssistant();
  const isPhone = createMediaQuery("(width < 48rem)");
  const cards = createCards(() => props.onLeave?.());
  const composerVoice = () => {
    const { vad, ...pushToTalk } = voice.composerVoice();
    return canListen() ? { ...pushToTalk, vad } : pushToTalk;
  };
  const send = (text: string) => {
    if (text === draft().trim()) setDraft("");
    void chat.send(text);
  };

  // The keyboard of a phone would cover half of the chat.
  let panel: HTMLDivElement | undefined;
  createEffect(() => {
    if (props.isShown && isReady() && !isPhone()) queueMicrotask(() => panel?.querySelector("textarea")?.focus());
  });

  return (
    <div ref={panel} class="flex min-h-0 flex-1 flex-col">
      <ChatPanel
        chat={chat}
        variant={props.variant}
        renderers={cards}
        renderContent={({ text }) => <Markdown text={withoutImages(text)} />}
        notice={
          <>
            <AccessNotice access={access()} onRetry={prepare} class="m-3 w-auto" />
            <Show when={voice.error()}>
              {(error) => (
                <p role="alert" class="mx-3 mt-3 text-sm text-destructive [overflow-wrap:anywhere]">
                  {error()}
                </p>
              )}
            </Show>
          </>
        }
        emptyState={
          <Show when={isReady()} fallback={<Waiting isBusy={access().kind === "loading"} />}>
            <p class="max-w-72 text-sm text-muted-foreground">
              Ask about epics, agents and this computer, or let it prepare a run that you then confirm.
            </p>
          </Show>
        }
        suggestions={isReady() ? SUGGESTIONS : []}
        onSend={send}
        composer={{
          value: draft(),
          onInput: setDraft,
          disabled: !isReady(),
          placeholder: isReady() ? "Ask about your epics" : "The chat is off",
          allowAttachments: false,
          ...(canSpeak() ? { voice: composerVoice() } : {}),
        }}
      />
    </div>
  );
}

const Waiting = (props: { isBusy: boolean }) => (
  <Show when={props.isBusy}>
    <Spinner label="Loading the chat" />
  </Show>
);

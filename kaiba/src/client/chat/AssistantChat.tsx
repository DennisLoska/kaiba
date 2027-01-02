import { ChatThread, Spinner } from "@pelen/kit/ui";
import { createEffect, For, onCleanup, onMount, Show } from "solid-js";
import { createMediaQuery } from "../inspector/motion.ts";
import { AccessNotice } from "./AccessNotice.tsx";
import { ASSISTANT, useAssistant } from "./ChatProvider.tsx";
import { Composer } from "./Composer.tsx";
import { createCards } from "./cards.tsx";
import { fileUrls } from "./files.ts";
import { RichText } from "./RichText.tsx";

const SUGGESTIONS = ["What needs my attention?", "What are the agents doing?", "How busy is this computer?"];

/** The conversation with the assistant and its composer. */
export function AssistantChat(props: {
  variant: "page" | "drawer";
  /** Whether the user can see it. Then the composer gets the focus. */
  isShown: boolean;
  /** Called when a card leads to another page. */
  onLeave?: () => void;
}) {
  const { chat, access, isReady, prepare, draft, setDraft, voice, attach } = useAssistant();
  onMount(() => onCleanup(attach()));
  const isPhone = createMediaQuery("(width < 48rem)");
  const cards = createCards(() => props.onLeave?.());
  const isStreaming = () => chat.status() === "streaming";
  const canSend = () => isReady() && !isStreaming() && draft().trim() !== "";
  const send = (text: string) => {
    if (!isReady() || isStreaming()) return;
    if (text === draft().trim()) setDraft("");
    void chat.send(text);
  };

  // The keyboard of a phone would cover half of the chat.
  let field: HTMLTextAreaElement | undefined;
  createEffect(() => {
    if (props.isShown && isReady() && !isPhone()) queueMicrotask(() => field?.focus());
  });
  createEffect(() => props.isShown && voice.prepare());

  return (
    <div class="assistant-chat" data-variant={props.variant}>
      <AccessNotice access={access()} onRetry={prepare} class="assistant-column m-3 w-auto" />
      <ChatThread
        class="assistant-thread"
        messages={chat.messages()}
        streaming={isStreaming()}
        onRetry={(id) => void chat.retry(id)}
        onSend={send}
        sessionId={chat.sessionId()}
        activityLabel={isStreaming() ? chat.activityLabel?.() : undefined}
        renderers={cards}
        renderContent={({ text }) => <RichText text={text} fileUrl={fileUrls.assistant} class="assistant-markdown" />}
        emptyState={
          <Show when={isReady()} fallback={<Waiting isBusy={access().kind === "loading"} />}>
            <div class="assistant-empty">
              <p class="text-lg font-semibold tracking-tight text-foreground">What do you want to know?</p>
              <p class="max-w-80 text-sm text-muted-foreground">
                Ask about epics, agents and this computer, or let it prepare a run that you then confirm.
              </p>
              <ul aria-label="Suggestions" class="mt-3 flex flex-wrap justify-center gap-2">
                <For each={SUGGESTIONS}>
                  {(suggestion) => (
                    <li>
                      <button
                        type="button"
                        onClick={() => send(suggestion)}
                        class="press rounded-full border border-border bg-card px-3.5 py-2 text-sm outline-none transition-colors hover:border-primary/40 hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring max-md:min-h-11"
                      >
                        {suggestion}
                      </button>
                    </li>
                  )}
                </For>
              </ul>
            </div>
          </Show>
        }
      />
      <div class="assistant-column shrink-0 px-3 pt-1 pb-3">
        <Composer
          ref={(element) => {
            field = element;
          }}
          target={ASSISTANT}
          value={draft()}
          onInput={setDraft}
          onSend={() => send(draft().trim())}
          onStop={isStreaming() ? chat.stop : undefined}
          canSend={canSend()}
          disabled={!isReady()}
          label="Message"
          placeholder={isReady() ? "Ask about your epics" : "The chat is off"}
          sendLabel="Send message"
          listens="sends after a pause"
        />
      </div>
    </div>
  );
}

const Waiting = (props: { isBusy: boolean }) => (
  <div class="assistant-empty">
    <Show when={props.isBusy}>
      <Spinner label="Loading the chat" />
    </Show>
  </div>
);

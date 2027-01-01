import {
  ChatLauncher,
  ChatPanel,
  ChatSidebar,
  createPelenChat,
  FloatingVadButton,
  Markdown,
  Spinner,
  Toaster,
  toast,
} from "@pelen/kit/ui";
import { createEffect, createMemo, createSignal, on, Show, untrack } from "solid-js";
import { createMediaQuery } from "../inspector/motion.ts";
import { currentPath, currentSearch, navigate } from "../lib/navigation.ts";
import { AccessNotice } from "./AccessNotice.tsx";
import { canTranscribe, createAccess } from "./access.ts";
import { createCards } from "./cards.tsx";
import { withoutImages } from "./markdown.ts";
import { canListen } from "./preferences.ts";
import { loadLatestChat } from "./sessions.ts";
import { createKaibaTransport } from "./transport.ts";
import { createVoice } from "./voice.ts";

const SUGGESTIONS = ["What needs my attention?", "What are the agents doing?", "How busy is this computer?"];

/** The chat of every page. It is above all of them, so it stays as it is while the page changes. */
export default function ChatHost() {
  const isPhone = createMediaQuery("(width < 48rem)");
  // Next to a narrower page there is no room for the chat, so it covers a part of it.
  const isWide = createMediaQuery("(width >= 80rem)");
  const [isOpen, setOpen] = createSignal(false);
  const [draft, setDraft] = createSignal("");
  const [isRestored, setRestored] = createSignal(false);
  const [restoreError, setRestoreError] = createSignal<string>();
  const { access, load } = createAccess();

  const chat = createPelenChat({
    transport: createKaibaTransport({ page: () => `${currentPath()}${currentSearch()}`, open: navigate }),
  });
  const shownAccess = () => {
    const message = restoreError();
    return message === undefined ? access() : ({ kind: "error", message } as const);
  };
  const isReady = () => shownAccess().kind === "ready" && isRestored();
  /** Loads what is missing. The conversation comes back once, as from then on this page knows it best. */
  const restore = async () => {
    setRestoreError(undefined);
    const { kind } = await load();
    if (kind !== "ready" || untrack(isRestored)) return;
    try {
      const saved = await loadLatestChat();
      if (saved) chat.loadSession(saved.id, saved.messages);
      setRestored(true);
    } catch (error) {
      setRestoreError(error instanceof Error ? error.message : String(error));
    }
  };
  let restoring: Promise<void> | undefined;
  /** Once at a time, as a second answer would replace a conversation that has gone on since the first. */
  const prepare = () => {
    restoring ??= restore().finally(() => {
      restoring = undefined;
    });
  };
  // Not before somebody wants the chat, so the other pages do without these requests.
  const isWanted = createMemo(() => isOpen() || canListen());
  createEffect(on(isWanted, (wanted) => wanted && !isReady() && prepare()));

  const toDraft = (text: string) => void setDraft((before) => `${before.trimEnd()} ${text}`.trimStart());
  const voice = createVoice({
    isIdle: () => isReady() && chat.status() !== "streaming",
    send(text) {
      setOpen(true);
      void chat.send(text);
    },
    toComposer(text) {
      setOpen(true);
      toDraft(text);
    },
    // It stays closed when somebody closed it before their words arrived.
    toDraft,
    onError(message) {
      // The chat shows it as well, but only while it is open and the kit keeps it.
      if (isOpen() && voice.error()) return;
      toast({ title: "Voice input failed", description: message, variant: "destructive" });
    },
  });
  const canSpeak = () => {
    const current = access();
    return current.kind === "ready" && (voice.mode() === "browser" || canTranscribe(current.settings));
  };
  const composerVoice = () => {
    const { vad, ...pushToTalk } = voice.composerVoice();
    return canListen() ? { ...pushToTalk, vad } : pushToTalk;
  };

  const close = () => {
    // Nothing shows a recording while the chat is closed. This also ends one that still waits for the
    // microphone, which looks idle. Listening has a button of its own, and words on their way may arrive.
    if (!voice.vadActive() && voice.state() !== "transcribing") voice.cancel();
    setOpen(false);
  };
  const cards = createCards(() => {
    // The chat of a phone covers the page that somebody wants to see.
    if (isPhone()) close();
  });
  const send = (text: string) => {
    if (text === draft().trim()) setDraft("");
    void chat.send(text);
  };

  // The keyboard of a phone would cover half of the chat.
  let panel: HTMLDivElement | undefined;
  createEffect(() => {
    if (isOpen() && isReady() && !isPhone()) queueMicrotask(() => panel?.querySelector("textarea")?.focus());
  });

  return (
    <>
      <ChatLauncher
        open={isOpen()}
        onOpen={() => setOpen(true)}
        storageKey="kaiba:chat:button"
        class="chat-button"
      />
      <Show when={canListen() && canSpeak()}>
        {/* Also hidden it is there for its shortcut. */}
        <FloatingVadButton
          controller={voice}
          hidden={isOpen()}
          position="above-chat"
          respectSettings={false}
          class="chat-button is-listen"
        />
      </Show>
      <ChatSidebar
        open={isOpen()}
        onClose={close}
        mode={isWide() ? "push" : "overlay"}
        onNewChat={isReady() ? chat.reset : undefined}
        storageKey="kaiba:chat:width"
      >
        <div ref={panel} class="flex min-h-0 flex-1 flex-col">
          <ChatPanel
            chat={chat}
            variant="drawer"
            renderers={cards}
            renderContent={({ text }) => <Markdown text={withoutImages(text)} />}
            notice={
              <>
                <AccessNotice access={shownAccess()} onRetry={prepare} class="m-3 w-auto" />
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
              <Show when={isReady()} fallback={<Waiting isBusy={shownAccess().kind === "loading"} />}>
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
      </ChatSidebar>
      {/* Long enough for somebody who speaks and does not look. */}
      <Toaster duration={10_000} />
    </>
  );
}

const Waiting = (props: { isBusy: boolean }) => (
  <Show when={props.isBusy}>
    <Spinner label="Loading the chat" />
  </Show>
);

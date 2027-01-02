import { createPelenChat, toast } from "@pelen/kit/ui";
import {
  type Accessor,
  createContext,
  createEffect,
  createMemo,
  createSignal,
  on,
  onCleanup,
  type ParentProps,
  type Setter,
  untrack,
  useContext,
} from "solid-js";
import { insertWords } from "../inspector/composer-state.ts";
import { currentPath, currentSearch, navigate } from "../lib/navigation.ts";
import { parseRoute } from "../lib/route.ts";
import { type Access, canTranscribe, createAccess } from "./access.ts";
import { loadLatestChat } from "./sessions.ts";
import { createKaibaTransport } from "./transport.ts";
import { createVoice, type Voice } from "./voice/controller.ts";
import type { VoiceTarget } from "./voice/targets.ts";
import "./chat.css";

/** The name of its composer for `Voice`. */
export const ASSISTANT = "assistant";

/** The one conversation with the assistant. Every view of it shows the same one. */
export interface Assistant {
  chat: ReturnType<typeof createPelenChat>;
  access: Accessor<Access>;
  /** Whether a message can be sent. */
  isReady: Accessor<boolean>;
  /** Loads what is missing, such as after a failure. */
  prepare: () => void;
  draft: Accessor<string>;
  setDraft: Setter<string>;
  /** Begins another conversation. */
  newChat: () => void;
  /** The microphone of the page, also for the chats with agents. */
  voice: Voice;
  /** Whether something on the page can listen for the assistant. */
  canSpeak: Accessor<boolean>;
  /** Whether the assistant lies over the page. It never does now; the composer of an agent asks. */
  isCovering: Accessor<boolean>;
  /**
   * A view of the assistant calls this as it mounts, and what it gets back as it goes. While there is none, the
   * assistant loads nothing and does not listen.
   */
  attach: () => () => void;
  /** Which chat the page shows, if it is a chat page. */
  page: Accessor<"chat" | "node-chat" | undefined>;
}

const AssistantContext = createContext<Assistant>();

/** It is above all pages, so the conversation stays as it is while the page changes. */
export function ChatProvider(props: ParentProps) {
  const [views, setViews] = createSignal(0);
  const [draft, setDraft] = createSignal("");
  const [isRestored, setRestored] = createSignal(false);
  const [restoreError, setRestoreError] = createSignal<string>();
  const { access, load } = createAccess();
  const page = createMemo(() => {
    const { name } = parseRoute(currentPath());
    return name === "epic-chat" ? "chat" : name === "chat" || name === "node-chat" ? name : undefined;
  });
  const isShown = createMemo(() => views() > 0);
  const attach = () => {
    setViews((count) => count + 1);
    return () => void setViews((count) => count - 1);
  };

  const chat = createPelenChat({
    transport: createKaibaTransport({ page: () => `${currentPath()}${currentSearch()}`, open: navigate }),
  });
  const shownAccess = (): Access => {
    const message = restoreError();
    return message === undefined ? access() : { kind: "error", message };
  };
  const isReady = () => shownAccess().kind === "ready" && isRestored();
  /** Loads what is missing. The conversation comes back once, as from then on this page knows it best. */
  const restore = async () => {
    setRestoreError(undefined);
    const { kind } = await load();
    if (kind !== "ready" || untrack(isRestored)) return;
    try {
      const latest = await loadLatestChat();
      if (latest) chat.loadSession(latest.id, latest.messages);
      setRestored(true);
    } catch (error) {
      setRestoreError(error instanceof Error ? error.message : String(error));
    }
  };
  let restoring: Promise<void> | undefined;
  /** Once at a time, as a second answer would replace a conversation that has gone on since the first. */
  const prepare = (): Promise<void> => {
    restoring ??= restore().finally(() => {
      restoring = undefined;
    });
    return restoring;
  };
  // Not before somebody wants the chat, so the other pages do without these requests.
  createEffect(on(isShown, (shown) => shown && !isReady() && void prepare()));

  const newChat = () => {
    // What was said is for the conversation before. Words that were not sent yet wait in the draft.
    voice.leave(ASSISTANT);
    chat.reset();
  };

  /** What it was before the settings are loaded again, or else a recording would end with that. */
  const transcribes = createMemo<boolean>((before) => {
    const current = access();
    return "settings" in current ? canTranscribe(current.settings) : current.kind === "loading" && before;
  }, false);
  const isUnknown = () => ["loading", "error"].includes(untrack(access).kind);
  const voice = createVoice({
    canTranscribe: transcribes,
    // The chat with an agent needs the settings of the voice, and not the assistant.
    prepare: () => (isUnknown() ? prepare() : Promise.resolve()),
    onError(message, target) {
      // A composer in sight says it itself.
      if (target?.id !== ASSISTANT || isShown()) return;
      toast({ title: "Voice input failed", description: message, variant: "destructive" });
    },
  });
  const spoken: VoiceTarget = {
    id: ASSISTANT,
    write: (words) => void setDraft((before) => insertWords(before, words)),
    send: (words) => void chat.send(words),
    isIdle: () => isReady() && chat.status() !== "streaming",
    // It is on screen wherever it can listen.
    reveal: () => {},
  };
  /** Its composer. Without a view of the assistant there is nobody to hear. */
  const canSpeak = createMemo(() => {
    const { kind } = access();
    return kind !== "setup" && kind !== "no-access" && isShown();
  });
  createEffect(() => {
    if (!canSpeak()) return;
    const remove = voice.add(spoken);
    onCleanup(() => {
      voice.leave(ASSISTANT);
      remove();
    });
  });

  const assistant: Assistant = {
    chat,
    access: shownAccess,
    isReady,
    prepare: () => void prepare(),
    draft,
    setDraft,
    newChat,
    voice,
    canSpeak,
    isCovering: () => false,
    attach,
    page,
  };
  return <AssistantContext.Provider value={assistant}>{props.children}</AssistantContext.Provider>;
}

export function useAssistant(): Assistant {
  const assistant = useContext(AssistantContext);
  if (!assistant) throw new Error("useAssistant needs a ChatProvider");
  return assistant;
}

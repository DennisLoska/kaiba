import { createPelenChat, toast } from "@pelen/kit/ui";
import {
  type Accessor,
  createContext,
  createEffect,
  createMemo,
  createSignal,
  on,
  type ParentProps,
  type Setter,
  untrack,
  useContext,
} from "solid-js";
import { currentPath, currentSearch, navigate } from "../lib/navigation.ts";
import { parseRoute } from "../lib/route.ts";
import { type Access, canTranscribe, createAccess } from "./access.ts";
import { canListen } from "./preferences.ts";
import { loadLatestChat } from "./sessions.ts";
import { createKaibaTransport } from "./transport.ts";
import { createVoice } from "./voice.ts";
import "./chat.css";

/** The one conversation with the assistant. The sidebar and the chat page show the same one. */
export interface Assistant {
  chat: ReturnType<typeof createPelenChat>;
  access: Accessor<Access>;
  /** Whether a message can be sent. */
  isReady: Accessor<boolean>;
  /** Loads what is missing, such as after a failure. */
  prepare: () => void;
  draft: Accessor<string>;
  setDraft: Setter<string>;
  voice: ReturnType<typeof createVoice>;
  canSpeak: Accessor<boolean>;
  /** Whether the sidebar is open. It is hidden on the chat pages, and comes back after them. */
  isOpen: Accessor<boolean>;
  open: () => void;
  close: () => void;
  /** Which chat the page shows, if it is a chat page. */
  page: Accessor<"chat" | "node-chat" | undefined>;
}

const AssistantContext = createContext<Assistant>();

/** It is above all pages, so the conversation stays as it is while the page changes. */
export function ChatProvider(props: ParentProps) {
  const [isOpen, setOpen] = createSignal(false);
  const [draft, setDraft] = createSignal("");
  const [isRestored, setRestored] = createSignal(false);
  const [restoreError, setRestoreError] = createSignal<string>();
  const { access, load } = createAccess();
  const page = createMemo(() => {
    const { name } = parseRoute(currentPath());
    return name === "chat" || name === "node-chat" ? name : undefined;
  });
  const isShown = () => page() === "chat" || (page() === undefined && isOpen());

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
  const isWanted = createMemo(() => isShown() || canListen());
  createEffect(on(isWanted, (wanted) => wanted && !isReady() && prepare()));

  const toDraft = (text: string) => void setDraft((before) => `${before.trimEnd()} ${text}`.trimStart());
  const show = () => {
    if (!isShown()) setOpen(true);
  };
  const voice = createVoice({
    isIdle: () => isReady() && chat.status() !== "streaming",
    send(text) {
      show();
      void chat.send(text);
    },
    toComposer(text) {
      show();
      toDraft(text);
    },
    // It stays closed when somebody closed it before their words arrived.
    toDraft,
    onError(message) {
      // The chat shows it as well, but only while it is open and the kit keeps it.
      if (isShown() && voice.error()) return;
      toast({ title: "Voice input failed", description: message, variant: "destructive" });
    },
  });
  /** Nothing shows a recording while no chat does. This also ends one that still waits for the
   * microphone, which looks idle. Listening has a button of its own, and words on their way may arrive. */
  const endRecording = () => {
    if (!voice.vadActive() && voice.state() !== "transcribing") voice.cancel();
  };
  createEffect(on(isShown, (shown) => !shown && endRecording(), { defer: true }));
  // The words would go to the assistant, which the chat with an agent does not show.
  createEffect(() => {
    if (page() === "node-chat" && voice.vadActive()) voice.stopVad();
  });

  const assistant: Assistant = {
    chat,
    access: shownAccess,
    isReady,
    prepare,
    draft,
    setDraft,
    voice,
    canSpeak: () => {
      const current = access();
      return current.kind === "ready" && (voice.mode() === "browser" || canTranscribe(current.settings));
    },
    isOpen,
    open: () => setOpen(true),
    close: () => setOpen(false),
    page,
  };
  return <AssistantContext.Provider value={assistant}>{props.children}</AssistantContext.Provider>;
}

export function useAssistant(): Assistant {
  const assistant = useContext(AssistantContext);
  if (!assistant) throw new Error("useAssistant needs a ChatProvider");
  return assistant;
}

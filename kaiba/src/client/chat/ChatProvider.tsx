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
import { createMediaQuery } from "../inspector/motion.ts";
import { insertWords } from "../inspector/composer-state.ts";
import { currentPath, currentSearch, navigate } from "../lib/navigation.ts";
import { parseRoute } from "../lib/route.ts";
import { type Access, canTranscribe, createAccess } from "./access.ts";
import { canListen } from "./preferences.ts";
import { type ChatSummary, listChats, loadChat, loadLatestChat } from "./sessions.ts";
import { createKaibaTransport } from "./transport.ts";
import { createVoice, type Voice } from "./voice/controller.ts";
import type { VoiceTarget } from "./voice/targets.ts";
import "./chat.css";

/** The name of its composer for `Voice`. */
export const ASSISTANT = "assistant";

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
  /** The saved conversations, the latest first. */
  saved: Accessor<readonly ChatSummary[]>;
  openChat: (id: string) => Promise<void>;
  /** Begins another conversation. */
  newChat: () => void;
  /** The microphone of the page, also for the chats with agents. */
  voice: Voice;
  /** Whether something on the page can listen for the assistant. */
  canSpeak: Accessor<boolean>;
  /**
   * Whether the sidebar is open. Words that somebody has said on another page open it. It is hidden on the chat
   * pages, and comes back after them.
   */
  isOpen: Accessor<boolean>;
  /** Whether the open sidebar is above the page and not next to it. */
  isCovering: Accessor<boolean>;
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
  const [saved, setSaved] = createSignal<readonly ChatSummary[]>([]);
  const { access, load } = createAccess();
  const page = createMemo(() => {
    const { name } = parseRoute(currentPath());
    return name === "epic-chat" ? "chat" : name === "chat" || name === "node-chat" ? name : undefined;
  });
  // Next to a narrower page there is no room for the sidebar.
  const isWide = createMediaQuery("(width >= 80rem)");
  const isCovering = createMemo(() => page() === undefined && isOpen() && !isWide());
  const isShown = () => page() === "chat" || (page() === undefined && isOpen());

  const chat = createPelenChat({
    transport: createKaibaTransport({ page: () => `${currentPath()}${currentSearch()}`, open: navigate }),
  });
  const shownAccess = (): Access => {
    const message = restoreError();
    return message === undefined ? access() : { kind: "error", message };
  };
  const isReady = () => shownAccess().kind === "ready" && isRestored();
  /** The list is only a way back to older chats, so its failure keeps nobody from the current one. */
  const loadSaved = () => listChats().then(setSaved, () => {});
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
  const isWanted = createMemo(() => isShown() || canListen());
  createEffect(on(isWanted, (wanted) => wanted && !isReady() && void prepare()));
  // An answer that has ended has a place in the list, and often a new title.
  const isListWanted = () => page() !== undefined && isReady() && chat.status() !== "streaming";
  createEffect(on(isListWanted, (wanted) => wanted && void loadSaved()));

  let opening = 0;
  // A chat that is still on its way must not replace what the user has gone on with.
  createEffect(on(chat.status, (status) => status === "streaming" && opening++));
  const newChat = () => {
    opening++;
    // What was said is for the conversation before. Words that were not sent yet wait in the draft.
    voice.leave(ASSISTANT);
    chat.reset();
  };
  const openChat = async (id: string) => {
    if (id === untrack(chat.sessionId)) return;
    const turn = ++opening;
    voice.leave(ASSISTANT);
    try {
      const found = await loadChat(id);
      if (turn !== opening) return;
      if (found) chat.loadSession(found.id, found.messages);
      else {
        toast({ title: "This chat is gone", description: "Kaiba keeps chats until it restarts." });
        void loadSaved();
      }
    } catch (error) {
      if (turn !== opening) return;
      toast({ title: "The chat could not be opened", description: String(error), variant: "destructive" });
    }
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
  const show = () => {
    if (!isShown()) setOpen(true);
  };
  const spoken: VoiceTarget = {
    id: ASSISTANT,
    // It stays closed when somebody closed it before their words arrived.
    write: (words) => void setDraft((before) => insertWords(before, words)),
    send(words) {
      show();
      void chat.send(words);
    },
    isIdle: () => isReady() && chat.status() !== "streaming",
    reveal: show,
  };
  /** Its composer, or the button that listens for it on the other pages. Nobody sees either of them next to
   * the chat with an agent. */
  const canSpeak = createMemo(() => {
    const { kind } = access();
    const isOff = kind === "setup" || kind === "no-access";
    return !isOff && (isShown() || (page() === undefined && canListen()));
  });
  createEffect(() => {
    if (!canSpeak()) return;
    const remove = voice.add(spoken);
    onCleanup(() => {
      voice.leave(ASSISTANT);
      remove();
    });
  });
  // The button needs to know what this browser can do before it can show.
  createEffect(() => canListen() && voice.prepare());
  /** Nothing shows a recording while no chat does. Listening has a button of its own. */
  createEffect(
    on(isShown, (shown) => !shown && !voice.isListening() && voice.leave(ASSISTANT), { defer: true }),
  );
  // Who leaves the page of the chat does not expect it to hear them on the next one.
  createEffect(
    on(page, (now, before) => before === "chat" && now !== "chat" && voice.leave(ASSISTANT), { defer: true }),
  );

  const assistant: Assistant = {
    chat,
    access: shownAccess,
    isReady,
    prepare: () => void prepare(),
    draft,
    setDraft,
    saved,
    openChat,
    newChat,
    voice,
    canSpeak,
    isOpen,
    isCovering,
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

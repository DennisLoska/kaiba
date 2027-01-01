import { type Accessor, batch, createEffect, createMemo, createSignal, on, onCleanup } from "solid-js";
import type { AgentSession, SessionEntry, SessionState } from "../../shared/sessions.ts";
import { activityOf, defaultSession, mergeEntries, otherInUse } from "../inspector/session-model.ts";
import { createLiveQuery } from "../lib/live.tsx";
import { openSessionStream, type SessionStreamStatus, sessionApi } from "../lib/sessions.ts";
import { toggleSet } from "../lib/util.ts";
import { takeWantedSession } from "./wanted-session.ts";

/** Some changes of a session come without an event of the epic. */
const RELOAD_MS = 30_000;

export type NodeSession = ReturnType<typeof createNodeSession>;

/** The sessions of one node, and the log and the state of the chosen one while the user can see it. */
export function createNodeSession(epicId: string, nodeId: string, isActive: Accessor<boolean>) {
  const query = createLiveQuery(
    () => sessionApi.list(epicId, nodeId),
    (message) =>
      message.type !== "world" &&
      message.data.epic_id === epicId &&
      (message.type === "epic.changed" || (message.type === "epic.event" && message.data.node === nodeId)),
  );
  const isVisible = createPageVisible();
  const isShown = createMemo(() => isActive() && isVisible());
  const timer = setInterval(() => isShown() && query.refetch(), RELOAD_MS);
  onCleanup(() => clearInterval(timer));
  // The list may have waited for hours behind another tab.
  createEffect(on(isShown, (shown) => shown && query.refetch(), { defer: true }));

  /** As it was when it was chosen. */
  const [choice, setChoice] = createSignal<AgentSession>();
  const chosenId = () => choice()?.id;
  const [entries, setEntries] = createSignal<readonly SessionEntry[]>([]);
  const [state, setState] = createSignal<SessionState>();
  const [status, setStatus] = createSignal<SessionStreamStatus>("connecting");
  const [agreed, setAgreed] = createSignal<ReadonlySet<string>>(new Set());

  const choose = (session: AgentSession) => {
    if (session.id === chosenId()) return;
    batch(() => {
      setChoice(session);
      setEntries([]);
      setState();
    });
  };
  const sessions = () => query.data() ?? [];
  const wanted = takeWantedSession(epicId, nodeId);
  // Only while nothing is chosen. A later switch could send a message to another agent.
  createEffect(() => {
    const first = sessions().find(({ id }) => id === wanted) ?? defaultSession(sessions());
    if (chosenId() === undefined && first) choose(first);
  });
  /** As it was last known, also after it left the list. */
  const chosen = createMemo<AgentSession | undefined>((before) => {
    const id = chosenId();
    return sessions().find((each) => each.id === id) ?? (before?.id === id ? before : choice());
  });

  const streamId = createMemo(() => (isShown() ? chosenId() : undefined));
  createEffect(
    on(streamId, (id) => {
      if (id === undefined) return;
      // The stream only reports changes.
      setStatus("connecting");
      onCleanup(
        openSessionStream(id, {
          onEntries: (update) => setEntries((before) => mergeEntries(before, update)),
          onState: setState,
          onStatus: setStatus,
          onMissing: query.refetch,
        }),
      );
    }),
  );

  const isSending = () => state()?.deliveries.some((each) => each.status === "sending") ?? false;
  /** The stream knows it sooner than the list. */
  const held = () => (state() ?? chosen())?.held ?? null;
  const isMention = () => chosen()?.matchType === "mention";

  return {
    query,
    sessions,
    chosen,
    chosenId,
    choose,
    entries,
    state,
    status,
    isSending,
    held,
    activity: () => activityOf(held(), isSending()),
    isMention,
    /** Whether it is the agent of the node, and not for example its reviewer. */
    isNodeAgent: () => chosen()?.matchType === "thread",
    needsConsent: () => isMention() && !agreed().has(chosenId() ?? ""),
    agree: (id: string) => setAgreed((before) => toggleSet(before, id, true)),
    hasLeft: () => query.data() !== undefined && !sessions().some(({ id }) => id === chosenId()),
    other: createMemo(() => {
      const session = chosen();
      return session && !isSending() ? otherInUse(sessions(), { ...session, held: held() }) : undefined;
    }),
  };
}

function createPageVisible() {
  const isVisible = () => document.visibilityState === "visible";
  const [visible, setVisible] = createSignal(isVisible());
  const update = () => setVisible(isVisible());
  document.addEventListener("visibilitychange", update);
  onCleanup(() => document.removeEventListener("visibilitychange", update));
  return visible;
}

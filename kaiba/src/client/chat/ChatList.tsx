import { cn, IconButton, Skeleton } from "@pelen/kit/ui";
import ChevronRight from "lucide-solid/icons/chevron-right";
import Plus from "lucide-solid/icons/plus";
import Sparkles from "lucide-solid/icons/sparkles";
import { type Accessor, createMemo, createSignal, For, type JSX, Show } from "solid-js";
import type { EpicListItem } from "../../shared/contracts.ts";
import { formatElapsed, timeAgo } from "../dashboard/time.ts";
import { api } from "../lib/api.ts";
import { epicColor } from "../lib/epic-color.ts";
import { useEpics } from "../lib/epics.tsx";
import { aboutEpic, createLiveQuery, createReconciledList } from "../lib/live.tsx";
import { AppLink, currentPath, navigate } from "../lib/navigation.ts";
import { CHAT_PATH, epicChatPath, nodeChatPath } from "../lib/route.ts";
import { SearchField } from "../ui.tsx";
import { AgentDot, PHASE_LOOKS } from "./AgentDot.tsx";
import { useAssistant } from "./ChatProvider.tsx";
import {
  type AgentRow,
  agentRows,
  matchesSearch,
  needsAttention,
  type OrchestratorRow,
  orchestratorRow,
} from "./conversations.ts";
import { RoleBadge } from "./RoleBadge.tsx";

/** Older ones are behind a button. */
const SHOWN_CHATS = 4;
const ROW =
  "chat-row press flex w-full min-w-0 items-center gap-2.5 rounded-lg px-2.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset";

/**
 * Whom one can talk to: the assistant, the agents of the epic that the page shows, and below them the earlier chats
 * with the assistant. The list of epics is next to this one, so the agents of the others are only here for a search.
 */
export function ChatList(props: { onPick: () => void }) {
  const { epics, query, selected } = useEpics();
  const [search, setSearch] = createSignal("");
  const isSearching = () => search().trim() !== "";
  const isHere = (epic: EpicListItem) => epic.epic_id === selected();
  const isOver = (epic: EpicListItem) => epic.status === "closed" || epic.status === "failed";
  const found = createMemo(() => epics().filter((epic) => isSearching() || isHere(epic)));
  const open = createMemo(() => found().filter((epic) => isHere(epic) || !isOver(epic)));
  const over = createMemo(() => found().filter((epic) => !isHere(epic) && isOver(epic)));
  let root!: HTMLElement;

  /** The arrows go from row to row, and from the search into them. */
  const onKeyDown = (event: KeyboardEvent) => {
    const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    if (step === 0) return;
    const stops = [...root.querySelectorAll<HTMLElement>('input[type="search"], .chat-row, .chat-fold')].filter(
      (element) => element.checkVisibility(),
    );
    const at = stops.indexOf(document.activeElement as HTMLElement);
    const next = stops[at + step];
    if (at === -1 || !next) return;
    event.preventDefault();
    next.focus();
  };

  return (
    <section ref={root} aria-label="Chats" class="chat-list" onKeyDown={onKeyDown}>
      <div class="shrink-0 px-3 pt-3 pb-2">
        <SearchField
          label="Search the agents"
          placeholder="Find an agent"
          value={search()}
          onInput={setSearch}
          inputClass="h-9 rounded-lg text-base max-md:h-11 md:text-sm"
        />
      </div>
      <Show when={!isSearching()}>
        <AssistantRow onPick={props.onPick} />
      </Show>
      <div class="pelen-scrollbar relative min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-4">
        <Show
          when={query.data() || query.error()}
          fallback={
            <div class="space-y-2 px-2.5 pt-6" aria-busy="true" aria-label="Loading the agents">
              <Skeleton class="h-4 w-32" />
              <Skeleton class="h-10 w-full rounded-lg" />
              <Skeleton class="h-10 w-full rounded-lg" />
            </div>
          }
        >
          <For each={open()}>
            {(epic) => <EpicAgents epic={epic} search={search().trim()} onPick={props.onPick} isOpen />}
          </For>
          <Show when={epics().length === 0}>
            <p class="px-2.5 pt-6 text-sm text-muted-foreground">
              {query.data() ? "No epics yet, so there are no agents." : "The epics could not be loaded."}
            </p>
          </Show>
          <Show when={over().length > 0}>
            <h2 class="-mb-2 px-2.5 pt-6 text-xs font-medium text-muted-foreground">Finished epics</h2>
            <For each={over()}>
              {(epic) => (
                <EpicAgents
                  epic={epic}
                  search={search().trim()}
                  onPick={props.onPick}
                  isOpen={false}
                />
              )}
            </For>
          </Show>
        </Show>
        <Show when={!isSearching()}>
          <SavedChats onPick={props.onPick} />
        </Show>
      </div>
    </section>
  );
}

/** The assistant has one conversation at a time, so none of them has an address of its own. */
function createAssistantLink(onPick: () => void) {
  const { selected } = useEpics();
  const home = () => {
    const epicId = selected();
    return epicId === undefined ? CHAT_PATH : epicChatPath(epicId);
  };
  const isHere = () => currentPath() === home();
  const go = (change: () => void) => {
    change();
    if (!isHere()) navigate(home());
    onPick();
  };
  return { home, isHere, go };
}

function AssistantRow(props: { onPick: () => void }) {
  const { isReady, newChat } = useAssistant();
  const { home, isHere, go } = createAssistantLink(() => props.onPick());
  return (
    <div class="flex shrink-0 items-center gap-1 px-2 pb-1">
      <AppLink
        href={home()}
        onClick={props.onPick}
        aria-current={isHere() ? "page" : undefined}
        class={cn(ROW, "min-h-10 flex-1 max-md:min-h-11")}
      >
        <Sparkles class="size-4 shrink-0 text-primary" aria-hidden="true" />
        <span class="truncate text-[0.8125rem] font-semibold">Assistant</span>
      </AppLink>
      <Show when={isReady()}>
        <IconButton label="New chat" title="New chat" variant="ghost" onClick={() => go(newChat)}>
          <Plus class="size-4" aria-hidden="true" />
        </IconButton>
      </Show>
    </div>
  );
}

function SavedChats(props: { onPick: () => void }) {
  const { chat, saved, openChat } = useAssistant();
  const { now } = useEpics();
  const { isHere, go } = createAssistantLink(() => props.onPick());
  const [showsAll, setShowsAll] = createSignal(false);
  const rows = createReconciledList(saved, "id");
  const shown = () => (showsAll() ? rows() : rows().slice(0, SHOWN_CHATS));
  return (
    <Show when={rows().length > 0}>
      <section aria-label="Assistant">
        <h2 class="px-2.5 pt-5 pb-1 text-xs font-medium text-muted-foreground">Chats with the assistant</h2>
        <ul aria-label="Saved chats">
          <For each={shown()}>
            {(each) => (
              <li>
                <button
                  type="button"
                  aria-current={isHere() && chat.sessionId() === each.id ? "true" : undefined}
                  onClick={() => go(() => void openChat(each.id))}
                  class={cn(ROW, "min-h-8 text-[0.8125rem] max-md:min-h-11")}
                >
                  <span class="min-w-0 flex-1 truncate">{each.title}</span>
                  <span class="shrink-0 text-[0.6875rem] text-muted-foreground tabular-nums">
                    {ageOf(each.updatedAt, now())}
                  </span>
                </button>
              </li>
            )}
          </For>
          <Show when={rows().length > SHOWN_CHATS}>
            <li>
              <button
                type="button"
                aria-expanded={showsAll()}
                onClick={() => setShowsAll((all) => !all)}
                class={cn(ROW, "min-h-8 text-xs text-muted-foreground max-md:min-h-11")}
              >
                {showsAll() ? "Show fewer" : `Show all ${rows().length}`}
              </button>
            </li>
          </Show>
        </ul>
      </section>
    </Show>
  );
}

const ageOf = (time: number, now: number) =>
  now - time < 60_000 ? "now" : now - time < 86_400_000 ? formatElapsed(now - time) : timeAgo(new Date(time).toISOString(), now);

/** The agents of one epic. Of one that is over, nothing is loaded before somebody wants to see it. */
function EpicAgents(props: { epic: EpicListItem; search: string; onPick: () => void; isOpen: boolean }) {
  const [isUnfolded, setUnfolded] = createSignal(props.isOpen);
  const isWanted = createMemo<boolean>((before) => before || isUnfolded() || props.search !== "", false);
  return (
    <Show when={isWanted()} fallback={<EpicFold epic={props.epic} isOpen={false} onToggle={() => setUnfolded(true)} />}>
      <LoadedAgents
        epic={props.epic}
        search={props.search}
        onPick={props.onPick}
        isOpen={isUnfolded()}
        onToggle={() => setUnfolded((before) => !before)}
      />
    </Show>
  );
}

function LoadedAgents(props: {
  epic: EpicListItem;
  search: string;
  onPick: () => void;
  isOpen: boolean;
  onToggle: () => void;
}) {
  // An epic keeps its object for as long as it is in the list, so this ID never changes.
  const { epic_id } = props.epic;
  const query = createLiveQuery(() => api.epic(epic_id), aboutEpic(epic_id));
  const { now } = useEpics();
  const [showsDone, setShowsDone] = createSignal(false);
  const all = createReconciledList(() => {
    const detail = query.data();
    return detail && agentRows(detail);
  }, "key");
  /** In a list of one, so its row keeps its element and the focus. */
  const boss = createReconciledList(() => {
    const detail = query.data();
    return detail && [orchestratorRow(detail)];
  }, "key");
  const isSearching = () => props.search !== "";
  const isFound = (row: AgentRow) => matchesSearch(row, props.epic.title, props.search);
  const found = createMemo(() => all().filter(isFound));
  const leads = createMemo(() => boss().filter(isFound));
  const active = () => found().filter(({ phase }) => phase !== "done");
  const done = () => found().filter(({ phase }) => phase === "done");
  const isOpen = () => isSearching() || props.isOpen;
  const attention = () => [...leads(), ...active()].filter(({ phase }) => needsAttention(phase)).length;
  const rows = (list: Accessor<readonly (AgentRow | OrchestratorRow)[]>) => (
    <ul>
      <For each={list()}>
        {(row) => (
          <li>
            <AgentLink row={row} now={now()} onPick={props.onPick} />
          </li>
        )}
      </For>
    </ul>
  );
  return (
    <Show when={!isSearching() || found().length + leads().length > 0}>
      <section aria-label={props.epic.title}>
        <EpicFold epic={props.epic} isOpen={isOpen()} attention={attention()} onToggle={props.onToggle} />
        <Show when={isOpen()}>
          <Show when={query.data() === undefined && query.error() === undefined}>
            <Skeleton class="mx-2.5 my-1 h-9 rounded-lg" />
          </Show>
          <Show when={query.data() === undefined && query.error()}>
            <Note>This epic could not be loaded.</Note>
          </Show>
          {rows(leads)}
          <Show when={query.data() && all().length === 0}>
            <Note>No other agent has begun yet.</Note>
          </Show>
          {rows(active)}
          <Show when={done().length > 0}>
            <button
              type="button"
              aria-expanded={isSearching() || showsDone()}
              onClick={() => setShowsDone((before) => !before)}
              class="chat-fold text-muted-foreground"
            >
              <Chevron isOpen={isSearching() || showsDone()} />
              <span>{done().length} finished</span>
            </button>
            <Show when={isSearching() || showsDone()}>{rows(done)}</Show>
          </Show>
        </Show>
      </section>
    </Show>
  );
}

function EpicFold(props: { epic: EpicListItem; isOpen: boolean; attention?: number; onToggle: () => void }) {
  return (
    <h2 class="pt-2">
      <button type="button" aria-expanded={props.isOpen} onClick={props.onToggle} class="chat-fold" title={props.epic.title}>
        <Chevron isOpen={props.isOpen} />
        {/* The same color as in the list of epics. */}
        <span class="chat-epic" style={{ background: epicColor(props.epic.epic_id) }} aria-hidden="true" />
        <span class="min-w-0 flex-1 truncate font-semibold">{props.epic.title}</span>
        <Show when={props.attention}>
          {(count) => (
            <span class="shrink-0 rounded-full bg-warning/15 px-1.5 text-[0.6875rem] leading-4 font-semibold text-warning tabular-nums">
              {count()}
              <span class="sr-only"> need attention</span>
            </span>
          )}
        </Show>
      </button>
    </h2>
  );
}

const Chevron = (props: { isOpen: boolean }) => (
  <ChevronRight
    class={cn("size-3.5 shrink-0 text-muted-foreground motion-safe:transition-transform", props.isOpen && "rotate-90")}
    aria-hidden="true"
  />
);
const Note = (props: { children: JSX.Element }) => (
  <p class="px-2.5 py-1.5 text-xs text-muted-foreground">{props.children}</p>
);

function AgentLink(props: { row: AgentRow | OrchestratorRow; now: number; onPick: () => void }) {
  const { epicId, nodeId } = props.row;
  const address = nodeChatPath(epicId, nodeId);
  const look = () => PHASE_LOOKS[props.row.phase];
  /** What one does that nobody has found is unknown. */
  const word = () => ("isKnown" in props.row && !props.row.isKnown ? "Not found yet" : look().label);
  /** How long it has been at it. Of one that is done, nobody asks. */
  const time = () => {
    const { since, phase } = props.row;
    return since === null || phase === "done" ? undefined : formatElapsed(props.now - Date.parse(since));
  };
  return (
    <AppLink
      href={address}
      onClick={props.onPick}
      aria-current={currentPath() === address ? "page" : undefined}
      data-phase={props.row.phase}
      title={props.row.label}
      class={cn(ROW, "min-h-11 py-1")}
    >
      <AgentDot phase={props.row.phase} />
      <span class="min-w-0 flex-1">
        <span class="block truncate text-[0.8125rem] leading-4.5 font-medium">{props.row.name}</span>
        <span class="mt-0.5 flex items-center gap-1.5 text-[0.6875rem] leading-4 text-muted-foreground">
          <Show when={props.row.role}>{(role) => <RoleBadge role={role()} />}</Show>
          <Show when={props.row.ref}>{(ref) => (
              // The number of an issue is short, and worth more than the end of a role.
              <span class={cn("font-mono", ref().startsWith("#") ? "shrink-0" : "truncate")}>{ref()}</span>
            )}</Show>
          <span class={cn("shrink-0", needsAttention(props.row.phase) && look().text)}>{word()}</span>
        </span>
      </span>
      <Show when={time()}>
        {(text) => <span class="shrink-0 self-start pt-0.5 text-[0.6875rem] text-muted-foreground tabular-nums">{text()}</span>}
      </Show>
    </AppLink>
  );
}

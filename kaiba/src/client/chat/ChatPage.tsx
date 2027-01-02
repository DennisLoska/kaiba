import { Button, buttonVariants, EmptyState, IconButton, Sheet, SheetContent, SheetTitle, Sidebar } from "@pelen/kit/ui";
import PanelLeft from "lucide-solid/icons/panel-left";
import Plus from "lucide-solid/icons/plus";
import { createMemo, createSignal, type JSX, Match, onCleanup, onMount, Show, Switch } from "solid-js";
import { AgentChat } from "../agent-chat/AgentChat.tsx";
import { createMediaQuery } from "../inspector/motion.ts";
import { ApiError } from "../lib/api.ts";
import { useEpics } from "../lib/epics.tsx";
import { safeHref } from "../lib/links.ts";
import { navigate } from "../lib/navigation.ts";
import { CHAT_PATH, ORCHESTRATOR } from "../lib/route.ts";
import { createEpicData } from "../replay/epic-data.ts";
import { LoadAlert } from "../ui.tsx";
import { AssistantChat } from "./AssistantChat.tsx";
import { ChatList } from "./ChatList.tsx";
import { useAssistant } from "./ChatProvider.tsx";
import { WorldCard } from "./WorldCard.tsx";

/** Below this, a chat next to the list would be too narrow to read. */
const MIN_CHAT = 384;
const MIN_LIST = 200;
const MAX_LIST = 420;

/** All chats: who there is to talk to, and the chosen chat. */
export default function ChatPage(props: { node: { epicId: string; nodeId: string } | undefined }) {
  const isPhone = createMediaQuery("(width < 48rem)");
  const [hasList, setList] = createSignal(false);
  const { chat, isReady, newChat } = useAssistant();
  let page!: HTMLDivElement;
  // The list of epics next to it can have any width, so the window says little.
  const [width, setWidth] = createSignal<number>();
  onMount(() => {
    setWidth(page.clientWidth);
    const observer = new ResizeObserver(() => setWidth(page.clientWidth));
    observer.observe(page);
    onCleanup(() => observer.disconnect());
  });
  const isNarrow = createMemo(() => isPhone() || (width() ?? Number.POSITIVE_INFINITY) < MIN_LIST + MIN_CHAT);
  const maxList = () => Math.min(MAX_LIST, Math.max(MIN_LIST, (width() ?? Number.POSITIVE_INFINITY) - MIN_CHAT));

  const listButton = () => (
    <Show when={isNarrow()}>
      <IconButton label="All chats" variant="ghost" class="-ml-2 rounded-lg" onClick={() => setList(true)}>
        <PanelLeft class="size-4.5" aria-hidden="true" />
      </IconButton>
    </Show>
  );
  return (
    <div ref={page} class="chat-page">
      <Show
        when={isNarrow()}
        fallback={
          <Sidebar
            label="All chats"
            resizeLabel="Resize the list of chats"
            minWidth={MIN_LIST}
            maxWidth={maxList()}
            defaultWidth={288}
            storageKey="kaiba:chat:list-width"
            widthCssVar="--chat-list-width"
            class="chat-side"
          >
            <ChatList onPick={() => {}} />
          </Sidebar>
        }
      >
        <Sheet open={hasList()} onOpenChange={setList}>
          <SheetContent side="left" hideCloseButton class="w-[min(21rem,88vw)] gap-0 p-0">
            <SheetTitle class="sr-only">All chats</SheetTitle>
            <ChatList onPick={() => setList(false)} />
          </SheetContent>
        </Sheet>
      </Show>
      <section class="chat-main" aria-label="Chat">
        <Show
          when={props.node}
          fallback={
            <>
              <Header
                title="Assistant"
                start={listButton()}
                end={
                  <>
                    {/* Next to the list, which has one of its own, a second button would only confuse. */}
                    <Show when={isNarrow() && isReady() && chat.messages().length > 0}>
                      <IconButton label="Start a new chat" variant="ghost" class="rounded-lg" onClick={newChat}>
                        <Plus class="size-4.5" aria-hidden="true" />
                      </IconButton>
                    </Show>
                    <WorldCard />
                  </>
                }
              />
              <AssistantChat variant="page" isShown={!hasList()} />
            </>
          }
        >
          {(node) => (
            <Show when={node().epicId} keyed>
              {(epicId) => <NodeChat epicId={epicId} nodeId={node().nodeId} listButton={listButton} />}
            </Show>
          )}
        </Show>
      </section>
    </div>
  );
}

/** The agent of one node, or the one that runs the epic. The epic stays loaded while the user goes from one to another. */
function NodeChat(props: { epicId: string; nodeId: string; listButton: () => JSX.Element }) {
  const data = createEpicData(props.epicId);
  const isPhone = createMediaQuery("(pointer: coarse)");
  const { epics } = useEpics();
  /** Also of an epic that is over, whose thread nobody observes. */
  const orchestratorUrl = () => epics().find(({ epic_id }) => epic_id === props.epicId)?.orchestrator_url ?? undefined;
  const isUnknownEpic = () => {
    const error = data.error();
    return error instanceof ApiError && error.status === 404;
  };
  return (
    <Show when={props.nodeId} keyed>
      {(nodeId) => {
        const isOrchestrator = nodeId === ORCHESTRATOR;
        const thread = () => (isOrchestrator ? data.truth()?.coordinator : data.truth()?.nodes[nodeId]?.thread) ?? null;
        return (
          <Show
            when={(isOrchestrator || data.timeline()?.latest?.nodes[nodeId]) && data.timeline()}
            fallback={
              <>
                <Header title={isOrchestrator ? "Orchestrator" : nodeId} start={props.listButton()} end={<WorldCard />} />
                <Switch fallback={<div class="flex-1" aria-busy="true" aria-label="Loading the chat" />}>
                  <Match when={data.timeline()}>
                    <Unknown title="Node not found" description={`The epic ${props.epicId} has no node ${nodeId}.`} />
                  </Match>
                  <Match when={isUnknownEpic()}>
                    <Unknown title="Epic not found" description={`Kaiba does not know an epic ${props.epicId}.`} />
                  </Match>
                  <Match when={data.error()}>
                    <div class="p-4">
                      <LoadAlert title="This chat could not be loaded" error={data.error()} onRetry={data.refetch} />
                    </div>
                  </Match>
                </Switch>
              </>
            }
          >
            {(timeline) => (
              <AgentChat
                epicId={props.epicId}
                nodeId={nodeId}
                timeline={timeline()}
                hazards={data.hazards()}
                thread={thread()}
                variant="page"
                start={props.listButton()}
                end={<WorldCard />}
                threadUrl={isOrchestrator ? orchestratorUrl() : undefined}
                whenEmpty={isOrchestrator ? <NoOrchestrator url={safeHref(orchestratorUrl())} /> : undefined}
                // Who picked an agent wants to write to it. The keyboard of a phone would hide the log.
                ref={(field) => !isPhone() && queueMicrotask(() => field.focus({ preventScroll: true }))}
              />
            )}
          </Show>
        );
      }}
    </Show>
  );
}

const Header = (props: { title: string; start?: JSX.Element; end?: JSX.Element }) => (
  <header class="chat-header">
    {props.start}
    <h1 class="min-w-0 truncate text-sm font-semibold">{props.title}</h1>
    <div class="ml-auto flex shrink-0 items-center">{props.end}</div>
  </header>
);

/** Kaiba has no session of the agent that runs the epic. It can still know its thread. */
const NoOrchestrator = (props: { url: string | undefined }) => (
  <EmptyState
    title={props.url ? "Kaiba cannot read this chat" : "No orchestrator found"}
    description={
      props.url
        ? "The orchestrator of this epic has a thread, but Kaiba finds no session of it. You can talk to it where it works."
        : "Kaiba does not know yet which agent runs this epic."
    }
    action={
      <Show when={props.url}>
        {(url) => (
          <a href={url()} class={buttonVariants()}>
            Open its thread
          </a>
        )}
      </Show>
    }
  />
);

const Unknown = (props: { title: string; description: string }) => (
  <EmptyState
    class="m-4"
    title={props.title}
    description={props.description}
    action={<Button onClick={() => navigate(CHAT_PATH)}>Go to the chat</Button>}
  />
);

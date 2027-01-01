import { Button, buttonVariants, EmptyState, IconButton, Sheet, SheetContent, SheetTitle } from "@pelen/kit/ui";
import PanelLeft from "lucide-solid/icons/panel-left";
import Plus from "lucide-solid/icons/plus";
import { createSignal, type JSX, Match, Show, Switch } from "solid-js";
import { AgentChat } from "../agent-chat/AgentChat.tsx";
import { createMediaQuery } from "../inspector/motion.ts";
import { ApiError } from "../lib/api.ts";
import { safeHref } from "../lib/links.ts";
import { navigate } from "../lib/navigation.ts";
import { CHAT_PATH, ORCHESTRATOR } from "../lib/route.ts";
import { createEpicData } from "../replay/epic-data.ts";
import { LoadAlert } from "../ui.tsx";
import { AssistantChat } from "./AssistantChat.tsx";
import { ChatList } from "./ChatList.tsx";
import { useAssistant } from "./ChatProvider.tsx";
import { WorldSlot, WorldToggle } from "./WorldSlot.tsx";

/** All chats: who there is to talk to, the chosen chat, and the state of this computer. */
export default function ChatPage(props: { node: { epicId: string; nodeId: string } | undefined }) {
  const isPhone = createMediaQuery("(width < 48rem)");
  const [hasList, setList] = createSignal(false);
  const { chat, isReady, newChat } = useAssistant();

  const listButton = () => (
    <Show when={isPhone()}>
      <IconButton label="All chats" variant="ghost" class="-ml-2 rounded-lg" onClick={() => setList(true)}>
        <PanelLeft class="size-4.5" aria-hidden="true" />
      </IconButton>
    </Show>
  );
  return (
    <div class="chat-page">
      <Show
        when={isPhone()}
        fallback={
          <aside class="chat-side">
            <ChatList onPick={() => {}} />
          </aside>
        }
      >
        <Sheet open={hasList()} onOpenChange={setList}>
          <SheetContent side="left" hideCloseButton class="w-[min(21rem,88vw)] p-0">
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
                    <Show when={isPhone() && isReady() && chat.messages().length > 0}>
                      <IconButton label="Start a new chat" variant="ghost" class="rounded-lg" onClick={newChat}>
                        <Plus class="size-4.5" aria-hidden="true" />
                      </IconButton>
                    </Show>
                    <WorldToggle />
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
      <WorldSlot />
    </div>
  );
}

/** The agent of one node. The epic stays loaded while the user goes from node to node. */
function NodeChat(props: { epicId: string; nodeId: string; listButton: () => JSX.Element }) {
  const data = createEpicData(props.epicId);
  const isPhone = createMediaQuery("(pointer: coarse)");
  const isUnknownEpic = () => {
    const error = data.error();
    return error instanceof ApiError && error.status === 404;
  };
  return (
    <Show when={props.nodeId} keyed>
      {(nodeId) => (
        <Show
          when={data.timeline()?.latest?.nodes[nodeId] && data.timeline()}
          fallback={
            <>
              <Header title={nodeId === ORCHESTRATOR ? "Orchestrator" : nodeId} start={props.listButton()} end={<WorldToggle />} />
              <Switch fallback={<div class="flex-1" aria-busy="true" aria-label="Loading the chat" />}>
                <Match when={nodeId === ORCHESTRATOR && data.timeline()}>
                  <Orchestrator url={safeHref(data.truth()?.coordinator?.url)} />
                </Match>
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
              thread={data.truth()?.nodes[nodeId]?.thread ?? null}
              variant="page"
              start={props.listButton()}
              end={<WorldToggle />}
              // Who picked an agent wants to write to it. The keyboard of a phone would hide the log.
              ref={(field) => !isPhone() && queueMicrotask(() => field.focus({ preventScroll: true }))}
            />
          )}
        </Show>
      )}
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

/** The agent that runs the epic is no node of it. Its chat is where it works. */
const Orchestrator = (props: { url: string | undefined }) => (
  <EmptyState
    class="m-4"
    title="The orchestrator of this epic"
    description={
      props.url
        ? "It plans the epic and starts the other agents. You can talk to it where it works."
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

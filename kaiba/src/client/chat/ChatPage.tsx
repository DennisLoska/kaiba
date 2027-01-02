import { Button, EmptyState } from "@pelen/kit/ui";
import { Match, Show, Switch } from "solid-js";
import { AgentChat } from "../agent-chat/AgentChat.tsx";
import { createMediaQuery } from "../inspector/motion.ts";
import { focusEpics } from "../kaiba/rows.ts";
import { ApiError } from "../lib/api.ts";
import { useEpics } from "../lib/epics.tsx";
import { safeHref } from "../lib/links.ts";
import { navigate } from "../lib/navigation.ts";
import { CHAT_PATH, ORCHESTRATOR } from "../lib/route.ts";
import { createEpicData } from "../replay/epic-data.ts";
import { LoadAlert } from "../ui.tsx";

/** The chat that the page shows. Which ones there are says the list of epics next to it. */
export default function ChatPage(props: { node: { epicId: string; nodeId: string } }) {
  return (
    <div class="chat-page">
      <section class="chat-main" aria-label="Chat">
        <Show when={props.node.epicId} keyed>
          {(epicId) => <NodeChat epicId={epicId} nodeId={props.node.nodeId} />}
        </Show>
      </section>
    </div>
  );
}

const toEpics = () => {
  if (!focusEpics()) (document.activeElement as HTMLElement | null)?.blur();
};

/**
 * Escape in the field goes to the list of epics, or only leaves the field where there is none in sight. It is
 * asked for at each Escape: the card of the world opens over the chat without taking the focus, and then the
 * field must leave that Escape to the card.
 */
const leaveChat = () => (document.querySelector(".world-card-pop") ? undefined : toEpics);

/** The agent of one node, or the one that runs the epic. The epic stays loaded while the user goes from one to another. */
function NodeChat(props: { epicId: string; nodeId: string }) {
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
                <header class="chat-header">
                  <h1 class="min-w-0 truncate text-sm font-semibold">{isOrchestrator ? "Orchestrator" : nodeId}</h1>
                </header>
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
                whenEmpty={isOrchestrator ? <NoOrchestrator isKnown={safeHref(orchestratorUrl()) !== undefined} /> : undefined}
                onLeave={leaveChat()}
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

/** Kaiba has no session of the agent that runs the epic. It can still know that it has a thread. */
const NoOrchestrator = (props: { isKnown: boolean }) => (
  <EmptyState
    title={props.isKnown ? "Kaiba cannot read this chat" : "No orchestrator found"}
    description={
      props.isKnown
        ? "The orchestrator of this epic runs in T3 Code, and Kaiba finds no session of it. Open T3 Code on your computer to talk to it."
        : "Kaiba does not know yet which agent runs this epic."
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

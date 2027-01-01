import { Button, EmptyState, IconButton, IconPlus, Skeleton } from "@pelen/kit/ui";
import ArrowLeft from "lucide-solid/icons/arrow-left";
import Workflow from "lucide-solid/icons/workflow";
import { type JSX, Match, Show, Switch } from "solid-js";
import { SessionPanel } from "../inspector/SessionPanel.tsx";
import { ApiError } from "../lib/api.ts";
import { AppLink, navigate } from "../lib/navigation.ts";
import { CHAT_PATH, epicPath } from "../lib/route.ts";
import { createEpicData } from "../replay/epic-data.ts";
import { LoadAlert } from "../ui.tsx";
import { AssistantChat } from "./AssistantChat.tsx";
import { useAssistant } from "./ChatProvider.tsx";

/** The assistant over the whole page. */
export function AssistantPage() {
  const { chat, isReady } = useAssistant();
  return (
    <Page
      title="Chat"
      actions={
        <Show when={isReady()}>
          <IconButton label="New chat" variant="ghost" onClick={chat.reset}>
            <IconPlus />
          </IconButton>
        </Show>
      }
    >
      <AssistantChat variant="page" isShown />
    </Page>
  );
}

/** The agent of one node over the whole page. It gets a new instance per node. */
export function NodeChatPage(props: { epicId: string; nodeId: string }) {
  const data = createEpicData(props.epicId);
  const node = () => data.timeline()?.latest?.nodes[props.nodeId];
  const isUnknownEpic = () => {
    const error = data.error();
    return error instanceof ApiError && error.status === 404;
  };
  return (
    <Page
      title={node()?.label ?? props.nodeId}
      subtitle={`${props.nodeId} · ${props.epicId}`}
      back={
        <AppLink href={CHAT_PATH} aria-label="Back to the chat" title="Back to the chat" class={ICON_LINK}>
          <ArrowLeft class="size-4" aria-hidden="true" />
        </AppLink>
      }
      actions={
        <Show when={node()}>
          <AppLink
            href={`${epicPath(props.epicId, "canvas")}?node=${props.nodeId}`}
            aria-label="Show on the canvas"
            title="Show on the canvas"
            class={ICON_LINK}
          >
            <Workflow class="size-4" aria-hidden="true" />
          </AppLink>
        </Show>
      }
    >
      <Switch
        fallback={
          <div class="space-y-3 p-4" aria-busy="true" aria-label="Loading the chat">
            <Skeleton class="h-8 w-full" />
            <Skeleton class="h-4 w-2/3" />
          </div>
        }
      >
        <Match when={node() && data.timeline()}>
          {(timeline) => (
            <SessionPanel
              epicId={props.epicId}
              nodeId={props.nodeId}
              timeline={timeline()}
              hazards={data.hazards()}
              isActive
              isReplay={false}
            />
          )}
        </Match>
        <Match when={data.timeline()}>
          <Unknown title="Node not found" description={`The epic ${props.epicId} has no node ${props.nodeId}.`} />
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
    </Page>
  );
}

const ICON_LINK =
  "press inline-flex size-9 shrink-0 items-center justify-center rounded-md hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none max-md:size-11";

function Page(props: {
  title: string;
  subtitle?: string;
  back?: JSX.Element;
  actions?: JSX.Element;
  children: JSX.Element;
}) {
  return (
    <div class="chat-page mx-auto flex min-h-0 w-full max-w-4xl flex-1 flex-col">
      <div class="flex min-h-12 shrink-0 items-center gap-2 border-b border-border px-4 py-1.5">
        {props.back}
        <div class="min-w-0 flex-1">
          <h1 class="truncate text-sm font-semibold">{props.title}</h1>
          <Show when={props.subtitle}>
            <p class="truncate font-mono text-xs text-muted-foreground">{props.subtitle}</p>
          </Show>
        </div>
        {props.actions}
      </div>
      {props.children}
    </div>
  );
}

const Unknown = (props: { title: string; description: string }) => (
  <EmptyState
    class="m-4"
    title={props.title}
    description={props.description}
    action={<Button onClick={() => navigate(CHAT_PATH)}>Go to the chat</Button>}
  />
);

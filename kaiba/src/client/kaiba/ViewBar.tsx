import { DropdownMenu as Menu } from "@kobalte/core/dropdown-menu";
import { cn, DropdownMenu, DropdownMenuContent, DropdownMenuItem, IconButton } from "@pelen/kit/ui";
import Bot from "lucide-solid/icons/bot";
import Ellipsis from "lucide-solid/icons/ellipsis";
import Layers from "lucide-solid/icons/layers";
import MessageCircle from "lucide-solid/icons/message-circle";
import { For, type JSX, Show } from "solid-js";
import { Dynamic } from "solid-js/web";
import { WorldCard } from "../chat/WorldCard.tsx";
import { AppLink, navigate } from "../lib/navigation.ts";
import { epicPath, type EpicView, nodeChatPath, ORCHESTRATOR } from "../lib/route.ts";
import { EPIC_VIEW_TABS } from "../ui.tsx";

/** What the Kaiba page can show of an epic. */
export type KaibaView = EpicView | "chat";

const GRAPH = EPIC_VIEW_TABS.filter(({ view }) => view === "canvas");
const MORE = EPIC_VIEW_TABS.filter(({ view }) => view !== "canvas");
const SEGMENT =
  "press inline-flex h-7 items-center gap-1.5 rounded-full px-3 text-xs font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring max-md:h-11 max-md:px-4 max-md:text-sm";
const CHOSEN = "bg-accent text-accent-foreground shadow-xs";

/** Above the view of an epic, in its middle. Over the graph it floats, and everything else begins below it. */
export function ViewBar(props: {
  epicId: string | undefined;
  view: KaibaView | undefined;
  /** What the bar says at its left. */
  title?: JSX.Element;
  /** Without it, the list of epics has a place of its own. */
  onEpics?: () => void;
}) {
  return (
    <div class="view-bar">
      <div class="col-start-1 flex min-w-0 items-center gap-1.5">
        <Show when={props.onEpics}>
          {(open) => (
            <IconButton
              label="Epics"
              title="Epics"
              variant="ghost"
              data-epics-open=""
              class="pointer-events-auto rounded-lg max-md:size-11"
              onClick={() => open()()}
            >
              <Layers class="size-4.5" aria-hidden="true" />
            </IconButton>
          )}
        </Show>
        {props.title}
      </div>
      {/* The chats have a row for it, the other views and a phone have no room for it. */}
      <Show when={props.view === "canvas" && props.epicId}>
        {(id) => (
          <AppLink href={nodeChatPath(id(), ORCHESTRATOR)} title="Chat with the orchestrator" class="view-orchestrator press">
            <Bot class="size-4 shrink-0" aria-hidden="true" />
            <span>Orchestrator</span>
          </AppLink>
        )}
      </Show>
      <Show when={props.epicId}>{(id) => <ViewToggle epicId={id()} view={props.view} />}</Show>
      <div class="view-bar-end">
        <WorldCard />
      </div>
    </div>
  );
}

function ViewToggle(props: { epicId: string; view: KaibaView | undefined }) {
  /** The one behind the menu that the page shows now. */
  const other = () => MORE.find(({ view }) => view === props.view);
  return (
    <nav aria-label="View" class="view-toggle">
      <For each={GRAPH}>
        {({ view, label, icon }) => (
          <Segment href={epicPath(props.epicId, view)} label={label} icon={icon} isHere={props.view === view} />
        )}
      </For>
      <Segment
        href={nodeChatPath(props.epicId, ORCHESTRATOR)}
        label="Chat"
        icon={MessageCircle}
        isHere={props.view === "chat"}
      />
      <DropdownMenu placement="bottom-end" gutter={8}>
        <Menu.Trigger
          aria-label={other() ? `${other()?.label}, more views` : "More views"}
          title="More views"
          class={cn(SEGMENT, other() ? CHOSEN : "px-2 max-md:px-3")}
        >
          <Show when={other()} fallback={<Ellipsis class="size-4" aria-hidden="true" />}>
            {(tab) => (
              <>
                <Dynamic component={tab().icon} class="view-segment-icon size-3.5" aria-hidden="true" />
                {tab().label}
              </>
            )}
          </Show>
        </Menu.Trigger>
        <DropdownMenuContent class="min-w-40">
          <For each={MORE}>
            {({ view, label, icon }) => (
              <DropdownMenuItem class="flex items-center gap-2 max-md:min-h-11" onSelect={() => navigate(epicPath(props.epicId, view))}>
                <Dynamic component={icon} class="size-4" aria-hidden="true" />
                {label}
              </DropdownMenuItem>
            )}
          </For>
        </DropdownMenuContent>
      </DropdownMenu>
    </nav>
  );
}

const Segment = (props: { href: string; label: string; icon: typeof MessageCircle; isHere: boolean }) => (
  <AppLink
    href={props.href}
    aria-current={props.isHere ? "page" : undefined}
    class={cn(SEGMENT, props.isHere && CHOSEN)}
  >
    <Dynamic component={props.icon} class="view-segment-icon size-3.5" aria-hidden="true" />
    {props.label}
  </AppLink>
);

import { Button, EmptyState } from "@pelen/kit/ui";
import Plus from "lucide-solid/icons/plus";
import { createMemo, createSignal, lazy, Match, type ParentProps, Show, Suspense, Switch, useContext } from "solid-js";
import { Dynamic } from "solid-js/web";
import { createMediaQuery } from "../inspector/motion.ts";
import { epicColor } from "../lib/epic-color.ts";
import { useEpics } from "../lib/epics.tsx";
import { navigate } from "../lib/navigation.ts";
import { type Route, WORLD_PATH } from "../lib/route.ts";
import { LoadAlert } from "../ui.tsx";
import { EpicSheet, EpicSidebar } from "./EpicNav.tsx";
import { NewEpicContext } from "./new-epic.ts";
import { type KaibaView, ViewBar } from "./ViewBar.tsx";
import "./kaiba.css";

const ChatPage = lazy(() => import("../chat/ChatPage.tsx"));
/** Each view gets a new instance per epic, so `epicId` never changes while it is mounted. */
const VIEWS = {
  canvas: lazy(() => import("../canvas/CanvasView.tsx")),
  sequence: lazy(() => import("../sequence/SequenceView.tsx")),
  summary: lazy(() => import("../summary/SummaryView.tsx")),
};

export type KaibaRoute = Extract<Route, { name: "kaiba" | "chat" | "epic" | "epic-chat" | "node-chat" }>;

const NAMES: readonly Route["name"][] = ["kaiba", "chat", "epic", "epic-chat", "node-chat"];
export const kaibaRoute = (route: Route): KaibaRoute | undefined =>
  NAMES.includes(route.name) ? (route as KaibaRoute) : undefined;

/** The epics at the left, and next to them one of them: as a graph, or its chats. */
export function KaibaPage(props: { route: KaibaRoute }) {
  const { query, epics } = useEpics();
  // Next to the list, a view needs about the width of a tablet.
  const hasRoom = createMediaQuery("(width >= 54rem)");
  const [hasSheet, setSheet] = createSignal(false);

  const epicId = createMemo(() => ("epicId" in props.route ? props.route.epicId : undefined));
  const view = createMemo((): KaibaView | undefined => {
    const { route } = props;
    return route.name === "epic" ? route.view : route.name === "kaiba" ? undefined : "chat";
  });
  const epicView = () => (props.route.name === "epic" ? props.route.view : undefined);
  const node = () => (props.route.name === "node-chat" ? props.route : undefined);
  const hook = useContext(NewEpicContext);
  const title = () => epics().find(({ epic_id }) => epic_id === epicId())?.title ?? epicId();
  /** Without an epic in the address the page waits for the list, which then leads to one. */
  const isWaiting = () => epicId() === undefined && (epics().length > 0 || !(query.data() || query.error()));

  return (
    <div class="kaiba-page" style={{ "--epic": epicColor(epicId() ?? "") }}>
      <Show when={hasRoom()} fallback={<EpicSheet open={hasSheet()} onOpenChange={setSheet} />}>
        <EpicSidebar />
      </Show>
      <div class="kaiba-view" data-view={view()}>
        <ViewBar
          epicId={epicId()}
          view={view()}
          onEpics={hasRoom() ? undefined : () => setSheet(true)}
          // The graph and the other views say it themselves.
          title={
            <Show when={view() === "chat" && title()}>
              {(text) => (
                <p class="view-title" title={text()}>
                  {text()}
                </p>
              )}
            </Show>
          }
        />
        {/* Of its own, so the list of epics stays while a view loads for the first time. */}
        <Suspense fallback={<div class="flex-1" aria-busy="true" aria-label="Loading" />}>
          <Switch>
            <Match when={isWaiting()}>
              <div class="flex-1" aria-busy="true" aria-label="Loading the epics" />
            </Match>
            {/* One page for all chats, so the epic stays loaded from one to the next. */}
            <Match when={view() === "chat" && node()}>{(node) => <ChatPage node={node()} />}</Match>
            <Match when={epicId()} keyed>
              {(id) => (
                <Show when={epicView()} keyed>
                  {(name) => (
                    <Show when={name === "summary"} fallback={<Dynamic component={VIEWS[name]} epicId={id} />}>
                      <div class="kaiba-scroll pelen-scrollbar">
                        <Dynamic component={VIEWS[name]} epicId={id} />
                      </div>
                    </Show>
                  )}
                </Show>
              )}
            </Match>
            <Match when={query.error() && !query.data()}>
              <Middle>
                <LoadAlert title="The epics could not be loaded" error={query.error()} onRetry={query.refetch} />
              </Middle>
            </Match>
            <Match when={query.data()}>
              <Middle>
                <EmptyState
                  title={view() === "chat" ? "No chats yet" : "No epics yet"}
                  description={
                    view() === "chat"
                      ? "Every chat belongs to an epic. It appears here as soon as an agent starts one."
                      : "An epic appears here by itself as soon as an agent starts one in a repository of this computer."
                  }
                  action={
                    <div class="flex flex-wrap justify-center gap-2">
                      <Show when={hook}>
                        {(hook) => (
                          <Button onClick={() => hook().onNewEpic()}>
                            <Plus class="size-4" aria-hidden="true" />
                            New epic
                          </Button>
                        )}
                      </Show>
                      <Button variant="outline" onClick={() => navigate(WORLD_PATH)}>
                        Look at the world
                      </Button>
                    </div>
                  }
                />
              </Middle>
            </Match>
          </Switch>
        </Suspense>
      </div>
    </div>
  );
}

const Middle = (props: ParentProps) => (
  <div class="flex flex-1 items-center justify-center p-6">
    <div class="w-full max-w-xl">{props.children}</div>
  </div>
);

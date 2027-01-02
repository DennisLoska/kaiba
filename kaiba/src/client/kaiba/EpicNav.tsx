import { cn, IconButton, Sheet, SheetContent, SheetTitle, Sidebar, Skeleton, useSidebar } from "@pelen/kit/ui";
import ChevronRight from "lucide-solid/icons/chevron-right";
import PanelLeftClose from "lucide-solid/icons/panel-left-close";
import PanelLeftOpen from "lucide-solid/icons/panel-left-open";
import { type Accessor, createMemo, createSignal, For, type JSX, Show } from "solid-js";
import { Dynamic } from "solid-js/web";
import type { EpicListItem } from "../../shared/contracts.ts";
import { browserStore } from "../canvas/storage.ts";
import { epicAttention } from "../dashboard/epics.ts";
import { ATTENTION_LOOKS } from "../dashboard/looks.ts";
import { groupEpics } from "../lib/epic-choice.ts";
import { epicColor } from "../lib/epic-color.ts";
import { useEpics } from "../lib/epics.tsx";
import { AppLink, currentPath } from "../lib/navigation.ts";
import { parseRoute, sameView } from "../lib/route.ts";
import { LoadAlert } from "../ui.tsx";

const DONE_KEY = "kaiba:epics:done";

/** All epics at the left of the Kaiba page. It can be wider, narrower, or only a button. */
export function EpicSidebar() {
  let root!: HTMLDivElement;
  return (
    <div ref={root} class="epic-sidebar">
      <Sidebar
        label="Epics"
        resizeLabel="Resize the list of epics"
        minWidth={200}
        maxWidth={384}
        defaultWidth={256}
        storageKey="kaiba:epics:width"
        widthCssVar="--epics-width"
        collapsible
        collapsedStorageKey="kaiba:epics:collapsed"
        // The button that was just clicked is gone, and the other one is there for the way back.
        onCollapsedChange={() =>
          queueMicrotask(() => root.querySelector<HTMLElement>("[data-epics-toggle]")?.focus())
        }
        collapsedContent={<Expand />}
        class="min-h-0 flex-1 bg-card/40"
      >
        <EpicNav aside={<Collapse />} />
      </Sidebar>
    </div>
  );
}

/** The same list for a narrow window, where it is above the page. */
export function EpicSheet(props: { open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <Sheet open={props.open} onOpenChange={props.onOpenChange}>
      <SheetContent side="left" hideCloseButton class="flex w-[min(21rem,88vw)] flex-col gap-0 p-0">
        <SheetTitle class="sr-only">Epics</SheetTitle>
        <EpicNav onPick={() => props.onOpenChange(false)} />
      </SheetContent>
    </Sheet>
  );
}

function Collapse() {
  const sidebar = useSidebar();
  return (
    <IconButton label="Hide the list of epics" variant="ghost" data-epics-toggle="" onClick={() => sidebar?.setCollapsed(true)}>
      <PanelLeftClose class="size-4" aria-hidden="true" />
    </IconButton>
  );
}

function Expand() {
  const sidebar = useSidebar();
  return (
    <div class="flex justify-center py-1.5">
      <IconButton label="Show the list of epics" variant="ghost" data-epics-toggle="" onClick={() => sidebar?.setCollapsed(false)}>
        <PanelLeftOpen class="size-4" aria-hidden="true" />
      </IconButton>
    </div>
  );
}

function EpicNav(props: { aside?: JSX.Element; onPick?: () => void }) {
  const { query, epics, selected } = useEpics();
  const groups = createMemo(() => groupEpics(epics()));
  const store = browserStore();
  const [hasDone, setHasDone] = createSignal(store?.getItem(DONE_KEY) === "open");
  const toggleDone = () => {
    const isOpen = setHasDone((before) => !before);
    try {
      store?.setItem(DONE_KEY, isOpen ? "open" : "closed");
    } catch {
      // A full storage only costs the memory of this choice.
    }
  };
  /** The epic of the page is in sight also while the others that are done are not. */
  const done = () => (hasDone() ? groups().done : groups().done.filter(({ epic_id }) => epic_id === selected()));
  /** The list is an accessor, so a change draws only what is new, and a row keeps the focus. */
  const rows = (list: Accessor<readonly EpicListItem[]>, label: string) => (
    <ul aria-label={label} class="space-y-0.5">
      <For each={list()}>{(epic) => <EpicRow epic={epic} onPick={props.onPick} />}</For>
    </ul>
  );
  return (
    <nav aria-label="Epics" class="flex min-h-0 flex-1 flex-col">
      <div class="flex h-12 shrink-0 items-center gap-1.5 pr-1.5 pl-4 text-sm font-semibold">
        <span class="flex-1">Epics</span>
        {props.aside}
      </div>
      <div class="pelen-scrollbar min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-4">
        <Show
          when={query.data()}
          fallback={
            <Show
              when={query.error()}
              fallback={
                <div class="space-y-1.5" aria-busy="true" aria-label="Loading the epics">
                  <For each={[0, 1, 2]}>{() => <Skeleton class="h-11 w-full rounded-lg" />}</For>
                </div>
              }
            >
              <LoadAlert title="The epics could not be loaded" error={query.error()} onRetry={query.refetch} />
            </Show>
          }
        >
          <Show
            when={groups().inProgress.length > 0}
            fallback={<p class="px-2 py-1.5 text-xs text-muted-foreground">Nothing in progress.</p>}
          >
            {rows(() => groups().inProgress, "In progress")}
          </Show>
          <Show when={groups().done.length > 0}>
            <button type="button" aria-expanded={hasDone()} onClick={toggleDone} class="epic-fold">
              <ChevronRight
                class={cn("size-3.5 shrink-0 motion-safe:transition-transform", hasDone() && "rotate-90")}
                aria-hidden="true"
              />
              Done
              <span class="tabular-nums">{groups().done.length}</span>
            </button>
            {rows(done, "Done")}
          </Show>
        </Show>
      </div>
    </nav>
  );
}

/** Leads to the epic in the view that the page shows now. */
function EpicRow(props: { epic: EpicListItem; onPick?: () => void }) {
  const { selected, now } = useEpics();
  // An epic keeps its object for as long as it is in the list, so its ID never changes.
  const id = props.epic.epic_id;
  const problem = createMemo(() => {
    const { level, reasons } = epicAttention(props.epic, now());
    return level === "none" ? undefined : { look: ATTENTION_LOOKS[level], reasons: reasons.join(", ") };
  });
  const progress = () => props.epic.health;
  return (
    <li>
      <AppLink
        href={sameView(parseRoute(currentPath()), id)}
        onClick={() => props.onPick?.()}
        aria-current={selected() === id ? "page" : undefined}
        title={props.epic.title}
        class="epic-row press"
      >
        <span class="epic-row-color" style={{ background: epicColor(id) }} aria-hidden="true" />
        <span class="min-w-0 flex-1">
          <span class="block truncate text-[0.8125rem] leading-5 font-medium">{props.epic.title}</span>
          <span class="block truncate text-[0.6875rem] leading-4 text-muted-foreground">{props.epic.repo}</span>
        </span>
        <span class="flex shrink-0 flex-col items-end gap-0.5">
          <Show when={progress().total > 0}>
            <span class="text-[0.6875rem] leading-5 text-muted-foreground tabular-nums">
              {progress().done}/{progress().total}
              <span class="sr-only"> done</span>
            </span>
          </Show>
          <Show when={problem()}>
            {(problem) => (
              <span title={problem().reasons} class={problem().look.text} data-attention={problem().look.label}>
                <Dynamic component={problem().look.icon} class="size-3.5" aria-hidden="true" />
                <span class="sr-only">
                  {problem().look.label}: {problem().reasons}
                </span>
              </span>
            )}
          </Show>
        </span>
      </AppLink>
    </li>
  );
}

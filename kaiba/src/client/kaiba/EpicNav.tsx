import { IconButton, Sheet, SheetContent, SheetTitle, Sidebar, Skeleton, useSidebar } from "@pelen/kit/ui";
import ChevronRight from "lucide-solid/icons/chevron-right";
import PanelLeftClose from "lucide-solid/icons/panel-left-close";
import PanelLeftOpen from "lucide-solid/icons/panel-left-open";
import Plus from "lucide-solid/icons/plus";
import {
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  For,
  type JSX,
  Show,
  untrack,
  useContext,
} from "solid-js";
import { Dynamic } from "solid-js/web";
import type { EpicListItem } from "../../shared/contracts.ts";
import { browserStore } from "../canvas/storage.ts";
import { epicAttention } from "../dashboard/epics.ts";
import { ATTENTION_LOOKS } from "../dashboard/looks.ts";
import { groupEpics } from "../lib/epic-choice.ts";
import { epicColor } from "../lib/epic-color.ts";
import { useEpics } from "../lib/epics.tsx";
import { createMotions, focusRow, halfPage, isTyping, moveIn } from "../lib/keys.ts";
import { AppLink, currentPath } from "../lib/navigation.ts";
import { ProjectIcon } from "../lib/project-icon.tsx";
import { parseRoute, sameView } from "../lib/route.ts";
import { toggleSet } from "../lib/util.ts";
import { LoadAlert } from "../ui.tsx";
import { EpicAgents } from "./EpicAgents.tsx";
import { type Expanded, loadExpanded, saveExpanded } from "./expanded.ts";
import { Fold } from "./Fold.tsx";
import { NewEpicContext } from "./new-epic.ts";
import { currentRow, shownRows } from "./rows.ts";
import { ShortcutsButton } from "./Shortcuts.tsx";

const DONE_KEY = "kaiba:epics:done";
const store = browserStore();
// Of the sidebar and of the sheet of a phone, and of the next visit.
const [expanded, setExpanded] = createSignal(loadExpanded(store));
const change = (next: Partial<Expanded>) => saveExpanded(store, setExpanded((before) => ({ ...before, ...next })));
const isExpanded = (id: string) => expanded().epics[id] === true;
const setEpic = (id: string, isOpen: boolean) => {
  if (expanded().epics[id] !== isOpen) change({ epics: { ...expanded().epics, [id]: isOpen } });
};
const toggleDoneAgents = (id: string) => change({ done: toggleSet(expanded().done, id) });
/** The page that was last looked at for a chat, so a reload does not open what somebody has closed. */
let seenPath = untrack(currentPath);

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
  let hasPicked = false;
  return (
    <Sheet open={props.open} onOpenChange={props.onOpenChange}>
      <SheetContent
        side="left"
        hideCloseButton
        class="epic-sheet flex w-[min(21rem,88vw)] flex-col gap-0 p-0"
        initialFocus={() => currentRow(document.querySelector(".epic-sheet")) ?? null}
        onCloseAutoFocus={(event) => {
          // Who has gone on to a chat writes there, and not at the button that opened the list.
          if (hasPicked && parseRoute(currentPath()).name === "node-chat") event.preventDefault();
          hasPicked = false;
        }}
      >
        <SheetTitle class="sr-only">Epics</SheetTitle>
        <EpicNav
          onPick={() => {
            hasPicked = true;
            props.onOpenChange(false);
          }}
        />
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
  const hook = useContext(NewEpicContext);
  const groups = createMemo(() => groupEpics(epics()));
  const [hasDone, setHasDone] = createSignal(store?.getItem(DONE_KEY) === "open");
  const toggleDone = () => {
    const isOpen = setHasDone((before) => !before);
    try {
      store?.setItem(DONE_KEY, isOpen ? "open" : "closed");
    } catch {
      // A full storage only costs the memory of this choice.
    }
  };
  /** The rows of the done epics are made once somebody wants them, apart from the one of the page. */
  const wasShown = createMemo<boolean>((before) => before || hasDone(), false);
  const done = () => (wasShown() ? groups().done : groups().done.filter(({ epic_id }) => epic_id === selected()));

  // An epic shows its agents the first time it is selected, and when a chat of one of them is opened.
  createEffect(() => {
    const id = selected();
    if (id !== undefined && untrack(expanded).epics[id] === undefined) untrack(() => setEpic(id, true));
  });
  createEffect(() => {
    const path = currentPath();
    if (path === seenPath) return;
    seenPath = path;
    const route = parseRoute(path);
    if (route.name === "node-chat") untrack(() => setEpic(route.epicId, true));
  });

  let nav!: HTMLElement;
  const motions = createMotions();
  /** The keys of Vim, from row to row and in and out of what a row has. */
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.defaultPrevented || isTyping(event.target, nav)) return;
    const motion = motions(event);
    if (!motion) return;
    event.preventDefault();
    if (motion === "pending") return;
    const stops = shownRows(nav);
    const focused = event.target as HTMLElement;
    // From the chevron of an epic, it counts from its row.
    const row = focused.closest(".epic-row")?.querySelector<HTMLElement>("[data-stop]") ?? focused;
    const at = stops.indexOf(row);
    const go = (to: number | undefined) => {
      const next = to === undefined ? undefined : stops[to];
      if (next) focusRow(next);
    };
    if (motion !== "collapse" && motion !== "expand") {
      return go(moveIn(motion, at, stops.length, halfPage(nav.clientHeight, row.offsetHeight)));
    }
    const id = row.dataset.epicLink;
    const isFold = row.hasAttribute("data-done-fold");
    // A row of an agent, and the button of the done ones, have nothing to close but the epic around them.
    if (motion === "collapse" && id === undefined && !isFold) {
      const epicRow = row.closest(".epic-entry")?.querySelector<HTMLElement>("[data-epic-link]");
      if (epicRow) focusRow(epicRow);
      return;
    }
    const isOpen = id === undefined ? row.getAttribute("aria-expanded") : String(isExpanded(id));
    if (isOpen === null) return;
    if (motion === "expand" && isOpen === "true") return go(at + 1);
    if ((motion === "expand") === (isOpen === "true")) return;
    if (id === undefined) row.click();
    else setEpic(id, motion === "expand");
    // A row stays in sight while what is below it grows.
    row.focus();
  };

  const entry = (epic: EpicListItem) => <EpicEntry epic={epic} onPick={props.onPick} />;
  return (
    <nav ref={nav} aria-label="Epics" data-epic-nav="" class="epic-nav" onKeyDown={onKeyDown}>
      <div class="epic-nav-header">
        <span class="flex-1 truncate">Epics</span>
        <ShortcutsButton />
        <Show when={hook}>
          {(hook) => (
            <IconButton label="New epic" title="New epic" variant="ghost" onClick={() => hook().onNewEpic()}>
              <Plus class="size-4" aria-hidden="true" />
            </IconButton>
          )}
        </Show>
        {props.aside}
      </div>
      <div class="epic-scroll pelen-scrollbar">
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
            when={groups().inProgress.length > 0 || hook?.draft}
            fallback={<p class="px-2 py-1.5 text-xs text-muted-foreground">Nothing in progress.</p>}
          >
            <ul aria-label="In progress">
              {hook?.draft?.()}
              <For each={groups().inProgress}>{(epic) => <li>{entry(epic)}</li>}</For>
            </ul>
          </Show>
        </Show>
      </div>
      {/* At the bottom, so it grows upward: its header moves up, and the done epics appear below it. */}
      <Show when={groups().done.length > 0}>
        <div class="done-section">
          <button
            type="button"
            data-stop=""
            data-done-fold=""
            aria-expanded={hasDone()}
            onClick={toggleDone}
            class="epic-fold press"
          >
            <ChevronRight class="epic-chevron-icon size-3.5 shrink-0" aria-hidden="true" />
            Done
            <span class="tabular-nums">{groups().done.length}</span>
          </button>
          <ul aria-label="Done" class="done-list pelen-scrollbar">
            <For each={done()}>
              {(epic) => (
                <li>
                  {/* The epic of the page is in sight also while the others that are done are not. */}
                  <Fold open={hasDone() || selected() === epic.epic_id}>{entry(epic)}</Fold>
                </li>
              )}
            </For>
          </ul>
        </div>
      </Show>
    </nav>
  );
}

/** One epic and, below it, its agents. Its row leads to the epic in the view that the page shows now. */
function EpicEntry(props: { epic: EpicListItem; onPick?: () => void }) {
  const { selected, now } = useEpics();
  // An epic keeps its object for as long as it is in the list, so its ID never changes.
  const id = props.epic.epic_id;
  const agents = createUniqueId();
  const isOpen = () => isExpanded(id);
  const wasOpen = createMemo<boolean>((before) => before || isOpen(), false);
  const href = () => sameView(parseRoute(currentPath()), id);
  const problem = createMemo(() => {
    const { level, reasons } = epicAttention(props.epic, now());
    return level === "none" ? undefined : { look: ATTENTION_LOOKS[level], reasons: reasons.join(", ") };
  });
  const progress = () => props.epic.health;
  const onClick = (event: MouseEvent) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    // Who is there already only opens or closes its agents.
    if (href() === currentPath()) {
      event.preventDefault();
      setEpic(id, !isOpen());
      return;
    }
    setEpic(id, true);
    props.onPick?.();
  };
  return (
    <div class="epic-entry" style={{ "--epic": epicColor(id) }}>
      <div class="epic-row press" data-current={selected() === id ? "" : undefined}>
        <AppLink
          href={href()}
          onClick={onClick}
          aria-current={selected() === id ? "page" : undefined}
          data-stop=""
          data-epic-link={id}
          title={props.epic.title}
          class="epic-link"
        >
          <span class="epic-row-color" aria-hidden="true" />
          <ProjectIcon epicId={id} repo={props.epic.repo} url={props.epic.icon_url} size={22} />
          <span class="epic-row-title line-clamp-2">{props.epic.title}</span>
          <span class="epic-row-facts">
            <Show when={progress().total > 0}>
              <span>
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
        <button
          type="button"
          aria-expanded={isOpen()}
          aria-controls={isOpen() ? agents : undefined}
          aria-label={`Agents of ${props.epic.title}`}
          onClick={() => setEpic(id, !isOpen())}
          class="epic-chevron press"
        >
          <ChevronRight class="epic-chevron-icon size-4" aria-hidden="true" />
        </button>
      </div>
      <Fold open={isOpen()}>
        <Show when={wasOpen()}>
          <EpicAgents
            id={agents}
            epic={props.epic}
            showsDone={expanded().done.has(id)}
            onToggleDone={() => toggleDoneAgents(id)}
            onPick={props.onPick}
          />
        </Show>
      </Fold>
    </div>
  );
}

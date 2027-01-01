import { Button, cn, EmptyState, Skeleton } from "@pelen/kit/ui";
import ChevronRight from "lucide-solid/icons/chevron-right";
import CircleDashed from "lucide-solid/icons/circle-dashed";
import SearchX from "lucide-solid/icons/search-x";
import {
  type Accessor,
  createComputed,
  createEffect,
  createMemo,
  createSignal,
  For,
  Match,
  on,
  Show,
  Switch,
} from "solid-js";
import type { EpicListItem } from "../../shared/contracts.ts";
import { browserStore } from "../canvas/storage.ts";
import { FilterChips } from "../FilterChips.tsx";
import { groupEpics } from "../lib/epic-choice.ts";
import { useEpics } from "../lib/epics.tsx";
import { toggleSet } from "../lib/util.ts";
import { LoadAlert, SearchField } from "../ui.tsx";
import { EpicCard } from "./EpicCard.tsx";
import { countByFilter, EPIC_FILTERS, type EpicFilter, matchesFilter, matchesSearch } from "./epics.ts";
import { loadOpen, type Open, saveOpen } from "./open.ts";

const FILTER_LABELS: Record<EpicFilter, string> = {
  all: "All",
  active: "Active",
  closed: "Closed",
  imported: "Imported",
};

// They outlive the view, so the way back from an epic leads to the same list.
const [filter, setFilter] = createSignal<EpicFilter>("all");
const [search, setSearch] = createSignal("");
// What is open also outlives the page.
const store = browserStore();
const [open, setOpen] = createSignal<Open>(loadOpen(store));
const change = (next: Partial<Open>) => saveOpen(store, setOpen((before) => ({ ...before, ...next })));

export function EpicList() {
  const { query, epics, now } = useEpics();
  const counts = createMemo(() => countByFilter(epics()));
  const shown = createMemo(() =>
    epics().filter((epic) => matchesFilter(epic, filter()) && matchesSearch(epic, search())),
  );
  /** Those with a problem first, as in `epics`. */
  const inProgress = createMemo(() => shown().filter((epic) => matchesFilter(epic, "active")));
  const done = createMemo(() => groupEpics(shown()).done);
  const isNarrowed = () => filter() !== "all" || search().trim() !== "";
  /**
   * Whether there was nothing else to see at some time since the page opened. It stays true, so a new epic
   * does not close what somebody reads.
   */
  const wasAllDone = createMemo<boolean>(
    (before) => before || (epics().length > 0 && countByFilter(epics()).active === 0),
    false,
  );
  const hasDone = () => open().done ?? wasAllDone();

  // A card that moves to another place loses the focus on the way, so it gets it back. In another group it is
  // a new one, so there the same control gets it, or the button of the group while that is closed.
  let list: HTMLDivElement | undefined;
  let doneButton: HTMLButtonElement | undefined;
  let focused: HTMLElement | null = null;
  let place: { epicId: string | undefined; control: number } | undefined;
  const controlsOf = (card: Element) => [...card.querySelectorAll<HTMLElement>("a, button")];
  createComputed(
    on(shown, () => {
      focused = document.activeElement as HTMLElement | null;
      const card = list?.contains(focused) ? focused?.closest<HTMLElement>("[data-epic]") : undefined;
      place = card && focused ? { epicId: card.dataset.epic, control: controlsOf(card).indexOf(focused) } : undefined;
    }),
  );
  createEffect(
    on(shown, (shown) => {
      if (focused === document.activeElement) return;
      if (list?.contains(focused)) return focused?.focus({ preventScroll: true });
      const epicId = place?.epicId;
      if (!shown.some(({ epic_id }) => epic_id === epicId)) return;
      const card = [...(list?.querySelectorAll<HTMLElement>("[data-epic]") ?? [])].find((each) => each.dataset.epic === epicId);
      const controls = card && controlsOf(card);
      (controls ? (controls[place?.control ?? 0] ?? controls[0]) : doneButton)?.focus({ preventScroll: true });
    }),
  );

  /** The list is an accessor, so a change draws only what is new. */
  const cards = (list: Accessor<readonly EpicListItem[]>, label: string) => (
    <ul aria-label={label} class="space-y-2">
      <For each={list()}>
        {(epic, index) => (
          <EpicCard
            epic={epic}
            index={index()}
            now={now()}
            isOpen={open().epics.has(epic.epic_id)}
            onToggle={() => change({ epics: toggleSet(open().epics, epic.epic_id) })}
          />
        )}
      </For>
    </ul>
  );

  return (
    <section aria-label="Epics" class="min-w-0 space-y-4">
      <div class="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <FilterChips
          label="Filter epics"
          value={filter()}
          onChange={setFilter}
          // Few hosts have an imported epic.
          chips={EPIC_FILTERS.filter(
            (value) => value !== "imported" || counts().imported > 0 || filter() === "imported",
          ).map((value) => ({
            value,
            label: FILTER_LABELS[value],
            count: query.data() ? counts()[value] : null,
          }))}
          class="max-md:[&>button]:px-3"
        />
        <SearchField
          label="Search epics"
          placeholder="Title, repo or ID"
          value={search()}
          onInput={setSearch}
          class="w-full sm:w-56"
          inputClass="h-8 max-md:h-11 max-md:text-base"
        />
      </div>

      <Show when={query.error()}>
        <LoadAlert
          title="The epics could not be loaded"
          error={query.error()}
          onRetry={query.refetch}
        />
      </Show>

      <Switch>
        <Match when={!query.data()}>
          <Show when={!query.error()}>
            {/* Below the place of the first heading, so nothing moves when the epics arrive. */}
            <div class="space-y-2 pt-9 max-md:pt-12" aria-busy="true" aria-label="Loading the epics">
              <For each={[0, 1, 2, 3]}>{() => <CardPlaceholder />}</For>
            </div>
          </Show>
        </Match>
        <Match when={epics().length === 0}>
          <EmptyState
            class="rise"
            icon={<CircleDashed class="size-6" />}
            title="No epics yet"
            description="Ask an agent to “use Kaiba” for a goal that needs several pull requests. Its epic appears here by itself."
          />
        </Match>
        <Match when={shown().length === 0}>
          <EmptyState
            class="rise"
            icon={<SearchX class="size-6" />}
            title="No epic matches"
            description="Another filter or fewer words may find it."
            action={
              <Button
                variant="outline"
                onClick={() => {
                  setFilter("all");
                  setSearch("");
                }}
              >
                Show all epics
              </Button>
            }
          />
        </Match>
        <Match when={true}>
          <div ref={list} class="space-y-6">
            <Show when={inProgress().length > 0}>
              <div>
                <h2 class={cn(GROUP, "px-1")}>
                  In progress <span class="tabular-nums">{inProgress().length}</span>
                </h2>
                {cards(inProgress, "In progress")}
              </div>
            </Show>
            <Show when={done().length > 0}>
              <div>
                {/* What a filter or the search has found is in sight. */}
                <Show
                  when={!isNarrowed()}
                  fallback={
                    <h2 class={cn(GROUP, "px-1")}>
                      Done <span class="tabular-nums">{done().length}</span>
                    </h2>
                  }
                >
                  <h2>
                    <button
                      ref={doneButton}
                      type="button"
                      aria-expanded={hasDone()}
                      onClick={() => change({ done: !hasDone() })}
                      class={cn(
                        GROUP,
                        "w-full cursor-pointer rounded-lg px-1 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                      )}
                    >
                      <ChevronRight
                        class={cn("size-3.5 motion-safe:transition-transform", hasDone() && "rotate-90")}
                        aria-hidden="true"
                      />
                      Done <span class="tabular-nums">{done().length}</span>
                    </button>
                  </h2>
                </Show>
                <Show when={isNarrowed() || hasDone()}>{cards(done, "Done")}</Show>
              </div>
            </Show>
          </div>
        </Match>
      </Switch>
    </section>
  );
}

const GROUP = "mb-1 flex h-8 max-md:h-11 items-center gap-1.5 text-xs font-semibold text-muted-foreground";

/** As large as a row, with its parts in the same places. */
const CardPlaceholder = () => (
  <div class="flex h-[4.5rem] items-center gap-3 rounded-xl border border-border bg-card px-4 shadow-sm max-md:h-[8.125rem] max-md:items-start max-md:py-3">
    <Skeleton class="size-9 shrink-0 rounded-lg" />
    <div class="flex-1">
      <Skeleton class="h-4 w-3/5" />
      <Skeleton class="mt-2 h-4 w-2/5" />
    </div>
    <Skeleton class="h-1.5 w-36 rounded-full max-md:hidden" />
    <Skeleton class="h-8 w-36 rounded-lg max-md:hidden" />
  </div>
);

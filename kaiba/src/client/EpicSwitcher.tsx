import { DropdownMenu as Menu } from "@kobalte/core/dropdown-menu";
import { cn, DropdownMenu, DropdownMenuContent, Skeleton } from "@pelen/kit/ui";
import Check from "lucide-solid/icons/check";
import ChevronsUpDown from "lucide-solid/icons/chevrons-up-down";
import { createMemo, createSignal, For, Match, Show, Switch } from "solid-js";
import { Dynamic } from "solid-js/web";
import type { EpicListItem } from "../shared/contracts.ts";
import { epicAttention } from "./dashboard/epics.ts";
import { ATTENTION_LOOKS, EPIC_HEALTH_LOOKS } from "./dashboard/looks.ts";
import { useEpics } from "./lib/epics.tsx";
import { currentPath, navigate } from "./lib/navigation.ts";
import { CHAT_PATH, epicPath, parseRoute } from "./lib/route.ts";

/** Says in the header of every page which epic its tabs lead to, and changes it. */
export function EpicSwitcher(props: { class?: string }) {
  const { query, epics, selected, select, now } = useEpics();
  const [open, setOpen] = createSignal(false);
  // The rows stay where they are while somebody is about to choose one.
  const rows = createMemo<readonly EpicListItem[]>(
    (last) => (open() && last.length > 0 ? last : epics()),
    [],
  );
  const current = createMemo(() => epics().find(({ epic_id }) => epic_id === selected()));
  /** The list can be behind the address, and then the ID is all there is. */
  const title = () => current()?.title ?? selected();
  const problem = () => {
    const epic = current();
    return epic && problemOf(epic, now());
  };

  const name = () => {
    if (!query.data()) return query.error() ? "Epics unavailable" : "Epics loading";
    const text = title();
    if (text === undefined) return "No epics";
    const trouble = problem();
    return `Epic: ${text}${trouble ? `. ${trouble.look.label}: ${trouble.reasons}` : ""}`;
  };
  const choose = (epicId: string) => {
    select(epicId);
    const route = parseRoute(currentPath());
    // Without the query, as a node of one epic is not in another one.
    if (route.name === "epic") navigate(epicPath(epicId, route.view));
    else if (route.name === "node-chat") navigate(CHAT_PATH);
  };

  return (
    <DropdownMenu open={open()} onOpenChange={setOpen} placement="bottom-start" gutter={6}>
      <Menu.Trigger
        aria-label={name()}
        title={query.data() ? title() : undefined}
        disabled={epics().length === 0}
        class={cn(
          "press inline-flex h-8 min-w-0 items-center gap-1.5 rounded-md border border-border bg-card/70 px-2 text-left text-sm font-medium text-foreground transition-colors enabled:hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none aria-expanded:bg-accent/60 disabled:text-muted-foreground max-md:h-11 max-md:border-transparent max-md:bg-transparent max-md:px-1.5",
          props.class,
        )}
      >
        <Show when={problem()}>
          {(trouble) => (
            <Dynamic
              component={trouble().look.icon}
              class={`size-4 shrink-0 ${trouble().look.text}`}
              aria-hidden="true"
            />
          )}
        </Show>
        <span class="min-w-0 flex-1 truncate">
          <Switch fallback={title() ?? "No epics"}>
            <Match when={!query.data() && query.error()}>Unavailable</Match>
            <Match when={!query.data()}>
              <Skeleton class="h-3.5 w-full" />
            </Match>
          </Switch>
        </span>
        <ChevronsUpDown class="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
      </Menu.Trigger>
      <DropdownMenuContent class="pelen-scrollbar max-h-[min(30rem,var(--kb-popper-content-available-height))] w-[min(26rem,calc(100vw-2rem))] overflow-y-auto overscroll-contain">
        <Menu.RadioGroup value={selected()}>
          <For each={rows()}>
            {(epic) => <Choice epic={epic} now={now()} onSelect={() => choose(epic.epic_id)} />}
          </For>
        </Menu.RadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function problemOf(epic: EpicListItem, now: number) {
  const { level, reasons } = epicAttention(epic, now);
  return level === "none"
    ? undefined
    : { look: ATTENTION_LOOKS[level], reasons: reasons.join(", ") };
}

function Choice(props: { epic: EpicListItem; now: number; onSelect: () => void }) {
  const problem = createMemo(() => problemOf(props.epic, props.now));
  const health = () => EPIC_HEALTH_LOOKS[props.epic.health.state];
  return (
    <Menu.RadioItem
      value={props.epic.epic_id}
      // The item of the kit has no `onSelect`, and a group stays silent when its value is chosen again.
      onSelect={props.onSelect}
      closeOnSelect
      class="flex min-h-11 cursor-pointer items-start gap-2.5 rounded-sm px-2 py-1.5 outline-none select-none data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground"
    >
      <Dynamic
        component={problem()?.look.icon ?? health().icon}
        class={`mt-0.5 size-4 shrink-0 ${problem()?.look.text ?? "text-muted-foreground"}`}
        aria-hidden="true"
      />
      <span class="min-w-0 flex-1">
        <Menu.ItemLabel
          as="span"
          data-title
          title={props.epic.title}
          class="block truncate text-sm leading-5 font-medium"
        >
          {props.epic.title}
        </Menu.ItemLabel>
        <Menu.ItemDescription
          as="span"
          class="block text-xs leading-[1.125rem] text-muted-foreground"
        >
          <Show when={problem()}>
            {(trouble) => (
              <span class={`block font-medium ${trouble().look.text}`}>{trouble().reasons}</span>
            )}
          </Show>
          {health().label} <span aria-hidden="true">·</span>{" "}
          <span class="font-mono break-all">{props.epic.epic_id}</span>
        </Menu.ItemDescription>
      </span>
      <span class="mt-0.5 size-4 shrink-0 text-primary">
        <Menu.ItemIndicator as="span">
          <Check class="size-4" aria-hidden="true" />
        </Menu.ItemIndicator>
      </span>
    </Menu.RadioItem>
  );
}

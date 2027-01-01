import { Button, cn, Markdown } from "@pelen/kit/ui";
import ArrowDown from "lucide-solid/icons/arrow-down";
import Wrench from "lucide-solid/icons/wrench";
import { createEffect, createSignal, For, Match, on, onCleanup, onMount, Show, Switch } from "solid-js";
import type { SessionEntry } from "../../shared/sessions.ts";
import { createReconciledList } from "../lib/live.tsx";
import type { SessionStreamStatus } from "../lib/sessions.ts";
import { Moment } from "../ui.tsx";
import { withoutImages } from "./session-model.ts";

/** This close to the end, the reader wants to see what comes next. */
const NEAR_END = 32;

/** What the agent says and does, as it happens. */
export function SessionLog(props: {
  entries: readonly SessionEntry[];
  status: SessionStreamStatus;
  /** What the agent is called, for screen readers. */
  agent: string;
  /** Whether a turn from Kaiba runs. */
  isSending: boolean;
}) {
  let scroller!: HTMLDivElement;
  let inner!: HTMLDivElement;
  let lastTop = 0;
  const [follows, setFollows] = createSignal(true);
  // Copies, because the list changes its rows in place.
  const rows = createReconciledList(() => props.entries.map((entry) => ({ ...entry })), "id");
  /** The entries that the log opens with are not news, so they do not move. */
  let hasOpened = false;
  createEffect(() => {
    if (rows().length > 0) hasOpened = true;
  });

  const toEnd = () => {
    scroller.scrollTop = scroller.scrollHeight;
    lastTop = scroller.scrollTop;
  };
  const onScroll = () => {
    const { scrollTop: top, scrollHeight, clientHeight } = scroller;
    // The event of `toEnd` comes a frame later, when the next entry may already be there. So only a way
    // up is the user leaving the end.
    if (scrollHeight - top - clientHeight <= NEAR_END) setFollows(true);
    else if (top < lastTop) setFollows(false);
    lastTop = top;
  };
  // At the cap, old rows go as new ones come. The height can stay the same, and then no observer fires.
  createEffect(on(() => props.entries, () => follows() && toEnd()));
  onMount(() => {
    const observer = new ResizeObserver(() => {
      if (follows()) toEnd();
      else onScroll();
    });
    // The log also gets lower, when the composer grows.
    observer.observe(scroller);
    observer.observe(inner);
    onCleanup(() => observer.disconnect());
  });
  const jump = () => {
    setFollows(true);
    // Not smooth, because its steps would count as scrolling away from the end.
    toEnd();
    // The button is about to disappear.
    scroller.focus({ preventScroll: true });
  };

  return (
    <div class="session-log relative flex flex-col">
      <div
        ref={scroller}
        role="region"
        aria-label="Session log"
        tabindex="0"
        onScroll={onScroll}
        // The anchor keeps the text in place when rows above go. While the log follows, that would be a
        // way up that no user took.
        style={{ "overflow-anchor": follows() ? "none" : "auto" }}
        class="pelen-scrollbar min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset"
      >
        <div ref={inner} class="px-4 py-3 [overflow-wrap:anywhere]">
          <Show
            when={rows().length > 0}
            fallback={
              <Show when={props.status === "live"}>
                <p class="py-6 text-center text-sm text-muted-foreground">No messages yet.</p>
              </Show>
            }
          >
            <p class="mb-3 text-center text-[11px] text-muted-foreground">
              Older messages may be missing here.
            </p>
          </Show>
          <For each={rows()}>
            {(entry) => <Entry entry={entry} agent={props.agent} isNew={hasOpened} />}
          </For>
          <Show when={props.isSending}>
            <p class="session-typing" aria-hidden="true">
              <span />
              <span />
              <span />
            </p>
          </Show>
        </div>
      </div>

      <Show when={props.status !== "live"}>
        <p
          class="session-status rounded-full border border-border bg-popover px-2.5 py-1 text-[11px] leading-4 font-medium text-muted-foreground shadow-sm"
          classList={{ "session-status-late": props.status === "connecting" }}
          role="status"
        >
          {props.status === "lost" ? "Connection lost. Trying again." : "Connecting"}
        </p>
      </Show>
      <Show when={!follows()}>
        <Button
          variant="outline"
          size="sm"
          class="spring-in absolute inset-x-0 bottom-2 mx-auto w-fit gap-1.5 rounded-full bg-popover shadow-md"
          onClick={jump}
        >
          <ArrowDown class="size-3.5" aria-hidden="true" />
          Jump to latest
        </Button>
      </Show>
    </div>
  );
}

function Entry(props: { entry: SessionEntry; agent: string; isNew: boolean }) {
  const isUser = () => props.entry.role === "user";
  return (
    <div
      class={cn("session-entry", props.isNew && "rise")}
      data-role={props.entry.role}
      data-entry={props.entry.id}
    >
      <Switch>
        <Match when={props.entry.role === "tool"}>
          <ToolLine text={props.entry.text} ts={props.entry.ts} />
        </Match>
        <Match when={true}>
          <div
            class={cn(
              isUser() &&
                "ml-auto w-fit max-w-[90%] rounded-2xl rounded-br-md border border-primary/25 bg-primary/10 px-3 py-2",
            )}
          >
            <span class="sr-only">{isUser() ? "To the agent" : props.agent}</span>
            {/* Every image would be a request, so each one is a link. */}
            <Markdown text={withoutImages(props.entry.text)} class="session-markdown" />
            <Show when={props.entry.truncated}>
              <p class="mt-1.5 text-xs text-muted-foreground italic">Cut off here.</p>
            </Show>
          </div>
          <Show when={props.entry.ts}>
            {(ts) => (
              <p
                class={cn(
                  "mt-1 font-mono text-[10px] leading-3.5 text-muted-foreground tabular-nums",
                  isUser() && "text-right",
                )}
              >
                <Moment ts={ts()} clockOnly />
              </p>
            )}
          </Show>
        </Match>
      </Switch>
    </div>
  );
}

/** One line, whatever the tool works on. The whole text is its title. */
function ToolLine(props: { text: string; ts: string | null }) {
  /** "Write: src/a.ts" names the tool first. */
  const split = () => {
    const at = props.text.indexOf(": ");
    return at === -1 ? props.text.length : at + 1;
  };
  return (
    <p class="flex items-center gap-2 text-xs leading-5 text-muted-foreground">
      <Wrench class="size-3 shrink-0" aria-hidden="true" />
      <span class="min-w-0 flex-1 truncate font-mono text-[11px]" title={props.text}>
        <span class="font-semibold text-foreground">{props.text.slice(0, split())}</span>
        {props.text.slice(split())}
      </span>
      <Show when={props.ts}>
        {(ts) => <Moment ts={ts()} clockOnly class="shrink-0 font-mono text-[10px] tabular-nums" />}
      </Show>
    </p>
  );
}

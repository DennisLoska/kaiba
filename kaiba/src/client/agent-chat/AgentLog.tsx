import { Button, cn } from "@pelen/kit/ui";
import ArrowDown from "lucide-solid/icons/arrow-down";
import ChevronRight from "lucide-solid/icons/chevron-right";
import LoaderCircle from "lucide-solid/icons/loader-circle";
import Wrench from "lucide-solid/icons/wrench";
import { createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show } from "solid-js";
import { Dynamic } from "solid-js/web";
import type { SessionEntry } from "../../shared/sessions.ts";
import type { FileUrl } from "../chat/files.ts";
import { RichText } from "../chat/RichText.tsx";
import type { OutboxRow } from "../inspector/composer-state.ts";
import { DELIVERY_LOOKS } from "../inspector/session-looks.ts";
import { createReconciledList } from "../lib/live.tsx";
import type { SessionStreamStatus } from "../lib/sessions.ts";
import { Moment } from "../ui.tsx";
import { type LogItem, logItems } from "./log-items.ts";

/** This close to the end, the reader wants to see what comes next. */
const NEAR_END = 32;
const BUBBLE = "ml-auto w-fit max-w-[88%] rounded-2xl rounded-br-md px-3.5 py-2";

/** What the agent says and does, as it happens, and below that the messages that are on their way. */
export function AgentLog(props: {
  entries: readonly SessionEntry[];
  outbox: readonly OutboxRow[];
  status: SessionStreamStatus;
  /** What the agent is called, for screen readers. */
  agent: string;
  isWorking: boolean;
  /** Where the files are that the agent names. */
  fileUrl: FileUrl;
  onWithdraw: (id: string) => void;
  onPutBack: (id: string) => void;
  onDiscard: (id: string) => void;
}) {
  let scroller!: HTMLDivElement;
  let inner!: HTMLDivElement;
  let lastTop = 0;
  const [follows, setFollows] = createSignal(true);
  // Copies, because the lists change their rows in place.
  const items = createReconciledList(() => logItems(props.entries), "id");
  const waiting = createReconciledList(() => props.outbox.map((row) => ({ ...row })), "id");
  const lastId = createMemo(() => items().at(-1)?.id);
  /** The entries that the log opens with are not news, so they do not move. */
  let hasOpened = false;
  createEffect(() => {
    if (items().length > 0) hasOpened = true;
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
  // Who sends something wants to see it go.
  createEffect(
    on(
      () => props.outbox.at(-1)?.status === "posting",
      (isPosting) => {
        if (!isPosting) return;
        setFollows(true);
        toEnd();
      },
    ),
  );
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
    <div class="agent-log">
      <div
        ref={scroller}
        role="region"
        aria-label="Session log"
        tabindex="0"
        onScroll={onScroll}
        // The anchor keeps the text in place when rows above go. While the log follows, that would be a
        // way up that no user took.
        style={{ "overflow-anchor": follows() ? "none" : "auto" }}
        class="agent-log-scroller pelen-scrollbar"
      >
        <div ref={inner} class="agent-column agent-log-inner">
          <Show
            when={items().length > 0}
            fallback={
              <Show when={props.status === "live" && waiting().length === 0}>
                <p class="py-10 text-center text-sm text-muted-foreground">
                  No messages yet. Say what this agent should know or do.
                </p>
              </Show>
            }
          >
            <p class="text-center text-[11px] text-muted-foreground">Older messages may be missing here.</p>
          </Show>
          <For each={items()}>
            {(item) => (
              <>
                <Show when={item.day}>
                  {(day) => (
                    <p class="agent-day">
                      <span>{day()}</span>
                    </p>
                  )}
                </Show>
                <Show
                  when={item.kind === "tools"}
                  fallback={<Message entry={item.entries[0] as SessionEntry} agent={props.agent} isNew={hasOpened} fileUrl={props.fileUrl} />}
                >
                  <Tools item={item} isRunning={props.isWorking && item.id === lastId()} isNew={hasOpened} />
                </Show>
              </>
            )}
          </For>
          <div role="status" class="contents">
            <For each={waiting()}>
              {(row) => (
                <Waiting
                  row={row}
                  onWithdraw={() => props.onWithdraw(row.id)}
                  onPutBack={() => props.onPutBack(row.id)}
                  onDiscard={() => props.onDiscard(row.id)}
                />
              )}
            </For>
          </div>
          <Show when={props.isWorking}>
            <p class="agent-typing" aria-hidden="true">
              <span />
              <span />
              <span />
            </p>
          </Show>
        </div>
      </div>

      <Show when={props.status !== "live"}>
        <p
          class="agent-connection"
          classList={{ "agent-connection-late": props.status === "connecting" }}
          role="status"
        >
          {props.status === "lost" ? "Connection lost. Trying again." : "Connecting"}
        </p>
      </Show>
      <Show when={!follows()}>
        <Button
          variant="outline"
          size="sm"
          class="spring-in absolute inset-x-0 bottom-3 mx-auto w-fit gap-1.5 rounded-full bg-popover shadow-md"
          onClick={jump}
        >
          <ArrowDown class="size-3.5" aria-hidden="true" />
          Jump to latest
        </Button>
      </Show>
    </div>
  );
}

function Message(props: { entry: SessionEntry; agent: string; isNew: boolean; fileUrl: FileUrl }) {
  const isUser = () => props.entry.role === "user";
  return (
    <div
      // A message of the user was there before, as one on its way.
      class={cn("agent-entry", props.isNew && !isUser() && "rise")}
      data-role={props.entry.role}
      data-entry={props.entry.id}
    >
      <div class={cn(isUser() && cn(BUBBLE, "bg-primary/12"))}>
        <span class="sr-only">{isUser() ? "To the agent" : props.agent}</span>
        <RichText text={props.entry.text} fileUrl={props.fileUrl} class="agent-markdown" />
        <Show when={props.entry.truncated}>
          <p class="mt-1.5 text-xs text-muted-foreground italic">Cut off here.</p>
        </Show>
      </div>
      <Show when={props.entry.ts}>
        {(ts) => (
          <p class={cn("agent-time", isUser() && "text-right")}>
            <Moment ts={ts()} clockOnly />
          </p>
        )}
      </Show>
    </div>
  );
}

/** Calls in a row are one line that opens. Only the latest one tells what goes on. */
function Tools(props: { item: LogItem; isRunning: boolean; isNew: boolean }) {
  const [isOpen, setOpen] = createSignal(false);
  const count = () => props.item.entries.length;
  const latest = () => props.item.entries.at(-1) as SessionEntry;
  return (
    <div class={cn("agent-tools", props.isNew && "rise")} data-role="tool" data-entry={props.item.id}>
      <Show when={count() > 1} fallback={<ToolLine entry={latest()} isRunning={props.isRunning} />}>
        <button
          type="button"
          class="agent-tool agent-tool-fold"
          aria-expanded={isOpen()}
          onClick={() => setOpen((open) => !open)}
        >
          <ChevronRight
            class={cn("size-3.5 shrink-0 motion-safe:transition-transform", isOpen() && "rotate-90")}
            aria-hidden="true"
          />
          <span class="shrink-0 font-medium text-foreground tabular-nums">{count()} steps</span>
          <Show when={!isOpen()} fallback={<span class="flex-1" />}>
            <ToolText text={latest().text} />
          </Show>
          <Show when={props.isRunning}>
            <LoaderCircle class="size-3.5 shrink-0 text-info motion-safe:animate-spin" aria-hidden="true" />
          </Show>
          <ToolTime ts={latest().ts} />
        </button>
        <Show when={isOpen()}>
          <ol class="agent-tool-list">
            <For each={props.item.entries}>
              {(entry) => (
                <li>
                  <ToolLine entry={entry} isRunning={false} />
                </li>
              )}
            </For>
          </ol>
        </Show>
      </Show>
    </div>
  );
}

const ToolLine = (props: { entry: SessionEntry; isRunning: boolean }) => (
  <p class="agent-tool">
    <Show when={props.isRunning} fallback={<Wrench class="size-3.5 shrink-0" aria-hidden="true" />}>
      <LoaderCircle class="size-3.5 shrink-0 text-info motion-safe:animate-spin" aria-hidden="true" />
    </Show>
    <ToolText text={props.entry.text} />
    <ToolTime ts={props.entry.ts} />
  </p>
);

/** One line, whatever the tool works on. The whole text is its title. */
function ToolText(props: { text: string }) {
  /** "Write: src/a.ts" names the tool first. */
  const split = () => {
    const at = props.text.indexOf(": ");
    return at === -1 ? props.text.length : at;
  };
  return (
    <span class="min-w-0 flex-1 truncate" title={props.text}>
      <span class="font-medium text-foreground">{props.text.slice(0, split())}</span>{" "}
      <span class="font-mono text-[0.6875rem]">{props.text.slice(split() + 2)}</span>
    </span>
  );
}

const ToolTime = (props: { ts: string | null }) => (
  <Show when={props.ts}>
    {(ts) => <Moment ts={ts()} clockOnly class="shrink-0 font-mono text-[0.625rem] tabular-nums" />}
  </Show>
);

const POSTING_LOOK = { label: "Sending", icon: LoaderCircle, tone: "text-muted-foreground motion-safe:animate-spin" };

/** A message that the log of the agent does not have yet. */
function Waiting(props: { row: OutboxRow; onWithdraw: () => void; onPutBack: () => void; onDiscard: () => void }) {
  const look = () => (props.row.status === "posting" ? POSTING_LOOK : DELIVERY_LOOKS[props.row.status]);
  const isFailed = () => props.row.status === "failed";
  return (
    <div data-testid="delivery" data-status={props.row.status} class="agent-entry agent-waiting">
      <div
        class={cn(
          BUBBLE,
          "border border-dashed",
          isFailed() ? "border-destructive/50 bg-destructive/5" : "border-primary/40 bg-primary/6",
        )}
      >
        <Show when={props.row.text} fallback={<p class="text-sm text-muted-foreground">A message from elsewhere</p>}>
          {(text) => <p class="agent-plain">{text()}</p>}
        </Show>
      </div>
      <p class="mt-1 flex flex-wrap items-center justify-end gap-x-1.5 text-xs text-muted-foreground">
        <Dynamic component={look().icon} class={`size-3.5 shrink-0 ${look().tone}`} aria-hidden="true" />
        <span class={cn("font-medium", isFailed() && "text-destructive")}>
          {isFailed() && props.row.error ? `Failed: ${props.row.error}` : look().label}
        </span>
        <Show when={props.row.status === "queued"}>
          <RowButton onClick={props.onWithdraw}>Withdraw</RowButton>
        </Show>
        <Show when={props.row.offered}>
          <RowButton onClick={props.onPutBack}>Put it back</RowButton>
          <RowButton onClick={props.onDiscard}>Discard</RowButton>
        </Show>
      </p>
    </div>
  );
}

const RowButton = (props: { onClick: () => void; children: string }) => (
  <Button variant="ghost" size="sm" class="h-6 shrink-0 px-1.5 text-xs text-foreground" onClick={props.onClick}>
    {props.children}
  </Button>
);

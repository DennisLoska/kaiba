import { cn } from "@pelen/kit/ui";
import ChevronRight from "lucide-solid/icons/chevron-right";
import CircleCheck from "lucide-solid/icons/circle-check";
import GitBranch from "lucide-solid/icons/git-branch";
import MessageCircle from "lucide-solid/icons/message-circle";
import MessageCircleQuestion from "lucide-solid/icons/message-circle-question-mark";
import { createMemo, For, type JSX, Show } from "solid-js";
import { Dynamic } from "solid-js/web";
import { type EpicNode, type Hazard, TERMINAL_NODE_STATUSES } from "../../shared/contracts.ts";
import type { NodeThread } from "../../shared/truth.ts";
import type { WaitMessage } from "../../shared/waits.ts";
import { PHASE_LOOKS } from "../chat/AgentDot.tsx";
import { elapsedSince } from "../lib/waits.ts";
import { formatDuration } from "../sequence/model.ts";
import { CI_LOOKS } from "../summary/looks.ts";
import { Moment } from "../ui.tsx";
import { SeverityLabel } from "./EventEntry.tsx";
import { ExternalLink } from "./ExternalLink.tsx";
import { Fact } from "./facts.tsx";
import { formatClock } from "./format.ts";
import { type Icon, SEVERITY_LOOKS, WAIT_LOOKS } from "./looks.tsx";
import type { Now } from "./now.ts";
import { DELIVERY_LOOKS } from "./session-looks.ts";
import { PROVIDER_LABELS } from "./session-model.ts";

/** One sentence about now, and where it comes from when the log says something else. */
export function NowLine(props: { now: Now; difference: string | undefined }) {
  const look = () => props.now.level && WAIT_LOOKS[props.now.level];
  return (
    <div class="node-now" data-level={props.now.level} data-testid="node-now">
      <p class="flex items-start gap-2 text-sm leading-5">
        <Show when={look()}>
          {(look) => (
            <Dynamic component={look().icon} class={`mt-0.5 size-4 shrink-0 ${look().text}`} aria-hidden="true" />
          )}
        </Show>
        <span class="line-clamp-4 min-w-0" title={props.now.text}>
          {props.now.text}
        </span>
      </p>
      <Show when={props.difference}>
        {(text) => (
          <p class="flex items-start gap-2 text-xs leading-4 text-muted-foreground" data-testid="difference">
            <GitBranch class="mx-0.5 mt-0.5 size-3 shrink-0" aria-hidden="true" />
            {text()}
          </p>
        )}
      </Show>
    </div>
  );
}

/** The way to the agent. It says what one finds there. */
export function ChatButton(props: {
  thread: NodeThread | null;
  /** A message waits there that can get the node going. */
  hasSuggestion: boolean;
  onOpen: () => void;
  ref: (element: HTMLButtonElement) => void;
}) {
  const isAsking = () => props.thread?.state === "asking";
  const state = () => {
    if (isAsking()) return undefined;
    if (props.hasSuggestion) return "A message is ready";
    const observed = props.thread?.state;
    return observed && PHASE_LOOKS[observed === "running" ? "working" : observed].label;
  };
  return (
    <button
      ref={(element) => props.ref(element)}
      type="button"
      data-asking={isAsking() ? "" : undefined}
      onClick={() => props.onOpen()}
      class="node-chat press"
    >
      <Dynamic component={isAsking() ? MessageCircleQuestion : MessageCircle} class="size-4.5 shrink-0" aria-hidden="true" />
      <span class="font-semibold">{isAsking() ? "Answer in the chat" : "Chat"}</span>
      <Show when={state()}>
        {(text) => <span class="ml-auto truncate text-xs font-medium opacity-85">{text()}</span>}
      </Show>
      <ChevronRight class={cn("size-4 shrink-0 opacity-85", !state() && "ml-auto")} aria-hidden="true" />
    </button>
  );
}

/** Only what is known, and only what somebody looks for first. */
export function KeyFacts(props: { node: EpicNode; message: WaitMessage | undefined; now: number }) {
  const council = () => {
    const { council } = props.node;
    if (!council) return undefined;
    const round = `Round ${council.round}${council.cap === undefined ? "" : ` of ${council.cap}`}`;
    return { verdict: council.verdict, round };
  };
  /** A text, so the row is only made again when it says something else. */
  const time = createMemo(() => {
    const { started_at: start, ended_at: end } = props.node;
    if (!start) return end && `Ended ${formatClock(end).slice(0, 5)}`;
    const ms = end ? Date.parse(end) - Date.parse(start) : Number.NaN;
    if (ms >= 0) return `Took ${formatDuration(ms)}`;
    // Without its end, nobody knows how long it took.
    if (TERMINAL_NODE_STATUSES.includes(props.node.status)) return `Started ${formatClock(start).slice(0, 5)}`;
    return `${elapsedSince(start, props.now)}, since ${formatClock(start).slice(0, 5)}`;
  });
  const hasAny = () =>
    props.node.pr ?? props.node.council ?? props.node.ci ?? props.node.model ?? props.node.role ?? time() ?? props.message;
  return (
    <Show when={hasAny()}>
      <dl class="facts key-facts" data-testid="key-facts">
        <Show when={props.node.pr ?? props.node.ci}>
          <dt class="text-muted-foreground">{props.node.pr ? "PR" : "Checks"}</dt>
          <dd class="flex min-w-0 flex-wrap items-center gap-x-2.5">
            <Show when={props.node.pr}>
              {(pr) => (
                <>
                  <ExternalLink href={pr().url}>PR #{pr().number}</ExternalLink>
                  <span class="text-muted-foreground">{pr().state}</span>
                </>
              )}
            </Show>
            <Show when={props.node.ci?.state}>
              {(state) => (
                <Verdict
                  value={state() === "none" ? "No checks" : `Checks ${CI_LOOKS[state()].label.toLowerCase()}`}
                  text={CI_LOOKS[state()].text}
                  icon={CI_LOOKS[state()].icon}
                />
              )}
            </Show>
          </dd>
        </Show>
        <Show when={council()}>
          {(council) => (
            <>
              <dt class="text-muted-foreground">Council</dt>
              <dd class="flex items-center gap-x-2.5">
                <Show when={council().verdict}>{(verdict) => <Verdict value={verdict()} />}</Show>
                <span class="text-muted-foreground">{council().round}</span>
              </dd>
            </>
          )}
        </Show>
        <Show when={props.node.model ?? props.node.role}>
          <dt class="text-muted-foreground">{props.node.model ? "Model" : "Role"}</dt>
          <dd class="min-w-0">
            <Show when={props.node.model}>
              {(model) => <span class="font-mono text-xs">{model()}</span>}
            </Show>
            <Show when={props.node.role}>
              {(role) => (
                <span class={props.node.model && "text-muted-foreground"}>
                  {props.node.model && " · "}
                  {role()}
                </span>
              )}
            </Show>
          </dd>
        </Show>
        <Fact name="Time" value={time()} />
        <Show when={props.message}>
          {(sent) => <Message message={sent()} now={props.now} />}
        </Show>
      </dl>
    </Show>
  );
}

/** What became of the last message that was to get the node going. */
function Message(props: { message: WaitMessage; now: number }) {
  const look = () => DELIVERY_LOOKS[props.message.status];
  return (
    <>
      <dt class="text-muted-foreground">Message</dt>
      <dd data-testid="wait-message" data-status={props.message.status} title={props.message.text}>
        <span class="inline-flex items-center gap-1 align-[-0.1875rem] text-xs font-semibold">
          <Dynamic component={look().icon} class={`size-3.5 ${look().tone}`} aria-hidden="true" />
          {look().label}
        </span>
        <span class="text-muted-foreground">
          {props.message.error && `: ${props.message.error}`}
          {" · "}
          {props.message.automatic ? "sent automatically" : "sent by you"} to {PROVIDER_LABELS[props.message.provider]}{" "}
          <Moment ts={props.message.sent_at} relativeTo={props.now} />
        </span>
      </dd>
    </>
  );
}

/** Everything else that is known. */
export function NodeDetails(props: {
  id: string;
  node: EpicNode;
  /** The title above, which is the last one the node had. */
  title: string | undefined;
  threadUrl: string | undefined;
}) {
  return (
    <>
      <dl class="facts">
        <Fact name="Title then" value={props.node.label === props.title ? undefined : props.node.label} />
        <Fact name="Node" value={props.id} kind="mono" />
        <Fact name="Activity" value={props.node.activity} />
        <Fact name="Repo" value={props.node.repo} kind="mono" />
        <Fact name="Link" value={props.node.url}>
          {(url) => (
            <ExternalLink href={url} wrap>
              {url.replace(/^https:\/\//, "")}
            </ExternalLink>
          )}
        </Fact>
        <Fact name="Thread" value={props.threadUrl}>
          {(url) => <ExternalLink href={url}>Open thread</ExternalLink>}
        </Fact>
        <Fact name="Started" value={props.node.started_at} kind="time" />
        <Fact name="Ended" value={props.node.ended_at} kind="time" />
        <Fact name="PR head" value={props.node.pr?.head_sha} kind="sha" />
        <Fact name="Merged as" value={props.node.pr?.merge_sha} kind="sha" />
        <Fact name="CI run" value={props.node.ci?.url}>
          {(url) => <ExternalLink href={url}>Open the run</ExternalLink>}
        </Fact>
        <Fact name="Reviewed" value={props.node.council?.head_sha} kind="sha" />
      </dl>
      <Show when={props.node.council?.seats?.length}>
        <ul class="mt-3 space-y-1.5" aria-label="Seats of the council">
          <For each={props.node.council?.seats}>
            {(seat) => (
              <li class="flex items-center gap-2 text-xs">
                <span class="min-w-0 flex-1 truncate">
                  <span class="font-medium">{seat.seat}</span>{" "}
                  <span class="font-mono text-[11px] text-muted-foreground">{seat.model}</span>
                </span>
                <Verdict value={seat.vote ?? "No vote"} />
              </li>
            )}
          </For>
        </ul>
      </Show>
      <Show when={props.node.owned_paths?.length}>
        <div class="mt-3">
          <p class="mb-1.5 text-xs text-muted-foreground">Owned paths</p>
          <ul class="flex flex-wrap gap-1">
            <For each={props.node.owned_paths}>
              {(path) => <li class="max-w-full rounded-md bg-muted px-1.5 py-0.5 font-mono text-[11px] break-all">{path}</li>}
            </For>
          </ul>
        </div>
      </Show>
    </>
  );
}

export function HazardList(props: { hazards: readonly Hazard[] }): JSX.Element {
  return (
    <ul class="space-y-2">
      <For each={props.hazards}>{(hazard) => <HazardCard hazard={hazard} />}</For>
    </ul>
  );
}

function HazardCard(props: { hazard: Hazard }) {
  const isOpen = () => props.hazard.status === "open";
  return (
    <li
      class={cn(
        "rounded-lg border p-3 text-sm",
        isOpen() ? "border-destructive/50 bg-destructive/5" : "border-border bg-muted/40",
      )}
    >
      <div class="mb-1 flex items-center gap-2 text-xs">
        <SeverityLabel severity={props.hazard.severity} class="font-semibold" />
        <span class="min-w-0 truncate text-muted-foreground">{props.hazard.category}</span>
        <span
          class={cn(
            "ml-auto inline-flex shrink-0 items-center gap-1 font-semibold",
            isOpen() ? "text-destructive" : "text-success",
          )}
        >
          <Show when={!isOpen()}>
            <CircleCheck class="size-3.5" aria-hidden="true" />
          </Show>
          {isOpen() ? "Open" : "Resolved"}
        </span>
      </div>
      <p>{props.hazard.summary}</p>
      <Show when={props.hazard.mitigation}>
        <p class="mt-1 text-muted-foreground">{props.hazard.mitigation}</p>
      </Show>
    </li>
  );
}

const VERDICT_LOOKS: Record<string, { text: string; icon?: Icon }> = {
  PASS: { text: "text-success", icon: CircleCheck },
  FAIL: { text: "text-destructive", icon: SEVERITY_LOOKS.error.icon },
};

function Verdict(props: { value: string; text?: string; icon?: Icon }) {
  const look = () => VERDICT_LOOKS[props.value];
  const icon = () => props.icon ?? look()?.icon;
  return (
    <span class={`inline-flex items-center gap-1 text-xs font-semibold ${props.text ?? look()?.text ?? "text-muted-foreground"}`}>
      <Show when={icon()}>
        {(Glyph) => <Dynamic component={Glyph()} class="size-3.5" aria-hidden="true" />}
      </Show>
      {props.value}
    </span>
  );
}

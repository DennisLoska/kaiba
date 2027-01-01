import { Button, cn, Select, type SelectOption } from "@pelen/kit/ui";
import ChevronDown from "lucide-solid/icons/chevron-down";
import { createMemo, createSignal, createUniqueId, Show } from "solid-js";
import { Dynamic } from "solid-js/web";
import type { NodeWait, WaitMessage, WaitOffer } from "../../shared/waits.ts";
import { sessionApi } from "../lib/sessions.ts";
import { agentsAtWork, elapsedSince, type NameOf, waitedOn } from "../lib/waits.ts";
import { Moment } from "../ui.tsx";
import { Pill, WAIT_LOOKS } from "./looks.tsx";
import { createMediaQuery } from "./motion.ts";
import { BLOCKABLE, DELIVERY_LOOKS } from "./SessionComposer.tsx";
import { PROVIDER_LABELS, sessionName } from "./session-model.ts";
import {
  begin,
  canNudge,
  latestMessage,
  NOT_SENT,
  nudgeFailure,
  offerOf,
  refusalOf,
  refuse,
  succeed,
  targetOf,
} from "./wait-state.ts";

const GROUNDS: Record<NodeWait["level"], string> = {
  waiting: "bg-muted/40",
  warning: "bg-warning/10",
  stuck: "bg-destructive/10",
};

/** What a node waits for, and the message that can get it going again. Lives as long as its node shows. */
export function WaitStrip(props: {
  epicId: string;
  nodeId: string;
  wait: NodeWait | undefined;
  /** The latest one to this node. It stays after the wait. */
  message: WaitMessage | undefined;
  /** The time of the server. */
  now: number;
  nameOf: NameOf;
  onReload: () => void;
}) {
  const [nudge, setNudge] = createSignal(NOT_SENT);
  const message = () => latestMessage(nudge(), props.message);
  const refusal = () => refusalOf(nudge(), props.wait);

  const send = async (sessionId: string) => {
    const { wait } = props;
    if (!wait || !canNudge(nudge(), wait)) return;
    setNudge((s) => begin(s, wait.id));
    try {
      const request = { waitId: wait.id, sessionId };
      setNudge(succeed(await sessionApi.nudge(props.epicId, props.nodeId, request)));
    } catch (error) {
      setNudge(refuse(wait.id, nudgeFailure(error)));
    }
    // Also after a refusal, which often means that this page is behind.
    props.onReload();
  };

  return (
    <Show when={props.wait || message() || refusal()}>
      <section
        aria-label="Wait"
        data-testid="wait"
        data-level={props.wait?.level}
        class={cn(
          "border-b border-border px-4 py-2.5 text-xs leading-4 [overflow-wrap:anywhere] max-md:py-2",
          GROUNDS[props.wait?.level ?? "waiting"],
        )}
      >
        <Show when={props.wait}>
          {(wait) => <WaitFacts wait={wait()} now={props.now} nameOf={props.nameOf} />}
        </Show>
        <Show when={offerOf(nudge(), props.wait)}>
          {(offer) => (
            <Offer
              offer={offer()}
              isPosting={nudge().posting !== null}
              onSend={(sessionId) => void send(sessionId)}
            />
          )}
        </Show>
        <div role="status" data-testid="wait-refusal">
          <Show when={refusal()}>{(text) => <p class="mt-1.5 text-destructive">{text()}</p>}</Show>
        </div>
        <Show when={message()}>
          {(sent) => <Sent message={sent()} now={props.now} />}
        </Show>
      </section>
    </Show>
  );
}

function WaitFacts(props: { wait: NodeWait; now: number; nameOf: NameOf }) {
  return (
    <div>
      <div class="flex items-start gap-2">
        <p class="min-w-0 flex-1 text-sm leading-5 font-medium">
          Waits for {waitedOn(props.wait, props.nameOf)}
        </p>
        <Pill look={WAIT_LOOKS[props.wait.level]} />
      </div>
      <p class="mt-0.5 flex flex-wrap gap-x-3 text-muted-foreground tabular-nums">
        <span>
          For {elapsedSince(props.wait.since, props.now)}, since{" "}
          <Moment ts={props.wait.since} clockOnly />
        </span>
        <span>Quiet for {elapsedSince(props.wait.last_activity_at, props.now)}</span>
        <span>{agentsAtWork(props.wait.agents) ?? "No agent working"}</span>
      </p>
    </div>
  );
}

function Offer(props: {
  offer: WaitOffer;
  isPosting: boolean;
  onSend: (sessionId: string) => void;
}) {
  const textId = createUniqueId();
  const bodyId = createUniqueId();
  const isLow = createMediaQuery("(width < 48rem) or (height < 56rem)");
  /** Closed at first where the tabs below need the room. */
  const [isShown, setIsShown] = createSignal(!isLow());
  const [chosen, setChosen] = createSignal<string>();
  const [isOpen, setIsOpen] = createSignal(false);
  // New options would rebuild an open list box and take the highlighted one from under the user.
  const targets = createMemo<WaitOffer["targets"]>(
    (before) => (isOpen() ? before : props.offer.targets),
    [],
    { equals: (a, b) => JSON.stringify(a) === JSON.stringify(b) },
  );
  const target = () => targetOf(targets(), chosen());
  const options = createMemo(() =>
    targets().map(
      ({ sessionId, provider, title }): SelectOption => ({
        value: sessionId,
        label: sessionName({ provider, title }),
      }),
    ),
  );
  return (
    <div class="mt-1.5">
      <button
        type="button"
        aria-expanded={isShown()}
        aria-controls={isShown() ? bodyId : undefined}
        onClick={() => setIsShown((shown) => !shown)}
        class="inline-flex items-center gap-1 rounded-sm font-medium text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none max-md:-my-2.5 max-md:min-h-11"
      >
        Message to get it going
        <ChevronDown
          class={`size-3.5 transition-transform motion-reduce:transition-none ${isShown() ? "rotate-180" : ""}`}
          aria-hidden="true"
        />
      </button>
      <Show when={isShown()}>
        <div id={bodyId} class="mt-1.5 space-y-2">
          <p
            id={textId}
            role="group"
            aria-label="Message to send"
            // It scrolls, so a keyboard has to reach it.
            tabindex="0"
            data-testid="wait-text"
            class="wait-text pelen-scrollbar rounded-md border border-border bg-background px-2.5 py-1.5 whitespace-pre-wrap focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          >
            {props.offer.text}
          </p>
          <Show
            when={target()}
            fallback={
              <p class="text-muted-foreground">No agent of this node can take a message right now.</p>
            }
          >
            {(target) => (
              <div class="flex items-center gap-2">
                <div class="min-w-0 flex-1" data-testid="wait-target">
                  <Show
                    when={options().length > 1}
                    fallback={
                      <p class="truncate text-muted-foreground" title={sessionName(target())}>
                        To <span class="font-medium text-foreground">{sessionName(target())}</span>
                      </p>
                    }
                  >
                    <Select
                      aria-label="Send to"
                      size="sm"
                      options={options()}
                      value={target().sessionId}
                      onChange={setChosen}
                      open={isOpen()}
                      onOpenChange={setIsOpen}
                    />
                  </Show>
                </div>
                {/* Not disabled, which would lose the focus. */}
                <Button
                  size="sm"
                  class={cn("shrink-0 px-3 text-xs", BLOCKABLE)}
                  aria-disabled={props.isPosting}
                  aria-busy={props.isPosting}
                  aria-describedby={textId}
                  onClick={() => props.onSend(target().sessionId)}
                >
                  {props.isPosting ? "Sending" : "Send message"}
                </Button>
              </div>
            )}
          </Show>
        </div>
      </Show>
    </div>
  );
}

function Sent(props: { message: WaitMessage; now: number }) {
  const [isOpen, setIsOpen] = createSignal(false);
  const look = () => DELIVERY_LOOKS[props.message.status];
  return (
    <div data-testid="wait-message" data-status={props.message.status} class="mt-1.5 first:mt-0">
      <p class="flex items-start gap-1.5">
        <Dynamic component={look().icon} class={`mt-px size-3.5 shrink-0 ${look().tone}`} aria-hidden="true" />
        <span class="min-w-0">
          <span role="status" class="font-medium">
            {look().label}
            {props.message.error && `: ${props.message.error}`}
          </span>
          <span class="text-muted-foreground">
            {" · "}
            {props.message.automatic ? "Sent automatically" : "Sent by you"} to{" "}
            {PROVIDER_LABELS[props.message.provider]}{" "}
            <Moment ts={props.message.sent_at} relativeTo={props.now} />
          </span>
        </span>
      </p>
      {/* Two lines of it until somebody wants all. */}
      <button
        type="button"
        aria-expanded={isOpen()}
        onClick={() => setIsOpen((open) => !open)}
        class="mt-1 block w-full rounded-sm pl-5 text-left text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
      >
        <span class={isOpen() ? "whitespace-pre-wrap" : "line-clamp-2"}>{props.message.text}</span>
      </button>
    </div>
  );
}

import { Button } from "@pelen/kit/ui";
import Ban from "lucide-solid/icons/ban";
import CircleCheck from "lucide-solid/icons/circle-check";
import CircleX from "lucide-solid/icons/circle-x";
import Clock from "lucide-solid/icons/clock";
import Hand from "lucide-solid/icons/hand";
import LoaderCircle from "lucide-solid/icons/loader-circle";
import { createEffect, createSignal, createUniqueId, on, onCleanup, onMount, Show } from "solid-js";
import type { MessageState, MessageView } from "../../shared/ai.ts";
import { wantSession } from "../agent-chat/wanted-session.ts";
import { composerOf, edit, insertSteering } from "../inspector/composer-state.ts";
import { Pill, TINTS } from "../inspector/looks.tsx";
import { sessionName } from "../inspector/session-model.ts";
import { AppLink, navigate } from "../lib/navigation.ts";
import { nodeChatPath } from "../lib/route.ts";
import { AUTO_SEND_SECONDS, type Countdown, createMessageApi, startCountdown, takeArrival, tick } from "./actions.ts";
import { createCardState, Fact, Problem } from "./card-parts.tsx";
import { ASSISTANT, useAssistant } from "./ChatProvider.tsx";
import { sendsByItself } from "./preferences.ts";

const STATES: Record<MessageState, { label: string; icon: typeof Clock; tint: string }> = {
  pending: { label: "Waits for you", icon: Hand, tint: TINTS.warn },
  queued: { label: "Waits for the agent", icon: Clock, tint: TINTS.info },
  sending: { label: "On its way", icon: LoaderCircle, tint: TINTS.info },
  delivered: { label: "Delivered", icon: CircleCheck, tint: TINTS.good },
  failed: { label: "Not delivered", icon: CircleX, tint: TINTS.bad },
  stopped: { label: "Taken back", icon: Ban, tint: TINTS.quiet },
  dismissed: { label: "Not sent", icon: Ban, tint: TINTS.quiet },
  expired: { label: "Expired", icon: Clock, tint: TINTS.quiet },
};

const api = createMessageApi();

/** A prepared message to an agent. The server sends what it has stored, and this only names it. */
export function MessageCard(props: { prepared: MessageView; onOpen: () => void }) {
  const titleId = createUniqueId();
  const { epicId, nodeId, nodeLabel, epicTitle, session, text, needsClick } = props.prepared;
  const address = nodeChatPath(epicId, nodeId);
  const card = createCardState(api, props.prepared);
  const { view, isCurrent, isUnknown, isBusy, problem, decide } = card;
  const isPending = () => view().state === "pending" && !isUnknown();
  let root!: HTMLElement;
  // Also without the setting, so a later change of it never counts for this message.
  const hasArrived = takeArrival(props.prepared.id);
  const seconds = createAutoSend({
    isAllowed: hasArrived && needsClick === null && sendsByItself(),
    root: () => root,
    isReady: () => isPending() && isCurrent() && !isBusy(),
    send: () => void card.act("autoConfirm"),
  });

  /** The text goes on in the chat of the node, where the user sends it. This message is over with that. */
  const change = async (event: MouseEvent) => {
    await decide(event, "dismiss");
    if (view().state !== "dismissed") return;
    composerOf(session.id).update((s) => edit(s, insertSteering(s.draft, text)));
    wantSession(epicId, nodeId, session.id);
    props.onOpen();
    navigate(address);
  };

  return (
    <section
      ref={root}
      aria-labelledby={titleId}
      data-message={view().state}
      class="space-y-3 rounded-xl border border-border bg-card p-3 text-sm text-card-foreground shadow-sm"
    >
      <header class="flex flex-wrap items-center justify-between gap-2">
        <h3 id={titleId} class="font-semibold">
          Message to an agent
        </h3>
        <span role="status">
          <Show when={!isUnknown()}>
            <Pill look={STATES[view().state]} />
          </Show>
          <Show when={seconds() !== undefined}>
            <span class="sr-only">It is sent in {AUTO_SEND_SECONDS} seconds unless you cancel it.</span>
          </Show>
        </span>
      </header>
      <dl class="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1">
        <Fact name="Node">{`${nodeId} · ${nodeLabel}`}</Fact>
        <Fact name="Epic">{epicTitle}</Fact>
        <Fact name="Agent">{sessionName(session)}</Fact>
      </dl>
      <p
        data-testid="message-text"
        class="rounded-lg bg-muted/60 p-2.5 whitespace-pre-wrap [overflow-wrap:anywhere]"
      >
        {text}
      </p>
      <Show when={isPending()}>
        <Show when={sendsByItself() && needsClick}>
          {(reason) => <p class="text-xs text-muted-foreground">{reason()} So it waits for your click.</p>}
        </Show>
        <div class="flex flex-wrap items-center gap-2">
          <Button loading={isBusy()} disabled={!isCurrent()} onClick={(event) => void decide(event, "confirm")}>
            {seconds() === undefined ? "Send" : "Send now"}
          </Button>
          <Button variant="outline" disabled={isBusy() || !isCurrent()} onClick={(event) => void change(event)}>
            Edit
          </Button>
          <Button
            variant="outline"
            disabled={isBusy() || !isCurrent()}
            onClick={(event) => void decide(event, "dismiss")}
          >
            Cancel
          </Button>
          <Show when={seconds()}>
            {(left) => (
              <span role="timer" class="text-xs font-medium text-warning tabular-nums">
                Sends in {left()} s
              </span>
            )}
          </Show>
        </div>
      </Show>
      <Show when={view().state === "queued"}>
        <p class="text-muted-foreground">The agent gets it as soon as it is free.</p>
      </Show>
      <Show when={view().state === "expired"}>
        <p class="text-muted-foreground">A message waits for 10 minutes. Ask for it again.</p>
      </Show>
      <Show when={view().error}>{(error) => <Problem>{error()}</Problem>}</Show>
      <Show when={isUnknown()}>
        <Problem>Kaiba no longer knows this message. Ask for it again.</Problem>
      </Show>
      <Show when={problem()?.error !== view().error && !isUnknown() && problem()?.error}>
        {(error) => (
          <div class="space-y-2">
            <Problem>{error()}</Problem>
            <Show when={!isCurrent()}>
              <Button variant="outline" size="sm" onClick={card.lookAgain}>
                Check again
              </Button>
            </Show>
          </div>
        )}
      </Show>
      <Show when={!isPending()}>
        <AppLink
          href={address}
          onClick={() => props.onOpen()}
          class="inline-flex min-h-6 items-center font-medium text-primary underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none max-md:min-h-11"
        >
          Open the chat of this node
        </AppLink>
      </Show>
    </section>
  );
}

/**
 * Sends a message that has just arrived after a few seconds, for somebody who uses no hands. It gives up for
 * good when nobody can see the card, and when the user says, types or sends anything meanwhile. Returns the
 * seconds that are left, or nothing while it does not run.
 */
function createAutoSend(options: {
  isAllowed: boolean;
  root: () => HTMLElement;
  isReady: () => boolean;
  send: () => void;
}) {
  const [countdown, setCountdown] = createSignal<Countdown>();
  const seconds = () => {
    const now = countdown();
    return now && Math.ceil(now.left / 1_000);
  };
  if (!options.isAllowed) return seconds;

  const { chat, draft, voice } = useAssistant();
  const [isOver, setOver] = createSignal(false);
  const [isSeen, setSeen] = createSignal(false);
  const stop = () => {
    setOver(true);
    setCountdown();
  };
  const isPageVisible = () => document.visibilityState === "visible";
  const onVisibility = () => isPageVisible() || stop();
  document.addEventListener("visibilitychange", onVisibility);
  // The list of the chat and a closed sidebar can hide the card, too.
  const observer = new IntersectionObserver((entries) => {
    const isIn = entries.at(-1)?.isIntersecting ?? false;
    if (!isIn && isSeen()) stop();
    setSeen(isIn);
  });
  onMount(() => observer.observe(options.root()));
  /** What does not begin at once is no answer to what the user has just said. */
  const giveUp = setTimeout(() => countdown() === undefined && stop(), 3_000);

  const isSpeaking = () =>
    ["starting", "recording", "speech", "writing"].includes(voice.activity(ASSISTANT)) || voice.interim().trim() !== "";
  const said = () => chat.messages().filter(({ role }) => role === "user").length;
  createEffect(on([draft, said, sendsByItself], stop, { defer: true }));
  createEffect(() => isSpeaking() && stop());
  // Who stops the answer does not want what it has prepared either.
  createEffect(() => chat.messages().at(-1)?.status === "aborted" && stop());

  const timer = setInterval(() => {
    if (isOver()) return clearInterval(timer);
    const before = countdown();
    if (!before) return;
    const next = options.isReady() && isPageVisible() && isSeen() ? tick(before, Date.now()) : "stopped";
    if (typeof next === "object") return void setCountdown(next);
    stop();
    if (next === "over") options.send();
  }, 200);
  createEffect(() => {
    if (!isOver() && countdown() === undefined && options.isReady() && isSeen() && isPageVisible()) {
      setCountdown(startCountdown(Date.now()));
    }
  });
  onCleanup(() => {
    stop();
    clearTimeout(giveUp);
    clearInterval(timer);
    observer.disconnect();
    document.removeEventListener("visibilitychange", onVisibility);
  });
  return seconds;
}

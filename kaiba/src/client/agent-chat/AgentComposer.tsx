import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@pelen/kit/ui";
import Lock from "lucide-solid/icons/lock";
import Square from "lucide-solid/icons/square";
import { createEffect, createMemo, createSignal, createUniqueId, For, on, onCleanup, Show, untrack } from "solid-js";
import { type AgentSession, MAX_MESSAGE_CHARS, type SessionDelivery, type SessionState } from "../../shared/sessions.ts";
import type { ThreadQuestion } from "../../shared/truth.ts";
import { useAssistant } from "../chat/ChatProvider.tsx";
import { Composer, ROUND } from "../chat/Composer.tsx";
import { checkAccess, writeAccess } from "../chat/write-access.ts";
import {
  accept,
  begin,
  canSend,
  composerOf,
  edit,
  insertSteering,
  insertWords,
  refuse,
  sendFailure,
  sendHint,
  settle,
} from "../inspector/composer-state.ts";
import { PROVIDER_LABELS } from "../inspector/session-model.ts";
import { ApiError } from "../lib/api.ts";
import { sessionApi } from "../lib/sessions.ts";
import { QuestionCard } from "./QuestionCard.tsx";
import { withAnswer } from "./questions.ts";
import { SteerMenu } from "./SteerMenu.tsx";

/** Talks to exactly one session. The draft lives outside, so it is still there after a change of node. */
export function AgentComposer(props: {
  session: AgentSession;
  /** Whether the user can see it. Nothing listens for a composer that is hidden. */
  isActive: boolean;
  /** Undefined until the stream has sent it. */
  state: SessionState | undefined;
  /** A session that only mentions the node gets nothing before the user says so. */
  needsConsent: boolean;
  question: ThreadQuestion | undefined;
  /** Why a turn was not stopped, or a message not taken back. */
  problem: string | undefined;
  onProblem: (problem: string | undefined) => void;
  onInterrupt: (deliveryId: string) => void;
  /** Kaiba has taken a message, which its next state has too. */
  onAccepted: (delivery: SessionDelivery) => void;
  /** Kaiba no longer knows the session. */
  onMissing: () => void;
  onEscape?: () => void;
  ref?: (field: HTMLTextAreaElement) => void;
}) {
  const hintId = createUniqueId();
  const countId = createUniqueId();
  const { voice, page, isCovering } = useAssistant();
  let field: HTMLTextAreaElement | undefined;
  let keepButton: HTMLButtonElement | undefined;
  /** The delivery that the open dialog is about. Another turn may run when the user confirms. */
  const [stopping, setStopping] = createSignal<string>();

  const { id, provider } = props.session;
  const composer = composerOf(id);
  const agent = PROVIDER_LABELS[provider];
  const deliveries = () => props.state?.deliveries ?? [];
  const support = () => props.state ?? props.session;
  const isTooLong = () => composer.state().draft.length > MAX_MESSAGE_CHARS;
  const isForbidden = () => writeAccess()?.can_write === false;
  const isOpen = () => !isForbidden() && !props.needsConsent && support().sendMode !== "unsupported";
  const isReady = () => isOpen() && canSend(composer.state());
  const facts = () => ({
    sendMode: support().sendMode,
    sendReason: support().sendReason,
    held: support().held,
    isSending: deliveries().some(({ status }) => status === "sending"),
    needsConsent: props.needsConsent,
  });
  const turn = () => props.state?.interrupt.deliveryId ?? undefined;
  const waiting = () => deliveries().filter((each) => each.status === "queued" && each.id !== stopping()).length;

  // Without a `send`, as only the user decides when an agent gets something.
  const target = `session:${id}`;
  const canSpeak = createMemo(() => props.isActive && !isForbidden() && !isCovering());
  createEffect(() => {
    if (!canSpeak()) return;
    const remove = voice.add({
      id: target,
      write: (words) => composer.update((s) => edit(s, insertWords(s.draft, words))),
    });
    // The shortcut is for the chat that the page is about, also before somebody has touched its field.
    if (untrack(page) === "node-chat") voice.prefer(target);
    onCleanup(() => {
      voice.leave(target);
      remove();
    });
  });
  void checkAccess();
  // Somebody who may not write gets no answer about the providers.
  createEffect(() => writeAccess()?.can_write && voice.prepare());
  createEffect(on(deliveries, (all) => composer.update((s) => settle(s, all))));

  const send = async () => {
    if (!isReady()) return;
    const text = composer.state().draft;
    props.onProblem(undefined);
    composer.update((s) => begin(s));
    try {
      const delivery = await sessionApi.send(id, text);
      props.onAccepted(delivery);
      // Its state can have arrived before this answer.
      composer.update((s) => settle(accept(s, delivery), deliveries()));
    } catch (error) {
      // An older delivery can have failed while this request ran.
      composer.update((s) => settle(refuse(s, sendFailure(error)), deliveries()));
      if (error instanceof ApiError && error.status === 404) props.onMissing();
    }
  };
  const write = (change: (draft: string) => string) => {
    composer.update((s) => edit(s, change(s.draft)));
    if (!field) return;
    field.focus({ preventScroll: true });
    field.setSelectionRange(field.value.length, field.value.length);
    field.scrollTop = field.scrollHeight;
  };

  return (
    <div class="agent-composer">
      <Show when={props.question} keyed>
        {(question) => (
          <QuestionCard
            id={`${id}/${question.id}`}
            question={question}
            canAnswer={isOpen()}
            onAnswer={(before, next) => write((draft) => withAnswer(draft, before, next))}
          />
        )}
      </Show>
      <div role="status">
        {/* Both, because the first one says why the draft is still there. */}
        <For each={[composer.state().error, props.problem].filter(Boolean)}>
          {(text) => <p class="agent-problem">{text}</p>}
        </For>
      </div>
      <Show
        when={!isForbidden()}
        fallback={
          <div class="agent-forbidden" data-testid="no-access">
            <Lock class="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <p class="min-w-0 flex-1">
              <span class="font-medium text-foreground">You can read this chat, but not write to the agent.</span>{" "}
              {writeAccess()?.reason}
            </p>
            <Button variant="outline" size="sm" class="shrink-0" onClick={() => void checkAccess()}>
              Check again
            </Button>
          </div>
        }
      >
        <Composer
          ref={(element) => {
            field = element;
            props.ref?.(element);
          }}
          value={composer.state().draft}
          onInput={(draft) => {
            props.onProblem(undefined);
            composer.update((s) => edit(s, draft));
          }}
          onSend={() => void send()}
          canSend={isReady()}
          label={`Message to ${agent}`}
          placeholder={`Message ${agent}`}
          sendLabel="Send"
          invalid={isTooLong()}
          describedBy={isTooLong() ? `${hintId} ${countId}` : hintId}
          target={target}
          listens="goes into your draft"
          onEscape={props.onEscape}
          start={
            <SteerMenu isDisabled={!isOpen()} onPick={(text) => write((draft) => insertSteering(draft, text))} />
          }
          hint={
            // What keeps the user from sending is in the line above the log.
            <span
              id={hintId}
              data-testid="session-hint"
              class={isOpen() ? undefined : "sr-only"}
              title={sendHint(facts())}
            >
              {sendHint(facts())}
            </span>
          }
          end={
            <Show when={turn()}>
              {(running) => (
                <button
                  type="button"
                  aria-label="Stop turn"
                  title="Stop turn"
                  onClick={() => setStopping(running())}
                  class={`${ROUND} spring-in text-destructive hover:bg-destructive/12`}
                >
                  <Square class="size-3.5 fill-current" aria-hidden="true" />
                </button>
              )}
            </Show>
          }
        />
        <Show when={isTooLong()}>
          <p id={countId} class="px-2 pt-1 text-xs font-medium text-destructive tabular-nums">
            {composer.state().draft.length.toLocaleString("en")} of {MAX_MESSAGE_CHARS.toLocaleString("en")} characters
          </p>
        </Show>
      </Show>

      <Dialog open={stopping() !== undefined} onOpenChange={(open) => !open && setStopping()}>
        <DialogContent hideCloseButton initialFocus={() => keepButton} class="max-w-md">
          <DialogHeader>
            <DialogTitle>Stop this turn?</DialogTitle>
            <DialogDescription as="div" class="space-y-2">
              <p>The agent ends what it is doing. Changes that it already made stay.</p>
              <Show when={waiting() > 0}>
                <p>
                  {waiting() === 1
                    ? "1 more message waits. Kaiba sends it right after this."
                    : `${waiting()} more messages wait. Kaiba sends the next one right after this.`}
                </p>
              </Show>
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button ref={keepButton} variant="outline" onClick={() => setStopping()}>
              Keep running
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                const running = stopping();
                setStopping();
                if (running !== undefined) props.onInterrupt(running);
              }}
            >
              Stop turn
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

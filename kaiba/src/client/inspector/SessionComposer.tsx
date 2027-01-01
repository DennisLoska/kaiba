import {
  Button,
  cn,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Textarea,
} from "@pelen/kit/ui";
import CircleCheck from "lucide-solid/icons/circle-check";
import CircleStop from "lucide-solid/icons/circle-stop";
import CircleX from "lucide-solid/icons/circle-x";
import Hourglass from "lucide-solid/icons/hourglass";
import LoaderCircle from "lucide-solid/icons/loader-circle";
import { createEffect, createSignal, createUniqueId, For, on, Show } from "solid-js";
import { Dynamic } from "solid-js/web";
import {
  type AgentSession,
  type DeliveryStatus,
  MAX_MESSAGE_CHARS,
  type SessionState,
} from "../../shared/sessions.ts";
import { ApiError } from "../lib/api.ts";
import { createReconciledList } from "../lib/live.tsx";
import { sessionApi } from "../lib/sessions.ts";
import {
  accept,
  begin,
  canSend,
  composerOf,
  type DeliveryRow,
  deliveryRows,
  discard,
  edit,
  insertSteering,
  putBack,
  refuse,
  sendFailure,
  sendHint,
  settle,
} from "./composer-state.ts";
import { ExternalLink } from "./ExternalLink.tsx";
import type { Icon } from "./looks.tsx";
import { createMediaQuery } from "./motion.ts";
import { PROVIDER_LABELS } from "./session-model.ts";

const STEERING = [
  {
    label: "Nudge",
    text: "Say in two sentences what you are doing and what blocks you. Then continue with the next step.",
  },
  {
    label: "Unblock",
    text: "You are unblocked. This is the decision you were waiting for:",
  },
  {
    label: "Pivot",
    text: "Change of plan. Drop the current approach and do this instead:",
  },
] as const;

const DELIVERY_LOOKS: Record<DeliveryStatus, { label: string; icon: Icon; tone: string }> = {
  queued: { label: "Waiting", icon: Hourglass, tone: "text-warning" },
  sending: {
    label: "Working on it",
    icon: LoaderCircle,
    tone: "text-info motion-safe:animate-spin",
  },
  delivered: { label: "Delivered", icon: CircleCheck, tone: "text-success" },
  failed: { label: "Failed", icon: CircleX, tone: "text-destructive" },
  stopped: { label: "Stopped", icon: CircleStop, tone: "text-muted-foreground" },
};

/** The kit has no style for a button that is blocked but keeps the focus. */
const BLOCKABLE = "aria-disabled:cursor-not-allowed aria-disabled:opacity-45";
const TOOL = `px-2 text-xs ${BLOCKABLE}`;

/** Talks to exactly one session. The draft lives outside, so it is still there after a change of node. */
export function SessionComposer(props: {
  session: AgentSession;
  /** Undefined until the stream has sent it. */
  state: SessionState | undefined;
  /** A session that only mentions the node gets nothing before the user says so. */
  needsConsent: boolean;
  onConsent: () => void;
  threadUrl: string | undefined;
  /** For a button that disappears on use. On the body, the next letters would move the canvas. */
  focusInspector: () => void;
  /** Kaiba no longer knows the session. */
  onMissing: () => void;
}) {
  const hintId = createUniqueId();
  const countId = createUniqueId();
  const stopReasonId = createUniqueId();
  const isCoarse = createMediaQuery("(pointer: coarse)");
  let field!: HTMLTextAreaElement;
  let keepButton: HTMLButtonElement | undefined;
  /** Why a turn was not stopped. */
  const [notice, setNotice] = createSignal<string>();
  /** The delivery that the open dialog is about. Another turn may run when the user confirms. */
  const [stopping, setStopping] = createSignal<string>();

  const composer = composerOf(props.session.id);
  const deliveries = () => props.state?.deliveries ?? [];
  const support = () => props.state ?? props.session;
  const isPosting = () => composer.state().posting !== null;
  const isTooLong = () => composer.state().draft.length > MAX_MESSAGE_CHARS;
  const isOpen = () => !props.needsConsent && support().sendMode !== "unsupported";
  const isReady = () => isOpen() && canSend(composer.state());
  const isSending = () => deliveries().some(({ status }) => status === "sending");
  const hint = () =>
    sendHint({
      sendMode: support().sendMode,
      sendReason: support().sendReason,
      held: support().held,
      isSending: isSending(),
      needsConsent: props.needsConsent,
    });
  /** Another program has the session, so its own page is the faster way to the agent. */
  const isHeld = () =>
    isOpen() && !isSending() && support().sendMode === "when-idle" && support().held === true;
  const rows = createReconciledList(() => deliveryRows(composer.state(), deliveries()), "id");
  const stopReason = () => {
    const interrupt = props.state?.interrupt;
    return interrupt?.deliveryId ? undefined : (interrupt?.reason ?? "No turn from Kaiba is running");
  };
  const waiting = () =>
    deliveries().filter(({ id, status }) => status === "queued" && id !== stopping()).length;

  createEffect(on(deliveries, (all) => composer.update((s) => settle(s, all))));

  const send = async () => {
    if (!isReady()) return;
    const { id } = props.session;
    const text = composer.state().draft;
    setNotice();
    composer.update(begin);
    try {
      const delivery = await sessionApi.send(id, text);
      // Its state can have arrived before this answer.
      composer.update((s) => settle(accept(s, delivery), deliveries()));
    } catch (error) {
      composer.update((s) => refuse(s, sendFailure(error)));
      if (error instanceof ApiError && error.status === 404) props.onMissing();
    }
  };
  /** Always asks the server, because the state here can be a second old. */
  const interrupt = async (deliveryId: string) => {
    setNotice();
    try {
      await sessionApi.interrupt(props.session.id, deliveryId);
    } catch (error) {
      setNotice(interruptFailure(error));
    }
  };
  const steer = (text: string) => {
    if (!isOpen() || isPosting()) return;
    composer.update((s) => edit(s, insertSteering(s.draft, text)));
    field.focus({ preventScroll: true });
    field.setSelectionRange(field.value.length, field.value.length);
    field.scrollTop = field.scrollHeight;
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.isComposing) {
      // The Escape that ends a composition must not close the inspector.
      if (event.key === "Escape") event.stopPropagation();
      return;
    }
    if (event.key === "Escape") {
      // The next one closes the inspector.
      event.preventDefault();
      props.focusInspector();
      return;
    }
    if (event.key !== "Enter" || event.shiftKey) return;
    if (isCoarse() && !event.ctrlKey && !event.metaKey) return;
    event.preventDefault();
    void send();
  };
  /** For the buttons that are gone after the click. */
  const andLeave = (action: () => void) => () => {
    props.focusInspector();
    action();
  };

  return (
    <>
      {/* Its own part of the panel, because it gives way when the panel is low. The field does not. */}
      <div
        role="status"
        class="session-deliveries pelen-scrollbar"
        data-filled={rows().length > 0 ? "" : undefined}
      >
        <Show when={rows().length > 0}>
          <ul class="space-y-1">
            <For each={rows()}>
              {(row) => (
                <Delivery
                  row={row}
                  onWithdraw={andLeave(() => void interrupt(row.id))}
                  onPutBack={andLeave(() => composer.update((s) => putBack(s, row.id)))}
                  onDiscard={andLeave(() => composer.update((s) => discard(s, row.id)))}
                />
              )}
            </For>
          </ul>
        </Show>
      </div>

      <div class="session-composer shrink-0 px-3 pt-2 pb-3">
        <div role="status">
          <Show when={composer.state().error ?? notice()}>
            {(text) => (
              <p class="mb-2 rounded-md border border-destructive/40 bg-destructive/5 px-2 py-1.5 text-xs text-destructive">
                {text()}
              </p>
            )}
          </Show>
        </div>

        <div class="mb-1.5 px-1 text-[11px] leading-4 text-muted-foreground">
          <span id={hintId} data-testid="session-hint">
            {hint()}
          </span>
          <Show when={props.needsConsent}>
            {" "}
            <Button
              variant="link"
              size="sm"
              class="h-auto p-0 text-[11px] underline max-md:text-xs"
              onClick={andLeave(props.onConsent)}
            >
              Use this agent
            </Button>
          </Show>
          <Show when={isHeld() && props.threadUrl}>
            {(url) => (
              <>
                {" "}
                <ExternalLink href={url()} class="align-bottom">
                  Open thread
                </ExternalLink>
              </>
            )}
          </Show>
          <Show when={isTooLong()}>
            <p id={countId} class="font-medium text-destructive tabular-nums">
              {composer.state().draft.length.toLocaleString("en")} of{" "}
              {MAX_MESSAGE_CHARS.toLocaleString("en")} characters
            </p>
          </Show>
        </div>

        <form
          class="session-box rounded-xl border border-input bg-background shadow-sm"
          onSubmit={(event) => {
            event.preventDefault();
            void send();
          }}
        >
          <Textarea
            ref={field}
            rows={2}
            value={composer.state().draft}
            // Not disabled, which would lose the focus.
            readOnly={isPosting()}
            aria-label={`Message to ${PROVIDER_LABELS[props.session.provider]}`}
            aria-describedby={isTooLong() ? `${hintId} ${countId}` : hintId}
            placeholder={`Message to ${PROVIDER_LABELS[props.session.provider]}`}
            invalid={isTooLong()}
            onInput={(event) => {
              setNotice();
              composer.update((s) => edit(s, event.currentTarget.value));
            }}
            onKeyDown={onKeyDown}
            class={cn(
              "session-field pelen-scrollbar min-h-0 resize-none rounded-b-none rounded-t-xl border-0 bg-transparent shadow-none focus-visible:ring-0 max-md:text-base",
              isPosting() && "opacity-60",
            )}
          />
          <div class="flex flex-wrap items-center gap-1 p-1.5 pt-0">
            <For each={STEERING}>
              {({ label, text }) => (
                <Button
                  variant="ghost"
                  size="sm"
                  class={TOOL}
                  title={text}
                  aria-disabled={!isOpen() || isPosting()}
                  aria-describedby={hintId}
                  onClick={() => steer(text)}
                >
                  {label}
                </Button>
              )}
            </For>
            <Button
              variant="ghost"
              size="sm"
              class={cn(TOOL, "ml-auto", stopReason() === undefined && "text-destructive")}
              title={stopReason()}
              aria-disabled={stopReason() !== undefined}
              aria-describedby={stopReasonId}
              onClick={() => {
                // A thumb cannot hover for the title.
                if (stopReason() !== undefined) setNotice(stopReason());
                else setStopping(props.state?.interrupt.deliveryId ?? undefined);
              }}
            >
              Stop turn
            </Button>
            <span id={stopReasonId} hidden>
              {stopReason()}
            </span>
            <Button
              type="submit"
              size="sm"
              class={cn("px-3 text-xs", BLOCKABLE)}
              aria-disabled={!isReady()}
              aria-busy={isPosting()}
              aria-describedby={isTooLong() ? countId : hintId}
            >
              Send
            </Button>
          </div>
        </form>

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
                  const id = stopping();
                  setStopping();
                  if (id !== undefined) void interrupt(id);
                }}
              >
                Stop turn
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>
    </>
  );
}

function Delivery(props: {
  row: DeliveryRow;
  onWithdraw: () => void;
  onPutBack: () => void;
  onDiscard: () => void;
}) {
  const look = () => DELIVERY_LOOKS[props.row.status];
  const firstLine = () => props.row.text?.trim().split("\n", 1)[0];
  return (
    <li
      data-testid="delivery"
      data-status={props.row.status}
      class="flex min-h-6 items-center gap-2 rounded-md bg-muted/50 py-0.5 pr-1 pl-2 text-xs leading-4"
    >
      <Dynamic
        component={look().icon}
        class={`size-3.5 shrink-0 ${look().tone}`}
        aria-hidden="true"
      />
      <p class="min-w-0 flex-1">
        <span
          class={cn(
            "[overflow-wrap:anywhere]",
            props.row.status === "failed" ? "line-clamp-3" : "line-clamp-1",
          )}
        >
          <span class="font-medium">
            {props.row.status === "failed" && props.row.error
              ? `Failed: ${props.row.error}`
              : look().label}
          </span>
          <Show when={firstLine()}>
            {(line) => <span class="text-muted-foreground"> · {line()}</span>}
          </Show>
        </span>
      </p>
      <Show when={props.row.status === "queued"}>
        <RowButton onClick={props.onWithdraw}>Withdraw</RowButton>
      </Show>
      <Show when={props.row.offered}>
        <RowButton onClick={props.onPutBack}>Put it back</RowButton>
        <RowButton onClick={props.onDiscard}>Discard</RowButton>
      </Show>
    </li>
  );
}

const RowButton = (props: { onClick: () => void; children: string }) => (
  <Button variant="ghost" size="sm" class="h-6 shrink-0 px-2 text-xs" onClick={props.onClick}>
    {props.children}
  </Button>
);

function interruptFailure(error: unknown): string {
  if (!(error instanceof ApiError)) return "No answer from Kaiba.";
  // A Kaiba that has restarted runs nothing that it started before.
  return error.status === 404 ? "This turn has already ended." : error.message;
}

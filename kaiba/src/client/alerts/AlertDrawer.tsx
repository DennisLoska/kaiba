import { Button, IconButton } from "@pelen/kit/ui";
import MessageCircleQuestion from "lucide-solid/icons/message-circle-question-mark";
import X from "lucide-solid/icons/x";
import { For, Show } from "solid-js";
import { Dynamic } from "solid-js/web";
import { SidePanel } from "../canvas/SidePanel.tsx";
import { SEVERITY_LOOKS } from "../inspector/looks.tsx";
import { ExternalLink } from "../inspector/ExternalLink.tsx";
import { createReconciledList } from "../lib/live.tsx";
import { AppLink } from "../lib/navigation.ts";
import { Moment, Quiet } from "../ui.tsx";
import type { Alert } from "./alerts.ts";

/** As high as a thumb on a phone. */
const LINK =
  "mt-1 items-center rounded-sm font-medium text-primary hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none max-md:mt-0 max-md:-mb-2 max-md:min-h-11";

/** Every alert, and the way to the node that it is about. */
export function AlertDrawer(props: {
  id: string;
  open: boolean;
  alerts: readonly Alert[];
  /** The event that a replay shows, `undefined` while live. */
  seq: number | undefined;
  /** The time of the server. */
  now: number;
  /** Since when nothing is known about the host. */
  staleSince: string | undefined;
  /** What a node is called, `undefined` when the page does not have it. */
  nameOf: (node: string) => string | undefined;
  onPick: (node: string, byKeyboard: boolean) => void;
  /** Opens the chat of a node, where its question is. */
  onAnswer: (node: string) => void;
  onDismiss: (alert: Alert) => void;
  onClose: () => void;
  ref: (element: HTMLElement) => void;
}) {
  let drawer: HTMLElement | undefined;
  // Copies, because the list changes its rows in place. That way a button keeps the focus.
  const rows = createReconciledList(() => props.alerts.map((alert) => ({ ...alert })), "id");
  const hostTime = () =>
    props.staleSince === undefined ? "Now" : `As of ${props.staleSince}`;
  const dismiss = (alert: Alert, index: number) => {
    props.onDismiss({ ...alert });
    const buttons = drawer?.querySelectorAll<HTMLElement>("[data-dismiss]") ?? [];
    (buttons[index] ?? buttons[index - 1] ?? drawer)?.focus();
  };
  return (
    <SidePanel
      ref={(element) => {
        drawer = element;
        props.ref(element);
      }}
      id={props.id}
      title="Alerts"
      count={props.alerts.length}
      closeLabel="Close the alerts"
      open={props.open}
      onClose={props.onClose}
    >
      <Show when={props.seq !== undefined}>
        <p class="px-4 pb-2 text-xs text-muted-foreground">
          Hazards of the epic as of event {props.seq}
        </p>
      </Show>
      <Show
        when={rows().length > 0}
        fallback={
          <div class="px-4 pt-1 pb-4">
            <Quiet>No alerts</Quiet>
          </div>
        }
      >
        <ul class="divide-y divide-border border-t border-border">
          <For each={rows()}>
            {(alert, index) => (
              <li data-alert={alert.id} class="flex items-start gap-2.5 py-2.5 pr-1.5 pl-4">
                <Dynamic
                  component={SEVERITY_LOOKS[alert.severity].icon}
                  class={`mt-0.5 size-4 shrink-0 ${SEVERITY_LOOKS[alert.severity].text}`}
                  aria-hidden="true"
                />
                <div class="min-w-0 flex-1 text-xs leading-4 text-muted-foreground [overflow-wrap:anywhere]">
                  <p class="line-clamp-3 text-sm leading-5 font-medium text-foreground">
                    {alert.title}
                  </p>
                  <p class="mt-0.5 line-clamp-2 tabular-nums">{alert.detail}</p>
                  <p class="mt-1">
                    <span class={`font-semibold ${SEVERITY_LOOKS[alert.severity].text}`}>
                      {SEVERITY_LOOKS[alert.severity].label}
                    </span>
                    {" · "}
                    <Show when={alert.source === "epic"} fallback={<>Host · {hostTime()}</>}>
                      Epic
                      <Show
                        when={props.seq === undefined && alert.ts}
                        fallback={<> · Event {props.seq}</>}
                      >
                        {(ts) => (
                          <>
                            {" · "}
                            <Moment ts={ts()} relativeTo={props.now} />
                          </>
                        )}
                      </Show>
                    </Show>
                  </p>
                  <Show when={alert.question !== undefined && alert.node !== undefined}>
                    <Button
                      size="sm"
                      class="press mt-2 mb-0.5 max-md:min-h-11"
                      aria-label={`Answer ${alert.title.replace(/ has a question$/, "")}`}
                      onClick={() => alert.node !== undefined && props.onAnswer(alert.node)}
                    >
                      <MessageCircleQuestion class="size-4" aria-hidden="true" />
                      Answer
                    </Button>
                  </Show>
                  <Show when={alert.question?.url}>
                    {(url) => (
                      <ExternalLink href={url()} class={LINK}>
                        Open its thread
                      </ExternalLink>
                    )}
                  </Show>
                  <Show when={alert.question === undefined && alert.node !== undefined && props.nameOf(alert.node)}>
                    {(name) => (
                      <button
                        type="button"
                        onClick={(event) =>
                          alert.node !== undefined && props.onPick(alert.node, event.detail === 0)
                        }
                        class={`flex max-w-full ${LINK}`}
                      >
                        <span class="truncate">Show {name()}</span>
                      </button>
                    )}
                  </Show>
                  <Show when={alert.path}>
                    {(path) => (
                      <AppLink href={path()} class={`inline-flex ${LINK}`}>
                        Show who waits
                      </AppLink>
                    )}
                  </Show>
                </div>
                <IconButton
                  label={`Dismiss: ${alert.title}`}
                  title="Dismiss"
                  data-dismiss=""
                  variant="ghost"
                  size="sm"
                  class="-mt-1.5 shrink-0"
                  onClick={() => dismiss(alert, index())}
                >
                  <X class="size-4" />
                </IconButton>
              </li>
            )}
          </For>
        </ul>
      </Show>
    </SidePanel>
  );
}

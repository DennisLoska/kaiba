import { IconButton } from "@pelen/kit/ui";
import ChevronLeft from "lucide-solid/icons/chevron-left";
import Maximize2 from "lucide-solid/icons/maximize-2";
import X from "lucide-solid/icons/x";
import { createEffect, on, onCleanup, onMount } from "solid-js";
import type { Hazard } from "../../shared/contracts.ts";
import type { NodeThread } from "../../shared/truth.ts";
import type { NodeWait } from "../../shared/waits.ts";
import { AgentChat } from "../agent-chat/AgentChat.tsx";
import { AppLink } from "../lib/navigation.ts";
import { nodeChatPath } from "../lib/route.ts";
import type { Timeline } from "../replay/timeline.ts";
import { createMediaQuery } from "./motion.ts";
import { createSuggestion, WaitSuggestion } from "./WaitSuggestion.tsx";

/** The chat with the agent of a node, in all of the panel. */
export function NodeChat(props: {
  epicId: string;
  nodeId: string;
  /** What the node is called on the way back to it. */
  name: string;
  timeline: Timeline;
  /** The hazards now, also during a replay. */
  hazards: readonly Hazard[];
  thread: NodeThread | null;
  wait: NodeWait | undefined;
  /** Whether the user can see it. */
  isActive: boolean;
  /** Whether the page shows an earlier moment. */
  isReplay: boolean;
  onReload: () => void;
  onBack: () => void;
  onClose: () => void;
}) {
  let root!: HTMLDivElement;
  let field: HTMLTextAreaElement | undefined;
  let isEscape = false;
  const suggestion = createSuggestion();
  // The keyboard of a phone would hide the log.
  const isCoarse = createMediaQuery("(pointer: coarse)");

  /** The chat was opened, and its field is not there yet. */
  let isStarting = true;

  /** Who opens a chat wants to write, or to answer what the agent asks. Who is busy elsewhere by now does not. */
  const start = () => {
    if (!props.isActive) return;
    const at = document.activeElement;
    const isHere = !at || at === document.body || root.closest(".inspector")?.contains(at);
    if (!isHere && (!isStarting || at.matches("input, textarea, select, [contenteditable]"))) return;
    const option = root.querySelector<HTMLElement>('.agent-option:not([aria-disabled="true"])');
    if (option) option.focus({ preventScroll: true });
    else if (!isCoarse() && field?.isConnected) field.focus({ preventScroll: true });
    if (field?.isConnected) isStarting = false;
  };
  createEffect(
    on(
      () => props.isActive,
      (isActive) => {
        isStarting = isActive;
        // Who opens it moves the focus to the panel first.
        queueMicrotask(start);
      },
      { defer: true },
    ),
  );
  onMount(() => {
    // The field tells only that it was left, and not whether by this key.
    const mark = (event: KeyboardEvent) => {
      isEscape = event.key === "Escape";
      // Microtasks already run between two listeners of one event, so this waits for a task.
      setTimeout(() => (isEscape = false));
    };
    // Who goes on elsewhere before the field is there does not want to write any more.
    const moveOn = (event: FocusEvent) => {
      if (!root.closest(".inspector")?.contains(event.target as Node)) isStarting = false;
    };
    root.addEventListener("keydown", mark, { capture: true });
    document.addEventListener("focusin", moveOn);
    onCleanup(() => {
      root.removeEventListener("keydown", mark, { capture: true });
      document.removeEventListener("focusin", moveOn);
    });
  });

  return (
    <div ref={root} class="flex min-h-0 flex-1 flex-col">
      <AgentChat
        epicId={props.epicId}
        nodeId={props.nodeId}
        timeline={props.timeline}
        hazards={props.hazards}
        thread={props.thread}
        variant="panel"
        isActive={props.isActive}
        isReplay={props.isReplay}
        start={
          <button
            type="button"
            onClick={() => props.onBack()}
            aria-label={`Back to ${props.name}`}
            title="Back to the overview"
            class="node-back press"
          >
            <ChevronLeft class="size-4.5 shrink-0" aria-hidden="true" />
            <span class="max-w-24 truncate">{props.name}</span>
          </button>
        }
        end={
          <>
            <AppLink
              href={nodeChatPath(props.epicId, props.nodeId)}
              aria-label="Open the chat as a page"
              title="Open as a page"
              class="press inline-flex size-9 shrink-0 items-center justify-center rounded-lg text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring max-md:size-11"
            >
              <Maximize2 class="size-4" aria-hidden="true" />
            </AppLink>
            <IconButton label="Close the panel" variant="ghost" size="sm" class="max-md:size-11" onClick={() => props.onClose()}>
              <X class="size-4" />
            </IconButton>
          </>
        }
        // Where the question is, or where the message of the wait can go.
        prefer={
          props.thread?.state === "asking"
            ? ({ matchType }) => matchType === "thread"
            : props.wait?.offer
              ? ({ id }) => props.wait?.offer?.targets.some(({ sessionId }) => sessionId === id) ?? false
              : undefined
        }
        aboveField={(session) => (
          <WaitSuggestion
            epicId={props.epicId}
            nodeId={props.nodeId}
            wait={props.wait}
            session={session()}
            state={suggestion}
            onReload={props.onReload}
            onEdit={() => field?.focus({ preventScroll: true })}
          />
        )}
        onLeave={() => {
          if (isEscape) props.onBack();
          else root.closest<HTMLElement>(".inspector")?.focus({ preventScroll: true });
        }}
        ref={(element) => {
          field = element;
          // After it is in the page.
          queueMicrotask(start);
        }}
      />
    </div>
  );
}

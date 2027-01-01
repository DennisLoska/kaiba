import { IconButton, IconPlus, IconX, Sidebar, usePelenUi } from "@pelen/kit/ui";
import { createEffect, type JSX, onCleanup, Show } from "solid-js";
import { isBehindModal } from "../canvas/keys.ts";

/**
 * The `ChatSidebar` of the kit, apart from Escape. That one takes every Escape of the page, whatever has
 * the focus, and before the page or a dialog sees it. Its `Sidebar` can leave that to this component.
 */
export function ChatFrame(props: {
  isOpen: boolean;
  /** Whether the chat is above the page and not next to it. */
  isCovering: boolean;
  onClose: () => void;
  onNewChat?: () => void;
  children: JSX.Element;
}) {
  const ui = usePelenUi();
  const t = () => ui.messages().chat;
  let content: HTMLDivElement | undefined;

  const takesEscape = (focus: Element) => {
    if (focus.closest(".chat-sidebar")) return true;
    // Next to the page, the chat is no layer of it that an Escape could leave.
    return props.isCovering && !isBehindModal(content) && !focus.closest('dialog, [role="dialog"]');
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
    if (!takesEscape(event.target as Element)) return;
    // The inspector listens on the window, so it sees this later and stays open.
    event.preventDefault();
    props.onClose();
  };
  createEffect(() => {
    if (!props.isOpen) return;
    document.addEventListener("keydown", onKeyDown);
    onCleanup(() => document.removeEventListener("keydown", onKeyDown));
  });

  return (
    <Sidebar
      open={props.isOpen}
      onClose={props.onClose}
      closeOnEscape={false}
      autoFocus
      side="right"
      mode={props.isCovering ? "overlay" : "push"}
      label={t().assistantTitle}
      resizeLabel={t().resizeAssistant}
      minWidth={340}
      maxWidth={760}
      defaultWidth={420}
      storageKey="kaiba:chat:width"
      // The kit moves the page and the chat button by these names.
      widthCssVar="--pelen-chat-width"
      insetCssVar="--pelen-chat-inset"
      resizingDataAttr="pelenChatResizing"
      class="chat-sidebar"
    >
      <div class="flex h-12 shrink-0 items-center gap-1 border-b border-border px-3">
        <h2 class="truncate text-sm font-semibold text-foreground">{t().assistantTitle}</h2>
        <div class="ml-auto flex items-center gap-1">
          <Show when={props.onNewChat}>
            <IconButton label={t().newChat} variant="ghost" onClick={() => props.onNewChat?.()}>
              <IconPlus />
            </IconButton>
          </Show>
          <IconButton label={t().closeAssistant} variant="ghost" onClick={() => props.onClose()}>
            <IconX />
          </IconButton>
        </div>
      </div>
      <div ref={content} class="flex min-h-0 flex-1 flex-col">
        {props.children}
      </div>
    </Sidebar>
  );
}

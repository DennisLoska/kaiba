import { IconButton, Sheet, SheetContent, SheetTitle } from "@pelen/kit/ui";
import Gauge from "lucide-solid/icons/gauge";
import { createSignal, onCleanup, Show } from "solid-js";
import { Portal } from "solid-js/web";
import { createMediaQuery } from "../inspector/motion.ts";
import { isWorldPanelOpen, setWorldPanelOpen, WorldPanel } from "../world-panel/index.tsx";

/** A sheet covers the chat, so it opens only for a click and nothing remembers it. */
const [hasSheet, setSheet] = createSignal(false);
let toggle: HTMLButtonElement | undefined;

/** Three columns need the room of a desktop. */
const WORLD_AS_SHEET = "(width < 72rem)";

/** Shows and hides the state of this computer next to the chat. */
export function WorldToggle() {
  const isSheet = createMediaQuery(WORLD_AS_SHEET);
  const isShown = () => (isSheet() ? hasSheet() : isWorldPanelOpen());
  return (
    <IconButton
      ref={toggle}
      label={isShown() ? "Hide the world panel" : "Show the world panel"}
      title="World panel"
      variant="ghost"
      aria-pressed={isShown()}
      class="rounded-lg text-muted-foreground aria-pressed:bg-accent aria-pressed:text-foreground"
      onClick={() => (isSheet() ? setSheet(true) : setWorldPanelOpen(!isWorldPanelOpen()))}
    >
      <Gauge class="size-4.5" aria-hidden="true" />
    </IconButton>
  );
}

/** The place of the panel: next to the chat, or a sheet where there is no room for that. */
export function WorldSlot() {
  const isSheet = createMediaQuery(WORLD_AS_SHEET);
  // A row leads to another page, and the way back is to the chat.
  onCleanup(() => setSheet(false));
  const close = () => {
    setWorldPanelOpen(false);
    toggle?.focus();
  };
  return (
    <Show
      when={isSheet()}
      fallback={
        <div class="chat-world" classList={{ hidden: !isWorldPanelOpen() }}>
          <WorldPanel open={isWorldPanelOpen()} onClose={close} class="w-full shadow-none" />
        </div>
      }
    >
      {/* A modal one would hide the list of rows from a screen reader, as that is next to it on the page. */}
      <Sheet open={hasSheet()} onOpenChange={setSheet} modal={false}>
        <Show when={hasSheet()}>
          <Portal>
            <div class="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs" />
          </Portal>
        </Show>
        <SheetContent side="right" hideCloseButton class="w-[min(20rem,88vw)] p-3">
          <SheetTitle class="sr-only">World</SheetTitle>
          <WorldPanel open onClose={() => setSheet(false)} class="max-h-full w-full shadow-none" />
        </SheetContent>
      </Sheet>
    </Show>
  );
}

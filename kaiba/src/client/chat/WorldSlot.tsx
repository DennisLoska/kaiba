import { Button, IconButton, Sheet, SheetContent, SheetTitle } from "@pelen/kit/ui";
import Gauge from "lucide-solid/icons/gauge";
import { createSignal, Show } from "solid-js";
import { browserStore } from "../canvas/storage.ts";
import { createMediaQuery } from "../inspector/motion.ts";
import { navigate } from "../lib/navigation.ts";
import { WORLD_PATH } from "../lib/route.ts";

const KEY = "kaiba:chat:world";
const store = browserStore();
const [isOpen, setOpen] = createSignal(readOpen());
/** A sheet covers the chat, so it opens only for a click and nothing remembers it. */
const [hasSheet, setSheet] = createSignal(false);

function readOpen(): boolean {
  try {
    return store?.getItem(KEY) === "open";
  } catch {
    return false;
  }
}
function remember(open: boolean): void {
  setOpen(open);
  try {
    store?.setItem(KEY, open ? "open" : "closed");
  } catch {
    // A full storage only costs the memory of this.
  }
}

/** Three columns need the room of a desktop. */
const WORLD_AS_SHEET = "(width < 72rem)";

/** Shows and hides the state of this computer next to the chat. */
export function WorldToggle() {
  const isSheet = createMediaQuery(WORLD_AS_SHEET);
  const isShown = () => (isSheet() ? hasSheet() : isOpen());
  return (
    <IconButton
      label={isShown() ? "Hide the world panel" : "Show the world panel"}
      title="World panel"
      variant="ghost"
      aria-pressed={isShown()}
      class="rounded-lg text-muted-foreground aria-pressed:bg-accent aria-pressed:text-foreground"
      onClick={() => (isSheet() ? setSheet(true) : remember(!isOpen()))}
    >
      <Gauge class="size-4.5" aria-hidden="true" />
    </IconButton>
  );
}

/** The place of the panel: next to the chat, or a sheet where there is no room for that. */
export function WorldSlot() {
  const isSheet = createMediaQuery(WORLD_AS_SHEET);
  return (
    <Show
      when={isSheet()}
      fallback={
        <Show when={isOpen()}>
          <aside class="chat-world" aria-label="World">
            <WorldContent onClose={() => remember(false)} />
          </aside>
        </Show>
      }
    >
      <Sheet open={hasSheet()} onOpenChange={setSheet}>
        <SheetContent side="right" hideCloseButton class="w-[min(20rem,88vw)] p-3">
          <SheetTitle class="sr-only">World</SheetTitle>
          <WorldContent onClose={() => setSheet(false)} />
        </SheetContent>
      </Sheet>
    </Show>
  );
}

function WorldContent(props: { onClose: () => void }) {
  return (
    <div class="rounded-xl border border-dashed border-border p-4 text-sm text-muted-foreground">
      <p>The state of this computer.</p>
      <Button variant="outline" size="sm" class="mt-3" onClick={() => (props.onClose(), navigate(WORLD_PATH))}>
        Open World
      </Button>
    </div>
  );
}

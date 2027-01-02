import { Dialog, DialogContent, DialogHeader, DialogTitle, IconButton, Kbd } from "@pelen/kit/ui";
import KeyboardIcon from "lucide-solid/icons/keyboard";
import { createSignal, For, onCleanup, onMount } from "solid-js";
import { isBehindModal } from "../canvas/keys.ts";
import { isTyping, shortcutOf } from "../lib/keys.ts";
import { focusEpics } from "./rows.ts";

const [isHelpOpen, setHelpOpen] = createSignal(false);
export const showShortcuts = (): void => void setHelpOpen(true);

/** Says that there are keys. Who has no keyboard does not see it. */
export function ShortcutsButton() {
  return (
    <IconButton
      label="Keyboard shortcuts"
      title="Keyboard shortcuts (?)"
      variant="ghost"
      class="shrink-0 text-muted-foreground pointer-coarse:hidden"
      onClick={showShortcuts}
    >
      <KeyboardIcon class="size-4" aria-hidden="true" />
    </IconButton>
  );
}

/** Each entry: what it does, and the ways to do it, each as keys that are pressed together or one after another. */
const GROUPS: readonly { title: string; rows: readonly [string, readonly (readonly string[])[]][] }[] = [
  {
    title: "Lists",
    rows: [
      ["Move down and up", [["j"], ["k"]]],
      ["The same", [["Ctrl", "N"], ["Ctrl", "P"]]],
      ["Collapse and expand", [["h"], ["l"]]],
      ["Open", [["Enter"]]],
      ["First and last", [["g", "g"], ["G"]]],
      ["Half a page", [["Ctrl", "D"], ["Ctrl", "U"]]],
    ],
  },
  {
    title: "Anywhere",
    rows: [
      ["Go to the epics", [["e"]]],
      ["Full screen", [["f"]]],
      ["Leave the message field", [["Esc"]]],
      ["This list", [["?"]]],
    ],
  },
];

function goToEpics(): boolean {
  if (focusEpics()) return true;
  // A narrow window has the list in a sheet, which takes the focus as it opens.
  const open = document.querySelector<HTMLElement>("[data-epics-open]");
  if (open) {
    open.click();
    return true;
  }
  const expand = document.querySelector<HTMLElement>(".epic-sidebar [data-epics-toggle]");
  expand?.click();
  // After the sidebar has given the focus to its new button.
  if (expand) setTimeout(focusEpics);
  return expand !== null;
}

function toggleFullscreen(): void {
  const done = document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen?.();
  // A browser can refuse, and nothing depends on it.
  done?.catch(() => {});
}

/** The keys that work on every page, and the dialog that lists all of them. */
export function GlobalKeys() {
  const onKeyDown = (event: KeyboardEvent) => {
    // The key that opens the list closes it, also while the focus is not yet inside the dialog.
    if (isHelpOpen() && event.key === "?") {
      event.preventDefault();
      return void setHelpOpen(false);
    }
    if (event.defaultPrevented || event.isComposing || isTyping(event.target)) return;
    if (isBehindModal(document.querySelector("main") ?? undefined)) return;
    const shortcut = shortcutOf(event);
    if (!shortcut || (shortcut === "sidebar" && !goToEpics())) return;
    event.preventDefault();
    if (shortcut === "help") showShortcuts();
    else if (shortcut === "fullscreen") toggleFullscreen();
  };
  onMount(() => {
    window.addEventListener("keydown", onKeyDown);
    onCleanup(() => window.removeEventListener("keydown", onKeyDown));
  });

  return (
    <Dialog open={isHelpOpen()} onOpenChange={setHelpOpen}>
      <DialogContent
        class="max-w-md"
        // The list is to read, so no button lights up as it opens.
        initialFocus={() => null}
      >
        <DialogHeader class="mb-4">
          <DialogTitle>Keyboard shortcuts</DialogTitle>
        </DialogHeader>
        <div class="space-y-5">
          <For each={GROUPS}>
            {(group) => (
              <section aria-label={group.title}>
                <h3 class="mb-1 text-xs font-semibold text-muted-foreground">{group.title}</h3>
                <dl class="divide-y divide-border/60">
                  <For each={group.rows}>
                    {([what, ways]) => (
                      <div class="flex min-h-9 items-center justify-between gap-4 py-1">
                        <dt class="text-sm">{what}</dt>
                        <dd class="flex shrink-0 items-center gap-2.5">
                          <For each={ways}>
                            {(keys) => (
                              <span class="inline-flex items-center gap-1">
                                <For each={keys}>{(key) => <Kbd class="min-w-6 justify-center text-center">{key}</Kbd>}</For>
                              </span>
                            )}
                          </For>
                        </dd>
                      </div>
                    )}
                  </For>
                </dl>
              </section>
            )}
          </For>
        </div>
      </DialogContent>
    </Dialog>
  );
}

import { cn } from "@pelen/kit/ui";
import ChevronRight from "lucide-solid/icons/chevron-right";
import { createSignal, createUniqueId, type JSX, type ParentProps, Show } from "solid-js";
import { isRecord } from "../lib/util.ts";

export type FoldName = "details" | "hazards" | "events";

const KEY = "kaiba:node-panel:open";

function read(): Partial<Record<FoldName, boolean>> {
  try {
    const saved: unknown = JSON.parse(window.sessionStorage.getItem(KEY) ?? "{}");
    return isRecord(saved) ? { details: saved.details === true, hazards: saved.hazards === true, events: saved.events === true } : {};
  } catch {
    // Storage that cannot be read, or somebody else's data.
    return {};
  }
}

/** Which parts are open, for every node and until the tab is closed. */
const [open, setOpen] = createSignal(read());

export const isFoldOpen = (name: FoldName) => open()[name] === true;
export function setFold(name: FoldName, isOpen: boolean): void {
  const next = setOpen((before) => ({ ...before, [name]: isOpen }));
  try {
    window.sessionStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // It only costs the memory of this.
  }
}

/** A part of the overview that only shows its title until somebody wants it. */
export function Fold(
  props: ParentProps<{
    name: FoldName;
    title: string;
    count?: number;
    open: boolean;
    onToggle: (open: boolean) => void;
    /** At the right of the title, such as how many are open. */
    aside?: JSX.Element;
  }>,
) {
  const bodyId = createUniqueId();
  const isOpen = () => props.open;
  return (
    <section class="node-fold" data-fold={props.name}>
      <h3>
        <button
          type="button"
          aria-expanded={isOpen()}
          aria-controls={isOpen() ? bodyId : undefined}
          onClick={() => props.onToggle(!isOpen())}
          class="press flex min-h-9 w-full items-center gap-2 rounded-lg px-2 text-left text-sm font-medium hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none max-md:min-h-11"
        >
          <ChevronRight
            class={cn(
              "size-4 shrink-0 text-muted-foreground motion-safe:transition-transform motion-safe:duration-150",
              isOpen() && "rotate-90",
            )}
            aria-hidden="true"
          />
          {props.title}
          <Show when={props.count !== undefined}>
            <span class="text-xs font-normal text-muted-foreground tabular-nums">{props.count}</span>
          </Show>
          <span class="ml-auto">{props.aside}</span>
        </button>
      </h3>
      <Show when={isOpen()}>
        <div id={bodyId} class="node-fold-body">
          {props.children}
        </div>
      </Show>
    </section>
  );
}

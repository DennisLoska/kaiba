import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@pelen/kit/ui";
import Plus from "lucide-solid/icons/plus";
import { createSignal, For } from "solid-js";
import { ROUND_GHOST } from "../chat/Composer.tsx";

const STEERING = [
  {
    label: "Nudge",
    help: "Ask what it does and what blocks it",
    text: "Say in two sentences what you are doing and what blocks you. Then continue with the next step.",
  },
  {
    label: "Unblock",
    help: "Give it the decision it waits for",
    text: "You are unblocked. This is the decision you were waiting for:",
  },
  {
    label: "Pivot",
    help: "Change what it works on",
    text: "Change of plan. Drop the current approach and do this instead:",
  },
] as const;

/** Beginnings of messages that are often needed. They only write into the field. */
export function SteerMenu(props: { isDisabled: boolean; onPick: (text: string) => void }) {
  const [isOpen, setOpen] = createSignal(false);
  let picked: string | undefined;
  return (
    <DropdownMenu
      open={isOpen()}
      onOpenChange={(open) => setOpen(open && !props.isDisabled)}
      placement="top-start"
      gutter={8}
    >
      <DropdownMenuTrigger
        type="button"
        aria-label="Start a message"
        title="Nudge, unblock or pivot"
        aria-disabled={props.isDisabled}
        class={ROUND_GHOST}
      >
        <Plus
          class={`size-4.5 motion-safe:transition-transform ${isOpen() ? "rotate-45" : ""}`}
          aria-hidden="true"
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        class="w-64 rounded-xl p-1.5"
        onCloseAutoFocus={(event) => {
          const text = picked;
          if (text === undefined) return;
          picked = undefined;
          event.preventDefault();
          // The user goes on writing where the text ends. The menu gives the focus to its button first.
          queueMicrotask(() => props.onPick(text));
        }}
      >
        <For each={STEERING}>
          {({ label, help, text }) => (
            <DropdownMenuItem class="rounded-lg px-2.5 py-2" onSelect={() => (picked = text)}>
              <span class="block font-medium">{label}</span>
              <span class="block text-xs text-muted-foreground">{help}</span>
            </DropdownMenuItem>
          )}
        </For>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

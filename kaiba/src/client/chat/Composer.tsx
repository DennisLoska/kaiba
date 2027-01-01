import { cn } from "@pelen/kit/ui";
import ArrowUp from "lucide-solid/icons/arrow-up";
import Square from "lucide-solid/icons/square";
import { createEffect, type JSX, on, Show } from "solid-js";
import { createMediaQuery } from "../inspector/motion.ts";
import { useAssistant } from "./ChatProvider.tsx";
import { VoiceBar, VoiceButtons } from "./VoiceControls.tsx";
import "./composer.css";

/** A round button of the composer. A thumb gets more of it. */
export const ROUND =
  "press inline-flex size-9 shrink-0 items-center justify-center rounded-full outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring aria-disabled:cursor-not-allowed aria-disabled:opacity-40 max-md:size-11";
export const ROUND_GHOST = `${ROUND} text-muted-foreground hover:bg-accent hover:text-foreground`;

/** The field that every chat of Kaiba has: text or speech in, and a button that sends it. */
export function Composer(props: {
  value: string;
  onInput: (value: string) => void;
  onSend: () => void;
  canSend: boolean;
  label: string;
  placeholder: string;
  sendLabel: string;
  /** Whether nobody can type. */
  disabled?: boolean;
  invalid?: boolean;
  describedBy?: string;
  /** With it, the button stops an answer instead. */
  onStop?: () => void;
  /** Its ID for `Voice`, which knows where spoken words go. */
  target: string;
  /** What listening does with the words. */
  listens: string;
  /** At the left of the buttons, such as a menu. */
  start?: JSX.Element;
  /** One line between them. */
  hint?: JSX.Element;
  /** Just before the button that sends. */
  end?: JSX.Element;
  onEscape?: () => void;
  ref?: (field: HTMLTextAreaElement) => void;
}) {
  const { voice } = useAssistant();
  const isCoarse = createMediaQuery("(pointer: coarse)");
  let field!: HTMLTextAreaElement;

  // Words and answers are added at the end, which has to be in sight.
  createEffect(
    on(
      () => props.value,
      () => {
        if (document.activeElement !== field) field.scrollTop = field.scrollHeight;
      },
      { defer: true },
    ),
  );

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.isComposing) {
      // The Escape that ends a composition must not close what is around the field.
      if (event.key === "Escape") event.stopPropagation();
      return;
    }
    if (event.key === "Escape") {
      if (props.onStop) event.preventDefault();
      else if (props.onEscape) event.preventDefault();
      (props.onStop ?? props.onEscape)?.();
      return;
    }
    if (event.key !== "Enter" || event.shiftKey) return;
    // The keyboard of a phone has no other way to a new line.
    if (isCoarse() && !event.ctrlKey && !event.metaKey) return;
    event.preventDefault();
    if (props.canSend) props.onSend();
  };

  return (
    <form
      class="composer"
      data-voice={voice.activity(props.target)}
      data-disabled={props.disabled ? "" : undefined}
      onSubmit={(event) => {
        event.preventDefault();
        if (props.canSend) props.onSend();
      }}
      // A click next to the words is meant for the field.
      onPointerDown={(event) => {
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        field.focus();
      }}
    >
      <VoiceBar target={props.target} listens={props.listens} />
      <textarea
        ref={(element) => {
          field = element;
          props.ref?.(element);
        }}
        rows={1}
        value={props.value}
        disabled={props.disabled}
        aria-label={props.label}
        aria-describedby={props.describedBy}
        aria-invalid={props.invalid ? "true" : undefined}
        placeholder={props.placeholder}
        class="composer-field pelen-scrollbar"
        // Not on a focus that the page sets itself, as that is no wish of the user.
        onPointerDown={() => voice.use(props.target)}
        onInput={(event) => {
          voice.use(props.target);
          props.onInput(event.currentTarget.value);
        }}
        onFocus={() => voice.prefer(props.target)}
        onKeyDown={onKeyDown}
      />
      <div class="composer-bar">
        {props.start}
        <div class="min-w-0 flex-1 truncate px-1 text-xs text-muted-foreground">{props.hint}</div>
        <Show when={!props.disabled}>
          <VoiceButtons target={props.target} />
        </Show>
        {props.end}
        <Show
          when={props.onStop}
          fallback={
            <button
              type="submit"
              aria-label={props.sendLabel}
              title={props.sendLabel}
              aria-disabled={!props.canSend}
              class={cn(
                ROUND,
                "composer-send bg-primary text-primary-foreground hover:bg-primary/90",
              )}
            >
              <ArrowUp class="size-4.5" aria-hidden="true" />
            </button>
          }
        >
          {(stop) => (
            <button
              type="button"
              aria-label="Stop generating"
              title="Stop generating"
              onClick={() => stop()()}
              class={cn(ROUND, "bg-primary text-primary-foreground hover:bg-primary/90")}
            >
              <Square class="size-3.5 fill-current" aria-hidden="true" />
            </button>
          )}
        </Show>
      </div>
    </form>
  );
}

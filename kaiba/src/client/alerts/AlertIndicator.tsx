import { Button, cn, IconAlert } from "@pelen/kit/ui";
import Bell from "lucide-solid/icons/bell";
import { Show } from "solid-js";
import { Dynamic } from "solid-js/web";
import { SEVERITY_LOOKS } from "../inspector/looks.tsx";
import type { Alert } from "./alerts.ts";
import "./alerts.css";
import type { News } from "./use-alerts.ts";

/** Says that there are alerts, and opens them. Nothing opens by itself. */
export function AlertIndicator(props: {
  /** The most severe first. */
  alerts: readonly Alert[];
  message: News | undefined;
  /** The id of the drawer. */
  controls: string;
  open: boolean;
  onToggle: () => void;
  ref: (element: HTMLButtonElement) => void;
}) {
  const worst = () => props.alerts[0]?.severity;
  const isBad = () => worst() === "error" || worst() === "critical";
  const label = () => {
    const severity = worst();
    if (!severity) return "No alerts";
    const word = SEVERITY_LOOKS[severity].label.toLowerCase();
    return props.alerts.length === 1
      ? `Alerts: 1, ${word}`
      : `Alerts: ${props.alerts.length}, highest ${word}`;
  };
  return (
    <>
      <Button
        ref={(element) => props.ref(element)}
        variant="outline"
        class={cn(
          "alert-indicator press relative bg-popover px-3 shadow-md",
          worst() && (isBad() ? "border-destructive/60" : "border-warning/60"),
        )}
        data-ring={worst() && !props.open ? "" : undefined}
        aria-label={label()}
        aria-expanded={props.open}
        aria-controls={props.controls}
        onClick={props.onToggle}
      >
        <Show when={worst()} fallback={<Bell class="size-4" aria-hidden="true" />}>
          {(severity) => (
            <Dynamic
              component={severity() === "warn" ? IconAlert : SEVERITY_LOOKS[severity()].icon}
              class={cn("size-4", SEVERITY_LOOKS[severity()].text)}
              aria-hidden="true"
            />
          )}
        </Show>
        Alerts
        <Show when={props.alerts.length > 0}>
          <span
            class={cn(
              "rounded-full px-1.5 text-[11px] leading-4 font-semibold tabular-nums",
              isBad()
                ? "bg-destructive text-destructive-foreground"
                : "bg-warning text-warning-foreground",
            )}
          >
            {props.alerts.length}
          </span>
        </Show>
      </Button>
      <span role="status" aria-live="polite" class="sr-only" data-testid="alert-news">
        {/* Keyed, so the same words again are a new element, which a screen reader reads out. */}
        <Show when={props.message} keyed>
          {({ text }) => <span>{text}</span>}
        </Show>
      </span>
    </>
  );
}

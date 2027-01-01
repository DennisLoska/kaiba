import { cn } from "@pelen/kit/ui";
import { createMemo, type JSX, type ParentProps, Show } from "solid-js";
import { Moment, Sha } from "../ui.tsx";

/** A row of a list of facts. A fact that is not known has no row. Give it text: its content is only
 * made again when the value differs, so a link keeps the focus while the epic changes. */
export function Fact<T extends {}>(props: {
  name: string;
  value: T | undefined;
  kind?: "mono" | "sha" | "time";
  children?: (value: T) => JSX.Element;
}) {
  const value = createMemo(() => props.value);
  const render = (v: T) =>
    props.children
      ? props.children(v)
      : props.kind === "sha"
        ? <Sha sha={String(v)} />
        : props.kind === "time"
          ? <Moment ts={String(v)} class="tabular-nums" />
          : String(v);
  return (
    <Show when={value() !== undefined}>
      <dt class="min-w-0 text-muted-foreground">{props.name}</dt>
      <dd class={cn("min-w-0", props.kind === "mono" && "font-mono text-xs leading-5")}>
        {render(value() as T)}
      </dd>
    </Show>
  );
}

export const Chip = (props: ParentProps) => (
  <span class="inline-flex shrink-0 items-center rounded-full border border-border px-2 py-0.5 text-[11px] leading-4 text-muted-foreground">
    {props.children}
  </span>
);

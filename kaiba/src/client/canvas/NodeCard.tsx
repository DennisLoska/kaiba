import { cn } from "@pelen/kit/ui";
import Bot from "lucide-solid/icons/bot";
import Flame from "lucide-solid/icons/flame";
import GitPullRequest from "lucide-solid/icons/git-pull-request";
import Scale from "lucide-solid/icons/scale";
import { createMemo, Show } from "solid-js";
import { Dynamic } from "solid-js/web";
import type { EpicNode } from "../../shared/contracts.ts";
import type { NodeWait } from "../../shared/waits.ts";
import { STATUS_LOOKS, StatusBadge, TYPE_LOOKS, WAIT_LOOKS } from "../inspector/looks.tsx";
import { issueNumber } from "../lib/nodes.ts";
import { elapsedSince, type NameOf, waitInWords } from "../lib/waits.ts";
import type { Point, Size } from "./camera.ts";
import type { Orientation } from "./layout.ts";

export interface NodeCardProps {
  id: string;
  node: EpicNode;
  at: Point;
  size: Size;
  orientation: Orientation;
  selected: boolean;
  /** The event that the replay shows is about this node. */
  current: boolean;
  /** A filter leaves it out. */
  faded: boolean;
  held: boolean;
  /** How many hazards of it are open. */
  openHazards: number;
  wait: NodeWait | undefined;
  /** The time of the server. Only a card that waits reads it. */
  now: number;
  nameOf: NameOf;
}

/** The stage handles the pointer, so a card only has to look right and to be a button. */
export function NodeCard(props: NodeCardProps) {
  const status = () => STATUS_LOOKS[props.node.status];
  const type = () => TYPE_LOOKS[props.node.type];
  const name = () => issueNumber(props.id, props.node) ?? type().label;

  const hazards = () =>
    props.openHazards === 1 ? "1 open hazard" : `${props.openHazards} open hazards`;

  // Memos, as the clock ticks every second and these words change once a minute.
  const waits = createMemo(() => props.wait && waitInWords(props.wait, props.now, props.nameOf));
  const elapsed = createMemo(() => props.wait && elapsedSince(props.wait.since, props.now));
  const label = () =>
    [
      props.node.label,
      type().label,
      status().label,
      waits(),
      props.openHazards > 0 && hazards(),
    ]
      .filter(Boolean)
      .join(", ");

  return (
    <button
      type="button"
      data-node={props.id}
      data-status={props.node.status}
      data-current={props.current ? "" : undefined}
      data-wait={props.wait?.level}
      data-working={props.wait && props.wait.agents > 0 ? "" : undefined}
      data-held={props.held ? "" : undefined}
      aria-expanded={props.selected}
      aria-label={label()}
      tabindex={props.faded ? -1 : 0}
      class={cn("node-card", props.selected && "is-selected", props.faded && "is-faded")}
      style={{
        width: `${props.size.width}px`,
        height: `${props.size.height}px`,
        transform: `translate(${props.at.x}px, ${props.at.y}px)`,
      }}
    >
      <span class={cn("node-face", props.orientation === "vertical" && "is-compact")}>
        <span class={`node-icon border ${status().tint}`}>
          <Dynamic
            component={status().icon}
            class={cn("node-glyph", props.node.status === "running" && "node-spin")}
            aria-hidden="true"
          />
        </span>
        <span class="node-kind">
          <Dynamic component={type().icon} class="size-3 shrink-0" aria-hidden="true" />
          <span class="truncate">
            {name()}
            <Show when={props.node.type === "issue" && props.node.repo}>
              {(repo) => <span class="font-normal"> {repo().split("/")[1]}</span>}
            </Show>
          </span>
        </span>
        <span class="node-text">
          <span class={cn("node-label", props.node.status === "skipped" && "line-through")}>
            {props.node.label}
          </span>
          <Show when={props.node.activity}>
            <span class="node-activity">{props.node.activity}</span>
          </Show>
        </span>
        <span class="node-facts">
          <StatusBadge status={props.node.status} />
          <Show when={props.node.pr}>
            {(pr) => (
              <span class="node-chip">
                <GitPullRequest class="size-3" aria-hidden="true" />
                {pr().number}
              </span>
            )}
          </Show>
          <Show when={props.node.council}>
            {(council) => (
              <span class="node-chip">
                <Scale class="size-3" aria-hidden="true" />
                {council().verdict ?? `Round ${council().round}`}
              </span>
            )}
          </Show>
        </span>
      </span>
      <span class="node-badges">
        <Show when={props.wait}>
          {(wait) => (
            <span class="node-badge node-wait spring-in" data-level={wait().level} title={sentence(waits())}>
              <Dynamic component={WAIT_LOOKS[wait().level].icon} class="size-3.5" aria-hidden="true" />
              {elapsed()}
              <Show when={wait().agents > 0}>
                <span class="node-agents">
                  <Bot class="size-3.5" aria-hidden="true" />
                  {wait().agents}
                </span>
              </Show>
            </span>
          )}
        </Show>
        <Show when={props.openHazards > 0}>
          <span class="node-badge node-hazards spring-in" title={hazards()}>
            <Flame class="size-3.5" aria-hidden="true" />
            {props.openHazards}
          </span>
        </Show>
      </span>
    </button>
  );
}

const sentence = (words: string | undefined) =>
  words && words.charAt(0).toUpperCase() + words.slice(1);

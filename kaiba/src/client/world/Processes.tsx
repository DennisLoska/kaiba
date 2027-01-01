import Workflow from "lucide-solid/icons/workflow";
import { createSignal, For, type JSX, Show } from "solid-js";
import type { WorldProcess, WorldProcesses } from "../../shared/contracts.ts";
import { formatElapsed, timeAgo } from "../dashboard/time.ts";
import { PanelGroup } from "../ui.tsx";
import { AgentLine } from "./AgentName.tsx";
import { Card, TILE, TOGGLE } from "./Card.tsx";
import { endedBecause, processSummary } from "./processes.ts";

interface Shared {
  /** The time of the server. */
  now: number;
  epicIds: ReadonlySet<string>;
}

/** How many of a group there are before somebody asks for all of them. */
const SHOWN = 4;

/** What agents and Kaiba started and left to run, what Kaiba ended of it, and what it cannot be sure about. */
export function Processes(props: Shared & { processes: WorldProcesses }) {
  const isQuiet = () =>
    [props.processes.running, props.processes.orphans, props.processes.ended, props.processes.reported].every(
      (list) => list.length === 0,
    );
  const age = (ts: string | null, text: (ts: string) => string) =>
    ts !== null && (
      <time dateTime={ts} title={ts}>
        {text(ts)}
      </time>
    );
  const running = (item: WorldProcess) =>
    age(item.started_at, (ts) => `runs ${formatElapsed(props.now - Date.parse(ts))}`);
  const shared = () => ({ now: props.now, epicIds: props.epicIds });
  return (
    <Card title="Processes" icon={Workflow} scrolls slim={isQuiet()} aside={processSummary(props.processes)}>
      <Show when={!isQuiet()}>
        <div class="space-y-2.5">
          <Show when={props.processes.reported.length > 0}>
            <Group title="Not certain, left alone" state="reported" items={props.processes.reported} {...shared()} aside={running}>
              {(item) => <p class="text-xs [overflow-wrap:anywhere] text-warning">{sentence(item.problem ?? "")}</p>}
            </Group>
          </Show>
          <Show when={props.processes.orphans.length > 0}>
            <Group title="Would be ended" state="orphan" items={props.processes.orphans} {...shared()} aside={running}>
              {(item) => <Why>{endedBecause(item)}</Why>}
            </Group>
          </Show>
          <Show when={props.processes.running.length > 0}>
            <Group title="Running" state="running" items={props.processes.running} {...shared()} aside={running} />
          </Show>
          <Show when={props.processes.ended.length > 0}>
            <Group
              title="Ended in the last day"
              state="ended"
              items={props.processes.ended}
              shown={0}
              {...shared()}
              aside={(item) => age(item.ended_at, (ts) => timeAgo(ts, props.now))}
            >
              {(item) => <Why>{endedBecause(item)}</Why>}
            </Group>
          </Show>
        </div>
      </Show>
    </Card>
  );
}

const sentence = (text: string): string => `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;

const Why = (props: { children: JSX.Element }) => (
  <p class="text-xs [overflow-wrap:anywhere] text-muted-foreground">{props.children}</p>
);

function Group(
  props: Shared & {
    title: string;
    state: string;
    items: readonly WorldProcess[];
    /** How many there are at first. What is over is only a count. */
    shown?: number;
    aside: (item: WorldProcess) => JSX.Element;
    children?: (item: WorldProcess) => JSX.Element;
  },
) {
  const [isOpen, setIsOpen] = createSignal(false);
  const atFirst = () => props.shown ?? SHOWN;
  const shown = () => (isOpen() ? props.items : props.items.slice(0, atFirst()));
  return (
    <PanelGroup
      title={props.title}
      count={props.items.length}
      labeled
      headerClass={shown().length > 0 ? "mb-1" : "mb-0"}
      aside={
        <Show when={props.items.length > atFirst()}>
          <button type="button" aria-expanded={isOpen()} onClick={() => setIsOpen(!isOpen())} class={TOGGLE}>
            {isOpen() ? "Show fewer" : props.items.length === 1 ? "Show it" : `Show all ${props.items.length}`}
          </button>
        </Show>
      }
    >
      <ul class="space-y-1.5">
        <For each={shown()}>
          {(item) => (
            <li
              data-process={item.id}
              data-state={props.state}
              class={`flex min-w-0 items-start justify-between gap-3 px-2.5 py-1.5 ${TILE}`}
            >
              <div class="min-w-0">
                <p class="text-sm leading-5 font-medium [overflow-wrap:anywhere]">{item.name}</p>
                <p class="flex flex-wrap gap-x-3 text-xs text-muted-foreground [overflow-wrap:anywhere]">
                  <span class="min-w-0">
                    in {item.folder}
                    <Show when={item.pid}>{(pid) => <span class="font-mono tabular-nums">, PID {pid()}</span>}</Show>
                  </span>
                  <Show when={item.owner}>
                    {(owner) => (
                      <span class="min-w-0">
                        <AgentLine agent={{ owner: owner(), epic_id: item.epic_id }} epicIds={props.epicIds} />
                      </span>
                    )}
                  </Show>
                </p>
                {props.children?.(item)}
              </div>
              <div class="shrink-0 text-right text-xs leading-5 text-muted-foreground tabular-nums">
                {props.aside(item)}
              </div>
            </li>
          )}
        </For>
      </ul>
    </PanelGroup>
  );
}

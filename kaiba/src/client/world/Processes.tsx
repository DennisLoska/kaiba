import Workflow from "lucide-solid/icons/workflow";
import { createSignal, For, type JSX, Show } from "solid-js";
import type { WorldProcess, WorldProcesses } from "../../shared/contracts.ts";
import { formatElapsed, timeAgo } from "../dashboard/time.ts";
import { PanelGroup } from "../ui.tsx";
import { AgentName } from "./AgentName.tsx";
import { Card, TILE } from "./Card.tsx";
import { endedBecause, processSummary } from "./processes.ts";

interface Shared {
  /** The time of the server. */
  now: number;
  epicIds: ReadonlySet<string>;
}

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
    <Card title="Processes" icon={Workflow} slim={isQuiet()} aside={processSummary(props.processes)}>
      <Show when={!isQuiet()}>
        <div class="grid items-start gap-4 lg:grid-cols-2">
          <Show when={props.processes.reported.length > 0}>
            <Group title="Not certain, left alone" state="reported" items={props.processes.reported} {...shared()} aside={running}>
              {(item) => <p class="mt-1 text-xs [overflow-wrap:anywhere] text-warning">{sentence(item.problem ?? "")}</p>}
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
  <p class="mt-1 text-xs [overflow-wrap:anywhere] text-muted-foreground">{props.children}</p>
);

function Group(
  props: Shared & {
    title: string;
    state: string;
    items: readonly WorldProcess[];
    aside: (item: WorldProcess) => JSX.Element;
    children?: (item: WorldProcess) => JSX.Element;
  },
) {
  const [isOpen, setIsOpen] = createSignal(false);
  const shown = () => (isOpen() ? props.items : props.items.slice(0, SHOWN));
  return (
    <PanelGroup title={props.title} count={props.items.length} labeled>
      <ul class="space-y-2">
        <For each={shown()}>
          {(item) => (
            <li
              data-process={item.id}
              data-state={props.state}
              class={`flex min-w-0 items-start justify-between gap-3 px-3 py-2.5 ${TILE}`}
            >
              <div class="min-w-0">
                <p class="text-sm leading-5 font-medium [overflow-wrap:anywhere]">{item.name}</p>
                <p class="text-xs text-muted-foreground [overflow-wrap:anywhere]">
                  in {item.folder}
                  <Show when={item.pid}>{(pid) => <span class="font-mono tabular-nums">, PID {pid()}</span>}</Show>
                </p>
                <Show when={item.owner}>
                  {(owner) => (
                    <div class="mt-1">
                      <AgentName agent={{ owner: owner(), epic_id: item.epic_id }} epicIds={props.epicIds} />
                    </div>
                  )}
                </Show>
                {props.children?.(item)}
              </div>
              <div class="shrink-0 text-right text-xs leading-5 text-muted-foreground tabular-nums">
                {props.aside(item)}
              </div>
            </li>
          )}
        </For>
      </ul>
      <Show when={props.items.length > SHOWN}>
        <button
          type="button"
          aria-expanded={isOpen()}
          onClick={() => setIsOpen(!isOpen())}
          class="mt-2 min-h-8 rounded-sm text-xs font-medium text-primary underline-offset-2 hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        >
          {isOpen() ? "Show fewer" : `Show all ${props.items.length}`}
        </button>
      </Show>
    </PanelGroup>
  );
}

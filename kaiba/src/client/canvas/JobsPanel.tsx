import { cn } from "@pelen/kit/ui";
import { createMemo, For, Show } from "solid-js";
import { Dynamic } from "solid-js/web";
import { STATUS_LOOKS, StatusBadge, TYPE_LOOKS } from "../inspector/looks.tsx";
import { formatDuration } from "../sequence/model.ts";
import { Moment, Quiet } from "../ui.tsx";
import type { Job } from "./jobs.ts";
import { issueNumber } from "./NodeCard.tsx";
import { SidePanel } from "./SidePanel.tsx";

const MINUTE = 60_000;

/** Which agents work right now, on what, and since when. */
export function JobsPanel(props: {
  open: boolean;
  jobs: readonly Job[];
  /** The page shows the past. */
  replaying: boolean;
  /** The time that the page shows, on the clock of the server. */
  now: number;
  onPick: (id: string, byKeyboard: boolean) => void;
  onClose: () => void;
  ref: (element: HTMLElement) => void;
}) {
  // What was open stays visible while the panel closes, and a replay costs nothing behind it.
  const jobs = createMemo<readonly Job[]>((before) => (props.open ? props.jobs : before), []);
  const byId = createMemo(() => new Map(jobs().map((job) => [job.id, job])));
  // By name, so a row keeps the focus when an event arrives.
  const ids = createMemo(() => jobs().map(({ id }) => id), undefined, {
    equals: (a, b) => a.length === b.length && a.every((id, index) => id === b[index]),
  });
  return (
    <SidePanel
      id="canvas-jobs"
      title="Live jobs"
      count={jobs().length}
      closeLabel="Close the live jobs"
      open={props.open}
      onClose={props.onClose}
      ref={props.ref}
    >
      <Show
        when={ids().length > 0}
        fallback={
          <div class="px-4 pt-1 pb-4">
            <Quiet>
              {props.replaying ? "No agent is working at this moment" : "No agent is working"}
            </Quiet>
          </div>
        }
      >
        <ul class="space-y-0.5 px-1.5 pb-1.5">
          <For each={ids()}>
            {(id) => (
              <li>
                <Show when={byId().get(id)}>
                  {(job) => (
                    <JobRow
                      job={job()}
                      now={props.now}
                      onPick={(byKeyboard) => props.onPick(id, byKeyboard)}
                    />
                  )}
                </Show>
              </li>
            )}
          </For>
        </ul>
      </Show>
    </SidePanel>
  );
}

function JobRow(props: { job: Job; now: number; onPick: (byKeyboard: boolean) => void }) {
  const node = () => props.job.node;
  const status = () => STATUS_LOOKS[node().status];
  const running = () => {
    const ms = props.now - Date.parse(props.job.since ?? "");
    if (Number.isNaN(ms)) return undefined;
    return ms < MINUTE ? "< 1 min" : formatDuration(ms - (ms % MINUTE));
  };
  return (
    <button
      type="button"
      data-job={props.job.id}
      onClick={(event) => props.onPick(event.detail === 0)}
      class="press grid w-full grid-cols-[auto_minmax(0,1fr)] gap-x-2.5 rounded-lg px-2.5 py-2 text-left hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
    >
      <Dynamic
        component={status().icon}
        class={cn("mt-0.5 size-4", status().text, node().status === "running" && "node-spin")}
        aria-label={status().label}
      />
      <span class="min-w-0 text-xs leading-4 text-muted-foreground">
        <span class="flex items-start gap-3 text-foreground">
          <span class="line-clamp-2 min-w-0 flex-1 text-sm leading-5 font-medium [overflow-wrap:anywhere]">
            <Show when={issueNumber(props.job.id, node())}>
              {(number) => <span class="text-muted-foreground tabular-nums">{number()} </span>}
            </Show>
            {node().label}
          </span>
          <Show when={running()}>
            {(time) => (
              <span class="shrink-0 leading-5 font-medium tabular-nums" title={`Since ${props.job.since}`}>
                <span class="sr-only">Working for </span>
                {time()}
              </span>
            )}
          </Show>
        </span>
        <span class="mt-0.5 block truncate">
          {node().role ?? TYPE_LOOKS[node().type].label}
          <Show when={node().model}>
            {(model) => (
              <>
                {" · "}
                <span class="font-mono text-[11px]">{model()}</span>
              </>
            )}
          </Show>
        </span>
        <span class="mt-1 flex items-start gap-2">
          <Show when={props.job.event}>
            {(event) => (
              <span class="line-clamp-2 min-w-0 flex-1 [overflow-wrap:anywhere]">
                <span class="text-foreground">{event().summary}</span>
                {" · "}
                <Moment ts={event().ts} relativeTo={props.now} class="whitespace-nowrap" />
              </span>
            )}
          </Show>
          <Show when={node().status !== "running"}>
            <StatusBadge status={node().status} class="-my-0.5" />
          </Show>
        </span>
      </span>
    </button>
  );
}

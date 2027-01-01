import { cn } from "@pelen/kit/ui";
import MessageCircle from "lucide-solid/icons/message-circle";
import MessageCircleQuestion from "lucide-solid/icons/message-circle-question-mark";
import { createMemo, For, Show } from "solid-js";
import { Dynamic } from "solid-js/web";
import { STATUS_LOOKS, WAIT_LOOKS } from "../inspector/looks.tsx";
import type { Now } from "../inspector/now.ts";
import { sameItems } from "../lib/live.tsx";
import { issueNumber, shortName } from "../lib/nodes.ts";
import { elapsedSince } from "../lib/waits.ts";
import { Quiet } from "../ui.tsx";
import type { Job } from "./jobs.ts";
import { SidePanel } from "./SidePanel.tsx";

/** Which agents work or wait right now, on what, and since when. */
export function JobsPanel(props: {
  open: boolean;
  jobs: readonly Job[];
  /** The page shows the past. */
  replaying: boolean;
  /** The time that the page shows, on the clock of the server. */
  now: number;
  /** What happens at the node of a job. */
  nowOf: (job: Job) => Now;
  /** Whether a job has an agent to talk to, and whether that one asks something. */
  chatOf: (job: Job) => "chat" | "question" | undefined;
  onPick: (id: string, byKeyboard: boolean) => void;
  onChat: (id: string) => void;
  onClose: () => void;
  ref: (element: HTMLElement) => void;
}) {
  // What was open stays visible while the panel closes, and a replay costs nothing behind it.
  const jobs = createMemo<readonly Job[]>((before) => (props.open ? props.jobs : before), []);
  const byId = createMemo(() => new Map(jobs().map((job) => [job.id, job])));
  // By name, so a row keeps the focus when an event arrives.
  const ids = createMemo(() => jobs().map(({ id }) => id), undefined, { equals: sameItems });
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
                      what={props.nowOf(job())}
                      chat={props.chatOf(job())}
                      onPick={(byKeyboard) => props.onPick(id, byKeyboard)}
                      onChat={() => props.onChat(id)}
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

/** Its name and for how long, and what happens now. Everything else is behind a click. */
function JobRow(props: {
  job: Job;
  now: number;
  what: Now;
  chat: "chat" | "question" | undefined;
  onPick: (byKeyboard: boolean) => void;
  onChat: () => void;
}) {
  const node = () => props.job.node;
  const status = () => STATUS_LOOKS[node().status];
  const since = () => props.job.wait?.since ?? props.job.since;
  const level = () => (props.what.level === "waiting" ? undefined : props.what.level);
  const name = () => shortName({ [props.job.id]: node() }, props.job.id) ?? node().label;
  return (
    <div class="job-row group/job">
      <button
        type="button"
        data-job={props.job.id}
        onClick={(event) => props.onPick(event.detail === 0)}
        class="job-main press"
      >
        <Dynamic
          component={status().icon}
          class={cn("mt-0.5 size-4 shrink-0", status().text, node().status === "running" && "node-spin")}
          aria-label={status().label}
        />
        <span class="min-w-0 flex-1">
          <span class="flex items-baseline gap-2">
            <span class="min-w-0 flex-1 truncate text-sm leading-5 font-medium" title={node().label}>
              <Show when={issueNumber(props.job.id, node())}>
                {(number) => <span class="text-muted-foreground tabular-nums">{number()} </span>}
              </Show>
              {node().label}
            </span>
            <Show when={since()}>
              {(ts) => (
                <span class="shrink-0 text-xs text-muted-foreground tabular-nums" title={`Since ${ts()}`}>
                  <span class="sr-only">{props.job.wait ? "Waiting for " : "Working for "}</span>
                  {elapsedSince(ts(), props.now)}
                </span>
              )}
            </Show>
          </span>
          <span
            class={cn("block truncate text-xs leading-4", level() ? WAIT_LOOKS[level()!].text : "text-muted-foreground")}
            data-level={props.what.level}
            title={props.what.text}
          >
            {props.what.text}
          </span>
        </span>
      </button>
      <Show when={props.chat}>
        {(kind) => (
          <button
            type="button"
            data-chat={props.job.id}
            data-asking={kind() === "question" ? "" : undefined}
            aria-label={`${kind() === "question" ? "Answer" : "Chat with"} ${name()}`}
            title={kind() === "question" ? "Answer its question" : "Chat"}
            onClick={() => props.onChat()}
            class="job-chat press"
          >
            <Dynamic
              component={kind() === "question" ? MessageCircleQuestion : MessageCircle}
              class="size-4.5"
              aria-hidden="true"
            />
          </button>
        )}
      </Show>
    </div>
  );
}

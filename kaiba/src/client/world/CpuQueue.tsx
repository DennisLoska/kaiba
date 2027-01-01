import Cpu from "lucide-solid/icons/cpu";
import { type Accessor, Index, Show } from "solid-js";
import type { WorldCpu, WorldCpuJob } from "../../shared/contracts.ts";
import { PanelGroup } from "../ui.tsx";
import { AgentLine } from "./AgentName.tsx";
import { Card, TILE } from "./Card.tsx";
import { CPU_CLASS_LABELS, jobThreads, jobTime, threadsInUse, threadsInWords } from "./cpu-queue.ts";

interface Shared {
  /** The time of the server. */
  now: number;
  epicIds: ReadonlySet<string>;
}

/** The tests, builds and emulators that run on the threads of the host, and those that wait for some. */
export function CpuQueue(props: Shared & { cpu: WorldCpu }) {
  const jobs = (state: WorldCpuJob["state"]) => props.cpu.jobs.filter((job) => job.state === state);
  const inUse = () => threadsInUse(props.cpu);
  const isQuiet = () => inUse() === 0 && props.cpu.jobs.length === 0;
  const share = (threads: number) => `${(threads / props.cpu.capacity) * 100}%`;
  return (
    <Card
      title="CPU queue"
      part="cpu-queue"
      icon={Cpu}
      scrolls
      slim={isQuiet()}
      aside={
        <span data-cpu-used={inUse()}>
          <span class="font-medium text-foreground">
            {inUse()} / {props.cpu.capacity}
          </span>{" "}
          threads in use
          <span class="max-md:hidden">, {props.cpu.threads - props.cpu.capacity} kept free of jobs</span>
        </span>
      }
    >
      <Show when={!isQuiet()}>
        <div class="flex h-1.5 gap-0.5 overflow-hidden rounded-full bg-muted-foreground/20" aria-hidden="true">
          <Index each={jobs("running")}>
            {(job) => <span class="h-full bg-primary" style={{ width: share(job().threads ?? 0) }} />}
          </Index>
          <span class="h-full bg-primary/50" style={{ width: share(props.cpu.outside) }} />
        </div>
        <Show when={props.cpu.outside > 0}>
          <p class="mt-1.5 text-xs text-muted-foreground">
            {threadsInWords(props.cpu.outside)} for emulators that run outside of the queue.
          </p>
        </Show>
        <div class="mt-2 space-y-2.5">
          <Jobs
            title="Running"
            jobs={jobs("running")}
            none="Nothing runs."
            now={props.now}
            epicIds={props.epicIds}
          />
          <Jobs
            title="In line"
            jobs={jobs("waiting")}
            none="Nobody waits for threads."
            now={props.now}
            epicIds={props.epicIds}
          />
        </div>
      </Show>
    </Card>
  );
}

const Jobs = (props: Shared & { title: string; jobs: readonly WorldCpuJob[]; none: string }) => (
  <PanelGroup
    title={props.title}
    count={props.jobs.length || undefined}
    labeled
    headerClass={props.jobs.length > 0 ? "mb-1" : "mb-0"}
    aside={
      <Show when={props.jobs.length === 0}>
        <p class="text-xs text-muted-foreground">{props.none}</p>
      </Show>
    }
  >
    <Show when={props.jobs.length > 0}>
      <ol class="space-y-1.5">
        <Index each={props.jobs}>{(job) => <Job job={job} now={props.now} epicIds={props.epicIds} />}</Index>
      </ol>
    </Show>
  </PanelGroup>
);

function Job(props: Shared & { job: Accessor<WorldCpuJob> }) {
  const job = () => props.job();
  const isRunning = () => job().state === "running";
  return (
    <li
      data-job={job().id}
      data-state={job().state}
      class={`flex min-w-0 items-start justify-between gap-3 px-2.5 py-1.5 ${TILE}`}
    >
      <div class="min-w-0">
        <p class="text-sm leading-5 font-medium [overflow-wrap:anywhere]">{job().name}</p>
        <p class="flex flex-wrap gap-x-3 text-xs text-muted-foreground [overflow-wrap:anywhere]">
          <span class="min-w-0">
            {CPU_CLASS_LABELS[job().class]} in {job().folder}
            <Show when={job().device}>{(device) => <span class="font-mono"> on {device()}</span>}</Show>
          </span>
          <Show when={job().owner}>
            {(owner) => (
              <span class="min-w-0">
                <AgentLine agent={{ owner: owner(), epic_id: job().epic_id }} epicIds={props.epicIds} />
              </span>
            )}
          </Show>
        </p>
        <Show when={isRunning() && job().ceiling !== "cgroup"}>
          <p class="text-xs text-muted-foreground">No hard ceiling on this host: it can use more.</p>
        </Show>
      </div>
      <div class="shrink-0 text-right text-xs leading-4.5 text-muted-foreground tabular-nums">
        <p class="font-medium text-foreground">{jobThreads(job())}</p>
        <time
          dateTime={job().started_at ?? job().since}
          title={`${isRunning() ? "Running" : "Waiting"} since ${job().started_at ?? job().since}`}
        >
          {isRunning() ? "runs" : "waits"} {jobTime(job(), props.now)}
        </time>
      </div>
    </li>
  );
}

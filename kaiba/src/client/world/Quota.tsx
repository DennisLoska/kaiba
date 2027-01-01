import { ProgressBar, type ProgressTone } from "@pelen/kit/ui";
import Coins from "lucide-solid/icons/coins";
import { createMemo, Index, Show } from "solid-js";
import type { WorldQuota } from "../../shared/contracts.ts";
import { type LoadLevel, loadLevel } from "../dashboard/load.ts";
import { QUOTA_LOOKS } from "../dashboard/looks.ts";
import { formatCountdown } from "../dashboard/time.ts";
import { usageLines } from "../dashboard/world.ts";
import { formatDateTime } from "../inspector/format.ts";
import { Pill } from "../inspector/looks.tsx";
import { Quiet } from "../ui.tsx";
import { Card, TILE } from "./Card.tsx";
import { providerName, type QuotaPool, quotaPools } from "./order.ts";

/** Every pool of the ledger, also one that nobody reports the usage of. */
export function Quota(props: { quota: readonly WorldQuota[]; now: number }) {
  const pools = createMemo(() => quotaPools(props.quota, props.now));
  const exhausted = () => pools().filter(({ state }) => state === "exhausted").length;
  return (
    <Card
      title="Model quota"
      part="quota"
      icon={Coins}
      aside={
        pools().length > 0 &&
        (exhausted() > 0
          ? `${exhausted()} of ${pools().length} exhausted`
          : `${pools().length} usable`)
      }
    >
      <Show when={pools().length > 0} fallback={<Quiet>No pool is known. One appears once an agent has reported its limit.</Quiet>}>
        <ul class="space-y-2">
          <Index each={pools()}>{(entry) => <Pool entry={entry()} now={props.now} />}</Index>
        </ul>
      </Show>
    </Card>
  );
}

function Pool(props: { entry: QuotaPool; now: number }) {
  const pool = () => props.entry.pool;
  const lines = createMemo(() => usageLines(pool(), props.now));
  return (
    <li
      data-quota={pool().pool}
      class={`px-3 py-2.5 ${TILE}`}
    >
      <div class="flex items-start justify-between gap-2">
        <p class="min-w-0 text-sm leading-5 font-medium [overflow-wrap:anywhere]">
          {providerName(pool().provider)}{" "}
          <span class="text-xs font-normal text-muted-foreground">{pool().pool}</span>
        </p>
        <Pill look={QUOTA_LOOKS[props.entry.state]} />
      </div>
      <Show when={pool().retry_after}>
        {(retryAfter) => (
          <p class="mt-1 text-xs">
            <time dateTime={retryAfter()} title={retryAfter()}>
              {props.entry.state === "exhausted"
                ? `Back in ${formatCountdown(Date.parse(retryAfter()) - props.now)}`
                : `Back since ${formatDateTime(retryAfter())}`}
            </time>
          </p>
        )}
      </Show>
      <Show when={pool().note}>
        {(note) => (
          <p class="mt-1 text-xs text-muted-foreground [overflow-wrap:anywhere]">{note()}</p>
        )}
      </Show>
      <Show
        when={lines().length > 0}
        fallback={<p class="mt-1 text-xs text-muted-foreground">Usage not reported</p>}
      >
        <Index each={lines()}>
          {(line) => (
            <div class="mt-2">
              <p class="mb-1 flex justify-between gap-2 text-xs text-muted-foreground tabular-nums">
                <span class="text-foreground">{line().window}:</span> <span>{line().text}</span>
              </p>
              <ProgressBar
                size="sm"
                value={line().usedPercent}
                tone={usageTone(line().usedPercent)}
                ariaLabel={`${line().window} of ${pool().pool}`}
              />
            </div>
          )}
        </Index>
      </Show>
    </li>
  );
}

const USAGE_TONES: Record<LoadLevel, ProgressTone> = { critical: "destructive", warning: "warning" };
const usageTone = (percent: number): ProgressTone => {
  const level = loadLevel(percent);
  return level ? USAGE_TONES[level] : "primary";
};

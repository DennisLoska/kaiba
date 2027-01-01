import { formatGib } from "@pelen/kit/system";
import Database from "lucide-solid/icons/database";
import HardDrive from "lucide-solid/icons/hard-drive";
import Server from "lucide-solid/icons/server";
import { createMemo, Show } from "solid-js";
import type { WorldSnapshot } from "../../shared/contracts.ts";
import { reservedLabel, usedShare } from "../dashboard/gpu.ts";
import { POSTGRES_LOOKS } from "../dashboard/looks.ts";
import { type TmpLevel, tmpLevel } from "../dashboard/tmp.ts";
import { Pill } from "../inspector/looks.tsx";
import { PART } from "./arrival.ts";
import { Card } from "./Card.tsx";
import { partId } from "./parts.ts";

/** What every program on the host uses together. */
export const Services = (props: Pick<WorldSnapshot, "tmp" | "postgres">) => (
  <Card title="Shared services" icon={Server}>
    <div class="space-y-3 text-sm">
      <div id={partId("tmp")} class={`rounded-lg ${PART}`} data-testid="tmp">
        <div class="flex items-baseline justify-between gap-2">
          <span class="inline-flex items-center gap-1.5 self-center">
            <HardDrive class="size-3.5 text-muted-foreground" aria-hidden="true" />
            Temp space
          </span>
          <Show
            when={props.tmp}
            fallback={<span class="text-xs text-muted-foreground">Unavailable</span>}
          >
            {(tmp) => (
              <span class="text-xs text-muted-foreground tabular-nums">
                <span class="font-medium text-foreground">{Math.round(tmp().used_percent)}%</span>{" "}
                used, {formatGib(tmp().used_bytes, 1)} of {formatGib(tmp().total_bytes, 0)}
              </span>
            )}
          </Show>
        </div>
        <Show when={props.tmp}>{(tmp) => <TmpSpace tmp={tmp()} />}</Show>
      </div>
      <div
        id={partId("postgres")}
        class={`flex items-center justify-between gap-2 rounded-lg ${PART}`}
        data-testid="postgres"
      >
        <span class="inline-flex items-center gap-1.5">
          <Database class="size-3.5 text-muted-foreground" aria-hidden="true" />
          Postgres
        </span>
        <Pill look={POSTGRES_LOOKS[props.postgres]} />
      </div>
    </div>
  </Card>
);

/** The used part of the bar, and the reserved part in a lighter shade of it. */
const TMP_COLORS: Record<TmpLevel | "fine", { used: string; reserved: string }> = {
  critical: { used: "bg-destructive", reserved: "bg-destructive/40" },
  warning: { used: "bg-warning", reserved: "bg-warning/40" },
  fine: { used: "bg-primary", reserved: "bg-primary/40" },
};

function TmpSpace(props: { tmp: NonNullable<WorldSnapshot["tmp"]> }) {
  const level = createMemo<TmpLevel | undefined>((before) => tmpLevel(props.tmp.used_percent, before));
  const colors = () => TMP_COLORS[level() ?? "fine"];
  const used = () => Math.min(100, props.tmp.used_percent);
  const reserved = () =>
    Math.min(
      100 - used(),
      (usedShare(props.tmp.reserved_bytes, props.tmp.total_bytes) ?? 0) * 100,
    );
  const reservedText = () =>
    props.tmp.reserved_bytes > 0 ? reservedLabel(props.tmp.reserved_bytes) : null;
  return (
    <>
      <Show when={reservedText()}>
        {(text) => <p class="text-right text-xs text-muted-foreground tabular-nums">{text()}</p>}
      </Show>
      <div
        role="progressbar"
        aria-label="Used temp space"
        aria-valuemin="0"
        aria-valuemax="100"
        aria-valuenow={Math.round(props.tmp.used_percent)}
        aria-valuetext={[`${Math.round(props.tmp.used_percent)}% used`, reservedText()]
          .filter(Boolean)
          .join(", ")}
        class="mt-1.5 flex h-2 overflow-hidden rounded-full bg-muted-foreground/20"
      >
        <div class={`h-full ${colors().used}`} style={{ width: `${used()}%` }} />
        <div class={`h-full ${colors().reserved}`} style={{ width: `${reserved()}%` }} />
      </div>
    </>
  );
}

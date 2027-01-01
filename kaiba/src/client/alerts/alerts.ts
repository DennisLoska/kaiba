import { formatGib } from "@pelen/kit/system";
import {
  type Hazard,
  SEVERITIES,
  type Severity,
  type WorldSnapshot,
} from "../../shared/contracts.ts";
import type { NodeWait } from "../../shared/waits.ts";
import { formatCountdown } from "../dashboard/time.ts";
import { type TmpLevel, tmpLevel } from "../dashboard/tmp.ts";
import { quotaState } from "../dashboard/world.ts";
import { elapsedSince, type NameOf, waitedOn } from "../lib/waits.ts";

export interface Alert {
  /** The same for as long as the same trouble lasts. */
  id: string;
  source: "epic" | "host";
  severity: Severity;
  title: string;
  detail: string;
  /** The node that it is about. */
  node?: string;
  ts?: string;
  /** What a user dismisses. Another one means that the trouble changed. */
  signature: string;
}

export const epicAlertId = (epicId: string, hazardId: string) => `epic:${epicId}:${hazardId}`;
export const waitAlertId = (epicId: string, node: string) => epicAlertId(epicId, `wait:${node}`);
export const TMP_ID = "host:tmp";
export const POSTGRES_ID = "host:postgres";

export function epicAlerts(epicId: string, hazards: readonly Hazard[]): Alert[] {
  return hazards
    .filter(({ status }) => status === "open")
    .map(({ hazard_id, severity, summary, category, node, ts }) => ({
      id: epicAlertId(epicId, hazard_id),
      source: "epic",
      severity,
      title: summary,
      detail: inWords(category),
      ...(node === null ? {} : { node }),
      ts,
      signature: `${severity}:${summary}`,
    }));
}

/** One for each node that waits for too long. Time changes only the detail, so each is said once. */
export function waitAlerts(
  epicId: string,
  waits: readonly NodeWait[],
  nameOf: NameOf,
  now: number,
): Alert[] {
  return waits.flatMap((wait): Alert[] => {
    const { id, node, level, since, last_activity_at: active } = wait;
    if (level === "waiting") return [];
    const name = nameOf(node) ?? node;
    return [
      {
        id: waitAlertId(epicId, node),
        source: "epic",
        severity: level === "stuck" ? "error" : "warn",
        title: level === "stuck" ? `${name} is stuck` : `${name} has been waiting a while`,
        detail: `Waits for ${waitedOn(wait, nameOf)}, quiet for ${elapsedSince(active, now)}`,
        node,
        ts: since,
        signature: `${level}:${id}`,
      },
    ];
  });
}

const TMP_ALERTS: Record<TmpLevel, Pick<Alert, "severity" | "title">> = {
  critical: { severity: "critical", title: "Temp space is almost full" },
  warning: { severity: "warn", title: "Temp space is filling up" },
};
const isTmpLevel = (text: string | undefined): text is TmpLevel =>
  text !== undefined && Object.hasOwn(TMP_ALERTS, text);

/**
 * `before` is what was raised already, the latest first, and `now` the time of the server. An unknown
 * value raises nothing.
 */
export function hostAlerts(
  { tmp, postgres, quota }: WorldSnapshot,
  now: number,
  before: readonly Pick<Alert, "id" | "signature">[],
): Alert[] {
  const alerts: Alert[] = [];
  const lastTmp = before.find(({ id }) => id === TMP_ID)?.signature;
  const level = tmp && tmpLevel(tmp.used_percent, isTmpLevel(lastTmp) ? lastTmp : undefined);
  if (tmp && level) {
    alerts.push({
      id: TMP_ID,
      source: "host",
      ...TMP_ALERTS[level],
      detail: `${Math.round(tmp.used_percent)}% used, ${formatGib(tmp.used_bytes, 1)} of ${formatGib(tmp.total_bytes, 0)}`,
      signature: level,
    });
  }
  if (postgres === "no-response" || postgres === "rejecting") {
    const isDown = postgres === "no-response";
    alerts.push({
      id: POSTGRES_ID,
      source: "host",
      severity: isDown ? "critical" : "warn",
      title: isDown ? "Postgres is down" : "Postgres rejects connections",
      detail: isDown ? "It does not answer" : "It answers, but lets nobody in",
      signature: postgres,
    });
  }
  for (const pool of quota) {
    if (quotaState(pool, now) !== "exhausted") continue;
    const back = pool.retry_after
      ? `Back in ${formatCountdown(Date.parse(pool.retry_after) - now)}`
      : "Nobody knows when it is back";
    alerts.push({
      id: `host:quota:${pool.pool}`,
      source: "host",
      severity: "warn",
      title: `Quota used up: ${pool.pool}`,
      detail: pool.note ? `${back} · ${pool.note}` : back,
      ...(pool.exhausted_at === null ? {} : { ts: pool.exhausted_at }),
      signature: pool.exhausted_at ?? "",
    });
  }
  return alerts;
}

/** The most severe first, then those of the epic, and then the newest. */
export function sortAlerts(alerts: readonly Alert[]): Alert[] {
  const rank = ({ severity }: Alert) => -SEVERITIES.indexOf(severity);
  return [...alerts].sort(
    (a, b) =>
      rank(a) - rank(b) ||
      Number(a.source === "host") - Number(b.source === "host") ||
      compare(b.ts ?? "", a.ts ?? ""),
  );
}

const compare = (a: string, b: string) => (a === b ? 0 : a < b ? -1 : 1);

/** `disk-pressure` becomes `Disk pressure`. */
function inWords(category: string): string {
  const words = category.replaceAll(/[-_]+/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

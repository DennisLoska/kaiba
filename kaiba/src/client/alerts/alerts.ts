import { formatGib } from "@pelen/kit/system";
import {
  type Hazard,
  SEVERITIES,
  type Severity,
  type WorldSnapshot,
} from "../../shared/contracts.ts";
import { formatCountdown } from "../dashboard/time.ts";
import { quotaState } from "../dashboard/world.ts";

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

/** `/tmp` is full from here on, as on the dashboard. */
const TMP_FULL = 90;
/** And until it is below this, so writes around the limit do not raise the alert again and again. */
const TMP_FREE = 85;

export const epicAlertId = (epicId: string, hazardId: string) => `epic:${epicId}:${hazardId}`;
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

/**
 * `before` is what was raised already, and `now` the time of the server. An unknown value raises
 * nothing.
 */
export function hostAlerts(
  { tmp, postgres, quota }: WorldSnapshot,
  now: number,
  before: readonly Pick<Alert, "id">[],
): Alert[] {
  const alerts: Alert[] = [];
  const wasFull = before.some(({ id }) => id === TMP_ID);
  if (tmp && tmp.used_percent >= (wasFull ? TMP_FREE : TMP_FULL)) {
    alerts.push({
      id: TMP_ID,
      source: "host",
      severity: "critical",
      title: "/tmp is almost full",
      detail: `${Math.round(tmp.used_percent)}% used, ${formatGib(tmp.used_bytes, 1)} of ${formatGib(tmp.total_bytes, 0)}`,
      signature: "full",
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

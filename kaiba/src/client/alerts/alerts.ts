import { formatGib } from "@pelen/kit/system";
import {
  type Hazard,
  SEVERITIES,
  type Severity,
  type WorldSnapshot,
} from "../../shared/contracts.ts";
import type { Blocker } from "../../shared/health.ts";
import type { NodeWait } from "../../shared/waits.ts";
import { holderLabel } from "../dashboard/gpu.ts";
import { formatCountdown } from "../dashboard/time.ts";
import { type TmpLevel, tmpLevel } from "../dashboard/tmp.ts";
import { quotaState } from "../dashboard/world.ts";
import { WORLD_PATH } from "../lib/route.ts";
import { elapsedSince, type NameOf, waitedOn } from "../lib/waits.ts";
import {
  CIRCLE_ALERT_MS,
  circles,
  heldInWords,
  listed,
  LONG_WAIT_MS,
  waitingRows,
} from "../world/waiting.ts";

export interface Alert {
  /** The same for as long as the same trouble lasts. */
  id: string;
  source: "epic" | "host";
  severity: Severity;
  title: string;
  detail: string;
  /** The node that it is about. */
  node?: string;
  /** Somebody has to answer, so it leads to the chat of the node, or to this thread without one. */
  question?: { url: string | undefined };
  /** The page that shows more. */
  path?: typeof WORLD_PATH;
  ts?: string;
  /** What a user dismisses. Another one means that the trouble changed. */
  signature: string;
}

export const epicAlertId = (epicId: string, hazardId: string) => `epic:${epicId}:${hazardId}`;
export const waitAlertId = (epicId: string, node: string) => epicAlertId(epicId, `wait:${node}`);
export const questionAlertId = (epicId: string, node: string | null) =>
  epicAlertId(epicId, `question:${node ?? ""}`);
export const TMP_ID = "host:tmp";
export const POSTGRES_ID = "host:postgres";
/** In front of the id of a wait at `epic-gate`. */
const DEADLOCK_ID = "host:deadlock:";
export const STARVED_ID = "host:starved:";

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

/** One for each agent that waits for an answer. `coordinatorUrl` is the thread of the one without a node. */
export function questionAlerts(
  epicId: string,
  blockers: readonly Blocker[],
  nameOf: NameOf,
  coordinatorUrl: string | undefined,
): Alert[] {
  return blockers
    .filter(({ kind }) => kind === "question")
    .map(({ id, node, since, summary }) => ({
      id: questionAlertId(epicId, node),
      source: "epic",
      severity: "warn",
      title: `${node === null ? "The coordinator" : (nameOf(node) ?? node)} has a question`,
      detail: summary,
      ...(node === null ? {} : { node }),
      question: { url: node === null ? coordinatorUrl : undefined },
      ts: since,
      signature: id,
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
  world: WorldSnapshot,
  now: number,
  before: readonly Pick<Alert, "id" | "signature">[],
): Alert[] {
  const { tmp, postgres, quota } = world;
  const alerts: Alert[] = gateAlerts(world, now, before);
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

/**
 * Circles, and waits that take too long. The time of the server can go back a little with a new snapshot,
 * so what was raised stays for as long as the wait is the same.
 */
function gateAlerts(
  world: WorldSnapshot,
  now: number,
  before: readonly Pick<Alert, "id" | "signature">[],
): Alert[] {
  const isDue = (id: string, since: string, limit: number) =>
    now - Date.parse(since) >= limit ||
    before.some((alert) => alert.id === id && alert.signature === since);
  const about = (id: string, since: string) =>
    ({ id, source: "host", path: WORLD_PATH, ts: since, signature: since }) as const;
  const stuck = circles(world).flatMap(({ id: wait, since, steps, release }): Alert[] => {
    const id = `${DEADLOCK_ID}${wait}`;
    if (!isDue(id, since, CIRCLE_ALERT_MS)) return [];
    const names = listed(steps.map(({ agent }) => agent.owner));
    const words = steps.length > 1 ? "Agents wait for each other" : "An agent waits for itself";
    const detail = `${words} for ${elapsedSince(since, now)}: ${names}`;
    return [{ ...about(id, since), severity: "critical", title: release, detail }];
  });
  const starved = waitingRows(world).flatMap(({ id: wait, since, links: [link] }): Alert[] => {
    const id = `${STARVED_ID}${wait}`;
    if (!link || !isDue(id, since, LONG_WAIT_MS)) return [];
    const why = link.free === null ? `, ${heldInWords(link)}` : `. ${link.free}`;
    return [
      {
        ...about(id, since),
        severity: "warn",
        title: `${holderLabel(link.agent)} has been waiting a while ${link.wants.goal}`,
        detail: `Waits for ${elapsedSince(since, now)}${why}`,
      },
    ];
  });
  return [...stuck, ...starved];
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

import {
  type Actor,
  type EpicEvent,
  type EpicNode,
  EPIC_PHASES,
  FIXED_ACTORS,
  type Severity,
} from "../../shared/contracts.ts";
import { safeHref } from "../lib/links.ts";
import type { Timeline } from "../replay/timeline.ts";

export interface Span {
  started: EpicEvent;
  finished: EpicEvent;
  ms: number;
}

/** Pairs each `.finished` with the latest open `.started` of the same kind and node, or target. */
export function pairEvents(events: Iterable<EpicEvent>): Span[] {
  const open = new Map<string, EpicEvent[]>();
  const spans: Span[] = [];
  for (const event of events) {
    const [kind, step] = event.kind.split(".");
    // epic.started and child.finished have no partner, so they match nothing.
    if (step !== "started" && step !== "finished") continue;
    const subject = event.node === undefined ? `target ${event.target}` : `node ${event.node}`;
    const key = `${kind} ${subject}`;
    if (step === "started") {
      open.set(key, [...(open.get(key) ?? []), event]);
      continue;
    }
    const started = open.get(key)?.pop();
    if (!started) continue;
    const ms = Date.parse(event.ts) - Date.parse(started.ts);
    if (ms >= 0) spans.push({ started, finished: event, ms });
  }
  return spans;
}

/** Two units at most: "4 s", "8 min 30 s", "3 h 20 min", "2 d 4 h". */
export function formatDuration(ms: number): string {
  const seconds = Math.round(ms / 1000);
  if (seconds < 1) return `${Math.max(0, Math.round(ms))} ms`;
  const units = [
    ["d", 86_400],
    ["h", 3_600],
    ["min", 60],
    ["s", 1],
  ] as const;
  const first = units.findIndex(([, size]) => seconds >= size);
  let rest = seconds;
  const parts: string[] = [];
  for (const [name, size] of units.slice(first, first + 2)) {
    const count = Math.floor(rest / size);
    rest -= count * size;
    if (count > 0) parts.push(`${count} ${name}`);
  }
  return parts.join(" ");
}

export interface PhaseGroup {
  phase: string;
  /** Its place among the standard phases, `undefined` for any other. */
  number: number | undefined;
  events: EpicEvent[];
}

/** Splits the events where the phase of the epic changes. A phase may come back. */
export function groupByPhase(events: readonly EpicEvent[]): PhaseGroup[] {
  const groups: PhaseGroup[] = [];
  let phase = "";
  for (const event of events) {
    const next = (event.patch.epic as { phase?: unknown } | undefined)?.phase;
    if (typeof next === "string") phase = next;
    let group = groups.at(-1);
    if (group?.phase !== phase) {
      const index = (EPIC_PHASES as readonly string[]).indexOf(phase);
      group = { phase, number: index < 0 ? undefined : index, events: [] };
      groups.push(group);
    }
    group?.events.push(event);
  }
  return groups;
}

/** Every actor of these events: who steers comes first, then the children, then the machines. */
export function actorsOf(events: Iterable<EpicEvent>): Actor[] {
  const found = new Set<Actor>();
  for (const { actor, target } of events) {
    found.add(actor);
    if (target) found.add(target);
  }
  const fixed = FIXED_ACTORS.filter((actor) => found.has(actor));
  // In the order in which they first appear.
  const children = [...found].filter((actor) => actor.startsWith("child:"));
  const after = fixed.findIndex((actor) => ["council", "ci", "github", "host"].includes(actor));
  const split = after < 0 ? fixed.length : after;
  return [...fixed.slice(0, split), ...children, ...fixed.slice(split)];
}

export interface EventFilter {
  text: string;
  severity: "all" | Extract<Severity, "warn" | "error">;
  actor: "all" | Actor;
}
export const NO_FILTER: EventFilter = { text: "", severity: "all", actor: "all" };

const SEVERITY_RANK: Record<Severity, number> = { info: 0, warn: 1, error: 2, critical: 3 };

export function filterEvents(
  events: readonly EpicEvent[],
  filter: EventFilter,
  nodes: Readonly<Record<string, EpicNode>>,
): EpicEvent[] {
  const words = filter.text.toLowerCase().split(/\s+/).filter(Boolean);
  const least = filter.severity === "all" ? 0 : SEVERITY_RANK[filter.severity];
  return events.filter((event) => {
    if (SEVERITY_RANK[event.severity] < least) return false;
    const { actor, target, node, kind, summary } = event;
    if (filter.actor !== "all" && actor !== filter.actor && target !== filter.actor) return false;
    if (words.length === 0) return true;
    const label = node === undefined ? "" : (nodes[node]?.label ?? "");
    const text = [summary, kind, actor, target, node, label].join(" ").toLowerCase();
    return words.every((word) => text.includes(word));
  });
}

export interface EventLink {
  label: string;
  /** `undefined` when the address is not safe. The label is then only text. */
  href: string | undefined;
}

/** The PR or the issue that an event is about. */
export function eventLinks(event: EpicEvent, timeline: Timeline): EventLink[] {
  if (event.node === undefined) return [];
  if (event.kind.startsWith("pr.")) {
    const pr = timeline.stateAt(event.seq)?.nodes[event.node]?.pr;
    if (pr) return [{ label: `PR #${pr.number}`, href: safeHref(pr.url) }];
  }
  if (event.kind === "child.launched") {
    const url = timeline.nodes[event.node]?.url;
    if (url) return [{ label: "Issue", href: safeHref(url) }];
  }
  return [];
}

export interface Bar {
  span: Span;
  /** How many other bars of the same actor were still open. */
  depth: number;
}

/** The time that an actor was busy, as bars on its line. Parallel work lies side by side. */
export function layoutBars(spans: readonly Span[]): Bar[] {
  const busy = new Map<string, { until: number; depth: number }[]>();
  return [...spans]
    .sort((a, b) => a.started.seq - b.started.seq)
    .map((span) => {
      const { actor, seq } = span.started;
      const open = (busy.get(actor) ?? []).filter(({ until }) => until > seq);
      let depth = 0;
      while (open.some((other) => other.depth === depth)) depth += 1;
      busy.set(actor, [...open, { until: span.finished.seq, depth }]);
      return { span, depth };
    });
}

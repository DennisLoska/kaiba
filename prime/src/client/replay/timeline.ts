import type { EpicEdge, EpicEvent, EpicNode, EpicState, Hazard } from "../../shared/contracts.ts";
import { applyEvent } from "../../shared/fold.ts";

/** Between two stored states, so a jump folds at most this many events. */
const STRIDE = 64;

/**
 * The events of one epic and the state after each of them. Every state comes from the shared fold, so
 * a replayed state and the live one cannot differ.
 */
export class Timeline {
  readonly events: readonly EpicEvent[];
  /** Everything that ever existed, as it was last known. A layout of these stays still in a replay. */
  readonly nodes: Readonly<Record<string, EpicNode>>;
  readonly edges: Readonly<Record<string, EpicEdge>>;
  /** The state after the last event. */
  readonly latest: EpicState | undefined;
  /** `states[i]` is the state after `i * STRIDE` events. */
  readonly #states: readonly (EpicState | undefined)[];
  #recent: { count: number; state: EpicState | undefined } = { count: 0, state: undefined };

  constructor(events: readonly EpicEvent[] = [], earlier?: Timeline) {
    const before = earlier?.events ?? [];
    const lastSeq = before.at(-1)?.seq ?? 0;
    const added = events.filter(({ seq }) => seq > lastSeq);
    const nodes = { ...earlier?.nodes };
    const edges = { ...earlier?.edges };
    const states = [...(earlier ? earlier.#states : [undefined])];
    let state = earlier?.latest;
    let count = before.length;
    for (const event of added) {
      state = applyEvent(state, event);
      count += 1;
      if (count % STRIDE === 0) states.push(state);
      // A patch may delete with null, which leaves the last known version in place.
      for (const id of keys(event.patch.nodes)) {
        const node = state.nodes[id];
        if (node) nodes[id] = node;
      }
      for (const id of keys(event.patch.edges)) {
        const edge = state.edges[id];
        if (edge) edges[id] = edge;
      }
    }
    this.events = [...before, ...added];
    this.nodes = nodes;
    this.edges = edges;
    this.latest = state;
    this.#states = states;
  }

  /** A timeline with later events added. Events that it already has are ignored. */
  extend(events: readonly EpicEvent[]): Timeline {
    if (!events.some(({ seq }) => seq > this.lastSeq)) return this;
    return new Timeline(events, this);
  }

  get lastSeq(): number {
    return this.events.at(-1)?.seq ?? 0;
  }

  eventAt(seq: number): EpicEvent | undefined {
    const event = this.events[this.#countAt(seq) - 1];
    return event?.seq === seq ? event : undefined;
  }

  /** The state after the event `seq`, `undefined` before the first event. */
  stateAt(seq: number): EpicState | undefined {
    const count = this.#countAt(seq);
    if (count === this.events.length) return this.latest;
    const stored = Math.floor(count / STRIDE);
    // Playing moves one step at a time, so the previous answer is often the best start.
    const recent = this.#recent;
    const useRecent = recent.count <= count && recent.count >= stored * STRIDE;
    let state = useRecent ? recent.state : this.#states[stored];
    for (const event of this.events.slice(useRecent ? recent.count : stored * STRIDE, count)) {
      state = applyEvent(state, event);
    }
    this.#recent = { count, state };
    return state;
  }

  /** How many events have at most this `seq`. */
  #countAt(seq: number): number {
    // Usually seq counts from 1 without gaps, so this is the answer right away.
    if (seq <= 0) return 0;
    if (seq >= this.lastSeq) return this.events.length;
    if (this.events[seq - 1]?.seq === seq) return seq;
    let low = 0;
    let high = this.events.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if ((this.events[middle]?.seq ?? Number.POSITIVE_INFINITY) <= seq) low = middle + 1;
      else high = middle;
    }
    return low;
  }
}

/**
 * The hazards as they were after the event `seq`. The server only has the latest line of each, so what
 * a resolved line added is left out while the hazard was still open.
 */
export function hazardsAt(timeline: Timeline, hazards: readonly Hazard[], seq: number): Hazard[] {
  if (seq >= timeline.lastSeq) return [...hazards];
  const status = new Map<string, Hazard["status"]>();
  const mentioned = new Set<string>();
  for (const event of timeline.events) {
    const id = event.data.hazard_id;
    if (typeof id !== "string" || !event.kind.startsWith("hazard.")) continue;
    mentioned.add(id);
    if (event.seq > seq) continue;
    if (event.kind === "hazard.opened") status.set(id, "open");
    else if (event.kind === "hazard.resolved") status.set(id, "resolved");
  }
  const now = timeline.stateAt(seq)?.updated_at ?? "";
  return hazards.flatMap((hazard): Hazard[] => {
    if (!mentioned.has(hazard.hazard_id)) return hazard.ts <= now ? [hazard] : [];
    const then = status.get(hazard.hazard_id);
    if (!then) return [];
    if (then === hazard.status) return [hazard];
    return [{ ...hazard, status: then, mitigation: null, evidence: {} }];
  });
}

function keys(value: unknown): string[] {
  return typeof value === "object" && value !== null ? Object.keys(value) : [];
}

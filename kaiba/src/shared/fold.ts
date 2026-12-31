import type { EpicEvent, EpicState, Json } from "./contracts.ts";

/** RFC 7386 JSON Merge Patch. It never changes its arguments and shares what the patch leaves alone. */
export function mergePatch(target: Json | undefined, patch: Json): Json {
  if (!isObject(patch)) return patch;
  // A Map, because assigning to an object would treat the key __proto__ specially.
  const result = new Map(isObject(target) ? Object.entries(target) : []);
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) result.delete(key);
    else result.set(key, mergePatch(result.get(key), value));
  }
  return Object.fromEntries(result);
}

/** The state after `event`. Pass `undefined` for the first event of an epic. */
export function applyEvent(state: EpicState | undefined, event: EpicEvent): EpicState {
  const before = state ?? { epic: {}, nodes: {}, edges: {} };
  // The writer guarantees that the folded state is complete. epicStateSchema can check it.
  const after = mergePatch(before as unknown as Json, event.patch) as unknown as EpicState;
  return { ...after, v: 1, epic_id: event.epic_id, seq: event.seq, updated_at: event.ts };
}

/**
 * Folds events in `seq` order, onto `state` if there is one. Replay is this function over a prefix of
 * the events.
 */
export function fold(events: Iterable<EpicEvent>, state?: EpicState): EpicState | undefined {
  let result = state;
  for (const event of events) result = applyEvent(result, event);
  return result;
}

function isObject(value: Json | undefined): value is { [key: string]: Json } {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

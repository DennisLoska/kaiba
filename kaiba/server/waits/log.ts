import {
  type EpicEvent,
  type EpicNode,
  type Json,
  LEASE_CLASSES,
  type LeaseClass,
  NODE_ID_PATTERN,
} from "../../src/shared/contracts.ts";
import { mergePatch } from "../../src/shared/fold.ts";
import { WAIT_KINDS, type WaitKind } from "../../src/shared/waits.ts";
import type { StoredEventRow } from "../db.ts";
import { asRecord } from "../sessions/adapter.ts";

/** An event, as the start of something. */
export interface Mark {
  readonly seq: number;
  readonly ts: string;
}

/** What a child says in `data.waits_on`. Only checked values get in here. */
export interface NamedWait extends Mark {
  readonly kind: WaitKind;
  readonly node: string | null;
  readonly leaseClass: LeaseClass | null;
}

export interface NodeLog {
  /** Folded from the events, to see what each of them changed. */
  node: Partial<EpicNode>;
  /** The last event that shows life. */
  last: Mark | null;
  /** Since when it has the status `waiting`. */
  waiting: Mark | null;
  /** The start of its latest council round. */
  council: Mark | null;
  /** What set the current state of its checks. */
  ci: Mark | null;
  activity: Mark | null;
  finished: Mark | null;
  /** The last event of the child itself. */
  said: (Mark & { readonly summary: string }) | null;
  named: NamedWait | null;
}

/** What each node of one epic waits for according to its events, and since which one. */
export class EpicLog {
  readonly nodes = new Map<string, NodeLog>();
  seq = 0;
  /** The database never gives the ID of a deleted row again, so it shows a rewritten history. */
  rowId = 0;

  apply(event: EpicEvent): void {
    const { kind, actor, patch, data, summary, seq, ts } = event;
    this.seq = seq;
    const mark: Mark = { seq, ts };
    const patches = asRecord(patch.nodes) ?? {};
    for (const [id, change] of Object.entries(patches)) {
      if (change === null) this.nodes.delete(id);
      else this.#change(this.#node(id), change as Json, mark);
    }

    const child = actor.startsWith("child:") ? `issue:${actor.slice("child:".length)}` : null;
    const showsLife = kind !== "child.stalled" && !kind.startsWith("hazard.");
    for (const id of new Set([event.node, child, ...Object.keys(patches)])) {
      if (!id || !showsLife || patches[id] === null) continue;
      this.#node(id).last = mark;
    }

    if (kind === "child.launched" && event.node) {
      Object.assign(this.#node(event.node), { said: null, named: null, finished: null });
    }
    if (child) {
      const node = this.#node(child);
      node.said = { ...mark, summary };
      node.named = namedWait(data.waits_on, mark);
      if (kind === "child.finished") node.finished = mark;
      // A child often writes its handoff last. It has still handed its work back.
      else if (kind !== "handoff.written") node.finished = null;
    }
  }

  #node(id: string): NodeLog {
    let node = this.nodes.get(id);
    if (!node) {
      node = {
        node: {},
        last: null,
        waiting: null,
        council: null,
        ci: null,
        activity: null,
        finished: null,
        said: null,
        named: null,
      };
      this.nodes.set(id, node);
    }
    return node;
  }

  #change(log: NodeLog, patch: Json, mark: Mark): void {
    const before = log.node;
    const after = mergePatch(before as Json, patch) as Partial<EpicNode>;
    log.node = after;
    if (after.status !== "waiting") log.waiting = null;
    else if (before.status !== "waiting") log.waiting = mark;

    const isOpen = ({ council }: Partial<EpicNode>) => council !== undefined && council.verdict === undefined;
    if (isOpen(after) && (!isOpen(before) || after.council?.round !== before.council?.round)) {
      log.council = mark;
    }
    const { ci } = after;
    // Checks of another commit are others, also when those before never ended.
    if (ci?.state !== before.ci?.state || ci?.head_sha !== before.ci?.head_sha) log.ci = ci ? mark : null;
    if (after.activity !== before.activity) log.activity = after.activity ? mark : null;
  }
}

function namedWait(value: unknown, mark: Mark): NamedWait | null {
  const named = asRecord(value);
  const kind = WAIT_KINDS.find((known) => known === named?.kind);
  if (!named || !kind) return null;
  const node = typeof named.node === "string" && NODE_ID_PATTERN.test(named.node) ? named.node : null;
  const leaseClass = LEASE_CLASSES.find((known) => known === named.class) ?? null;
  return { ...mark, kind, node, leaseClass };
}

/** Adds the new events to `log`, or starts over when the history was rewritten. */
export function syncLog(log: EpicLog | null, read: (fromSeq: number) => StoredEventRow[]): EpicLog {
  const rows = log && log.seq > 0 ? read(log.seq) : [];
  const isSame = log !== null && rows[0]?.id === log.rowId;
  const current = isSame ? log : new EpicLog();
  for (const { id, event } of isSame ? rows.slice(1) : read(1)) {
    current.apply(event);
    current.rowId = id;
  }
  return current;
}

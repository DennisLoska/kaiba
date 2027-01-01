import type { EpicEvent, EpicNode, Json } from "../../src/shared/contracts.ts";
import { mergePatch } from "../../src/shared/fold.ts";
import type { StoredEventRow } from "../db.ts";
import { asRecord } from "../sessions/adapter.ts";
import { isSameStatement, type Statement, statementInData, statementInText } from "./statement.ts";

/** An event, as the start of something. */
export interface Mark {
  readonly seq: number;
  readonly ts: string;
}

/** A statement with its source. */
interface Told extends Statement {
  readonly mark: Mark;
  /** In `data.waits_on` and not in a text. */
  readonly isNamed: boolean;
}

/** What a node says that it waits for, for as long as it says the same. */
export interface StatedWait extends Statement {
  readonly isNamed: boolean;
  readonly first: Mark;
  readonly latest: Mark;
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
  finished: Mark | null;
  /** From the last event of the child itself. */
  byChild: Told | null;
  byActivity: Told | null;
  stated: StatedWait | null;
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

    const isNode = (id: string) => this.nodes.get(id)?.node.type !== undefined;
    /** The activity counts as said again when the event sets it to the same text. */
    const toldByActivity = (id: string): Told | null => {
      const { activity } = asRecord(patches[id]) ?? {};
      const said = typeof activity === "string" ? statementInText(activity, id, isNode) : null;
      return said && { ...said, mark, isNamed: false };
    };
    for (const [id, change] of Object.entries(patches)) {
      if (Object.hasOwn(asRecord(change) ?? {}, "activity")) this.#node(id).byActivity = toldByActivity(id);
    }
    if (kind === "child.launched" && event.node) {
      const byActivity = toldByActivity(event.node);
      Object.assign(this.#node(event.node), { byChild: null, byActivity, finished: null });
    }
    if (child) {
      const node = this.#node(child);
      const named = statementInData(data.waits_on, child, isNode);
      const said = named ?? statementInText(summary, child, isNode);
      node.byChild = said && { ...said, mark, isNamed: named !== null };
      // An activity from before is no longer true when the child now says something else.
      if (!said) node.byActivity = toldByActivity(child);
      if (kind === "child.finished") node.finished = mark;
      // A child often writes its handoff last. It has still handed its work back.
      else if (kind !== "handoff.written") node.finished = null;
    }
    for (const id of new Set([event.node, child, ...Object.keys(patches)])) {
      const node = id ? this.nodes.get(id) : undefined;
      if (node) node.stated = nextStated(node);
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
        finished: null,
        byChild: null,
        byActivity: null,
        stated: null,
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
  }
}

/** The same wait keeps its first event, also when another source says it. */
function nextStated({ byChild, byActivity, stated }: NodeLog): StatedWait | null {
  const isActivity = byActivity && !byChild?.isNamed && byActivity.mark.seq > (byChild?.mark.seq ?? 0);
  const told = isActivity ? byActivity : byChild;
  if (!told) return null;
  const { mark, ...statement } = told;
  if (!stated || !isSameStatement(stated, told)) return { ...statement, first: mark, latest: mark };
  return { ...statement, first: stated.first, latest: mark.seq > stated.latest.seq ? mark : stated.latest };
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

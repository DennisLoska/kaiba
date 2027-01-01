import type { EpicEvent, EpicNode, Json } from "../../src/shared/contracts.ts";
import { mergePatch } from "../../src/shared/fold.ts";
import type { WaitKind } from "../../src/shared/waits.ts";
import type { StoredEventRow } from "../db.ts";
import { asRecord } from "../sessions/adapter.ts";
import { type Statement, statementInData, statementInText } from "./statement.ts";

/** An event, as the start of something. */
export interface Mark {
  readonly seq: number;
  readonly ts: string;
}

export const eventId = ({ seq }: Mark): string => `event:${seq}`;

/**
 * Something that a node waits for. It is the same object for as long as any source says it, so its first
 * event is its ID, whichever source says it now.
 */
export interface EventWait {
  readonly kind: WaitKind;
  /**
   * Which one: a node, `round 2`, a lease class or the commit of the checks. Null while no source has said
   * that. The next source that does then means this one.
   */
  about: string | null;
  readonly first: Mark;
}

/** The sources in the events, and the one that counts most first. */
const SOURCES = ["named", "council", "ci", "finished", "text", "status"] as const;
export type WaitSource = (typeof SOURCES)[number];
/** As `SOURCES`, but by who says it. What the child says stays true below a later activity. */
type Speaker = "council" | "ci" | "child" | "activity" | "finished" | "status";

/** A statement with its source. */
interface Told extends Statement {
  readonly mark: Mark;
  /** In `data.waits_on` and not in a text. */
  readonly isNamed: boolean;
}

/** What a node says that it waits for. */
export interface StatedWait extends Statement {
  readonly isNamed: boolean;
  readonly first: Mark;
  /** When it last said so. */
  readonly latest: Mark;
}

export interface NodeLog {
  /** Folded from the events, to see what each of them changed. */
  node: Partial<EpicNode>;
  /** The last event that shows life. */
  last: Mark | null;
  /** What set the current state of its checks. */
  ci: Mark | null;
  isFinished: boolean;
  /** From the last event of the child itself. */
  byChild: Told | null;
  byActivity: Told | null;
  stated: StatedWait | null;
  waits: Partial<Record<Speaker, EventWait>>;
  /** What counts now, by `SOURCES`. */
  causes: readonly { readonly source: WaitSource; readonly wait: EventWait }[];
  /** Every time in which it said that it waits for a graphics card. A claim can overlap with one of them. */
  readonly gpu: { readonly first: Mark; end: Mark | null }[];
  /** When the child said something, or a wait for a graphics card ended. */
  readonly breaks: number[];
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
      const node = this.#node(event.node);
      Object.assign(node, { byChild: null, byActivity: toldByActivity(event.node), isFinished: false });
      node.breaks.push(Date.parse(ts));
    }
    if (child) {
      const node = this.#node(child);
      const named = statementInData(data.waits_on, child, isNode);
      const said = named ?? statementInText(summary, child, isNode);
      node.byChild = said && { ...said, mark, isNamed: named !== null };
      // An activity from before is no longer true when the child now says something.
      node.byActivity = toldByActivity(child);
      if (kind === "child.finished") node.isFinished = true;
      // A child often writes its handoff last. It has still handed its work back.
      else if (kind !== "handoff.written") node.isFinished = false;
      node.breaks.push(Date.parse(ts));
    }
    for (const id of new Set([event.node, child, ...Object.keys(patches)])) {
      const node = id ? this.nodes.get(id) : undefined;
      if (node) updateWaits(node, mark);
    }
  }

  #node(id: string): NodeLog {
    let node = this.nodes.get(id);
    if (!node) {
      node = {
        node: {},
        last: null,
        ci: null,
        isFinished: false,
        byChild: null,
        byActivity: null,
        stated: null,
        waits: {},
        causes: [],
        gpu: [],
        breaks: [],
      };
      this.nodes.set(id, node);
    }
    return node;
  }

  #change(log: NodeLog, patch: Json, mark: Mark): void {
    const before = log.node;
    const after = mergePatch(before as Json, patch) as Partial<EpicNode>;
    log.node = after;
    const { ci } = after;
    // Checks of another commit are others, also when those before never ended.
    if (ci?.state !== before.ci?.state || ci?.head_sha !== before.ci?.head_sha) log.ci = ci ? mark : null;
  }
}

/**
 * Decides after an event what the node waits for, over all sources at once. A source that says what another
 * one has said, or that says it less exactly, means the same wait. A wait that no source says any more is
 * over, and the next one of its kind is new.
 */
function updateWaits(log: NodeLog, mark: Mark): void {
  const { node, byChild, byActivity, waits: before } = log;
  const { council, ci } = node;
  const round = council && council.verdict === undefined ? `round ${council.round}` : null;
  const commit = (ci?.state === "pending" && ci.head_sha) || null;
  // A node has one council round and the checks of one commit at a time, so these are over.
  const isOver = ({ kind, about }: EventWait) =>
    (kind === "child" && round !== null && about !== round && Boolean(about?.startsWith("round "))) ||
    (kind === "ci" && commit !== null && about !== null && about !== commit);
  const open = new Set(Object.values(before).filter((wait) => !isOver(wait)));

  const shown = log.causes[0]?.wait;
  const find = (kind: WaitKind, about: string | null): EventWait | undefined => {
    const all = [...open].filter((wait) => wait.kind === kind);
    if (about !== null) return all.find((wait) => wait.about === about) ?? all.find((wait) => wait.about === null);
    // An agent that says less than before means the wait that it was asked about, if there is one.
    return shown && all.includes(shown) ? shown : all[0];
  };
  const waits: NodeLog["waits"] = {};
  const say = (speaker: Speaker, kind: WaitKind, about: string | null) => {
    const wait = find(kind, about) ?? { kind, about, first: mark };
    wait.about ??= about;
    open.add(wait);
    waits[speaker] = wait;
  };
  const isActivity = byActivity && !byChild?.isNamed && byActivity.mark.seq > (byChild?.mark.seq ?? 0);
  const told = isActivity ? byActivity : byChild;

  // The exact ones first, so the words of the agent find them.
  if (round !== null) say("council", "child", round);
  if (ci?.state === "pending") say("ci", "ci", commit);
  if (byChild) say("child", byChild.kind, aboutOf(byChild));
  if (byActivity) say("activity", byActivity.kind, aboutOf(byActivity));
  if (log.isFinished) say("finished", "coordinator", null);
  if (node.status === "waiting") say("status", "unknown", null);

  const current = waits[isActivity ? "activity" : "child"];
  log.waits = waits;
  log.stated = told && current ? toStated(told, current, log.stated) : null;
  const bySource: Partial<Record<WaitSource, EventWait>> = {
    named: told?.isNamed ? current : undefined,
    text: told?.isNamed ? undefined : current,
    council: waits.council,
    ci: waits.ci,
    finished: waits.finished,
    status: waits.status,
  };
  log.causes = SOURCES.flatMap((source) => {
    const wait = bySource[source];
    return wait ? [{ source, wait }] : [];
  });

  const gpu = Object.values(waits).find(({ kind }) => kind === "gpu");
  const span = log.gpu.at(-1);
  if (span?.end === null && span.first !== gpu?.first) {
    span.end = mark;
    log.breaks.push(Date.parse(mark.ts));
  }
  if (gpu && span?.first !== gpu.first) log.gpu.push({ first: gpu.first, end: null });
}

/** What a statement says about its kind. An agent can also name fields that do not belong to it. */
const aboutOf = ({ kind, target, leaseClass }: Statement): string | null =>
  kind === "child" ? target : kind === "lease" ? leaseClass : null;

function toStated(
  { mark, ...statement }: Told,
  { first }: EventWait,
  before: StatedWait | null,
): StatedWait {
  const isLater = before?.first === first && before.latest.seq > mark.seq;
  return { ...statement, first, latest: isLater ? before.latest : mark };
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

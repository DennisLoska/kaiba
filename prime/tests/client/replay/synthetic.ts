import type {
  EpicEvent,
  EventKind,
  JsonObject,
  NodeStatus,
} from "../../../src/shared/contracts.ts";

const START = Date.parse("2026-02-01T08:00:00.000Z");
const FLOW = ["running", "waiting", "running", "waiting", "merged"] as const;
const KINDS = ["child.checkpoint", "pr.opened", "council.started", "council.finished"] as const;

/** A made-up epic of any size. The same arguments give the same events. */
export function syntheticEpic(nodeCount: number, eventCount: number): EpicEvent[] {
  const events: EpicEvent[] = [];
  const emit = (kind: EventKind, node: string | undefined, summary: string, patch: JsonObject) => {
    const seq = events.length + 1;
    events.push({
      v: 1,
      id: `00000000-0000-4000-8000-${String(seq).padStart(12, "0")}`,
      epic_id: "example-large-1",
      seq,
      ts: new Date(START + seq * 7_000).toISOString(),
      kind,
      actor: node ? `child:${node.split(":")[1]}` : "coordinator",
      target: "coordinator",
      ...(node ? { node } : {}),
      severity: seq % 97 === 0 ? "warn" : "info",
      summary,
      provenance: "live",
      patch,
      data: {},
    });
  };
  const id = (index: number) => `issue:${index + 1}`;
  const perWave = 20;

  emit("epic.started", undefined, "Epic opened", {
    epic: {
      title: "A large synthetic epic",
      repo: "example/large",
      issue: 1,
      url: "https://github.com/example/large/issues/1",
      status: "active",
      phase: "execution",
      provenance: "live",
    },
  });
  for (let index = 0; index < nodeCount; index += 1) {
    const wave = Math.floor(index / perWave) + 1;
    const edges: JsonObject = {};
    for (const back of [perWave, perWave + 3]) {
      if (index >= back) edges[`${id(index - back)}->${id(index)}`] = { kind: "depends_on" };
    }
    const node = { type: "issue", label: `Synthetic issue ${index + 1}`, status: "pending", wave };
    emit("child.launched", id(index), `Issue ${index + 1} planned`, {
      nodes: { [id(index)]: node },
      edges,
    });
  }
  for (let turn = 0; events.length < eventCount; turn += 1) {
    const node = id(turn % nodeCount);
    const round = Math.floor(turn / nodeCount);
    const status: NodeStatus = FLOW[Math.min(round, FLOW.length - 1)] ?? "merged";
    emit(KINDS[round % KINDS.length] ?? "note", node, `Step ${round + 1} of ${node}`, {
      nodes: { [node]: { status, activity: `Step ${round + 1}` } },
    });
  }
  return events;
}

import { randomUUID } from "node:crypto";
import type { JsonSchema } from "@pelen/kit/ai";
import { type ChatTool, toolCustomResult } from "@pelen/kit/chat/server";
import { EPIC_VIEWS, type EpicView } from "../../src/client/lib/route.ts";
import { ACTION_PART, MAX_GOAL_CHARS, OPEN_PART, type OpenPart, type RunKind } from "../../src/shared/ai.ts";
import {
  EPIC_ID_PATTERN,
  type EpicEvent,
  type EpicState,
  EVENT_KINDS,
  MAX_EVENT_PAGE,
  NODE_ID_PATTERN,
  SEVERITIES,
  type WorldSnapshot,
} from "../../src/shared/contracts.ts";
import type { KaibaDb } from "../db.ts";
import { normalizeIsoTimestamp } from "../fs-util.ts";
import { asRecord } from "../sessions/adapter.ts";
import { redactSecrets } from "../sessions/redact.ts";
import type { SessionService } from "../sessions/service.ts";
import type { KaibaSystemService } from "../system.ts";
import type { Truth } from "../truth/index.ts";
import type { WaitTracker } from "../waits/tracker.ts";
import type { ActionStore } from "./actions.ts";
import { epicAddress } from "./page.ts";
import { untrusted, WholeList } from "./untrusted.ts";

/** An epic with more nodes only shows the ID, status and label of each one. */
const MAX_FULL_NODES = 50;
const MAX_EVENTS = 50;
const MAX_NODE_EVENTS = 20;
const MAX_NODE_SESSIONS = 3;
const MAX_RUNNING_NODES = 12;
const MAX_LABEL_CHARS = 120;

export interface ToolOptions {
  readonly db: Pick<KaibaDb, "listEpics" | "getEpicDetail" | "getEpicEvents">;
  readonly sessions: Pick<SessionService, "list" | "tail">;
  /** Only to read. The chat cannot send the message to a stuck agent. */
  readonly waits: Pick<WaitTracker, "counts" | "view">;
  readonly truth: Pick<Truth, "view">;
  readonly getWorld: () => Promise<WorldSnapshot>;
  readonly system: Pick<KaibaSystemService, "sampler">;
  readonly actions: Pick<ActionStore, "propose">;
  /** Gets what a tool did not expect. The model only learns that the tool failed. */
  readonly onError: (error: unknown) => void;
}

type StoredEpic = NonNullable<ReturnType<KaibaDb["getEpicDetail"]>>;
type Args = Readonly<Record<string, unknown>>;

/** A wrong argument. The model gets the message, so it never repeats the argument. */
class ArgumentError extends Error {
  override name = "ArgumentError";
}

const text = (description: string, extra: JsonSchema = {}) => ({ type: "string", description, ...extra });
const EPIC_ID = text("The ID of an epic from list_epics, such as example-app-42");
const NODE_ID = text("The ID of a node of the epic from get_epic, such as issue:43");

const NOT_READY = "While waits_ready is false, more agents can wait than it says.";

function parameters(properties: JsonSchema, required: readonly string[] = Object.keys(properties)): JsonSchema {
  return { type: "object", properties, required, additionalProperties: false };
}

/**
 * The tools of the chat. They read Kaiba, move the page of the user and propose runs. None of them
 * starts or confirms anything, and no result has the ID of an action.
 */
export function createTools(options: ToolOptions): ChatTool<unknown>[] {
  const { db, sessions, waits, truth, getWorld, system, actions, onError } = options;

  const tool = (
    name: string,
    activity: string,
    description: string,
    schema: JsonSchema,
    run: (args: Args, signal: AbortSignal) => unknown,
  ): ChatTool<unknown> => ({
    name,
    description,
    parameters: schema,
    resolveActivityLabel: () => activity,
    summarize: (result) => {
      const error = asRecord(result)?.error;
      return typeof error === "string" ? error : "Done";
    },
    async execute(args, { signal }) {
      try {
        return await run(asRecord(args) ?? {}, signal);
      } catch (error) {
        if (error instanceof ArgumentError) return { error: error.message };
        if (!signal.aborted) onError(error);
        return { error: "The tool failed" };
      }
    },
  });
  const reader = (...[name, activity, description, schema, run]: Parameters<typeof tool>) =>
    tool(name, activity, description, schema, async (args, signal) => untrusted(await run(args, signal)));

  const readEpic = (args: Args): StoredEpic => {
    const id = args.epic_id;
    const detail = typeof id === "string" && EPIC_ID_PATTERN.test(id) ? db.getEpicDetail(id) : null;
    if (!detail) throw new ArgumentError("There is no epic with this epic_id. list_epics has all of them");
    return detail;
  };
  const readNodeId = ({ state }: StoredEpic, id: unknown): string => {
    if (typeof id === "string" && NODE_ID_PATTERN.test(id) && Object.hasOwn(state.nodes, id)) return id;
    throw new ArgumentError("The epic has no node with this ID. get_epic has all of them");
  };

  /** What each agent of an epic waits for, and the message that it got for that. */
  const readWaits = (state: EpicState) => {
    const { waits: current, wait_messages, waits_ready } = waits.view(state);
    const rows = current.map(({ id, node, level, on, detail, target, since, last_activity_at }) => {
      const sent = wait_messages.find((message) => message.node === node && message.wait_id === id);
      const message = sent ? { sent_at: sent.sent_at, automatic: sent.automatic, status: sent.status } : null;
      return { node_id: node, level, waits_for: on, detail, target, since, last_activity_at, message };
    });
    return { waits_ready, rows };
  };

  const allEvents = (epicId: string): EpicEvent[] => {
    const events: EpicEvent[] = [];
    for (let after = 0; ; after = events.at(-1)?.seq ?? after) {
      const page = db.getEpicEvents(epicId, after, MAX_EVENT_PAGE);
      events.push(...(page?.events ?? []));
      if (!page?.has_more) return events;
    }
  };

  /** What the sessions of a node did last. */
  const readSessions = async (epicId: string, nodeId: string) => {
    const found = (await sessions.list(epicId, nodeId)) ?? [];
    const latest = await Promise.all(
      found.slice(0, MAX_NODE_SESSIONS).map(async ({ id, provider, title, matchType, branch, updatedAt, held }) => {
        const tail = await sessions.tail(id, undefined);
        const last = (role: string) => tail?.entries.findLast((entry) => entry.role === role)?.text ?? null;
        return {
          provider,
          title,
          matched_by: matchType,
          branch,
          updated_at: updatedAt,
          held_by_a_process: held,
          latest_words: last("assistant"),
          latest_tool: last("tool"),
        };
      }),
    );
    return { total: found.length, latest };
  };

  const open = (address: string, label: string) => {
    const part: OpenPart = { address, label: redactSecrets(label).slice(0, MAX_LABEL_CHARS) };
    return toolCustomResult(
      { opened: address },
      [{ type: "custom", id: `open-${randomUUID()}`, kind: OPEN_PART, data: { ...part } }],
      `Opened ${part.label}`,
    );
  };

  const propose = (kind: RunKind) => async (args: Args) => {
    const result = await actions.propose({ kind, repo: args.repo, goal: args.goal });
    if (!result.ok) throw new ArgumentError(result.error);
    const { id, ...action } = result.value;
    // Only the part has the ID. The kit sends parts to the page and never to the model.
    return toolCustomResult(
      {
        status: "waiting_for_the_user",
        repo: action.repo,
        note: "A card shows the run. It starts only when the user confirms it there. You cannot confirm it.",
      },
      [{ type: "custom", id: `action-${id}`, kind: ACTION_PART, data: { id, ...action } }],
      "Waiting for the user",
    );
  };
  const RUN = parameters({
    repo: text("The repo as owner/name. It must be the repo of an epic in Kaiba"),
    goal: text("What to do, as the agent and the user will read it", { maxLength: MAX_GOAL_CHARS }),
  });

  return [
    reader(
      "get_resources",
      "Reading the resources",
      "CPU, memory, GPUs, disks, temp space, leases, capacity and the quota of the AI providers.",
      parameters({}),
      async (_args, signal) => {
        const [snapshot, world] = await Promise.all([system.sampler.sample(signal), getWorld()]);
        const { cores, ...cpu } = snapshot.cpu;
        const { leases, capacity, gpus, tmp, quota } = world;
        const host = { ...snapshot, cpu: { ...cpu, core_count: cores.length } };
        return { host, gpu_workloads: gpus, leases, capacity, tmp, quota };
      },
    ),
    reader(
      "get_world_state",
      "Reading the world",
      "The whole snapshot of the host: leases, capacity, GPUs, temp space, Postgres, quota, emulators and agents.",
      parameters({}),
      () => getWorld(),
    ),
    reader(
      "get_running_agents",
      "Looking at the agents",
      "What agents do now: the processes of each provider, and for each running node of an active epic its " +
        "sessions, whether a process holds them, and their latest words and tool.",
      parameters({}),
      async (_args, signal) => {
        const { agents } = await getWorld();
        const running = db
          .listEpics()
          .filter(({ status }) => status === "active")
          .flatMap(({ epic_id }) =>
            Object.entries(db.getEpicDetail(epic_id)?.state.nodes ?? {})
              .filter(([, node]) => node.status === "running")
              .map(([node_id, node]) => ({ epic_id, node_id, label: node.label, activity: node.activity })),
          );
        const nodes = [];
        // One after the other, as each one can read many files.
        for (const node of running.slice(0, MAX_RUNNING_NODES)) {
          signal.throwIfAborted();
          nodes.push({ ...node, sessions: await readSessions(node.epic_id, node.node_id) });
        }
        return { processes: agents, running_nodes: { total: running.length, nodes } };
      },
    ),
    reader(
      "list_epics",
      "Listing the epics",
      "All epics with their repo, status, phase, and the number of nodes, pull requests, open hazards and agents " +
        `that wait for long. ${NOT_READY}`,
      parameters({}),
      () => {
        let waits_ready = true;
        const epics = db.listEpics((state) => {
          waits_ready &&= waits.view(state).waits_ready;
          return { waits: waits.counts(state), health: truth.view(state).health };
        });
        return { total: epics.length, waits_ready, epics };
      },
    ),
    reader(
      "get_epic",
      "Reading the epic",
      "One epic with its nodes, what their agents wait for, edges, hazards and handoffs. A large epic only has the " +
        `ID, status and label of each node, and analyze_node has the rest. ${NOT_READY}`,
      parameters({ epic_id: EPIC_ID }),
      (args) => {
        const { state, hazards, handoffs, has_summary } = readEpic(args);
        const entries = Object.entries(state.nodes);
        const { waits_ready, rows } = readWaits(state);
        const isLarge = entries.length > MAX_FULL_NODES;
        // What matters most comes first, because a result that is too large loses its last fields.
        const nodes = entries.map(([node_id, { type, label, status, wave, pr, activity }]) => ({
          node_id,
          status,
          label,
          ...(isLarge ? {} : { type, wave, activity, pr: pr && { number: pr.number, state: pr.state } }),
        }));
        return {
          epic_id: state.epic_id,
          nodes: {
            total: nodes.length,
            nodes: new WholeList(nodes),
            by_status: countBy(nodes, ({ status }) => status),
          },
          waits_ready,
          waits: rows,
          edges: Object.entries(state.edges).map(([edge, { kind }]) => `${edge} (${kind})`),
          epic: state.epic,
          updated_at: state.updated_at,
          hazards,
          handoffs: handoffs.map(({ issue, status, blockers, notes, ts }) => ({ issue, status, blockers, notes, ts })),
          has_summary,
        };
      },
    ),
    reader(
      "analyze_node",
      "Looking at the node",
      "One node of an epic with what its agent waits for, what comes before and after it, its hazards, handoff, " +
        `latest events and sessions. ${NOT_READY}`,
      parameters({ epic_id: EPIC_ID, node_id: NODE_ID }),
      async (args) => {
        const detail = readEpic(args);
        const nodeId = readNodeId(detail, args.node_id);
        const { state, hazards, handoffs } = detail;
        const { waits_ready, rows } = readWaits(state);
        const edges = Object.entries(state.edges).map(([edge, { kind }]) => {
          const [from = "", to = ""] = edge.split("->");
          return { from, to, kind };
        });
        const withStatus = (id: string, kind: string) => ({ node_id: id, kind, status: state.nodes[id]?.status });
        const events = allEvents(state.epic_id).filter(({ node }) => node === nodeId);
        return {
          node_id: nodeId,
          node: state.nodes[nodeId],
          waits_ready,
          wait: rows.find(({ node_id }) => node_id === nodeId) ?? null,
          comes_after: edges.filter(({ to }) => to === nodeId).map(({ from, kind }) => withStatus(from, kind)),
          comes_before: edges.filter(({ from }) => from === nodeId).map(({ to, kind }) => withStatus(to, kind)),
          hazards: hazards.filter(({ node }) => node === nodeId),
          handoff: handoffs.find(({ issue }) => nodeId === `issue:${issue}`) ?? null,
          events: { total: events.length, newest_first: newest(events, MAX_NODE_EVENTS) },
          sessions: await readSessions(state.epic_id, nodeId),
        };
      },
    ),
    reader(
      "analyze_events",
      "Reading the events",
      "The events of an epic, counted by kind and severity, with the latest ones. Every filter is optional.",
      parameters(
        {
          epic_id: EPIC_ID,
          node_id: NODE_ID,
          kind: text("The kind of the events", { enum: EVENT_KINDS }),
          severity: text("The severity of the events", { enum: SEVERITIES }),
          since: text("The earliest time, such as 2026-01-05T10:00:00Z"),
          until: text("The latest time, such as 2026-01-05T12:00:00Z"),
        },
        ["epic_id"],
      ),
      (args) => {
        const detail = readEpic(args);
        const nodeId = args.node_id === undefined ? null : readNodeId(detail, args.node_id);
        const kind = readOption(args, "kind", EVENT_KINDS);
        const severity = readOption(args, "severity", SEVERITIES);
        const since = readTime(args, "since");
        const until = readTime(args, "until");
        const events = allEvents(detail.state.epic_id).filter(
          (event) =>
            (nodeId === null || event.node === nodeId) &&
            (kind === null || event.kind === kind) &&
            (severity === null || event.severity === severity) &&
            (since === null || event.ts >= since) &&
            (until === null || event.ts <= until),
        );
        return {
          total: events.length,
          by_kind: countBy(events, (event) => event.kind),
          by_severity: countBy(events, (event) => event.severity),
          first_at: events[0]?.ts ?? null,
          last_at: events.at(-1)?.ts ?? null,
          newest_first: newest(events, MAX_EVENTS),
        };
      },
    ),
    tool(
      "open_epic",
      "Opening the epic",
      "Shows an epic on the page of the user.",
      parameters({ epic_id: EPIC_ID, view: text("The view of the epic", { enum: EPIC_VIEWS }) }, ["epic_id"]),
      (args) => {
        const { state, has_summary } = readEpic(args);
        const view: EpicView = readOption(args, "view", EPIC_VIEWS) ?? "canvas";
        if (view === "summary" && !has_summary) throw new ArgumentError("This epic has no summary yet");
        return open(epicAddress(state.epic_id, view), state.epic.title);
      },
    ),
    tool(
      "open_node",
      "Opening the node",
      "Shows a node of an epic on the canvas of the user.",
      parameters({ epic_id: EPIC_ID, node_id: NODE_ID }),
      (args) => {
        const detail = readEpic(args);
        const nodeId = readNodeId(detail, args.node_id);
        const label = detail.state.nodes[nodeId]?.label ?? nodeId;
        return open(epicAddress(detail.state.epic_id, "canvas", nodeId), label);
      },
    ),
    tool(
      "curate_epic",
      "Preparing an epic",
      "Proposes a run that plans an epic for a large goal and works on it. It starts nothing: the user has to confirm it.",
      RUN,
      propose("kaiba"),
    ),
    tool(
      "trigger_oneshot",
      "Preparing a one-shot run",
      "Proposes a run that makes one change up to its pull request. It starts nothing: the user has to confirm it.",
      RUN,
      propose("oneshot"),
    ),
  ];
}

const toEventRow = ({ seq, ts, kind, actor, node, severity, summary, data }: EpicEvent) => ({
  seq,
  ts,
  kind,
  actor,
  node,
  severity,
  summary,
  data,
});

/** The newest first, because a result that is too large loses the end of its lists. */
const newest = (events: readonly EpicEvent[], count: number) => events.slice(-count).reverse().map(toEventRow);

function countBy<T>(list: readonly T[], keyOf: (item: T) => string): Record<string, number> {
  return Object.fromEntries([...Map.groupBy(list, keyOf)].map(([key, items]) => [key, items.length]));
}

/** One of `values`, or null without the argument. */
function readOption<const T extends string>(args: Args, name: string, values: readonly T[]): T | null {
  const value = args[name];
  if (value === undefined) return null;
  if (values.includes(value as T)) return value as T;
  throw new ArgumentError(`${name} must be one of ${values.join(", ")}`);
}

/** A time in the form of the events, which sorts as text. Null without the argument. */
function readTime(args: Args, name: string): string | null {
  if (args[name] === undefined) return null;
  const time = normalizeIsoTimestamp(args[name]);
  if (time === null) throw new ArgumentError(`${name} must be a time such as 2026-01-05T10:00:00Z`);
  return time;
}

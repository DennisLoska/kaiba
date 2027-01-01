import { type ChatTool, toolCustomResult } from "@pelen/kit/chat/server";
import { CHAT_PATH, EPICS_PATH, KAIBA_PATH, nodeChatPath, SETTINGS_PATH, WORLD_PATH } from "../../src/client/lib/route.ts";
import { MESSAGE_PART } from "../../src/shared/ai.ts";
import type { EpicState } from "../../src/shared/contracts.ts";
import { MAX_MESSAGE_CHARS } from "../../src/shared/sessions.ts";
import { observedState } from "../../src/shared/epic-list.ts";
import type { ThreadQuestion } from "../../src/shared/truth.ts";
import { isOpenEpic } from "../waits/derive.ts";
import { findNodes, type FoundNode, theOne } from "./find.ts";
import { agentOf } from "./messages.ts";
import { shownOn } from "./page.ts";
import { type Args, ArgumentError, EPIC_ID, NODE_ID, parameters, readOption, text, type Toolkit, type ToolTurn } from "./toolkit.ts";
import type { ToolOptions } from "./tools.ts";
import { untrusted, WholeList } from "./untrusted.ts";

const MAX_QUERY_CHARS = 200;
const MAX_FOUND = 20;
const MAX_CHAT_ENTRIES = 20;
const MAX_AUTOPILOT_ACTIONS = 20;

const PAGES = {
  kaiba: KAIBA_PATH,
  epics: EPICS_PATH,
  world: WORLD_PATH,
  chat: CHAT_PATH,
  settings: SETTINGS_PATH,
} as const;
const PAGE_LABELS: Record<keyof typeof PAGES, string> = {
  kaiba: "Kaiba",
  epics: "Epics",
  world: "World",
  chat: "Chat",
  settings: "Settings",
};
type PageName = keyof typeof PAGES;
const PAGE_NAMES = Object.keys(PAGES) as PageName[];

const OPTIONAL_EPIC = text("Only this epic, by its ID. All open epics without it");

/** The tools that find the agents of the epics, open their chats and prepare messages for them. */
export function createAgentTools(options: ToolOptions, kit: Toolkit): ChatTool<ToolTurn>[] {
  const { db, sessions, waits, truth, messages, autopilot, now = Date.now } = options;
  const { tool, reader, readEpic, readNodeId, open, whyClick } = kit;

  const minutesSince = (since: string | null) =>
    since === null ? null : Math.max(0, Math.floor((now() - Date.parse(since)) / 60_000));
  const nowText = () => new Date(now()).toISOString();

  /** The epic of the argument, or all that are open. */
  const epicsOf = (args: Args): EpicState[] => {
    if (args.epic_id !== undefined) return [readEpic(args).state];
    return allEpics().filter(isOpen);
  };
  const isOpen = (state: EpicState) => isOpenEpic(observedState(state, truth.view(state).truth));
  const allEpics = (): EpicState[] =>
    db.listEpics().flatMap(({ epic_id }) => db.getEpicDetail(epic_id)?.state ?? []);

  const toQuestion = (question: ThreadQuestion | null | undefined) =>
    question?.questions.map(({ question, options, multi }) => ({
      question,
      options: options.map(({ label }) => label),
      several_answers: multi,
    }));

  const toMatches = (found: readonly FoundNode[], shownEpic: string | undefined) => {
    const views = new Map<EpicState, ReturnType<typeof truth.view>>();
    return found.map(({ state, nodeId, node }) => {
      const view = views.get(state) ?? truth.view(state);
      views.set(state, view);
      const { status, thread, pr } = view.truth.nodes[nodeId] ?? { status: node.status, thread: null, pr: null };
      return {
        epic_id: state.epic_id,
        node_id: nodeId,
        label: node.label,
        status,
        epic_title: state.epic.title,
        epic_status: view.truth.epic.status,
        epic_health: view.health.state,
        repo: node.repo ?? state.epic.repo,
        agent: thread && { state: thread.state, since: thread.since },
        pr: (pr ?? node.pr)?.number,
        is_on_the_page: state.epic_id === shownEpic,
      };
    });
  };

  return [
    tool(
      "find_node",
      "Looking for the node",
      "Finds nodes by the number of their issue or pull request, by words of their name, or by words of their epic, " +
        'with their status. Call it first when the user says something like "node 12" or "the login one". ' +
        "`result` is `one`, `several` or `none`.",
      parameters(
        { query: text("What the user calls it, such as 12 or login page", { maxLength: MAX_QUERY_CHARS }), epic_id: OPTIONAL_EPIC },
        ["query"],
      ),
      (args, _signal, { page }) => {
        const { query } = args;
        if (typeof query !== "string" || query.trim() === "" || query.length > MAX_QUERY_CHARS) {
          throw new ArgumentError(`query must be a text of 1 to ${MAX_QUERY_CHARS} characters`);
        }
        const shown = shownOn(page);
        const states = args.epic_id === undefined ? allEpics() : [readEpic(args).state];
        const found = findNodes(states, query);
        const one = theOne(found, shown);
        const rank = (each: FoundNode) =>
          each === one ? 0 : each.state.epic_id === shown?.epicId ? 1 : isOpen(each.state) ? 2 : 3;
        const sorted = found.toSorted((a, b) => rank(a) - rank(b));
        const matches = toMatches(sorted.slice(0, MAX_FOUND), shown?.epicId);
        const data = untrusted({ total: found.length, matches: new WholeList(matches) });
        if (one) return { result: "one", node: { epic_id: one.state.epic_id, node_id: one.nodeId }, ...data };
        return found.length === 0
          ? { result: "none", next: "Say that no node fits, or look for other words.", ...data }
          : { result: "several", next: "Ask the user which one they mean. Do not choose one yourself.", ...data };
      },
    ),
    reader(
      "list_jobs",
      "Looking at the jobs",
      "Who works right now, on what and since when, over all open epics or one. The longest job comes first. It also " +
        "counts the nodes that wait and what stands still.",
      parameters({ epic_id: OPTIONAL_EPIC }, []),
      (args) => {
        const epics = epicsOf(args).map((state) => ({ state, view: truth.view(state) }));
        const jobs = epics.flatMap(({ state, view }) => {
          const { nodes, coordinator } = view.truth;
          const row = (since: string | null) => ({ since, minutes: minutesSince(since) });
          const epic = { epic_id: state.epic_id, epic_title: state.epic.title };
          const ofNodes = Object.entries(state.nodes).flatMap(([node_id, node]) => {
            const { status, thread } = nodes[node_id] ?? { status: node.status, thread: null };
            const isWorking = thread?.state === "running";
            // A phase only stands for its nodes.
            if (node.type === "phase" || !(isWorking || status === "running")) return [];
            const since = (isWorking ? thread.since : node.started_at) ?? null;
            const program = thread?.host ?? null;
            return [{ ...epic, node_id, label: node.label, ...row(since), status, program, activity: node.activity }];
          });
          const ofCoordinator =
            coordinator?.state === "running"
              ? [{ ...epic, node_id: null, label: "The coordinator of the epic", ...row(coordinator.since), program: coordinator.host }]
              : [];
          return [...ofNodes, ...ofCoordinator];
        });
        const count = (of: (epic: (typeof epics)[number]) => number) => epics.reduce((sum, epic) => sum + of(epic), 0);
        return {
          now: nowText(),
          total: jobs.length,
          waiting_nodes: count(({ view }) => Object.values(view.truth.nodes).filter(({ status }) => status === "waiting").length),
          blockers: count(({ view }) => view.health.blockers.length),
          unread_sources: [...new Set(epics.flatMap(({ view }) => view.truth.unread))],
          jobs: new WholeList(jobs.toSorted((a, b) => (b.minutes ?? -1) - (a.minutes ?? -1))),
        };
      },
    ),
    reader(
      "list_blockers",
      "Looking at what is stuck",
      "What stands still, why and for how long, over all open epics or one. The oldest comes first. `question`: an " +
        "agent waits for an answer. `limit`: its quota is used up. `released`: what it waited for is over, and it does " +
        "not go on. `quiet`: nothing has happened for a long time. While waits_ready is false, there can be more.",
      parameters({ epic_id: OPTIONAL_EPIC }, []),
      (args) => {
        const epics = epicsOf(args);
        const blockers = epics.flatMap((state) => {
          const { truth: observed, health } = truth.view(state);
          return health.blockers.map(({ node, kind, since, summary }) => {
            const thread = node === null ? observed.coordinator : observed.nodes[node]?.thread;
            return {
              epic_id: state.epic_id,
              epic_title: state.epic.title,
              node_id: node,
              label: node === null ? "The coordinator of the epic" : state.nodes[node]?.label,
              kind,
              since,
              minutes: minutesSince(since),
              summary,
              questions: kind === "question" ? toQuestion(thread?.question) : undefined,
              reset_at: kind === "limit" ? thread?.reset_at : undefined,
            };
          });
        });
        return {
          now: nowText(),
          waits_ready: epics.every((state) => waits.view(state).waits_ready),
          total: blockers.length,
          blockers: new WholeList(blockers.toSorted((a, b) => (b.minutes ?? 0) - (a.minutes ?? 0))),
        };
      },
    ),
    reader(
      "read_node_chat",
      "Reading the chat",
      "The latest messages of the agent of a node, the newest first, and the question that it waits with.",
      parameters({ epic_id: EPIC_ID, node_id: NODE_ID }),
      async (args) => {
        const detail = readEpic(args);
        const nodeId = readNodeId(detail, args.node_id);
        const epicId = detail.state.epic_id;
        const agent = agentOf((await sessions.strongMatches(epicId, nodeId))?.sessions ?? []);
        if (!agent) throw new ArgumentError("Kaiba knows no agent of this node, so there is no chat to read");
        const tail = await sessions.tail(agent.id, undefined);
        const { status, thread } = truth.view(detail.state).truth.nodes[nodeId] ?? {};
        const entries = tail?.entries ?? [];
        return {
          node_id: nodeId,
          status,
          agent: {
            program: agent.provider,
            title: agent.title,
            found_by: agent.matchType,
            updated_at: agent.updatedAt,
            in_use: agent.held,
            takes_messages: agent.sendMode !== "unsupported",
          },
          thread: thread && { state: thread.state, since: thread.since },
          questions: thread?.state === "asking" ? toQuestion(thread.question) : undefined,
          newest_first: entries
            .slice(-MAX_CHAT_ENTRIES)
            .reverse()
            .map(({ role, text, ts, truncated }) => ({ role, text, ts, truncated })),
        };
      },
    ),
    tool(
      "open_chat",
      "Opening the chat",
      "Shows the chat with the agent of a node on the page of the user.",
      parameters({ epic_id: EPIC_ID, node_id: NODE_ID }),
      (args) => {
        const detail = readEpic(args);
        const nodeId = readNodeId(detail, args.node_id);
        const node = detail.state.nodes[nodeId];
        if (node?.type === "phase") throw new ArgumentError("This node is a phase of the epic and has no agent");
        return open(nodeChatPath(detail.state.epic_id, nodeId), node?.label ?? nodeId);
      },
    ),
    tool(
      "open_page",
      "Opening the page",
      "Shows a page of Kaiba: `kaiba` has the graph of the epic that the user looked at last, `epics` the list of all " +
        "epics, `world` the resources of the computer, `chat` this chat with the agents of the epic next to it, and " +
        "`settings` the settings.",
      parameters({ page: text("The page", { enum: PAGE_NAMES }) }),
      (args) => {
        const page = readOption(args, "page", PAGE_NAMES);
        if (page === null) throw new ArgumentError(`page must be one of ${PAGE_NAMES.join(", ")}`);
        return open(PAGES[page], PAGE_LABELS[page]);
      },
    ),
    tool(
      "message_node",
      "Preparing a message",
      "Prepares a message to the agent of a node. It sends nothing: the user sees the text on a card and decides there.",
      parameters({
        epic_id: EPIC_ID,
        node_id: NODE_ID,
        text: text("Exactly what the agent gets, in the words of the user", { maxLength: MAX_MESSAGE_CHARS }),
      }),
      async (args, _signal, turn) => {
        const detail = readEpic(args);
        const nodeId = readNodeId(detail, args.node_id);
        const result = await messages.propose({
          epicId: detail.state.epic_id,
          nodeId,
          text: args.text,
          needsClick: whyClick(turn),
        });
        if (!result.ok) throw new ArgumentError(result.error);
        const { id, ...message } = result.value;
        // Only the part has the ID. The kit sends parts to the page and never to the model.
        return toolCustomResult(
          {
            status: "waiting_for_the_user",
            node_id: nodeId,
            note: "A card shows the message. You cannot send or confirm it. Do not say that it was sent.",
          },
          [{ type: "custom", id: `message-${id}`, kind: MESSAGE_PART, data: { id, ...message } }],
          "Waiting for the user",
        );
      },
    ),
    reader(
      "get_autopilot",
      "Looking at the autopilot",
      "The settings of the autopilot, which helps agents that stand still, and what it did last. It cannot change them.",
      parameters({}),
      () => {
        const { settings, paused_reason, actions } = autopilot.view();
        const latest = actions.slice(0, MAX_AUTOPILOT_ACTIONS).map((action) => ({
          epic_id: action.epic_id,
          node_id: action.node,
          kind: action.kind,
          status: action.status,
          created_at: action.created_at,
          reason: action.reason,
          text: action.text,
          error: action.error,
        }));
        return { now: nowText(), settings, paused_reason, actions: { total: actions.length, newest_first: latest } };
      },
    ),
  ];
}

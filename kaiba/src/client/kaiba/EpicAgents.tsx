import { Skeleton } from "@pelen/kit/ui";
import ChevronRight from "lucide-solid/icons/chevron-right";
import { createMemo, For, Show } from "solid-js";
import type { EpicListItem } from "../../shared/contracts.ts";
import { AgentDot, PHASE_LOOKS } from "../chat/AgentDot.tsx";
import {
  type AgentRow,
  agentRows,
  needsAttention,
  type OrchestratorRow,
  orchestratorRow,
} from "../chat/conversations.ts";
import { formatElapsed } from "../dashboard/time.ts";
import { api } from "../lib/api.ts";
import { useEpics } from "../lib/epics.tsx";
import { aboutEpic, createLiveQuery, createReconciledList } from "../lib/live.tsx";
import { AppLink, currentPath } from "../lib/navigation.ts";
import { ProviderIcon } from "../lib/provider-icon.tsx";
import { nodeChatPath, ORCHESTRATOR } from "../lib/route.ts";
import { Fold } from "./Fold.tsx";

/** The agents of one epic below its row: the one that runs it, then those that are not done, then the rest. */
export function EpicAgents(props: {
  id: string;
  epic: EpicListItem;
  /** Whether the done ones are in sight. */
  showsDone: boolean;
  onToggleDone: () => void;
  onPick?: () => void;
}) {
  // An epic keeps its object for as long as it is in the list, so this ID never changes.
  const { epic_id } = props.epic;
  const query = createLiveQuery(() => api.epic(epic_id), aboutEpic(epic_id));
  const all = createReconciledList(() => {
    const detail = query.data();
    return detail && agentRows(detail);
  }, "key");
  /** In a list of one, so its row keeps its element and the focus. */
  const boss = createReconciledList(() => {
    const detail = query.data();
    return detail && [orchestratorRow(detail)];
  }, "key");
  const others = () => all().filter(({ phase }) => phase !== "done");
  const done = () => all().filter(({ phase }) => phase === "done");
  const isHere = (row: AgentRow) => currentPath() === nodeChatPath(row.epicId, row.nodeId);
  /** The rows are made once somebody wants them, apart from the one of the page. */
  const wasShown = createMemo<boolean>((before) => before || props.showsDone, false);
  const doneRows = () => (wasShown() ? done() : done().filter(isHere));

  return (
    <div id={props.id} class="agents">
      <Show
        when={query.data()}
        fallback={
          <Show when={query.error()} fallback={<Skeleton class="my-0.5 ml-1.5 h-9 rounded-lg" />}>
            <p class="agent-note">This epic could not be loaded.</p>
          </Show>
        }
      >
        <ul aria-label={`Agents of ${props.epic.title}`}>
          <For each={boss()}>
            {(row) => (
              <li>
                <AgentLink row={row} onPick={props.onPick} />
              </li>
            )}
          </For>
          <For each={others()}>
            {(row) => (
              <li>
                <AgentLink row={row} onPick={props.onPick} />
              </li>
            )}
          </For>
          <Show when={done().length > 0}>
            <li>
              <button
                type="button"
                data-stop=""
                data-agent-fold=""
                aria-expanded={props.showsDone}
                onClick={() => props.onToggleDone()}
                class="agent-fold press"
              >
                <ChevronRight class="epic-chevron-icon size-3.5" aria-hidden="true" />
                Done <span class="tabular-nums">{done().length}</span>
              </button>
              <ul>
                <For each={doneRows()}>
                  {(row) => (
                    <li>
                      <Fold open={props.showsDone || isHere(row)}>
                        <AgentLink row={row} onPick={props.onPick} />
                      </Fold>
                    </li>
                  )}
                </For>
              </ul>
            </li>
          </Show>
        </ul>
        <Show when={all().length === 0}>
          <p class="agent-note">No other agent has begun yet.</p>
        </Show>
      </Show>
    </div>
  );
}

function AgentLink(props: { row: AgentRow | OrchestratorRow; onPick?: () => void }) {
  const { now } = useEpics();
  const { epicId, nodeId } = props.row;
  const isBoss = nodeId === ORCHESTRATOR;
  const address = nodeChatPath(epicId, nodeId);
  const look = () => PHASE_LOOKS[props.row.phase];
  /** What it does, in words, where that is worth the room. The orchestrator always has the room. */
  const word = () => {
    const { phase } = props.row;
    const own = "word" in props.row ? props.row.word : null;
    if (own) return own;
    // The dot and the icon say that it works or waits.
    return isBoss || needsAttention(phase) ? look().label : undefined;
  };
  /** How long it has been at it. Of one that is done, nobody asks. */
  const time = () => {
    const { since, phase } = props.row;
    return since === null || phase === "done" ? undefined : formatElapsed(now() - Date.parse(since));
  };
  return (
    <AppLink
      href={address}
      onClick={() => props.onPick?.()}
      aria-current={currentPath() === address ? "page" : undefined}
      data-stop=""
      data-agent=""
      data-phase={props.row.phase}
      title={isBoss ? props.row.name : props.row.label}
      class="agent-row press"
    >
      <AgentDot phase={props.row.phase} />
      <span class="agent-provider">
        <Show when={props.row.provider}>{(provider) => <ProviderIcon provider={provider()} size={14} />}</Show>
      </span>
      <span class="min-w-0 flex-1">
        <span class="agent-row-name">{isBoss ? "Orchestrator" : props.row.name}</span>
        <span class="agent-row-facts">
          <Show when={!isBoss && props.row.role}>
            {(role) => (
              // A row with a problem needs its room for the words about that.
              <span class={needsAttention(props.row.phase) ? "sr-only" : "agent-fact truncate"} data-agent-role={role()}>
                {role()}
              </span>
            )}
          </Show>
          <Show when={props.row.ref}>
            {(ref) => (
              // The number of an issue is short, and worth more than the end of a role.
              <span class={`agent-fact font-mono ${ref().startsWith("#") ? "shrink-0" : "truncate"}`}>{ref()}</span>
            )}
          </Show>
          <Show when={word()}>
            {(text) => <span class={`agent-fact shrink-0 ${needsAttention(props.row.phase) ? look().text : ""}`}>{text()}</span>}
          </Show>
          {/* A screen reader gets what the picture says, also where no word shows it. */}
          <Show when={word() !== look().label}>
            <span class="sr-only">{look().label}</span>
          </Show>
          <Show when={time()}>{(text) => <span class="agent-row-time">{text()}</span>}</Show>
        </span>
      </span>
    </AppLink>
  );
}

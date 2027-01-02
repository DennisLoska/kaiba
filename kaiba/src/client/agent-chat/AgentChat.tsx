import { Button, Dialog, DialogContent, DialogHeader, DialogTitle, Skeleton } from "@pelen/kit/ui";
import { createEffect, createMemo, createSignal, createUniqueId, type Accessor, type JSX, on, onMount, Show, untrack } from "solid-js";
import { Dynamic } from "solid-js/web";
import type { Hazard } from "../../shared/contracts.ts";
import type { AgentSession, SessionDelivery } from "../../shared/sessions.ts";
import type { NodeThread } from "../../shared/truth.ts";
import { AgentDot, PHASE_LOOKS } from "../chat/AgentDot.tsx";
import { type AgentPhase, roleOfNode } from "../chat/conversations.ts";
import { fileUrls } from "../chat/files.ts";
import { withoutRole } from "../chat/names.ts";
import { RoleBadge } from "../chat/RoleBadge.tsx";
import { formatElapsed } from "../dashboard/time.ts";
import { ContextCard } from "../inspector/ContextCard.tsx";
import { composerOf, discard, outbox, putBack } from "../inspector/composer-state.ts";
import { nodeContext, nowOf } from "../inspector/context.ts";
import { onFocusRemoved } from "../inspector/focus.ts";
import { ACTIVITY_LABELS, MATCH_LABELS, PROVIDER_LABELS } from "../inspector/session-model.ts";
import { ApiError } from "../lib/api.ts";
import { useEpics } from "../lib/epics.tsx";
import { epicPath, nodeChatPath, ORCHESTRATOR } from "../lib/route.ts";
import { sessionApi } from "../lib/sessions.ts";
import type { Timeline } from "../replay/timeline.ts";
import { AgentComposer } from "./AgentComposer.tsx";
import { AgentLog } from "./AgentLog.tsx";
import "./agent-chat.css";
import { type NoticeAction, noticeOf } from "./notice.ts";
import { SessionMenu } from "./SessionMenu.tsx";
import { sessionLabel } from "./session-label.ts";
import { createNodeSession } from "./use-session.ts";

/** The chat with the agents of one node, or with the one that runs the epic. It lives as long as its node shows. */
export function AgentChat(props: {
  epicId: string;
  /** Also `ORCHESTRATOR`, which is no node of the timeline. */
  nodeId: string;
  timeline: Timeline;
  /** The hazards now, also during a replay. */
  hazards: readonly Hazard[];
  /** What is observed about the agent of the node, `null` without one. */
  thread: NodeThread | null;
  /** The address of its thread, when something else than the node says it. */
  threadUrl?: string;
  /** `page`: all of the chat page. `panel`: a part of another page, which already names the node. */
  variant: "page" | "panel";
  /** Whether the user can see it. */
  isActive?: boolean;
  /** Whether the page around it shows an earlier moment. */
  isReplay?: boolean;
  /** At both ends of the header. */
  start?: JSX.Element;
  end?: JSX.Element;
  /** In the place of the log while there is no session, for who knows more about that. */
  whenEmpty?: JSX.Element;
  /** Just above the field, for the session that gets what is written there. */
  aboveField?: (session: Accessor<AgentSession>) => JSX.Element;
  /** Which session the user wants each time the chat comes into sight. Without one, the chosen one stays. */
  prefer?: (session: AgentSession) => boolean;
  /** Where the focus goes with Escape, and when the server takes its element away. */
  onLeave?: () => void;
  ref?: (field: HTMLTextAreaElement) => void;
}) {
  const cardId = createUniqueId();
  const { now } = useEpics();
  const node = createNodeSession(props.epicId, props.nodeId, () => props.isActive ?? true);
  const { chosen, chosenId, entries, state } = node;
  const [hasDetails, setDetails] = createSignal(false);
  /** Why a turn was not stopped. */
  const [problem, setProblem] = createSignal<string>();
  /** A message that Kaiba has taken, until its next state has it. */
  const [accepted, setAccepted] = createSignal<SessionDelivery>();
  let root!: HTMLDivElement;
  onMount(() => onFocusRemoved(root, () => props.onLeave?.()));
  createEffect(on([state, chosenId], () => setAccepted(), { defer: true }));
  createEffect(on(chosenId, () => setProblem(), { defer: true }));
  const isReady = createMemo(() => props.isActive !== false && node.query.data() !== undefined);
  createEffect(
    on(isReady, (ready) => {
      const { prefer } = props;
      const session = chosen();
      if (!ready || !prefer || (session && prefer(session))) return;
      const wanted = node.sessions().find(prefer);
      if (wanted) node.choose(wanted);
    }),
  );

  /**
   * Only the agent of the node is the one that Kaiba has observed. After another one took over, that is not the chosen
   * one any more, and its question is not for the chosen one either.
   */
  const thread = () => (node.isNodeAgent() && !node.hasLeft() ? (props.thread ?? undefined) : undefined);
  const question = createMemo(
    () => (thread()?.state === "asking" ? (thread()?.question ?? undefined) : undefined),
    undefined,
    // The same one again must not take back what was chosen.
    { equals: (a, b) => a?.id === b?.id },
  );
  const isWorking = () => node.isSending() || thread()?.state === "running";
  const phase = (): AgentPhase => {
    if (node.isSending()) return "working";
    const observed = thread()?.state;
    if (observed === "asking" || observed === "failed" || observed === "limited") return observed;
    return observed === "running" || node.held() === true ? "working" : "idle";
  };
  const word = () => {
    const observed = thread();
    if (node.isSending() || !observed || observed.state === "idle") return ACTIVITY_LABELS[node.activity()];
    return PHASE_LOOKS[phase()].label;
  };
  const since = () => {
    const observed = thread();
    // For how long an agent has done nothing helps nobody.
    if (!observed || node.isSending() || observed.state === "idle") return undefined;
    return formatElapsed(now() - Date.parse(observed.since));
  };

  const context = createMemo(() => nodeContext(props.timeline, props.nodeId, props.hazards));
  const threadUrl = () =>
    node.isNodeAgent() ? (thread()?.url ?? props.threadUrl ?? props.timeline.latest?.nodes[props.nodeId]?.thread?.url) : undefined;
  const isOrchestrator = props.nodeId === ORCHESTRATOR;
  const title = () => {
    const session = chosen();
    if (props.variant === "panel" && session) return sessionLabel(session);
    const { latest } = props.timeline;
    if (!isOrchestrator) return latest?.nodes[props.nodeId]?.label ?? props.nodeId;
    return withoutRole(session?.title ?? props.thread?.title ?? null) ?? latest?.epic.title ?? "Orchestrator";
  };
  const agentLabel = isOrchestrator ? "Runs this epic" : MATCH_LABELS.thread;
  /** What its title says, or else its node. That describes the agent of the node, and no other one. */
  const roleOf = (session: AgentSession | undefined) => {
    if (isOrchestrator) return ORCHESTRATOR;
    if (session && (session.role !== null || session.matchType !== "thread")) return session.role ?? undefined;
    const known = props.timeline.latest?.nodes[props.nodeId];
    return (known && roleOfNode(known)) ?? undefined;
  };

  const notice = () => {
    const session = chosen();
    const hasFailed = node.query.error() !== undefined;
    if (!session && !hasFailed) return undefined;
    return noticeOf({
      hasFailed,
      needsConsent: session !== undefined && node.needsConsent(),
      support: state() ?? session ?? { sendMode: "live", sendReason: null },
      isReplay: props.isReplay ?? false,
      hasLeft: session !== undefined && node.hasLeft(),
      other: node.other(),
    });
  };
  const act = (action: NoticeAction) => {
    const other = node.other();
    if (action === "retry") node.query.refetch();
    else if (action === "agree") node.agree(chosenId() ?? "");
    else if (other) node.choose(other);
  };

  const rows = (id: string) => {
    const known = state()?.deliveries ?? [];
    const fresh = accepted();
    const all = fresh && !known.some((each) => each.id === fresh.id) ? [...known, fresh] : known;
    return outbox(composerOf(id).state(), all, entries());
  };
  /** Always asks the server, because the state here can be a second old. */
  const interrupt = async (id: string, deliveryId: string) => {
    setProblem();
    try {
      await sessionApi.interrupt(id, deliveryId);
    } catch (error) {
      if (chosenId() === id) setProblem(interruptFailure(error));
    }
  };

  const card = (isAlone: boolean) => (
    <Show when={context()}>
      {(known) => (
        <ContextCard
          id={cardId}
          context={known()}
          now={nowOf(known(), entries(), !node.isMention() && (isWorking() || node.held() === true))}
          agent={chosen() ? PROVIDER_LABELS[chosen()!.provider] : undefined}
          activity={chosen() ? ACTIVITY_LABELS[node.activity()] : undefined}
          isNodeAgent={node.isNodeAgent()}
          isAlone={isAlone}
        />
      )}
    </Show>
  );

  return (
    <div ref={root} class="agent-chat" data-variant={props.variant}>
      <header class="chat-header">
        {props.start}
        <AgentDot phase={phase()} />
        <div class="agent-heading">
          <Dynamic
            component={props.variant === "page" ? "h1" : "h3"}
            class="min-w-0 truncate text-sm font-semibold"
            title={title()}
          >
            {title()}
          </Dynamic>
          <p class="agent-state">
            <Show when={roleOf(chosen())}>{(role) => <RoleBadge role={role()} />}</Show>
            <Show when={chosen()}>
              {(session) => (
                <>
                  <span
                    data-testid="session-state"
                    class={node.isMention() ? "text-warning" : PHASE_LOOKS[phase()].text}
                    title={`${session().matchType === "thread" ? agentLabel : MATCH_LABELS[session().matchType]}. ${
                      node.activity() === "held" ? "A program has this session open." : ""
                    }`}
                  >
                    {word()}
                  </span>
                  <Show when={since()}>{(time) => <span class="tabular-nums">{time()}</span>}</Show>
                </>
              )}
            </Show>
          </p>
        </div>
        <div class="ml-auto flex shrink-0 items-center">
          <SessionMenu
            sessions={node.sessions()}
            chosen={chosen()}
            activity={node.activity()}
            roleOf={roleOf}
            agentLabel={agentLabel}
            onPick={(picked) => {
              node.agree(picked.id);
              node.choose(picked);
            }}
            threadUrl={threadUrl()}
            elsewhere={
              props.variant === "page"
                ? {
                    label: "Show on the canvas",
                    address: `${epicPath(props.epicId, "canvas")}${isOrchestrator ? "" : `?node=${props.nodeId}`}`,
                    isChat: false,
                  }
                : { label: "Open as a page", address: nodeChatPath(props.epicId, props.nodeId), isChat: true }
            }
            onDetails={context() ? () => setDetails(true) : undefined}
          />
          {props.end}
        </div>
      </header>

      <Show when={notice()}>
        {(line) => (
          <p class="agent-notice" data-tone={line().tone} data-testid="chat-notice">
            <span class="min-w-0 truncate" title={line().text}>
              {line().text}
            </span>
            <Show when={line().action}>
              {(action) => (
                <Button
                  variant="link"
                  size="sm"
                  class="h-auto shrink-0 p-0 text-xs font-semibold text-foreground underline"
                  onClick={() => act(action().id)}
                >
                  {action().label}
                </Button>
              )}
            </Show>
          </p>
        )}
      </Show>

      {/* Keyed, so the place in the log and the focus never carry over to another session. */}
      <Show
        when={chosenId()}
        keyed
        fallback={
          <div class="agent-column min-h-0 flex-1 overflow-y-auto pt-4">
            <Show when={node.query.data() === undefined && node.query.error() === undefined}>
              <div class="space-y-3" aria-busy="true" aria-label="Loading the chat">
                <Skeleton class="ml-auto h-10 w-2/3 rounded-2xl" />
                <Skeleton class="h-4 w-full" />
                <Skeleton class="h-4 w-4/5" />
              </div>
            </Show>
            <Show when={node.query.data()?.length === 0}>
              <Show
                when={props.whenEmpty}
                fallback={
                  <p class="mb-3 rounded-xl border border-dashed border-border p-4 text-sm text-muted-foreground">
                    No agent session found for this node.
                  </p>
                }
              >
                {(empty) => empty()}
              </Show>
            </Show>
            {card(true)}
          </div>
        }
      >
        {(id) => (
          <>
            <AgentLog
              entries={entries()}
              outbox={rows(id)}
              status={node.status()}
              agent={PROVIDER_LABELS[chosen()!.provider]}
              isWorking={isWorking()}
              fileUrl={fileUrls.session(id)}
              onWithdraw={(deliveryId) => void interrupt(id, deliveryId)}
              onPutBack={(deliveryId) => composerOf(id).update((s) => putBack(s, deliveryId))}
              onDiscard={(deliveryId) => composerOf(id).update((s) => discard(s, deliveryId))}
            />
            <div class="agent-column shrink-0">
              {/* Made once for each session. Every new list has new objects, which must not take away its state. */}
              {untrack(() => props.aboveField?.(() => chosen()!))}
              <AgentComposer
                ref={props.ref}
                session={chosen()!}
                isActive={props.isActive ?? true}
                state={state()}
                needsConsent={node.needsConsent()}
                question={question()}
                problem={problem()}
                onProblem={setProblem}
                onInterrupt={(deliveryId) => void interrupt(id, deliveryId)}
                onAccepted={(delivery) => chosenId() === id && setAccepted(delivery)}
                onMissing={node.query.refetch}
                onEscape={props.onLeave}
              />
            </div>
          </>
        )}
      </Show>

      <Dialog open={hasDetails()} onOpenChange={setDetails}>
        <DialogContent class="max-w-md">
          <DialogHeader>
            <DialogTitle>{title()}</DialogTitle>
          </DialogHeader>
          {card(true)}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function interruptFailure(error: unknown): string {
  if (!(error instanceof ApiError)) return "No answer from Kaiba.";
  // A Kaiba that has restarted runs nothing that it started before.
  return error.status === 404 ? "This turn has already ended." : error.message;
}
